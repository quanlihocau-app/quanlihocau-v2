import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import {
    flushYellowAlertDigest,
    getPondAlertSettings,
    recordFraudAlert,
    shouldTriggerCashDiscrepancy,
} from "@/lib/fraud-alerts";
import { shiftStartInstant } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { safeImageUrlSchema } from "@/lib/security/safe-media";
import { startOfVnDay } from "@/lib/reports/date-utils";
import { handoverCash, listOpenSessions, measureShiftWindow } from "@/lib/reports/shift-report";
import {
    calculateBlindExpectedCash,
    calculateCashDifference,
    calculateDenominationsTotal,
    canRoleViewExpectedCash,
    classifyCashDifference,
    type HandedOverSessionItem,
} from "@/lib/shift-blind-close";
import {
    recordShiftTransaction,
    summarizeShiftTransactions,
    type PettyCashCategory,
} from "@/lib/pos/shift-ledger";
import { formatShiftCloseNote } from "@/lib/shift-helper";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const ALLOWED_ROLES = [Role.OWNER, Role.MANAGER, Role.STAFF];

const pettyCashItemSchema = z.object({
    amountVnd: z.number().int().positive("Số tiền chi vặt phải lớn hơn 0."),
    paymentMethod: z.enum(["CASH", "BANK_TRANSFER"]).default("CASH"),
    category: z
        .enum(["ICE_SUPPLIES", "RESTOCK_DRINKS_BAIT", "STAFF_ADVANCE", "OTHER"])
        .default("OTHER"),
    staffUserId: z.string().uuid().nullable().optional(),
    reason: z.string().trim().min(2, "Vui lòng nhập lý do chi vặt.").max(300),
    receiptImageUrl: safeImageUrlSchema,
});

const submitBlindCloseSchema = z.object({
    openingFloatVnd: z.number().int().min(0, "Tiền lẻ đầu ca không được âm.").default(0),
    ownerRemittanceVnd: z.number().int().min(0, "Tiền nộp chủ hồ không được âm.").default(0),
    differenceReason: z.string().trim().max(500).optional(),
    countMode: z.enum(["DENOMINATION", "TOTAL"]).default("DENOMINATION"),
    denominations: z.record(z.string(), z.number().int().min(0)).optional(),
    actualCashVnd: z.number().int().min(0, "Tiền mặt thực đếm không được âm.").optional(),
    handoverOpenSessions: z.boolean().default(false),
    pettyCashItems: z.array(pettyCashItemSchema).max(50).default([]),
    note: z.string().trim().max(500).optional(),
});

function formatVnd(n: number): string {
    return new Intl.NumberFormat("vi-VN").format(Math.abs(n)) + "đ";
}

