import { NextResponse } from "next/server";
import { z } from "zod";

import { PaymentMethod, Prisma, Role } from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import {
    getPondAlertSettings,
    recordFraudAlert,
    shouldTriggerFishBuybackAnomaly,
} from "@/lib/fraud-alerts";
import { syncInvoiceTotals } from "@/lib/invoice-totals";
import {
    calculateFishSurcharge,
    getPondPricingSettings,
} from "@/lib/pos/pricing-settings";
import { recordShiftTransaction } from "@/lib/pos/shift-ledger";
import { prisma } from "@/lib/prisma";
import { safeImageUrlSchema } from "@/lib/security/safe-media";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const createBuybackSchema = z
    .object({
        fishTypeId: z.string().uuid({
            message: "ID loại cá không đúng định dạng UUID.",
        }),
        weight: z.preprocess((val) => {
            if (typeof val === "string") {
                const normalized = val.trim().replace(",", ".");
                const num = parseFloat(normalized);
                return isNaN(num) ? val : num;
            }
            return val;
        }, z
            .number({
                message: "Trọng lượng cá phải là số.",
            })
            .positive("Trọng lượng cá phải lớn hơn 0.")),
        sessionId: z.string().uuid().optional(),
        invoiceId: z.string().uuid().optional(),
        paymentMethod: z.enum(["CASH", "BANK_TRANSFER"]).optional(),
        disposition: z.enum(["SELL_BACK", "TAKE_HOME"]).default("SELL_BACK"),
        photoUrl: safeImageUrlSchema,
    })
    .strict();

export async function GET() {
    try {
        const tenantContext = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
            Role.STAFF,
        ]);

        const buybacks = await prisma.fishBuyback.findMany({
            where: {
                lakeId: tenantContext.lakeId,
            },
            include: {
                fishType: {
                    select: {
                        id: true,
                        name: true,
                        deletedAt: true,
                    },
                },
            },
            orderBy: {
                createdAt: "desc",
            },
            take: 100,
        });

        const safeBuybacks = buybacks.map((b) => ({
            id: b.id,
            fishTypeId: b.fishTypeId,
            fishTypeName: b.fishType.name,
            isFishTypeDeleted: b.fishType.deletedAt !== null,
            weight: Number(b.weight),
            pricePerKg: b.pricePerKg,
            totalVnd: b.totalVnd,
            createdAt: b.createdAt,
        }));

        return NextResponse.json({ buybacks: safeBuybacks }, { status: 200 });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Đã xảy ra lỗi khi lấy danh sách thu mua cá." },
            { status: 500 },
        );
    }
}

