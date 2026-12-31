/**
 * Pure business logic for Blind Shift Close (Chốt ca đếm tiền thực tế).
 * Zero DB dependencies — fully unit-testable.
 */

export const CASH_DENOMINATIONS = [
    500000,
    200000,
    100000,
    50000,
    20000,
    10000,
    5000,
    2000,
    1000,
] as const;

export type CashDenomination = (typeof CASH_DENOMINATIONS)[number];

export type DenominationCountMap = Partial<Record<string, number>>;

export type ShiftCloseReviewStatus = "SUBMITTED" | "APPROVED" | "FLAGGED";

export type CashDifferenceSeverity = "EXACT" | "WITHIN_THRESHOLD" | "OVER_THRESHOLD";

export interface HandedOverSessionItem {
    sessionId: string;
    hutName: string;
    customerName: string;
    packageName: string;
    handedOverAt: string;
    itemsTotalVnd: number;
}

export interface PettyCashInputItem {
    amountVnd: number;
    reason: string;
    receiptImageUrl?: string | null;
}

export function calculateDenominationsTotal(
    denominations: DenominationCountMap | null | undefined,
): number {
    if (!denominations) return 0;
    let total = 0;
    for (const denom of CASH_DENOMINATIONS) {
        const rawCount = denominations[String(denom)];
        const count =
            typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0
                ? Math.floor(rawCount)
                : 0;
        total += denom * count;
    }
    return total;
}

export interface BlindExpectedCashInput {
    /** Tiền lẻ đầu ca để lại két */
    openingFloatVnd: number;
    /** Tổng tiền mặt khách đóng (vé, nước, mồi, bán lẻ) */
    cashCollectedVnd: number;
    /** Tổng tiền mặt trả lại khách cho cá thu mua / hoàn trả (khi tiền cá > tiền vé hoặc thu mua lẻ) */
    fishCashOutVnd: number;
    /** Tổng chi vặt bằng tiền mặt tại hồ trong ca */
    pettyCashVnd: number;
    /** Các khoản chi tiền mặt khác đã duyệt trong ca (nếu có) */
    otherCashExpenseVnd?: number;
    /** Tiền chủ hồ rút / bàn giao giữa ca (nếu có) */
    ownerHandoverVnd?: number;
}

/**
 * Công thức chuẩn:
 * Tiền mặt cần có trong két = Tiền lẻ đầu ca + Thu tiền mặt - Trả tiền cá thu mua (tiền mặt) - Chi vặt (- Chi khác - Giao chủ giữa ca)
 */
export function calculateBlindExpectedCash(input: BlindExpectedCashInput): number {
    return (
        Math.trunc(input.openingFloatVnd) +
        Math.trunc(input.cashCollectedVnd) -
        Math.trunc(input.fishCashOutVnd) -
        Math.trunc(input.pettyCashVnd) -
        Math.trunc(input.otherCashExpenseVnd ?? 0) -
        Math.trunc(input.ownerHandoverVnd ?? 0)
    );
}

/**
 * Chênh lệch = Tiền mặt nhân viên đếm được - Tiền mặt cần có trong két.
 * > 0: Thừa tiền; < 0: Thiếu tiền; = 0: Khớp tuyệt đối.
 */
export function calculateCashDifference(
    actualCashVnd: number,
    expectedCashVnd: number,
): number {
    return Math.trunc(actualCashVnd) - Math.trunc(expectedCashVnd);
}

/**
 * Phân loại chênh lệch để hiển thị màu Xanh / Vàng / Đỏ:
 * - EXACT (Xanh): 0đ
 * - WITHIN_THRESHOLD (Vàng): |diff| <= thresholdVnd (mặc định 10.000đ)
 * - OVER_THRESHOLD (Đỏ): |diff| > thresholdVnd
 */
export function classifyCashDifference(
    differenceVnd: number,
    thresholdVnd = 10000,
): CashDifferenceSeverity {
    const abs = Math.abs(differenceVnd);
    if (abs === 0) return "EXACT";
    if (abs <= Math.max(0, thresholdVnd)) return "WITHIN_THRESHOLD";
    return "OVER_THRESHOLD";
}

export function canRoleViewExpectedCash(
    role: string,
    allowStaffViewExpectedCash: boolean,
): boolean {
    if (role === "OWNER" || role === "MANAGER") return true;
    return Boolean(allowStaffViewExpectedCash);
}

/**
 * Loại bỏ tuyệt đối các số liệu hệ thống nhạy cảm (expectedCash, totalRevenue, difference, ...)
 * khi trả dữ liệu cho STAFF ở chế độ chốt ca mù.
 */
export function sanitizeDailyReportForStaff<T extends Record<string, unknown>>(
    report: T,
    role: string,
    allowStaffViewExpectedCash: boolean,
): Record<string, unknown> {
    if (canRoleViewExpectedCash(role, allowStaffViewExpectedCash)) {
        return report;
    }

    const shift = (report.shift ?? {}) as Record<string, unknown>;
    const breakdown = (report.breakdown ?? {}) as Record<string, unknown>;
    const sessions = (breakdown.sessions ?? {}) as Record<string, unknown>;
    const shiftClose = (report.shiftClose ?? null) as Record<string, unknown> | null;

    return {
        blindMode: true,
        shift: {
            id: shift.id ?? "",
            startTime: shift.startTime ?? null,
            endTime: shift.endTime ?? null,
            isClosed: Boolean(shift.isClosed),
        },
        openSessions: Array.isArray(sessions.activeList)
            ? (sessions.activeList as Array<Record<string, unknown>>).map((s) => ({
                  id: s.id,
                  customerName: s.customerName,
                  hutName: s.hutName,
                  startTime: s.startTime,
                  plannedEndAt: s.plannedEndAt,
                  packageName: s.packageName,
                  overtimeLabel: s.overtimeLabel,
                  paymentTiming: s.paymentTiming,
              }))
            : [],
        shiftClose: shiftClose
            ? {
                  id: shiftClose.id,
                  closedBy: shiftClose.closedBy,
                  closedAt: shiftClose.closedAt,
                  note: shiftClose.note,
                  actualCashVnd: shiftClose.actualCashVnd,
                  status: shiftClose.status ?? "SUBMITTED",
              }
            : null,
    };
}
