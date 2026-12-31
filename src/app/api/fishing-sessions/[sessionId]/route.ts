import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";

import { InvoiceStatus, Prisma, Role, SessionStatus } from "@/generated/prisma/client";
import { validateActionReason } from "@/lib/action-reason";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import {
    getPondAlertSettings,
    recordFraudAlert,
    shouldTriggerZeroQuickClose,
} from "@/lib/fraud-alerts";
import { syncInvoiceTotals } from "@/lib/invoice-totals";
import { refundsDueByMethod } from "@/lib/money";
import { recordShiftTransaction } from "@/lib/pos/shift-ledger";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";
import { createInternalErrorResponse } from "@/lib/api-error";

const actionSchema = z.object({
    action: z.enum(["COMPLETE", "CANCEL"], {
        message: 'Hành động phải là "COMPLETE" hoặc "CANCEL".',
    }),
    reason: z.string().trim().max(500).optional(),
    customRefundVnd: z.number().int().min(0).optional(),
    refundMethod: z.enum(["CASH", "BANK_TRANSFER"]).optional(),
    ownerPassword: z.string().max(128).optional(),
    settlement: z
        .object({
            amountVnd: z.number().int().nonnegative().optional(),
            paymentMethod: z
                .enum(["CASH", "BANK_TRANSFER"])
                .optional()
                .default("CASH"),
            refundVnd: z.number().int().nonnegative().optional(),
            note: z.string().trim().max(255).optional(),
        })
        .optional(),
});

interface RouteParams {
    params: Promise<{
        sessionId: string;
    }>;
}

const ROLE_COMPLETE = [Role.OWNER, Role.MANAGER, Role.STAFF];
const ROLE_CANCEL = [Role.OWNER, Role.MANAGER, Role.STAFF];

const MAX_RETRIES = 3;

