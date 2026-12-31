/**
 * Pure Functions for 3 Overview Metrics & Monthly P&L Report (Phần 6).
 * Mọi phép tính tiền dùng số nguyên (Integer - VNĐ).
 * Zero DB dependencies — 100% unit-testable.
 */

import type { ShiftTransactionRow } from "@/lib/pos/shift-ledger-core";

export interface Overview3Metrics {
    /** (Vé cơ bản + Nối ca + Phụ thu + Nước, mồi) - Tiền hoàn hủy vé */
    netRevenueVnd: number;
    grossRevenueVnd: number;
    refundCancelledVnd: number;
    /** Tiền mua lại cá + Tiền thưởng giải */
    totalPayoutVnd: number;
    /** Doanh Thu Thuần - Chi Trả Khách - Chi Vặt */
    netCashFlowVnd: number;
    pettyCashTotalVnd: number;
    pettyCashExcludingAdvanceVnd: number;
    staffAdvanceTotalVnd: number;
}

export function calculateOverview3Metrics(
    transactions: ShiftTransactionRow[],
): Overview3Metrics {
    let grossRevenueVnd = 0;
    let refundCancelledVnd = 0;
    let totalPayoutVnd = 0;
    let pettyCashTotalVnd = 0;
    let staffAdvanceTotalVnd = 0;

    for (const tx of transactions) {
        const amt = Math.max(0, Math.trunc(tx.amountVnd));
        if (amt === 0) continue;

        switch (tx.type) {
            case "THU_VE":
            case "THU_NOI_CA":
            case "THU_PHAT_SINH":
                grossRevenueVnd += amt;
                break;
            case "HOAN_HUY_VE":
                refundCancelledVnd += amt;
                break;
            case "CHI_TRA_CA":
                totalPayoutVnd += amt;
                break;
            case "CHI_VAT":
                pettyCashTotalVnd += amt;
                if (tx.category === "STAFF_ADVANCE") {
                    staffAdvanceTotalVnd += amt;
                }
                break;
        }
    }

    const netRevenueVnd = grossRevenueVnd - refundCancelledVnd;
    const netCashFlowVnd = netRevenueVnd - totalPayoutVnd - pettyCashTotalVnd;

    return {
        netRevenueVnd,
        grossRevenueVnd,
        refundCancelledVnd,
        totalPayoutVnd,
        netCashFlowVnd,
        pettyCashTotalVnd,
        pettyCashExcludingAdvanceVnd: pettyCashTotalVnd - staffAdvanceTotalVnd,
        staffAdvanceTotalVnd,
    };
}

export interface MonthlyPnLInput {
    overview: Overview3Metrics;
    fishRestockVnd: number;
    drinksBaitRestockVnd: number;
    staffSalaryTotalVnd: number;
    fixedOverheadVnd: number;
    fishStockKg: number;
    fishStockAvgCostPerKg: number;
    totalTicketsCount: number;
    ticketsWithFishCount: number;
}

export interface MonthlyPnLResult {
    netRevenueVnd: number;
    totalPayoutVnd: number;
    operatingExpensesTotalVnd: number;
    /** Lợi nhuận ròng = Doanh Thu Thuần - Chi Trả Khách - (Nhập cá + Nhập nước/mồi + Lương NV + Chi vặt ĐÃ LOẠI TRỪ Ứng lương + Chi phí cố định) */
    netProfitVnd: number;
    /** Dòng phụ: Giá trị cá tồn ước tính dưới hồ (tránh hiểu nhầm lỗ ảo khi mới thả cá) */
    estimatedFishInventoryValueVnd: number;
    /** % Tỷ lệ trả cá (Payout / Revenue) */
    payoutRatioPercent: number;
    /** % Tỷ lệ khách có cá */
    catchRatePercent: number;
    /** Doanh thu trung bình / vé */
    avgRevenuePerTicketVnd: number;
}

export function calculateMonthlyPnL(input: MonthlyPnLInput): MonthlyPnLResult {
    const netRevenueVnd = Math.trunc(input.overview.netRevenueVnd);
    const totalPayoutVnd = Math.trunc(input.overview.totalPayoutVnd);
    const pettyExclAdvance = Math.trunc(input.overview.pettyCashExcludingAdvanceVnd);

    const operatingExpensesTotalVnd =
        Math.max(0, Math.trunc(input.fishRestockVnd)) +
        Math.max(0, Math.trunc(input.drinksBaitRestockVnd)) +
        Math.max(0, Math.trunc(input.staffSalaryTotalVnd)) +
        pettyExclAdvance +
        Math.max(0, Math.trunc(input.fixedOverheadVnd));

    const netProfitVnd = netRevenueVnd - totalPayoutVnd - operatingExpensesTotalVnd;

    const estimatedFishInventoryValueVnd = Math.round(
        Math.max(0, Number(input.fishStockKg) || 0) *
            Math.max(0, Math.trunc(input.fishStockAvgCostPerKg)),
    );

    const payoutRatioPercent =
        netRevenueVnd > 0
            ? Math.round((totalPayoutVnd / netRevenueVnd) * 1000) / 10
            : 0;

    const totalTickets = Math.max(0, Math.trunc(input.totalTicketsCount));
    const ticketsWithFish = Math.max(0, Math.min(totalTickets, Math.trunc(input.ticketsWithFishCount)));

    const catchRatePercent =
        totalTickets > 0
            ? Math.round((ticketsWithFish / totalTickets) * 1000) / 10
            : 0;

    const avgRevenuePerTicketVnd =
        totalTickets > 0 ? Math.round(netRevenueVnd / totalTickets) : 0;

    return {
        netRevenueVnd,
        totalPayoutVnd,
        operatingExpensesTotalVnd,
        netProfitVnd,
        estimatedFishInventoryValueVnd,
        payoutRatioPercent,
        catchRatePercent,
        avgRevenuePerTicketVnd,
    };
}