export async function POST(request: Request) {
    try {
        const tenantContext = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
            Role.STAFF,
        ]);

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: "Dữ liệu JSON không hợp lệ." },
                { status: 400 },
            );
        }

        const parsed = createBuybackSchema.safeParse(body);
        if (!parsed.success) {
            const firstError =
                parsed.error.issues[0]?.message ?? "Dữ liệu gửi lên không hợp lệ.";
            return NextResponse.json({ error: firstError }, { status: 400 });
        }

        const data = parsed.data;

        // Phần 7: Cá từ 5kg trở lên bắt buộc chụp ảnh trực tiếp từ Camera
        if (data.weight >= 5 && (!data.photoUrl || !data.photoUrl.trim())) {
            return NextResponse.json(
                { error: "Cá từ 5kg trở lên bắt buộc chụp ảnh trực tiếp từ Camera." },
                { status: 400 },
            );
        }

        // Verify fishType belongs to current lake and is active
        const fishType = await prisma.fishType.findFirst({
            where: {
                id: data.fishTypeId,
                lakeId: tenantContext.lakeId,
                deletedAt: null,
            },
        });

        if (!fishType) {
            return NextResponse.json(
                {
                    error: "Không tìm thấy loại cá hoặc loại cá đã ngừng áp dụng trong hồ câu này.",
                },
                { status: 404 },
            );
        }

        // Calculate totalVnd using Decimal with ROUND_HALF_UP
        const totalDecimal = new Prisma.Decimal(data.weight)
            .mul(fishType.pricePerKg)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
        const totalVnd = totalDecimal.toNumber();

        // Resolve target invoice if sessionId or invoiceId is provided
        let targetInvoiceId: string | null = null;
        if (data.invoiceId) {
            const inv = await prisma.invoice.findFirst({
                where: { id: data.invoiceId, lakeId: tenantContext.lakeId },
                select: { id: true },
            });
            if (inv) targetInvoiceId = inv.id;
        } else if (data.sessionId) {
            const inv = await prisma.invoice.findFirst({
                where: { fishingSessionId: data.sessionId, lakeId: tenantContext.lakeId },
                select: { id: true },
            });
            if (inv) targetInvoiceId = inv.id;
        }

        const isTakeHome = data.disposition === "TAKE_HOME";
        const effectiveTotalVnd = isTakeHome ? 0 : totalVnd;
        const requestMeta = await readRequestMeta();
        const pricingSettings = await getPondPricingSettings(tenantContext.lakeId);
        const result = await prisma.$transaction(async (tx) => {
            const created = await tx.fishBuyback.create({
                data: {
                    lakeId: tenantContext.lakeId,
                    fishTypeId: fishType.id,
                    sessionId: data.sessionId || null,
                    weight: data.weight,
                    pricePerKg: fishType.pricePerKg,
                    totalVnd: effectiveTotalVnd,
                    disposition: data.disposition,
                    photoUrl: data.photoUrl?.trim() || null,
                },
            });

            // Nếu khách mang về -> trừ số kg cá khỏi tồn kho cá dưới hồ
            if (isTakeHome) {
                const nextStock = Math.max(
                    0,
                    Math.round((pricingSettings.fishStockKg - data.weight) * 100) / 100,
                );
                await tx.pondPricingSettings.upsert({
                    where: { lakeId: tenantContext.lakeId },
                    create: {
                        lakeId: tenantContext.lakeId,
                        ...pricingSettings,
                        fishStockKg: nextStock,
                    },
                    update: { fishStockKg: nextStock },
                });
            }

            let invoiceBeforeTotal: number | null = null;
            let invoiceAfterTotal: number | null = null;
            let cashOutPaymentId: string | null = null;
            let recalculatedSurcharge: {
                surchargeVnd: number;
                explain: string | null;
                totalSellBackVnd: number;
                totalWeightKg: number;
            } | null = null;

            if (targetInvoiceId) {
                if (!isTakeHome && effectiveTotalVnd > 0) {
                    await tx.invoiceLine.create({
                        data: {
                            invoiceId: targetInvoiceId,
                            fishBuybackId: created.id,
                            name: `Thu cá: ${fishType.name} (${data.weight} kg)`,
                            unitPrice: fishType.pricePerKg,
                            quantity: new Prisma.Decimal(data.weight),
                            totalVnd: -effectiveTotalVnd,
                        },
                    });
                }

                const synced = await syncInvoiceTotals(tx, targetInvoiceId, tenantContext.lakeId);
                invoiceAfterTotal = synced?.totalAmountVnd ?? null;
                invoiceBeforeTotal = invoiceAfterTotal === null ? null : invoiceAfterTotal + effectiveTotalVnd;
            } else if (!isTakeHome && effectiveTotalVnd > 0) {
                const method = (data.paymentMethod ?? "CASH") as PaymentMethod;
                const payout = await tx.payment.create({
                    data: {
                        lakeId: tenantContext.lakeId,
                        amountVnd: effectiveTotalVnd,
                        method,
                        direction: "OUT",
                        idempotencyKey: crypto.randomUUID(),
                    },
                });
                cashOutPaymentId = payout.id;

                await recordShiftTransaction(tx, {
                    lakeId: tenantContext.lakeId,
                    type: "CHI_TRA_CA",
                    paymentMethod: method,
                    amountVnd: effectiveTotalVnd,
                    note: `Thu mua cá lẻ: ${fishType.name} (${data.weight}kg)`,
                    receiptImageUrl: data.photoUrl?.trim() || null,
                    createdByUserId: tenantContext.userId,
                    createdByName: tenantContext.userName,
                });
            }

            // Phần 3: Cộng dồn thời gian thực toàn bộ cá trong vé & chạy lại công thức Phụ thu 1 lần duy nhất
            if (data.sessionId) {
                const allCatches = await tx.fishBuyback.findMany({
                    where: { lakeId: tenantContext.lakeId, sessionId: data.sessionId },
                    select: { weight: true, pricePerKg: true, totalVnd: true, disposition: true },
                });
                const calc = calculateFishSurcharge(
                    allCatches.map((c) => ({
                        weightKg: Number(c.weight),
                        pricePerKg: c.pricePerKg,
                        totalVnd: c.totalVnd,
                        disposition: c.disposition === "TAKE_HOME" ? "TAKE_HOME" : "SELL_BACK",
                    })),
                    pricingSettings,
                );
                recalculatedSurcharge = {
                    surchargeVnd: calc.surchargeVnd,
                    explain: calc.explain,
                    totalSellBackVnd: calc.totalSellBackVnd,
                    totalWeightKg: calc.totalWeightKg,
                };
                await tx.fishingSession.updateMany({
                    where: { id: data.sessionId, lakeId: tenantContext.lakeId },
                    data: {
                        surchargeActualVnd: calc.surchargeVnd,
                        surchargeExplain: calc.explain,
                    },
                });
            }

            await writeStaffAudit(tx, {
                lakeId: tenantContext.lakeId,
                entityType: "FishBuyback",
                entityId: created.id,
                action: "FISH_BUYBACK_CREATED",
                createdBy: tenantContext.userId,
                actorName: tenantContext.userName,
                actorRole: tenantContext.role,
                before: invoiceBeforeTotal === null ? null : { invoiceTotalVnd: invoiceBeforeTotal },
                after: {
                    weight: data.weight,
                    totalVnd,
                    fishTypeName: fishType.name,
                    ...(invoiceAfterTotal === null ? {} : { invoiceTotalVnd: invoiceAfterTotal }),
                },
                extra: {
                    fishTypeId: fishType.id,
                    fishTypeName: fishType.name,
                    weight: data.weight,
                    pricePerKg: fishType.pricePerKg,
                    totalVnd,
                    invoiceId: targetInvoiceId,
                    sessionId: data.sessionId || null,
                    cashOutPaymentId,
                    paymentMethod: targetInvoiceId ? null : (data.paymentMethod ?? "CASH"),
                },
                ip: requestMeta.ip,
                userAgent: requestMeta.userAgent,
            });

            // Fraud Alert #4: FISH_BUYBACK_ANOMALY (RED)
            const alertSettings = await getPondAlertSettings(tenantContext.lakeId, tx);
            const anomaly = shouldTriggerFishBuybackAnomaly(
                {
                    weightKg: data.weight,
                    fishTotalVnd: totalVnd,
                    ticketTotalVnd: invoiceBeforeTotal,
                },
                alertSettings,
            );
            if (anomaly.triggered || data.weight >= 8) {
                const reasons = [...anomaly.reasons];
                if (data.weight >= 8 && !reasons.some((r) => r.includes("8kg"))) {
                    reasons.push(`Nhập cá to ${data.weight}kg (>= 8kg)`);
                }
                await recordFraudAlert(
                    tx,
                    {
                        lakeId: tenantContext.lakeId,
                        ticketId: data.sessionId || targetInvoiceId || null,
                        actorId: tenantContext.userId,
                        actorName: tenantContext.userName,
                        type: "FISH_BUYBACK_ANOMALY",
                        severity: "RED",
                        message: `${tenantContext.userName} cân ${isTakeHome ? "cá mang về" : "thu mua"} ${data.weight}kg "${fishType.name}" (${new Intl.NumberFormat("vi-VN").format(effectiveTotalVnd)}đ): ${reasons.join("; ")}.`,
                        metadata: {
                            fishBuybackId: created.id,
                            fishTypeName: fishType.name,
                            disposition: data.disposition,
                            weightKg: data.weight,
                            totalVnd: effectiveTotalVnd,
                            ticketTotalVnd: invoiceBeforeTotal,
                            reasons,
                        },
                    },
                    { bestEffort: true },
                );
            }

            return { created, recalculatedSurcharge };
        });

        return NextResponse.json(
            {
                message: isTakeHome
                    ? `Đã ghi nhận khách mang về ${data.weight} kg "${fishType.name}" (trừ tồn kho hồ).`
                    : `Ghi nhận thu mua ${data.weight} kg "${fishType.name}" thành công.`,
                buyback: {
                    id: result.created.id,
                    fishTypeId: result.created.fishTypeId,
                    fishTypeName: fishType.name,
                    disposition: result.created.disposition,
                    weight: Number(result.created.weight),
                    pricePerKg: result.created.pricePerKg,
                    totalVnd: result.created.totalVnd,
                    createdAt: result.created.createdAt,
                },
                surcharge: result.recalculatedSurcharge,
            },
            { status: 201 },
        );
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Đã xảy ra lỗi khi ghi nhận thu mua cá." },
            { status: 500 },
        );
    }
}