export async function PATCH(request: Request, { params }: RouteParams) {
    try {
        const { sessionId } = await params;

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: "Dữ liệu JSON không hợp lệ." },
                { status: 400 },
            );
        }

        const parsed = actionSchema.safeParse(body);
        if (!parsed.success) {
            const firstError =
                parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ.";
            return NextResponse.json({ error: firstError }, { status: 400 });
        }

        const { action } = parsed.data;
        let cancelReason: string | null = null;
        if (action === "CANCEL") {
            const reasonCheck = validateActionReason(parsed.data.reason);
            if (!reasonCheck.ok) {
                return NextResponse.json({ error: reasonCheck.error }, { status: 400 });
            }
            cancelReason = reasonCheck.reason;
        }
        const requestMeta = await readRequestMeta();

        // RBAC: CANCEL requires OWNER/MANAGER; COMPLETE allows STAFF too
        const allowedRoles = action === "CANCEL" ? ROLE_CANCEL : ROLE_COMPLETE;
        const tenantContext = await requireTenantContext(allowedRoles);

        // Retry loop for Serializable P2034 conflicts
        for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
            try {
                const result = await prisma.$transaction(
                    async (tx) => {
                        // 1. Find ACTIVE session belonging to this tenant with full relation graph
                        const session = await tx.fishingSession.findFirst({
                            where: {
                                id: sessionId,
                                lakeId: tenantContext.lakeId,
                                status: SessionStatus.ACTIVE,
                            },
                            include: {
                                hutLinks: {
                                    include: {
                                        hut: {
                                            select: {
                                                id: true,
                                                name: true,
                                                area: {
                                                    select: {
                                                        id: true,
                                                        name: true,
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                                customer: {
                                    select: {
                                        id: true,
                                        name: true,
                                        phoneNormalized: true,
                                    },
                                },
                                package: {
                                    select: {
                                        id: true,
                                        name: true,
                                        durationMinutes: true,
                                        priceVnd: true,
                                        overtimeHourlyVnd: true,
                                    },
                                },
                            },
                        });

                        if (!session) {
                            throw new Error("SESSION_NOT_ACTIVE");
                        }

                        const hutIds = session.hutLinks.map((hl) => hl.hutId);
                        const endedAt = new Date();

                        // 2. Invariant Guard: Session must have a linked Invoice before completing
                        let finalInvoice: { id: string; status: InvoiceStatus } | null = null;
                        let invLines: Array<{
                            id?: string;
                            productId?: string | null;
                            fishBuybackId?: string | null;
                            name: string;
                            quantity: Prisma.Decimal | number;
                            unitPrice: number;
                            totalVnd: number;
                        }> = [];
                        let invPayments: Array<{
                            id: string;
                            amountVnd: number;
                            method: "CASH" | "BANK_TRANSFER";
                            direction: "IN" | "OUT";
                        }> = [];

                        if (action === "COMPLETE") {
                            const existingInvoice = await tx.invoice.findFirst({
                                where: {
                                    fishingSessionId: session.id,
                                    lakeId: tenantContext.lakeId,
                                },
                                include: {
                                    lines: true,
                                    payments: true,
                                },
                            });

                            if (existingInvoice) {
                                finalInvoice = existingInvoice;
                                invLines = [...existingInvoice.lines];
                                invPayments = existingInvoice.payments.map((p) => ({
                                    id: p.id,
                                    amountVnd: p.amountVnd,
                                    method: p.method as "CASH" | "BANK_TRANSFER",
                                    direction: p.direction as "IN" | "OUT",
                                }));
                            }
                            if (!existingInvoice) {
                                // Must authoritatively reconstruct from snapshot, extensions and inventory movements
                                if (
                                    !session.packageNameSnapshot ||
                                    !session.packagePriceVndSnapshot ||
                                    session.packagePriceVndSnapshot <= 0
                                ) {
                                    throw new Error(
                                        "INVOICE_INVARIANT_BROKEN: Thiếu hoặc sai lệch giá gói snapshot gốc của phiên câu.",
                                    );
                                }

                                const hutCount = Math.max(hutIds.length, 1);
                                const basePackageTotal = session.packagePriceVndSnapshot * hutCount;
                                const reconstructedLines: Array<{
                                    productId?: string;
                                    name: string;
                                    unitPrice: number;
                                    quantity: Prisma.Decimal | number;
                                    totalVnd: number;
                                }> = [
                                    {
                                        name: `Tiền ca: ${session.packageNameSnapshot}${hutCount > 1 ? ` (${hutCount} ô)` : ""}`,
                                        unitPrice: session.packagePriceVndSnapshot,
                                        quantity: hutCount,
                                        totalVnd: basePackageTotal,
                                    },
                                ];

                                // 2a. Reconcile extension history from AuditEvent
                                const extensionEvents = await tx.auditEvent.findMany({
                                    where: {
                                        lakeId: tenantContext.lakeId,
                                        entityType: "FishingSession",
                                        entityId: session.id,
                                        action: "FISHING_SESSION_EXTENDED",
                                    },
                                    orderBy: { createdAt: "asc" },
                                });

                                for (const ev of extensionEvents) {
                                    try {
                                        const payload = JSON.parse(ev.payload);
                                        if (
                                            !payload ||
                                            typeof payload.priceVnd !== "number" ||
                                            payload.priceVnd <= 0
                                        ) {
                                            throw new Error("Dữ liệu giá gia hạn không hợp lệ.");
                                        }
                                        reconstructedLines.push({
                                            name: `Gia hạn: ${payload.packageName || "Thêm giờ"}`,
                                            unitPrice: payload.priceVnd,
                                            quantity: 1,
                                            totalVnd: payload.priceVnd,
                                        });
                                    } catch (err: unknown) {
                                        throw new Error(
                                            `INVOICE_INVARIANT_BROKEN: Lỗi đối chiếu lịch sử gia hạn (${err instanceof Error ? err.message : String(err)})`,
                                        );
                                    }
                                }

                                // 2b. Reconcile products sold linked to this session
                                const inventoryMovements = await tx.inventoryMovement.findMany({
                                    where: {
                                        lakeId: tenantContext.lakeId,
                                        reason: { contains: session.id },
                                    },
                                    include: { product: true },
                                    orderBy: { createdAt: "asc" },
                                });

                                for (const im of inventoryMovements) {
                                    if (!im.product || im.product.priceVnd <= 0) {
                                        throw new Error(
                                            "INVOICE_INVARIANT_BROKEN: Sản phẩm bán kèm phiên câu không còn thông tin đơn giá hợp lệ.",
                                        );
                                    }
                                    const qty = Math.abs(Number(im.quantity));
                                    const lineTotal = im.product.priceVnd * qty;
                                    reconstructedLines.push({
                                        productId: im.productId,
                                        name: im.product.name,
                                        unitPrice: im.product.priceVnd,
                                        quantity: qty,
                                        totalVnd: lineTotal,
                                    });
                                }

                                // 2c. Calculate and validate reconstructed total amount
                                const reconstructedTotalAmountVnd = reconstructedLines.reduce(
                                    (sum, line) => sum + line.totalVnd,
                                    0,
                                );

                                if (
                                    !Number.isInteger(reconstructedTotalAmountVnd) ||
                                    reconstructedTotalAmountVnd <= 0
                                ) {
                                    throw new Error(
                                        "INVOICE_INVARIANT_BROKEN: Tổng tiền tái tạo không phải là số nguyên hợp lệ.",
                                    );
                                }

                                finalInvoice = await tx.invoice.create({
                                    data: {
                                        lakeId: tenantContext.lakeId,
                                        customerId: session.customerId,
                                        fishingSessionId: session.id,
                                        status: InvoiceStatus.DRAFT,
                                        totalAmountVnd: reconstructedTotalAmountVnd,
                                        lines: {
                                            create: reconstructedLines,
                                        },
                                    },
                                });

                                invLines = await tx.invoiceLine.findMany({
                                    where: { invoiceId: finalInvoice.id },
                                });
                                invPayments = [];

                                await tx.auditEvent.create({
                                    data: {
                                        lakeId: tenantContext.lakeId,
                                        entityType: "Invoice",
                                        entityId: finalInvoice.id,
                                        action: "INVOICE_AUTO_REPAIRED_ON_COMPLETE",
                                        payload: JSON.stringify({
                                            sessionId: session.id,
                                            linesCount: reconstructedLines.length,
                                            totalAmountVnd: reconstructedTotalAmountVnd,
                                            reason: "Auto-repaired missing invoice with full authoritative reconciliation",
                                        }),
                                        createdBy: tenantContext.userId,
                                    },
                                });
                            }

                            if (finalInvoice) {
                                // Expired sessions stay at their recorded price; only explicit extensions add charges.
                                const grossAmount = invLines.reduce((s, l) => s + l.totalVnd, 0);
                                let netPaid = invPayments.reduce((s, p) => {
                                    return p.direction === "IN" ? s + p.amountVnd : s - p.amountVnd;
                                }, 0);

                                if (parsed.data.settlement?.amountVnd && parsed.data.settlement.amountVnd > 0) {
                                    const payMethod = parsed.data.settlement.paymentMethod || "CASH";
                                    const newPayment = await tx.payment.create({
                                        data: {
                                            lakeId: tenantContext.lakeId,
                                            invoiceId: finalInvoice.id,
                                            amountVnd: parsed.data.settlement.amountVnd,
                                            method: payMethod,
                                            direction: "IN",
                                            idempotencyKey: crypto.randomUUID(),
                                        },
                                    });
                                    await recordShiftTransaction(tx, {
                                        lakeId: tenantContext.lakeId,
                                        type: "THU_PHAT_SINH",
                                        paymentMethod: payMethod,
                                        amountVnd: parsed.data.settlement.amountVnd,
                                        sessionId: session.id,
                                        invoiceId: finalInvoice.id,
                                        note: parsed.data.settlement.note || "Thu phát sinh lúc trả cần",
                                        createdByUserId: tenantContext.userId,
                                        createdByName: tenantContext.userName,
                                    });
                                    netPaid += parsed.data.settlement.amountVnd;
                                    invPayments.push({
                                        id: newPayment.id,
                                        amountVnd: newPayment.amountVnd,
                                        method: newPayment.method as "CASH" | "BANK_TRANSFER",
                                        direction: "IN",
                                    });
                                } else if (parsed.data.settlement?.refundVnd && parsed.data.settlement.refundVnd > 0) {
                                    const refundMethod = parsed.data.settlement.paymentMethod || "CASH";
                                    const newPayment = await tx.payment.create({
                                        data: {
                                            lakeId: tenantContext.lakeId,
                                            invoiceId: finalInvoice.id,
                                            amountVnd: parsed.data.settlement.refundVnd,
                                            method: refundMethod,
                                            direction: "OUT",
                                            idempotencyKey: crypto.randomUUID(),
                                        },
                                    });
                                    await recordShiftTransaction(tx, {
                                        lakeId: tenantContext.lakeId,
                                        type: "CHI_TRA_CA",
                                        paymentMethod: refundMethod,
                                        amountVnd: parsed.data.settlement.refundVnd,
                                        sessionId: session.id,
                                        invoiceId: finalInvoice.id,
                                        note: parsed.data.settlement.note || "Chi trả tiền cá lúc trả cần",
                                        createdByUserId: tenantContext.userId,
                                        createdByName: tenantContext.userName,
                                    });
                                    netPaid -= parsed.data.settlement.refundVnd;
                                    invPayments.push({
                                        id: newPayment.id,
                                        amountVnd: newPayment.amountVnd,
                                        method: newPayment.method as "CASH" | "BANK_TRANSFER",
                                        direction: "OUT",
                                    });
                                }

                                const finalStatus =
                                    (netPaid >= grossAmount && grossAmount > 0) ||
                                    (parsed.data.settlement?.refundVnd && parsed.data.settlement.refundVnd > 0) ||
                                    (grossAmount <= 0 && netPaid === grossAmount) ||
                                    parsed.data.settlement !== undefined
                                        ? InvoiceStatus.PAID
                                        : netPaid > 0
                                        ? InvoiceStatus.PARTIALLY_PAID
                                        : finalInvoice.status;

                                const refundedVnd = parsed.data.settlement?.refundVnd || 0;
                                const balanceDueVnd = Math.max(0, grossAmount - netPaid + refundedVnd);

                                await tx.invoice.update({
                                    where: { id: finalInvoice.id },
                                    data: {
                                        subtotalVnd: grossAmount,
                                        totalAmountVnd: grossAmount,
                                        paidAmountVnd: Math.max(0, netPaid),
                                        refundedAmountVnd: refundedVnd,
                                        balanceDueVnd: balanceDueVnd,
                                        status: finalStatus,
                                    },
                                });
                            }
                        }

                        let cancelRefundVnd = 0;
                        if (action === "CANCEL") {
                            // Phần 7: STAFF chỉ được hủy trong vòng 30 phút; quá 30 phút bắt buộc mật khẩu Chủ hồ
                            if (tenantContext.role === Role.STAFF) {
                                const elapsedMin = (endedAt.getTime() - session.startAt.getTime()) / 60000;
                                if (elapsedMin > 30) {
                                    const pwd = parsed.data.ownerPassword?.trim() || "";
                                    if (!pwd) {
                                        throw new Error("OWNER_PASSWORD_REQUIRED");
                                    }
                                    const ownerMember = await tx.membership.findFirst({
                                        where: { lakeId: tenantContext.lakeId, role: Role.OWNER, deletedAt: null },
                                        include: { user: { select: { passwordHash: true } } },
                                    });
                                    const hash = ownerMember?.user?.passwordHash;
                                    if (!hash || !(await bcrypt.compare(pwd, hash))) {
                                        throw new Error("OWNER_PASSWORD_INVALID");
                                    }
                                }
                            }

                            const existingInvoice = await tx.invoice.findFirst({
                                where: {
                                    fishingSessionId: session.id,
                                    lakeId: tenantContext.lakeId,
                                },
                                include: { payments: true, lines: true },
                            });
                            if (existingInvoice && existingInvoice.status !== InvoiceStatus.VOIDED) {
                                const drinksVnd = existingInvoice.lines
                                    .filter((l) => Boolean(l.productId))
                                    .reduce((s, l) => s + Math.max(0, l.totalVnd), 0);
                                const rawRefunds = refundsDueByMethod(existingInvoice.payments);
                                const totalPaidBefore = rawRefunds.reduce((s, r) => s + r.amountVnd, 0);
                                const defaultRefundAfterDrinks = Math.max(0, totalPaidBefore - drinksVnd);
                                const desiredRefund =
                                    parsed.data.customRefundVnd !== undefined
                                        ? Math.min(totalPaidBefore, parsed.data.customRefundVnd)
                                        : defaultRefundAfterDrinks;

                                if (desiredRefund > 0) {
                                    const chosenMethod =
                                        parsed.data.refundMethod ||
                                        rawRefunds[0]?.method ||
                                        "CASH";
                                    await tx.payment.create({
                                        data: {
                                            lakeId: tenantContext.lakeId,
                                            invoiceId: existingInvoice.id,
                                            amountVnd: desiredRefund,
                                            method: chosenMethod,
                                            direction: "OUT",
                                            idempotencyKey: crypto.randomUUID(),
                                        },
                                    });
                                    await recordShiftTransaction(tx, {
                                        lakeId: tenantContext.lakeId,
                                        type: "HOAN_HUY_VE",
                                        paymentMethod: chosenMethod,
                                        amountVnd: desiredRefund,
                                        sessionId: session.id,
                                        invoiceId: existingInvoice.id,
                                        note: `Hoàn hủy vé (${cancelReason ?? ""})`,
                                        createdByUserId: tenantContext.userId,
                                        createdByName: tenantContext.userName,
                                    });
                                    cancelRefundVnd = desiredRefund;
                                }
                                await syncInvoiceTotals(tx, existingInvoice.id, tenantContext.lakeId, {
                                    forceStatus: "VOIDED",
                                });
                                await writeStaffAudit(tx, {
                                    lakeId: tenantContext.lakeId,
                                    entityType: "Invoice",
                                    entityId: existingInvoice.id,
                                    action: "INVOICE_VOIDED",
                                    createdBy: tenantContext.userId,
                                    actorName: tenantContext.userName,
                                    actorRole: tenantContext.role,
                                    before: {
                                        status: existingInvoice.status,
                                        totalAmountVnd: existingInvoice.totalAmountVnd,
                                        paidAmountVnd: existingInvoice.paidAmountVnd,
                                    },
                                    after: { status: "VOIDED", refundedVnd: cancelRefundVnd },
                                    extra: {
                                        reason: cancelReason || "Huỷ phiên câu đang mở",
                                        sessionId: session.id,
                                        drinksDeductedVnd: drinksVnd,
                                        refundedVnd: cancelRefundVnd,
                                    },
                                    ip: requestMeta.ip,
                                    userAgent: requestMeta.userAgent,
                                });
                            }
                        }

                        // 3. Update session status
                        const newStatus =
                            action === "COMPLETE"
                                ? SessionStatus.COMPLETED
                                : SessionStatus.CANCELLED;

                        const updatedFishingSession = await tx.fishingSession.update({
                            where: { id: session.id },
                            data: {
                                status: newStatus,
                                endedAt,
                            },
                        });

                        // 3. Release huts — only where currentSessionId matches exactly
                        if (hutIds.length > 0) {
                            const released = await tx.hut.updateMany({
                                where: {
                                    id: { in: hutIds },
                                    lakeId: tenantContext.lakeId,
                                    currentSessionId: sessionId,
                                },
                                data: {
                                    currentSessionId: null,
                                    version: { increment: 1 },
                                },
                            });

                            if (released.count !== hutIds.length) {
                                throw new Error("HUT_RELEASE_MISMATCH");
                            }
                        }

                        // 4. Audit event
                        const auditAction =
                            action === "COMPLETE"
                                ? "FISHING_SESSION_COMPLETED"
                                : "FISHING_SESSION_CANCELLED";

                        await writeStaffAudit(tx, {
                            lakeId: tenantContext.lakeId,
                            entityType: "FishingSession",
                            entityId: session.id,
                            action: auditAction,
                            createdBy: tenantContext.userId,
                            actorName: tenantContext.userName,
                            actorRole: tenantContext.role,
                            before: {
                                status: session.status,
                                endedAt: null,
                            },
                            after: {
                                status: newStatus,
                                endedAt: endedAt.toISOString(),
                            },
                            extra: {
                                ...(cancelReason ? { reason: cancelReason } : {}),
                                endedAt: endedAt.toISOString(),
                                hutIds,
                                settlement: parsed.data.settlement || null,
                                refundedVnd: cancelRefundVnd,
                            },
                            ip: requestMeta.ip,
                            userAgent: requestMeta.userAgent,
                        });

                        // Fraud Alerts #1 (TICKET_CANCELLED RED) & #5 (ZERO_VND_QUICK_CLOSE YELLOW)
                        const alertSettings = await getPondAlertSettings(tenantContext.lakeId, tx);
                        const openedMinutes = Math.max(
                            0,
                            Math.round((endedAt.getTime() - session.startAt.getTime()) / 60000),
                        );
                        const hutNamesLabel =
                            session.hutLinks.map((hl) => hl.hut.name).join(", ") || "Tự do";

                        if (action === "CANCEL") {
                            await recordFraudAlert(
                                tx,
                                {
                                    lakeId: tenantContext.lakeId,
                                    ticketId: session.id,
                                    actorId: tenantContext.userId,
                                    actorName: tenantContext.userName,
                                    type: "TICKET_CANCELLED",
                                    severity: "RED",
                                    message: `${tenantContext.userName} đã hủy vé tại ${hutNamesLabel} sau khi mở ${openedMinutes} phút. Lý do: "${cancelReason ?? ""}".`,
                                    metadata: {
                                        sessionId: session.id,
                                        hutNames: hutNamesLabel,
                                        openedMinutes,
                                        reason: cancelReason,
                                        refundedVnd: cancelRefundVnd,
                                    },
                                },
                                { bestEffort: true },
                            );
                        } else if (action === "COMPLETE") {
                            const totalPaidIn = invPayments.reduce(
                                (sum, p) => (p.direction === "IN" ? sum + p.amountVnd : sum - p.amountVnd),
                                0,
                            );
                            if (
                                shouldTriggerZeroQuickClose(
                                    { durationMinutes: openedMinutes, totalPaidVnd: totalPaidIn },
                                    alertSettings,
                                )
                            ) {
                                await recordFraudAlert(
                                    tx,
                                    {
                                        lakeId: tenantContext.lakeId,
                                        ticketId: session.id,
                                        actorId: tenantContext.userId,
                                        actorName: tenantContext.userName,
                                        type: "ZERO_VND_QUICK_CLOSE",
                                        severity: "YELLOW",
                                        message: `${tenantContext.userName} đóng vé tại ${hutNamesLabel} sau ${openedMinutes} phút với số tiền thu 0đ.`,
                                        metadata: {
                                            sessionId: session.id,
                                            hutNames: hutNamesLabel,
                                            openedMinutes,
                                            totalPaidVnd: totalPaidIn,
                                        },
                                    },
                                    { bestEffort: true },
                                );
                            }
                        }

                        // 5. Construct updated session with known relations (0 redundant round-trips)
                        const updatedSession = {
                            ...updatedFishingSession,
                            customer: session.customer,
                            package: session.package
                                ? {
                                      id: session.package.id,
                                      name: session.package.name,
                                      durationMinutes: session.package.durationMinutes,
                                      priceVnd: session.package.priceVnd,
                                  }
                                : null,
                            hutLinks: session.hutLinks,
                        };

                        let receiptData = null;
                        if (action === "COMPLETE" && finalInvoice) {
                            const gTotal = invLines.reduce((s, l) => s + l.totalVnd, 0);
                            const pTotal = invPayments.reduce(
                                (s, p) => (p.direction === "IN" ? s + p.amountVnd : s - p.amountVnd),
                                0,
                            );
                            const hutCount = Math.max(updatedSession.hutLinks.length, 1);
                            const packagePrice = session.packagePriceVndSnapshot || updatedSession.package?.priceVnd || 0;
                            const pkgTotal = packagePrice * hutCount;
                            const itemsTotal = invLines
                                .filter((l) => l.productId)
                                .reduce((s, l) => s + l.totalVnd, 0);
                            const extTotal = invLines
                                .filter((l) => !l.productId && !l.fishBuybackId && l.name.toLowerCase().includes("gia hạn"))
                                .reduce((s, l) => s + l.totalVnd, 0);
                            const otTotal = invLines
                                .filter(
                                    (l) =>
                                        !l.productId &&
                                        !l.fishBuybackId &&
                                        !l.name.toLowerCase().includes("gia hạn") &&
                                        (l.name.toLowerCase().includes("thêm giờ") ||
                                            l.name.toLowerCase().includes("phụ trội") ||
                                            l.name.toLowerCase().includes("quá giờ")),
                                )
                                .reduce((s, l) => s + l.totalVnd, 0);
                            const fishTotal = Math.abs(
                                invLines
                                    .filter((l) => l.fishBuybackId !== null || l.totalVnd < 0)
                                    .reduce((s, l) => s + l.totalVnd, 0),
                            );
                            const settleAmount = parsed.data.settlement?.amountVnd ?? 0;
                            const priorPaidAmount = Math.max(0, pTotal - settleAmount);
                            const packagePrepaidAmount = Math.min(pkgTotal, priorPaidAmount);

                            receiptData = {
                                invoiceId: finalInvoice.id,
                                sessionId: session.id,
                                lakeName: tenantContext.lakeName,
                                customerName: session.customer?.name || "Khách lẻ",
                                customerPhone: session.customer?.phoneNormalized || null,
                                hutNames:
                                    updatedSession.hutLinks.map((hl) => hl.hut.name).join(", ") || "Tự do",
                                packageName: session.packageNameSnapshot || "Gói câu",
                                lines: invLines.map((l) => ({
                                    name: l.name,
                                    quantity: Number(l.quantity),
                                    unitPrice: l.unitPrice,
                                    totalVnd: l.totalVnd,
                                })),
                                packageTotalVnd: pkgTotal,
                                itemsTotalVnd: itemsTotal,
                                extensionsTotalVnd: extTotal,
                                overtimeTotalVnd: otTotal,
                                fishBuybackTotalVnd: fishTotal,
                                prepaidAmountVnd: packagePrepaidAmount,
                                supplementaryAmountVnd: settleAmount,
                                // gTotal already nets negative fish-buyback lines. Subtracting
                                // fishTotal again made the close screen show half the real bill.
                                totalAmountVnd: Math.max(0, gTotal),
                                invoiceTotalVnd: gTotal,
                                paidAmountVnd: pTotal,
                                paymentAmountVnd: settleAmount,
                                remainingVnd: Math.max(0, gTotal - pTotal),
                                refundAmountVnd:
                                    parsed.data.settlement?.refundVnd ??
                                    (pTotal > gTotal ? pTotal - gTotal : 0),
                                paymentMethod: parsed.data.settlement?.paymentMethod || "CASH",
                                paymentTime: endedAt.toISOString(),
                                cashierName: tenantContext.userId || null,
                            };
                        }

                        return {
                            ...updatedSession,
                            receiptData,
                        };
                    },
                    {
                        isolationLevel: "Serializable",
                    },
                );

                return NextResponse.json(result, { status: 200 });
            } catch (txError) {
                // Business errors — never retry
                if (
                    txError instanceof Error &&
                    txError.message === "OWNER_PASSWORD_REQUIRED"
                ) {
                    return NextResponse.json(
                        {
                            error: "Vé đã mở quá 30 phút. Nhân viên cần nhập mật khẩu Chủ hồ để hủy vé.",
                            code: "OWNER_PASSWORD_REQUIRED",
                        },
                        { status: 403 },
                    );
                }

                if (
                    txError instanceof Error &&
                    txError.message === "OWNER_PASSWORD_INVALID"
                ) {
                    return NextResponse.json(
                        { error: "Mật khẩu Chủ hồ không chính xác." },
                        { status: 403 },
                    );
                }

                if (
                    txError instanceof Error &&
                    txError.message === "SESSION_NOT_ACTIVE"
                ) {
                    return NextResponse.json(
                        {
                            error: "Phiên câu không còn hoạt động hoặc không tồn tại.",
                        },
                        { status: 409 },
                    );
                }

                if (
                    txError instanceof Error &&
                    txError.message.startsWith("INVOICE_INVARIANT_BROKEN")
                ) {
                    const requestId = crypto.randomUUID();
                    console.error("[INVOICE_INVARIANT_BROKEN]:", {
                        requestId,
                        error: txError,
                    });
                    return NextResponse.json(
                        {
                            ok: false,
                            code: "INVOICE_INVARIANT_BROKEN",
                            error: "Không thể hoàn tất phiên câu: Phiên chưa có hóa đơn và không thể đối chiếu dữ liệu gốc an toàn. Vui lòng liên hệ Chủ hồ (OWNER) hoặc Thu ngân (CASHIER) để xử lý.",
                            requestId,
                        },
                        { status: 422 },
                    );
                }

                if (
                    txError instanceof Error &&
                    txError.message === "HUT_RELEASE_MISMATCH"
                ) {
                    return NextResponse.json(
                        {
                            error: "Dữ liệu ô số không nhất quán. Không thể đóng phiên an toàn. Vui lòng liên hệ quản trị viên.",
                        },
                        { status: 409 },
                    );
                }

                // P2034: serialization conflict — retry if attempts remain
                const isSerializationConflict =
                    typeof txError === "object" &&
                    txError !== null &&
                    "code" in txError &&
                    (txError as { code: string }).code === "P2034";

                if (isSerializationConflict && attempt < MAX_RETRIES) {
                    continue;
                }

                if (isSerializationConflict) {
                    return NextResponse.json(
                        {
                            error: "Dữ liệu ô số vừa thay đổi bởi người khác. Vui lòng tải lại trang và thử lại.",
                        },
                        { status: 409 },
                    );
                }

                throw txError;
            }
        }

        // Unreachable — loop always returns or throws — but satisfies TypeScript
        return createInternalErrorResponse(
            "PATCH /api/fishing-sessions/[sessionId] unreachable",
            new Error("Lỗi hệ thống."),
            "Có lỗi hệ thống xảy ra. Vui lòng thử lại.",
        );
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return createInternalErrorResponse(
            "PATCH /api/fishing-sessions/[sessionId] error",
            error,
            "Có lỗi hệ thống xảy ra. Vui lòng thử lại.",
        );
    }
}

export async function GET(_request: Request, { params }: RouteParams) {
    try {
        const { sessionId } = await params;
        const tenantContext = await requireTenantContext();

        const session = await prisma.fishingSession.findFirst({
            where: {
                id: sessionId,
                lakeId: tenantContext.lakeId,
            },
            include: {
                customer: {
                    select: {
                        id: true,
                        name: true,
                        phoneNormalized: true,
                    },
                },
                package: {
                    select: {
                        id: true,
                        name: true,
                        durationMinutes: true,
                        priceVnd: true,
                        overtimeHourlyVnd: true,
                    },
                },
                hutLinks: {
                    include: {
                        hut: {
                            select: {
                                id: true,
                                name: true,
                                area: { select: { name: true } },
                            },
                        },
                    },
                },
                invoices: {
                    include: {
                        lines: true,
                        payments: true,
                    },
                },
            },
        });

        if (!session) {
            return NextResponse.json(
                { error: "Không tìm thấy phiên câu trong hồ này." },
                { status: 404 },
            );
        }

        // Kiểm tra quyền truy cập: OWNER/MANAGER/STAFF hoặc khách hàng của phiên
        const isAllowedRole = [Role.OWNER, Role.MANAGER, Role.STAFF].includes(tenantContext.role);
        const isCustomer = session.customerId === tenantContext.userId;
        if (!isAllowedRole && !isCustomer) {
            return NextResponse.json(
                { error: "Bạn không có quyền xem phiên câu này." },
                { status: 403 },
            );
        }

        const invoice = session.invoices[0] || null;
        const hutCount = Math.max(session.hutLinks.length, 1);
        const packagePrice =
            session.packagePriceVndSnapshot || session.package?.priceVnd || 0;
        const packageTotal = packagePrice * hutCount;

        const lines = invoice?.lines || [];
        const payments = invoice?.payments || [];

        const itemsLines = lines.filter((l) => l.productId);
        const itemsTotal = itemsLines.reduce((s, l) => s + l.totalVnd, 0);

        const extensionLines = lines.filter(
            (l) => !l.productId && !l.fishBuybackId && l.name.toLowerCase().includes("gia hạn"),
        );
        const extensionsTotal = extensionLines.reduce((s, l) => s + l.totalVnd, 0);

        const fishBuybackLines = lines.filter(
            (l) => l.fishBuybackId !== null || l.totalVnd < 0,
        );
        const fishBuybackTotal = Math.abs(
            fishBuybackLines.reduce((s, l) => s + l.totalVnd, 0),
        );

        // Kiểm tra dòng phụ thu quá giờ đã ghi nhận hoặc tính tự động theo thời gian thực
        const existingOvertimeLines = lines.filter(
            (l) =>
                !l.productId &&
                !l.fishBuybackId &&
                (l.name.toLowerCase().includes("thêm giờ") ||
                    l.name.toLowerCase().includes("phụ trội") ||
                    l.name.toLowerCase().includes("quá giờ")),
        );
        let overtimeTotal = existingOvertimeLines.reduce((s, l) => s + l.totalVnd, 0);
        let overtimeMinutes = 0;

        if (existingOvertimeLines.length === 0 && session.status === SessionStatus.ACTIVE) {
            // Phiên đang ACTIVE và hết giờ nhưng CHƯA có dòng quá giờ ghi nhận.
            // → GIỮ NGUYÊN tiền (0 phụ thu quá giờ tự động).
            // Kết thúc không tự tính phụ thu. Gia hạn chỉ cộng tiền gói đã xác nhận.
            overtimeTotal = 0;
            overtimeMinutes = 0;
        }

        const otherLines = lines.filter(
            (l) =>
                !l.productId &&
                !l.fishBuybackId &&
                l.totalVnd >= 0 &&
                !l.name.toLowerCase().includes("gia hạn") &&
                !l.name.toLowerCase().includes("tiền ca") &&
                !l.name.toLowerCase().includes("thêm giờ") &&
                !l.name.toLowerCase().includes("phụ trội") &&
                !l.name.toLowerCase().includes("quá giờ"),
        );
        const otherTotal = otherLines.reduce((s, l) => s + l.totalVnd, 0);

        // Tổng chi phí dịch vụ: Gói câu + Sản phẩm + Gia hạn + Quá giờ + Khác
        const grossCharge =
            packageTotal + itemsTotal + extensionsTotal + overtimeTotal + otherTotal;

        // Tiền tạm tính / đã thu trước từ khách
        const paidIn = payments
            .filter((p) => p.direction === "IN")
            .reduce((s, p) => s + p.amountVnd, 0);
        const paidOut = payments
            .filter((p) => p.direction === "OUT")
            .reduce((s, p) => s + p.amountVnd, 0);
        const totalPaid = Math.max(0, paidIn - paidOut);

        // Tổng giảm trừ = Tiền đã thanh toán trước (tạm tính) + Tiền thu mua cá
        const totalDeductions = totalPaid + fishBuybackTotal;

        // Kết quả = Tổng chi phí - (Tiền tạm tính + Tiền thu cá)
        const netBalance = grossCharge - totalDeductions;
        const netDue = netBalance > 0 ? netBalance : 0;
        const refund = netBalance < 0 ? Math.abs(netBalance) : 0;

        return NextResponse.json({
            session: {
                id: session.id,
                status: session.status,
                startTime: session.startAt.toISOString(),
                endTime: (session.endedAt || session.plannedEndAt).toISOString(),
                customerName: session.customer?.name || "Khách lẻ",
                customerPhone: session.customer?.phoneNormalized || null,
                packageName:
                    session.packageNameSnapshot ||
                    session.package?.name ||
                    "Gói câu",
                packageDurationMinutes:
                    session.packageDurationMinutesSnapshot ||
                    session.package?.durationMinutes ||
                    0,
                huts: session.hutLinks.map((hl) => ({
                    id: hl.hut.id,
                    name: hl.hut.name,
                    areaName: hl.hut.area?.name || null,
                })),
            },
            invoice: invoice
                ? {
                      id: invoice.id,
                      status: invoice.status,
                      lines: lines.map((l) => ({
                          id: l.id,
                          name: l.name,
                          quantity: Number(l.quantity),
                          unitPrice: l.unitPrice,
                          totalVnd: l.totalVnd,
                          productId: l.productId,
                          fishBuybackId: l.fishBuybackId,
                      })),
                      payments: payments.map((p) => ({
                          id: p.id,
                          amountVnd: p.amountVnd,
                          direction: p.direction,
                          method: p.method,
                          createdAt: p.createdAt,
                      })),
                  }
                : null,
            financials: {
                packageTotalVnd: packageTotal,
                itemsTotalVnd: itemsTotal,
                extensionsTotalVnd: extensionsTotal,
                overtimeTotalVnd: overtimeTotal,
                overtimeMinutes,
                fishBuybackTotalVnd: fishBuybackTotal,
                otherTotalVnd: otherTotal,
                grossChargeVnd: grossCharge,
                invoiceTotalVnd: lines.reduce((sum, line) => sum + line.totalVnd, 0),
                totalPaidVnd: totalPaid,
                totalDeductionsVnd: totalDeductions,
                netBalanceVnd: netBalance,
                netDueVnd: netDue,
                refundVnd: refund,
            },
            lakeName: tenantContext.lakeName,
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Đã xảy ra lỗi khi tải dữ liệu quyết toán phiên câu." },
            { status: 500 },
        );
    }
}
