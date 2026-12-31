/**
 * Pure functions for Shift Transaction Ledger (Phần 1).
 * Nguyên tắc vàng: Báo cáo Giao Ca CHỈ cộng trừ từ bảng ShiftTransaction theo đúng shiftId.
 * Mọi phép tính tiền dùng số nguyên (Integer - VNĐ), múi giờ UTC+7.
 */

export const SHIFT_TRANSACTION_TYPES = [
    "THU_VE",
    "THU_NOI_CA",
    "THU_PHAT_SINH",
    "CHI_TRA_CA",
    "CHI_VAT",
    "HOAN_HUY_VE",
] as const;

export type ShiftTransactionKind = (typeof SHIFT_TRANSACTION_TYPES)[number];

export type PettyCashCategory =
    | "ICE_SUPPLIES"
    | "RESTOCK_DRINKS_BAIT"
    | "STAFF_ADVANCE"
    | "OTHER";

export const PETTY_CASH_CATEGORY_LABELS: Record<PettyCashCategory, string> = {
    ICE_SUPPLIES: "Mua đá / Vật tư",
    RESTOCK_DRINKS_BAIT: "Nhập nước / Mồi",
    STAFF_ADVANCE: "Nhân viên ứng lương",
    OTHER: "Chi khác",
};

export interface ShiftTransactionRow {
    id?: string;
    shiftId: string;
    type: ShiftTransactionKind;
    paymentMethod: "CASH" | "BANK_TRANSFER" | string;
    amountVnd: number;
    category?: string | null;
    staffUserId?: string | null;
}

export function directionForTransactionType(
    type: ShiftTransactionKind,
): "IN" | "OUT" {
    switch (type) {
        case "THU_VE":
        case "THU_NOI_CA":
        case "THU_PHAT_SINH":
            return "IN";
        case "CHI_TRA_CA":
        case "CHI_VAT":
        case "HOAN_HUY_VE":
            return "OUT";
    }
}

export interface ShiftLedgerSummary {
    shiftId: string;
    openingFloatVnd: number;
    // Tiền mặt (CASH)
    cashInTotalVnd: number;
    cashThuVeVnd: number;
    cashThuNoiCaVnd: number;
    cashThuPhatSinhVnd: number;
    cashChiTraCaVnd: number;
    cashChiVatVnd: number;
    cashHoanHuyVeVnd: number;
    expectedCashBalanceVnd: number;
    // Chuyển khoản (BANK_TRANSFER)
    transferInTotalVnd: number;
    transferOutTotalVnd: number;
    transferNetVnd: number;
    // Tổng hợp theo loại (cả TM + CK) cho báo cáo
    totalThuVeVnd: number;
    totalThuNoiCaVnd: number;
    totalThuPhatSinhVnd: number;
    totalChiTraCaVnd: number;
    totalChiVatVnd: number;
    totalChiVatExcludingAdvanceVnd: number;
    totalStaffAdvanceVnd: number;
    totalHoanHuyVeVnd: number;
    // 3 Chỉ số chuẩn
    netRevenueVnd: number;
    totalPayoutVnd: number;
    netCashFlowVnd: number;
}

/**
 * Cộng trừ tuyệt đối chỉ từ các dòng ShiftTransaction thuộc đúng `shiftId`.
 * Các giao dịch của ca khác sẽ bị bỏ qua hoàn toàn -> chấm dứt tính trùng doanh thu vắt ca.
 */
export function summarizeShiftTransactions(
    shiftId: string,
    transactions: ShiftTransactionRow[],
    openingFloatVnd = 0,
): ShiftLedgerSummary {
    let cashThuVeVnd = 0;
    let cashThuNoiCaVnd = 0;
    let cashThuPhatSinhVnd = 0;
    let cashChiTraCaVnd = 0;
    let cashChiVatVnd = 0;
    let cashHoanHuyVeVnd = 0;

    let transferInTotalVnd = 0;
    let transferOutTotalVnd = 0;

    let totalThuVeVnd = 0;
    let totalThuNoiCaVnd = 0;
    let totalThuPhatSinhVnd = 0;
    let totalChiTraCaVnd = 0;
    let totalChiVatVnd = 0;
    let totalStaffAdvanceVnd = 0;
    let totalHoanHuyVeVnd = 0;

    for (const tx of transactions) {
        if (tx.shiftId !== shiftId) continue;
        const amt = Math.max(0, Math.trunc(tx.amountVnd));
        if (amt === 0) continue;

        const isCash = tx.paymentMethod === "CASH";
        const dir = directionForTransactionType(tx.type);

        switch (tx.type) {
            case "THU_VE":
                totalThuVeVnd += amt;
                if (isCash) cashThuVeVnd += amt;
                break;
            case "THU_NOI_CA":
                totalThuNoiCaVnd += amt;
                if (isCash) cashThuNoiCaVnd += amt;
                break;
            case "THU_PHAT_SINH":
                totalThuPhatSinhVnd += amt;
                if (isCash) cashThuPhatSinhVnd += amt;
                break;
            case "CHI_TRA_CA":
                totalChiTraCaVnd += amt;
                if (isCash) cashChiTraCaVnd += amt;
                break;
            case "CHI_VAT":
                totalChiVatVnd += amt;
                if (tx.category === "STAFF_ADVANCE") {
                    totalStaffAdvanceVnd += amt;
                }
                if (isCash) cashChiVatVnd += amt;
                break;
            case "HOAN_HUY_VE":
                totalHoanHuyVeVnd += amt;
                if (isCash) cashHoanHuyVeVnd += amt;
                break;
        }

        if (!isCash) {
            if (dir === "IN") transferInTotalVnd += amt;
            else transferOutTotalVnd += amt;
        }
    }

    const opening = Math.max(0, Math.trunc(openingFloatVnd));
    const cashInTotalVnd = cashThuVeVnd + cashThuNoiCaVnd + cashThuPhatSinhVnd;
    const expectedCashBalanceVnd =
        opening +
        cashInTotalVnd -
        cashChiTraCaVnd -
        cashChiVatVnd -
        cashHoanHuyVeVnd;

    const netRevenueVnd =
        totalThuVeVnd + totalThuNoiCaVnd + totalThuPhatSinhVnd - totalHoanHuyVeVnd;
    const totalPayoutVnd = totalChiTraCaVnd;
    const netCashFlowVnd = netRevenueVnd - totalPayoutVnd - totalChiVatVnd;

    return {
        shiftId,
        openingFloatVnd: opening,
        cashInTotalVnd,
        cashThuVeVnd,
        cashThuNoiCaVnd,
        cashThuPhatSinhVnd,
        cashChiTraCaVnd,
        cashChiVatVnd,
        cashHoanHuyVeVnd,
        expectedCashBalanceVnd,
        transferInTotalVnd,
        transferOutTotalVnd,
        transferNetVnd: transferInTotalVnd - transferOutTotalVnd,
        totalThuVeVnd,
        totalThuNoiCaVnd,
        totalThuPhatSinhVnd,
        totalChiTraCaVnd,
        totalChiVatVnd,
        totalChiVatExcludingAdvanceVnd: totalChiVatVnd - totalStaffAdvanceVnd,
        totalStaffAdvanceVnd,
        totalHoanHuyVeVnd,
        netRevenueVnd,
        totalPayoutVnd,
        netCashFlowVnd,
    };
}

/**
 * Chuẩn hóa khóa tháng YYYY-MM theo múi giờ Việt Nam (UTC+7).
 */
export function vnMonthKey(date: Date = new Date()): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Ho_Chi_Minh",
        year: "numeric",
        month: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value ?? "2026";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    return `${y}-${m}`;
}