export async function GET() {
    try {
        const tenant = await requireTenantContext(ALLOWED_ROLES);
        const lakeId = tenant.lakeId;
        const settings = await getPondAlertSettings(lakeId);
        const canSeeSystemNumbers = canRoleViewExpectedCash(
            tenant.role,
            settings.allowStaffViewExpectedCash,
        );

        const now = new Date();
        const [openSessions, activeShift, lastClosedShift, recentCloses] = await Promise.all([
            listOpenSessions(prisma, lakeId, now),
            prisma.shift.findFirst({
                where: { lakeId, endTime: null },
                orderBy: { startTime: "desc" },
            }),
            prisma.shift.findFirst({
                where: { lakeId, endTime: { not: null } },
                include: { closes: { orderBy: { createdAt: "desc" }, take: 1 } },
                orderBy: { endTime: "desc" },
            }),
            prisma.shiftClose.findMany({
                where: {
                    shift: { lakeId },
                },
                include: {
                    shift: { select: { id: true, startTime: true, endTime: true } },
                    pettyCashItems: {
                        orderBy: { createdAt: "asc" },
                        select: {
                            id: true,
                            amountVnd: true,
                            reason: true,
                            receiptImageUrl: true,
                            hasReceiptImage: true,
                            createdAt: true,
                        },
                    },
                },
                orderBy: { createdAt: "desc" },
                take: 15,
            }),
        ]);

        // Items total per open session (safe for handover list, does NOT expose shift revenue)
        const openSessionIds = openSessions.map((s) => s.id);
        const openSessionItemsMap = new Map<string, number>();
        if (openSessionIds.length > 0) {
            const productLines = await prisma.invoiceLine.findMany({
                where: {
                    productId: { not: null },
                    invoice: {
                        lakeId,
                        fishingSessionId: { in: openSessionIds },
                        status: { not: "VOIDED" },
                    },
                },
                select: {
                    totalVnd: true,
                    invoice: { select: { fishingSessionId: true } },
                },
            });
            for (const line of productLines) {
                const sid = line.invoice.fishingSessionId;
                if (sid) {
                    openSessionItemsMap.set(sid, (openSessionItemsMap.get(sid) ?? 0) + line.totalVnd);
                }
            }
        }

        const safeOpenSessions = openSessions.map((s) => ({
            id: s.id,
            hutName: s.hutName,
            customerName: s.customerName,
            packageName: s.packageName,
            startTime: s.startTime,
            plannedEndAt: s.plannedEndAt,
            overtimeLabel: s.overtimeLabel,
            itemsTotalVnd: openSessionItemsMap.get(s.id) ?? 0,
        }));

        const suggestedOpeningFloatVnd = lastClosedShift?.closes[0]?.openingFloatVnd ?? 0;

        // Serialize recent shift closes STRICTLY according to role (never leak expectedCash/diff to STAFF!)
        const serializedCloses = recentCloses.map((c) => {
            let denominations: Record<string, number> | null = null;
            let handedOverSessions: HandedOverSessionItem[] = [];
            try {
                if (c.denominationsJson) denominations = JSON.parse(c.denominationsJson);
            } catch {}
            try {
                if (c.handedOverSessionsJson) handedOverSessions = JSON.parse(c.handedOverSessionsJson);
            } catch {}

            const base = {
                id: c.id,
                shiftId: c.shiftId,
                startTime: c.shift.startTime.toISOString(),
                endTime: c.shift.endTime?.toISOString() ?? null,
                status: c.status,
                closedBy: c.closedBy,
                submittedAt: (c.submittedAt ?? c.createdAt).toISOString(),
                reviewedByName: c.reviewedByName,
                reviewedAt: c.reviewedAt?.toISOString() ?? null,
                reviewNote: c.reviewNote,
                openingFloatVnd: c.openingFloatVnd,
                actualCashVnd: c.actualCashVnd ?? 0,
                pettyCashTotalVnd: c.pettyCashTotalVnd,
                pettyCashItems: c.pettyCashItems,
                denominations,
                handedOverSessions,
                note: c.note,
            };

            if (!canSeeSystemNumbers) {
                return base;
            }

            const expectedCashVnd = c.expectedCashVnd ?? c.totalCashVnd;
            const actualCashVnd = c.actualCashVnd ?? c.totalCashVnd;
            const cashDifferenceVnd =
                c.cashDifferenceVnd ?? calculateCashDifference(actualCashVnd, expectedCashVnd);

            return {
                ...base,
                expectedCashVnd,
                cashDifferenceVnd,
                differenceSeverity: classifyCashDifference(
                    cashDifferenceVnd,
                    settings.cashDiffThresholdVnd,
                ),
                totalTransferVnd: c.totalTransferVnd,
                totalRevenueVnd: c.totalRevenueVnd,
                fishBuybackVnd: c.fishBuybackVnd,
                otherExpenseVnd: c.otherExpenseVnd,
            };
        });

        return NextResponse.json({
            lakeName: tenant.lakeName,
            role: tenant.role,
            userName: tenant.userName,
            blindMode: !canSeeSystemNumbers,
            cashDiffThresholdVnd: settings.cashDiffThresholdVnd,
            currentShift: {
                id: activeShift?.id ?? "",
                startTime: (
                    activeShift?.startTime ??
                    shiftStartInstant(now, lastClosedShift?.endTime ?? null, startOfVnDay(now))
                ).toISOString(),
            },
            suggestedOpeningFloatVnd,
            openSessions: safeOpenSessions,
            recentCloses: serializedCloses,
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Không thể tải dữ liệu chốt ca." },
            { status: 500 },
        );
    }
}

export async function POST(request: Request) {
    try {
        const tenant = await requireTenantContext(ALLOWED_ROLES);
        const lakeId = tenant.lakeId;

        // Optional Idempotency-Key to prevent duplicate shift closes on flaky 4G
        const rawKey =
            request.headers.get("idempotency-key") ||
            request.headers.get("Idempotency-Key");
        const idempotencyKey =
            rawKey && z.string().uuid().safeParse(rawKey.trim()).success
                ? rawKey.trim()
                : null;

        if (idempotencyKey) {
            const existingKey = await prisma.idempotencyKey.findUnique({
                where: { lakeId_key: { lakeId, key: idempotencyKey } },
            });
            if (existingKey) {
                try {
                    return NextResponse.json(JSON.parse(existingKey.responseBody), {
                        status: existingKey.responseStatus,
                    });
                } catch {
                    return new NextResponse(existingKey.responseBody, {
                        status: existingKey.responseStatus,
                        headers: { "Content-Type": "application/json" },
                    });
                }
            }
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json({ error: "Dữ liệu JSON không hợp lệ." }, { status: 400 });
        }

        const parsed = submitBlindCloseSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu chốt ca không hợp lệ." },
                { status: 400 },
            );
        }

        const data = parsed.data;
        const actualCashVnd =
            data.countMode === "DENOMINATION" && data.denominations
                ? calculateDenominationsTotal(data.denominations)
                : data.actualCashVnd;

        if (actualCashVnd === undefined || actualCashVnd < 0) {
            return NextResponse.json(
                { error: "Vui lòng nhập số tiền mặt thực đếm trong két." },
                { status: 400 },
            );
        }

        const settings = await getPondAlertSettings(lakeId);
        const canSeeSystemNumbers = canRoleViewExpectedCash(
            tenant.role,
            settings.allowStaffViewExpectedCash,
        );
        const meta = await readRequestMeta();

        const result = await prisma.$transaction(
            async (tx) => {
                let currentShift = await tx.shift.findFirst({
                    where: { lakeId, endTime: null },
                    include: { closes: true },
                    orderBy: { startTime: "desc" },
                });

                const lastClosed = await tx.shift.findFirst({
                    where: { lakeId, endTime: { not: null } },
                    include: { closes: { orderBy: { createdAt: "desc" }, take: 1 } },
                    orderBy: { endTime: "desc" },
                });

                const now = new Date();
                if (!currentShift) {
                    currentShift = await tx.shift.create({
                        data: {
                            lakeId,
                            startTime: shiftStartInstant(now, lastClosed?.endTime ?? null, startOfVnDay(now)),
                        },
                        include: { closes: true },
                    });
                }

                if (currentShift.endTime !== null || currentShift.closes.length > 0) {
                    throw new Error("SHIFT_ALREADY_CLOSED");
                }

                const startTime = currentShift.startTime;
                const endTime = now;
                const measured = await measureShiftWindow(tx, lakeId, startTime, endTime, endTime);

                if (measured.openSessions.length > 0 && !data.handoverOpenSessions) {
                    throw new Error("OPEN_SESSIONS_NOT_HANDED_OVER");
                }

                // Collect handed-over session snapshots (with items total)
                const handedOverSessions: HandedOverSessionItem[] = [];
                if (measured.openSessions.length > 0) {
                    const sessionIds = measured.openSessions.map((s) => s.id);
                    const prodLines = await tx.invoiceLine.findMany({
                        where: {
                            productId: { not: null },
                            invoice: {
                                lakeId,
                                fishingSessionId: { in: sessionIds },
                                status: { not: "VOIDED" },
                            },
                        },
                        select: {
                            totalVnd: true,
                            invoice: { select: { fishingSessionId: true } },
                        },
                    });
                    const itemsMap = new Map<string, number>();
                    for (const l of prodLines) {
                        const sid = l.invoice.fishingSessionId;
                        if (sid) itemsMap.set(sid, (itemsMap.get(sid) ?? 0) + l.totalVnd);
                    }
                    for (const s of measured.openSessions) {
                        handedOverSessions.push({
                            sessionId: s.id,
                            hutName: s.hutName,
                            customerName: s.customerName,
                            packageName: s.packageName,
                            handedOverAt: endTime.toISOString(),
                            itemsTotalVnd: itemsMap.get(s.id) ?? 0,
                        });
                    }
                }

                // Petty cash total (chỉ trừ tiền mặt vào két tiền mặt)
                const pettyCashTotalVnd = data.pettyCashItems.reduce(
                    (sum, item) => sum + item.amountVnd,
                    0,
                );
                const pettyCashCashVnd = data.pettyCashItems
                    .filter((item) => item.paymentMethod === "CASH")
                    .reduce((sum, item) => sum + item.amountVnd, 0);

                // Phần 1 & 5: Ưu tiên đọc từ bảng ShiftTransaction theo đúng shiftId; fallback measureShiftWindow cho ca cũ chưa có ledger
                const existingShiftTxs = await tx.shiftTransaction.findMany({
                    where: { lakeId, shiftId: currentShift.id },
                    select: {
                        shiftId: true,
                        type: true,
                        paymentMethod: true,
                        amountVnd: true,
                        category: true,
                        staffUserId: true,
                    },
                });

                const openingFloatUsed =
                    data.openingFloatVnd > 0
                        ? data.openingFloatVnd
                        : lastClosed?.closes[0]?.openingFloatVnd ??
                          (lastClosed?.closes[0] ? handoverCash(lastClosed.closes[0]) : 0);

                let expectedCashVnd: number;
                let shiftTransferNetVnd: number;
                if (existingShiftTxs.length > 0) {
                    const ledgerSummary = summarizeShiftTransactions(
                        currentShift.id,
                        existingShiftTxs,
                        openingFloatUsed,
                    );
                    expectedCashVnd = ledgerSummary.expectedCashBalanceVnd - pettyCashCashVnd;
                    shiftTransferNetVnd = ledgerSummary.transferNetVnd;
                } else {
                    const ownerHandoverAgg = await tx.fundTransfer.aggregate({
                        where: {
                            lakeId,
                            transferredAt: { gte: startTime, lte: endTime },
                            toAccount: { name: "Quỹ chủ hồ" },
                        },
                        _sum: { amountVnd: true },
                    });
                    const ownerHandoverVnd = ownerHandoverAgg._sum.amountVnd ?? 0;

                    expectedCashVnd = calculateBlindExpectedCash({
                        openingFloatVnd: openingFloatUsed,
                        cashCollectedVnd: measured.drawer.cashIn,
                        fishCashOutVnd: measured.drawer.cashOut,
                        pettyCashVnd: pettyCashCashVnd,
                        ownerHandoverVnd,
                    });
                    shiftTransferNetVnd = measured.drawer.netTransfer;
                }

                const cashDifferenceVnd = calculateCashDifference(actualCashVnd, expectedCashVnd);

                // Lock current shift
                await tx.shift.update({
                    where: { id: currentShift.id },
                    data: { endTime },
                });

                const compositeNote = formatShiftCloseNote({
                    note: data.note,
                    actualCashVnd,
                    cashDifferenceVnd,
                });

                const shiftClose = await tx.shiftClose.create({
                    data: {
                        shiftId: currentShift.id,
                        totalCashVnd: measured.drawer.netCash,
                        totalTransferVnd: measured.drawer.netTransfer,
                        totalRevenueVnd: measured.revenue.totalRevenue,
                        totalExpenseVnd: measured.totalExpenseVnd + pettyCashTotalVnd,
                        fishBuybackVnd: measured.fishBuybackVnd,
                        otherExpenseVnd: measured.approvedExpenseVnd + pettyCashTotalVnd,
                        closedBy: tenant.userName,
                        note: compositeNote,
                        status: "SUBMITTED",
                        submittedByUserId: tenant.userId,
                        submittedAt: endTime,
                        openingFloatVnd: data.openingFloatVnd,
                        actualCashVnd,
                        expectedCashVnd,
                        cashDifferenceVnd,
                        denominationsJson:
                            data.countMode === "DENOMINATION" && data.denominations
                                ? JSON.stringify(data.denominations)
                                : null,
                        handedOverSessionsJson:
                            handedOverSessions.length > 0
                                ? JSON.stringify(handedOverSessions)
                                : null,
                        pettyCashTotalVnd,
                        ownerRemittanceVnd: data.ownerRemittanceVnd,
                        differenceReason: data.differenceReason?.trim() || null,
                    },
                });

                // Save append-only petty cash items + ShiftTransaction(CHI_VAT) & trigger Alert #7 if missing receipt image
                const savedPettyItems = [];
                for (const item of data.pettyCashItems) {
                    const hasReceipt = Boolean(item.receiptImageUrl && item.receiptImageUrl.trim().length > 0);
                    const created = await tx.shiftPettyCash.create({
                        data: {
                            lakeId,
                            shiftId: currentShift.id,
                            shiftCloseId: shiftClose.id,
                            amountVnd: item.amountVnd,
                            paymentMethod: item.paymentMethod,
                            category: item.category,
                            staffUserId: item.staffUserId ?? null,
                            reason: item.reason,
                            receiptImageUrl: hasReceipt ? item.receiptImageUrl : null,
                            hasReceiptImage: hasReceipt,
                            createdByUserId: tenant.userId,
                            createdByName: tenant.userName,
                        },
                    });
                    savedPettyItems.push(created);

                    await recordShiftTransaction(tx, {
                        lakeId,
                        shiftId: currentShift.id,
                        type: "CHI_VAT",
                        paymentMethod: item.paymentMethod,
                        amountVnd: item.amountVnd,
                        pettyCashId: created.id,
                        category: item.category as PettyCashCategory,
                        staffUserId: item.staffUserId ?? null,
                        note: item.reason,
                        receiptImageUrl: hasReceipt ? item.receiptImageUrl : null,
                        createdByUserId: tenant.userId,
                        createdByName: tenant.userName,
                    });

                    if (!hasReceipt) {
                        await recordFraudAlert(
                            tx,
                            {
                                lakeId,
                                shiftId: currentShift.id,
                                actorId: tenant.userId,
                                actorName: tenant.userName,
                                type: "PETTY_CASH_NO_RECEIPT",
                                severity: "YELLOW",
                                message: `${tenant.userName} ghi chi vặt ${formatVnd(item.amountVnd)} ("${item.reason}") nhưng không đính kèm ảnh hóa đơn.`,
                                metadata: {
                                    pettyCashId: created.id,
                                    amountVnd: item.amountVnd,
                                    reason: item.reason,
                                },
                            },
                            { bestEffort: true },
                        );
                    }
                }

                // Trigger Alert #6 (RED) if cash discrepancy exceeds threshold
                if (shouldTriggerCashDiscrepancy(cashDifferenceVnd, settings)) {
                    const directionText = cashDifferenceVnd < 0 ? "Thiếu" : "Thừa";
                    await recordFraudAlert(
                        tx,
                        {
                            lakeId,
                            shiftId: currentShift.id,
                            actorId: tenant.userId,
                            actorName: tenant.userName,
                            type: "SHIFT_CASH_DISCREPANCY",
                            severity: "RED",
                            message: `Ca do ${tenant.userName} chốt bị ${directionText} ${formatVnd(cashDifferenceVnd)} (Thực đếm: ${formatVnd(actualCashVnd)}, Hệ thống: ${formatVnd(expectedCashVnd)}).`,
                            metadata: {
                                shiftCloseId: shiftClose.id,
                                actualCashVnd,
                                expectedCashVnd,
                                cashDifferenceVnd,
                                thresholdVnd: settings.cashDiffThresholdVnd,
                            },
                        },
                        { bestEffort: true },
                    );
                }

                // Flush all pending YELLOW alerts into 1 summary notification for the Owner
                await flushYellowAlertDigest(tx, lakeId, currentShift.id, tenant.userName);

                // Auto-open next shift
                await tx.shift.create({
                    data: {
                        lakeId,
                        startTime: endTime,
                    },
                });

                await writeStaffAudit(tx, {
                    lakeId,
                    entityType: "ShiftClose",
                    entityId: shiftClose.id,
                    action: "SHIFT_CLOSED",
                    createdBy: tenant.userId,
                    actorName: tenant.userName,
                    actorRole: tenant.role,
                    before: null,
                    after: {
                        status: "SUBMITTED",
                        actualCashVnd,
                        openingFloatVnd: data.openingFloatVnd,
                        pettyCashTotalVnd,
                        handedOverCount: handedOverSessions.length,
                    },
                    extra: {
                        shiftId: currentShift.id,
                        expectedCashVnd,
                        cashDifferenceVnd,
                        note: data.note ?? null,
                    },
                    ip: meta.ip,
                    userAgent: meta.userAgent,
                });

                return {
                    shiftClose,
                    handedOverSessions,
                    savedPettyItems,
                    expectedCashVnd,
                    cashDifferenceVnd,
                    totalTransferVnd: shiftTransferNetVnd,
                };
            },
            { isolationLevel: "Serializable" },
        );

        const safePayload = {
            ok: true,
            message: "Đã gửi bàn giao ca thành công.",
            shiftClose: {
                id: result.shiftClose.id,
                shiftId: result.shiftClose.shiftId,
                status: result.shiftClose.status,
                closedBy: tenant.userName,
                submittedAt: (result.shiftClose.submittedAt ?? result.shiftClose.createdAt).toISOString(),
                openingFloatVnd: result.shiftClose.openingFloatVnd,
                actualCashVnd: result.shiftClose.actualCashVnd,
                pettyCashTotalVnd: result.shiftClose.pettyCashTotalVnd,
                pettyCashItems: result.savedPettyItems.map((p) => ({
                    id: p.id,
                    amountVnd: p.amountVnd,
                    reason: p.reason,
                    hasReceiptImage: p.hasReceiptImage,
                })),
                denominations:
                    data.countMode === "DENOMINATION" ? data.denominations ?? null : null,
                handedOverSessions: result.handedOverSessions,
                note: data.note ?? null,
                ...(canSeeSystemNumbers
                    ? {
                          expectedCashVnd: result.expectedCashVnd,
                          cashDifferenceVnd: result.cashDifferenceVnd,
                          differenceSeverity: classifyCashDifference(
                              result.cashDifferenceVnd,
                              settings.cashDiffThresholdVnd,
                          ),
                          totalTransferVnd: result.totalTransferVnd,
                      }
                    : {}),
            },
        };

        if (idempotencyKey) {
            await prisma.idempotencyKey
                .create({
                    data: {
                        lakeId,
                        key: idempotencyKey,
                        responseStatus: 201,
                        responseBody: JSON.stringify(safePayload),
                    },
                })
                .catch(() => {
                    // Ignore duplicate key race after commit
                });
        }

        return NextResponse.json(safePayload, { status: 201 });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        if (error instanceof Error && error.message === "SHIFT_ALREADY_CLOSED") {
            return NextResponse.json(
                { error: "Ca hiện tại đã được chốt trước đó." },
                { status: 409 },
            );
        }
        if (error instanceof Error && error.message === "OPEN_SESSIONS_NOT_HANDED_OVER") {
            return NextResponse.json(
                {
                    error: "Còn ô đang câu chưa thu tiền. Vui lòng chọn bàn giao sang ca sau hoặc thu tiền xong trước khi chốt.",
                },
                { status: 422 },
            );
        }
        return NextResponse.json(
            { error: "Không thể gửi chốt ca. Vui lòng thử lại." },
            { status: 500 },
        );
    }
}
