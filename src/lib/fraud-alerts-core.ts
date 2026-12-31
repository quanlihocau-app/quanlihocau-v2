/**
 * Pure definitions and threshold evaluators for the 8 Fraud Alerts.
 * Zero DB dependencies — fully unit-testable.
 */

export const FRAUD_ALERT_TYPES = [
    "TICKET_CANCELLED",
    "ITEM_REMOVED",
    "MANUAL_PRICE_REDUCED",
    "FISH_BUYBACK_ANOMALY",
    "ZERO_VND_QUICK_CLOSE",
    "SHIFT_CASH_DISCREPANCY",
    "PETTY_CASH_NO_RECEIPT",
    "OFF_HOURS_OR_NEW_DEVICE",
] as const;

export type FraudAlertType = (typeof FRAUD_ALERT_TYPES)[number];
export type FraudAlertSeverity = "RED" | "YELLOW";

export interface PondAlertThresholds {
    allowStaffViewExpectedCash: boolean;
    cashDiffThresholdVnd: number;
    itemRemoveMinutesThreshold: number;
    itemRemoveAmountThresholdVnd: number;
    fishBuybackMaxKg: number;
    zeroCloseMinutesThreshold: number;
    operatingStartHour: number;
    operatingEndHour: number;
}

export const DEFAULT_POND_ALERT_THRESHOLDS: PondAlertThresholds = {
    allowStaffViewExpectedCash: false,
    cashDiffThresholdVnd: 10000,
    itemRemoveMinutesThreshold: 5,
    itemRemoveAmountThresholdVnd: 50000,
    fishBuybackMaxKg: 5.0,
    zeroCloseMinutesThreshold: 10,
    operatingStartHour: 5,
    operatingEndHour: 23,
};

export const FRAUD_ALERT_META: Record<
    FraudAlertType,
    { label: string; defaultSeverity: FraudAlertSeverity; description: string }
> = {
    TICKET_CANCELLED: {
        label: "Hủy vé đã mở",
        defaultSeverity: "RED",
        description: "Nhân viên hoặc quản lý hủy vé câu đang mở.",
    },
    ITEM_REMOVED: {
        label: "Xóa nước, mồi đã gọi",
        defaultSeverity: "RED",
        description: "Xóa món sau thời gian cho phép hoặc tổng tiền xóa lớn.",
    },
    MANUAL_PRICE_REDUCED: {
        label: "Sửa giảm tiền / đổi giá",
        defaultSeverity: "RED",
        description: "Giảm giá niêm yết hoặc giảm tiền thủ công trên vé/sản phẩm.",
    },
    FISH_BUYBACK_ANOMALY: {
        label: "Cân cá thu mua bất thường",
        defaultSeverity: "RED",
        description: "Tiền trả cá lớn hơn tiền vé hoặc cân một lần vượt ngưỡng kg.",
    },
    ZERO_VND_QUICK_CLOSE: {
        label: "Mở vé rồi đóng 0đ",
        defaultSeverity: "YELLOW",
        description: "Đóng vé nhanh trong thời gian ngắn mà không thu đồng nào.",
    },
    SHIFT_CASH_DISCREPANCY: {
        label: "Lệch két khi chốt ca",
        defaultSeverity: "RED",
        description: "Tiền mặt thực đếm chênh lệch vượt ngưỡng cho phép của hồ.",
    },
    PETTY_CASH_NO_RECEIPT: {
        label: "Chi vặt không có ảnh chụp",
        defaultSeverity: "YELLOW",
        description: "Phiếu chi tiền mặt tại hồ chưa đính kèm ảnh hóa đơn.",
    },
    OFF_HOURS_OR_NEW_DEVICE: {
        label: "Thiết bị lạ / ngoài giờ mở cửa",
        defaultSeverity: "YELLOW",
        description: "Đăng nhập từ thiết bị mới hoặc mở vé ngoài khung giờ hoạt động.",
    },
};

export function shouldTriggerItemRemovedAlert(
    input: { elapsedMinutes: number; removedAmountVnd: number },
    settings: PondAlertThresholds,
): boolean {
    return (
        input.elapsedMinutes > settings.itemRemoveMinutesThreshold ||
        input.removedAmountVnd >= settings.itemRemoveAmountThresholdVnd
    );
}

export function shouldTriggerFishBuybackAnomaly(
    input: { weightKg: number; fishTotalVnd: number; ticketTotalVnd?: number | null },
    settings: PondAlertThresholds,
): { triggered: boolean; reasons: string[] } {
    const reasons: string[] = [];
    if (input.weightKg > settings.fishBuybackMaxKg) {
        reasons.push(`Cân ${input.weightKg}kg vượt ngưỡng ${settings.fishBuybackMaxKg}kg`);
    }
    if (
        typeof input.ticketTotalVnd === "number" &&
        input.ticketTotalVnd > 0 &&
        input.fishTotalVnd > input.ticketTotalVnd
    ) {
        reasons.push("Tiền cá trả lại khách lớn hơn tiền vé");
    }
    return { triggered: reasons.length > 0, reasons };
}

export function shouldTriggerZeroQuickClose(
    input: { durationMinutes: number; totalPaidVnd: number },
    settings: PondAlertThresholds,
): boolean {
    return (
        input.durationMinutes <= settings.zeroCloseMinutesThreshold &&
        input.totalPaidVnd <= 0
    );
}

export function shouldTriggerCashDiscrepancy(
    differenceVnd: number,
    settings: PondAlertThresholds,
): boolean {
    return Math.abs(differenceVnd) > settings.cashDiffThresholdVnd;
}

export function isOutsideOperatingHours(
    date: Date,
    settings: PondAlertThresholds,
): boolean {
    const vnHour = (date.getUTCHours() + 7) % 24;
    if (settings.operatingStartHour <= settings.operatingEndHour) {
        return vnHour < settings.operatingStartHour || vnHour >= settings.operatingEndHour;
    }
    // Overnight operating window (e.g. 18h -> 06h)
    return vnHour >= settings.operatingEndHour && vnHour < settings.operatingStartHour;
}
