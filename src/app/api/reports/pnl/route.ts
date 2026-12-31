import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { actionReasonSchema } from "@/lib/action-reason";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { getPondPricingSettings } from "@/lib/pos/pricing-settings";
import {
    calculateMonthlyPnL,
    calculateOverview3Metrics,
} from "@/lib/pos/reports-engine";
import { vnMonthKey } from "@/lib/pos/shift-ledger-core";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const updateMonthlyCostSchema = z.object({
    monthKey: z.string().regex(/^\d{4}-\d{2}$/, "Tháng phải có định dạng YYYY-MM."),
    fishRestockVnd: z.number().int().min(0).default(0),
    drinksBaitRestockVnd: z.number().int().min(0).default(0),
    staffSalaryTotalVnd: z.number().int().min(0).default(0),
    fixedOverheadVnd: z.number().int().min(0).default(0),
    note: z.string().trim().max(500).nullable().optional(),
    reason: actionReasonSchema,
});

function monthRangeUtc(monthKey: string): { from: Date; to: Date } {
    const [yStr, mStr] = monthKey.split("-");
    const year = Number(yStr);
    const month = Number(mStr);
    const from = new Date(`${yStr}-${mStr}-01T00:00:00.000+07:00`);
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextMonthStr = String(nextMonth).padStart(2, "0");
    const to = new Date(
        new Date(`${nextYear}-${nextMonthStr}-01T00:00:00.000+07:00`).getTime() - 1,
    );
    return { from, to };
}

/**
 * Báo cáo 3 Chỉ số & Lời/Lỗ cuối tháng (P&L) — CHỈ DÀNH CHO CHỦ HỒ (OWNER).
 * Ẩn hoàn toàn với STAFF (403).
 */
export async function GET(request: Request) {
    try {
        const tenant = await requireTenantContext([Role.OWNER]);
        const { searchParams } = new URL(request.url);
        const rawMonth = searchParams.get("month") || vnMonthKey();
        const monthKey = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : vnMonthKey();
        const { from, to } = monthRangeUtc(monthKey);

        const [transactions, costRow, pricing, sessions, buybackSessionIds, advances] =
            await Promise.all([
                prisma.shiftTransaction.findMany({
                    where: {
                        lakeId: tenant.lakeId,
                        createdAt: { gte: from, lte: to },
                    },
                    select: {
                        shiftId: true,
                        type: true,
                        paymentMethod: true,
                        amountVnd: true,
                        category: true,
                        staffUserId: true,
                    },
                }),
                prisma.monthlyOperatingCost.findUnique({
                    where: {
                        lakeId_monthKey: { lakeId: tenant.lakeId, monthKey },
                    },
                }),
                getPondPricingSettings(tenant.lakeId),
                prisma.fishingSession.findMany({
                    where: {
                        lakeId: tenant.lakeId,
                        isSample: false,
                        status: { not: "CANCELLED" },
                        createdAt: { gte: from, lte: to },
                    },
                    select: { id: true },
                }),
                prisma.fishBuyback.findMany({
                    where: {
                        lakeId: tenant.lakeId,
                        sessionId: { not: null },
                        createdAt: { gte: from, lte: to },
                    },
                    select: { sessionId: true },
                }),
                prisma.shiftPettyCash.findMany({
                    where: {
                        lakeId: tenant.lakeId,
                        category: "STAFF_ADVANCE",
                        createdAt: { gte: from, lte: to },
                    },
                    select: {
                        staffUserId: true,
                        staffName: true,
                        amountVnd: true,
                    },
                }),
            ]);

        const overview = calculateOverview3Metrics(transactions);
        const ticketsWithFishSet = new Set(
            buybackSessionIds
                .map((b) => b.sessionId)
                .filter((id): id is string => Boolean(id)),
        );

        const costs = {
            fishRestockVnd: costRow?.fishRestockVnd ?? 0,
            drinksBaitRestockVnd: costRow?.drinksBaitRestockVnd ?? 0,
            staffSalaryTotalVnd: costRow?.staffSalaryTotalVnd ?? 0,
            fixedOverheadVnd: costRow?.fixedOverheadVnd ?? 0,
            note: costRow?.note ?? null,
        };

        const pnl = calculateMonthlyPnL({
            overview,
            ...costs,
            fishStockKg: pricing.fishStockKg,
            fishStockAvgCostPerKg: pricing.fishStockAvgCostPerKg,
            totalTicketsCount: sessions.length,
            ticketsWithFishCount: ticketsWithFishSet.size,
        });

        // Gom ứng lương theo từng nhân viên để cuối tháng trừ vào lương
        const advanceMap = new Map<string, { staffUserId: string; staffName: string; totalAdvanceVnd: number }>();
        for (const a of advances) {
            const key = a.staffUserId || a.staffName || "unknown";
            const prev = advanceMap.get(key) ?? {
                staffUserId: a.staffUserId || key,
                staffName: a.staffName || "Nhân viên",
                totalAdvanceVnd: 0,
            };
            prev.totalAdvanceVnd += a.amountVnd;
            advanceMap.set(key, prev);
        }

        return NextResponse.json({
            monthKey,
            overview,
            costs,
            pnl,
            fishInventory: {
                fishStockKg: pricing.fishStockKg,
                fishStockAvgCostPerKg: pricing.fishStockAvgCostPerKg,
                estimatedValueVnd: pnl.estimatedFishInventoryValueVnd,
            },
            staffAdvances: Array.from(advanceMap.values()),
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json(
                { error: "Báo cáo doanh thu & lợi nhuận tháng chỉ dành cho Chủ hồ." },
                { status: 403 },
            );
        }
        return NextResponse.json(
            { error: "Không tải được báo cáo Lời/Lỗ tháng." },
            { status: 500 },
        );
    }
}

export async function PUT(request: Request) {
    try {
        const tenant = await requireTenantContext([Role.OWNER]);
        const body = await request.json().catch(() => null);
        const parsed = updateMonthlyCostSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu chi phí tháng không hợp lệ." },
                { status: 400 },
            );
        }

        const { reason, monthKey, ...fields } = parsed.data;
        const meta = await readRequestMeta();

        const saved = await prisma.$transaction(async (tx) => {
            const row = await tx.monthlyOperatingCost.upsert({
                where: {
                    lakeId_monthKey: { lakeId: tenant.lakeId, monthKey },
                },
                create: {
                    lakeId: tenant.lakeId,
                    monthKey,
                    ...fields,
                },
                update: fields,
            });

            await writeStaffAudit(tx, {
                lakeId: tenant.lakeId,
                entityType: "MonthlyOperatingCost",
                entityId: row.id,
                action: "EXPENSE_UPDATED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                before: null,
                after: { monthKey, ...fields },
                extra: { reason },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            return row;
        });

        return NextResponse.json({
            ok: true,
            message: `Đã lưu chi phí vận hành tháng ${monthKey}.`,
            costs: saved,
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json(
                { error: "Chỉ Chủ hồ được cập nhật chi phí tháng." },
                { status: 403 },
            );
        }
        return NextResponse.json(
            { error: "Không lưu được chi phí vận hành tháng." },
            { status: 500 },
        );
    }
}
