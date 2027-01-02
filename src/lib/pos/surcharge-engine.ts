/**
 * Pure Functions for Fishing Pond Surcharge (3 modes) & Checkout Settlement (Phần 2 & Phần 3).
 * Mọi phép tính tiền dùng số nguyên (Integer - VNĐ).
 * Zero DB dependencies — 100% unit-testable.
 */

export type SurchargeMode = "FLAT" | "BREAK_EVEN" | "WEIGHT_THRESHOLD";
export type ExtensionMode = "NEW_TICKET" | "MERGE_TICKET";
export type FishDisposition = "SELL_BACK" | "TAKE_HOME";

export const FISH_SURCHARGE_LINE_PREFIX = "Phụ thu có cá";

export function formatFishSurchargeLineName(explain: string | null): string {
    return explain ? `${FISH_SURCHARGE_LINE_PREFIX} (${explain})` : FISH_SURCHARGE_LINE_PREFIX;
}

export interface PondPricingConfig {
    baseTicketPriceVnd: number;
    maxFishSurchargeVnd: number;
    surchargeMode: SurchargeMode;
    breakEvenThresholdVnd: number;
    weightThresholdKg: number;
    extensionMode: ExtensionMode;
    fishStockKg: number;
    fishStockAvgCostPerKg: number;
    alertWebhookUrl?: string | null;
}

export const DEFAULT_POND_PRICING_CONFIG: PondPricingConfig = {
    baseTicketPriceVnd: 320_000,
    maxFishSurchargeVnd: 200_000,
    surchargeMode: "BREAK_EVEN",
    breakEvenThresholdVnd: 300_000,
    weightThresholdKg: 3.0,
    extensionMode: "NEW_TICKET",
    fishStockKg: 0,
    fishStockAvgCostPerKg: 50_000,
    alertWebhookUrl: null,
};

export interface FishCatchItem {
    weightKg: number;
    pricePerKg: number;
    /** Tổng tiền cá (VNĐ nguyên). Nếu disposition === "TAKE_HOME", tiền thu cá = 0đ. */
    totalVnd?: number;
    disposition: FishDisposition;
}

export interface SurchargeCalculationResult {
    hasFish: boolean;
    hasTakeHome: boolean;
    totalWeightKg: number;
    sellBackWeightKg: number;
    takeHomeWeightKg: number;
    /** Tổng tiền cá bán lại hồ (để trả khách) */
    totalSellBackVnd: number;
    /** Phụ thu có cá thực tế (chỉ thu 1 lần duy nhất cho cả vé) */
    surchargeVnd: number;
    /** Dòng giải thích nhỏ in trên hóa đơn 58mm, VD: "Gốc 200k - Giảm 80k về bờ 300k" */
    explain: string | null;
}

function formatK(vnd: number): string {
    if (vnd >= 1000 && vnd % 1000 === 0) {
        return `${Math.trunc(vnd / 1000)}k`;
    }
    return `${new Intl.NumberFormat("vi-VN").format(Math.trunc(vnd))}đ`;
}

/**
 * Cộng dồn toàn bộ cá trong 1 vé (con 1, 2, 3... hoặc gộp 2 ca) và tính Phụ thu có cá 1 lần duy nhất.
 * - Nếu có bất kỳ lần nhập cá nào chọn [Khách mang về] (`TAKE_HOME`):
 *   tiền thu cá của lần đó = 0đ, và tự động chốt thẳng Phụ thu = Phụ thu tối đa (không áp dụng mốc về bờ).
 * - Nếu tất cả là [Bán lại hồ] (`SELL_BACK`):
 *   + FLAT: có cá -> thu đủ Phụ thu tối đa.
 *   + BREAK_EVEN: Math.max(0, Math.min(PhuThuToiDa, TongTienCaBanLai - MocVeBo)).
 *   + WEIGHT_THRESHOLD: tổng kg > weightThresholdKg -> thu đủ Phụ thu tối đa, ngược lại 0đ.
 */
export function calculateFishSurcharge(
    catches: FishCatchItem[],
    config: Pick<
        PondPricingConfig,
        "maxFishSurchargeVnd" | "surchargeMode" | "breakEvenThresholdVnd" | "weightThresholdKg"
    >,
): SurchargeCalculationResult {
    const maxSurcharge = Math.max(0, Math.trunc(config.maxFishSurchargeVnd));
    const breakEven = Math.max(0, Math.trunc(config.breakEvenThresholdVnd));
    const weightLimit = Math.max(0, Number(config.weightThresholdKg) || 0);

    let totalWeightKg = 0;
    let sellBackWeightKg = 0;
    let takeHomeWeightKg = 0;
    let totalSellBackVnd = 0;
    let hasTakeHome = false;

    for (const c of catches) {
        const w = Math.max(0, Number(c.weightKg) || 0);
        if (w <= 0) continue;
        totalWeightKg += w;
        if (c.disposition === "TAKE_HOME") {
            hasTakeHome = true;
            takeHomeWeightKg += w;
            // Khách mang về: tiền thu cá = 0đ
        } else {
            sellBackWeightKg += w;
            const computed =
                typeof c.totalVnd === "number"
                    ? Math.max(0, Math.trunc(c.totalVnd))
                    : Math.round(w * Math.max(0, Math.trunc(c.pricePerKg)));
            totalSellBackVnd += computed;
        }
    }

    // Round weight to 2 decimals to avoid IEEE-754 noise (e.g. 0.1 + 0.2)
    totalWeightKg = Math.round(totalWeightKg * 100) / 100;
    sellBackWeightKg = Math.round(sellBackWeightKg * 100) / 100;
    takeHomeWeightKg = Math.round(takeHomeWeightKg * 100) / 100;

    const hasFish = totalWeightKg > 0;
    if (!hasFish || maxSurcharge === 0) {
        return {
            hasFish,
            hasTakeHome,
            totalWeightKg,
            sellBackWeightKg,
            takeHomeWeightKg,
            totalSellBackVnd,
            surchargeVnd: 0,
            explain: null,
        };
    }

    // Quy tắc [Khách mang về]: chốt thẳng Phụ thu tối đa (không áp dụng mốc về bờ)
    if (hasTakeHome) {
        return {
            hasFish: true,
            hasTakeHome: true,
            totalWeightKg,
            sellBackWeightKg,
            takeHomeWeightKg,
            totalSellBackVnd,
            surchargeVnd: maxSurcharge,
            explain: `Khách mang cá về (${takeHomeWeightKg}kg) - Thu đủ ${formatK(maxSurcharge)}`,
        };
    }

    if (config.surchargeMode === "FLAT") {
        return {
            hasFish: true,
            hasTakeHome: false,
            totalWeightKg,
            sellBackWeightKg,
            takeHomeWeightKg,
            totalSellBackVnd,
            surchargeVnd: maxSurcharge,
            explain: `Thu thẳng khi có cá (${formatK(maxSurcharge)})`,
        };
    }

    if (config.surchargeMode === "WEIGHT_THRESHOLD") {
        const surchargeVnd = totalWeightKg > weightLimit ? maxSurcharge : 0;
        return {
            hasFish: true,
            hasTakeHome: false,
            totalWeightKg,
            sellBackWeightKg,
            takeHomeWeightKg,
            totalSellBackVnd,
            surchargeVnd,
            explain:
                surchargeVnd > 0
                    ? `Tổng ${totalWeightKg}kg > ${weightLimit}kg`
                    : `Tổng ${totalWeightKg}kg <= ${weightLimit}kg (miễn phụ thu)`,
        };
    }

    // Mặc định: BREAK_EVEN (Kiểu 2 - Bảo vệ mốc về bờ)
    const surchargeVnd = Math.max(
        0,
        Math.min(maxSurcharge, totalSellBackVnd - breakEven),
    );
    const reduced = maxSurcharge - surchargeVnd;
    let explain: string;
    if (surchargeVnd === 0) {
        explain = `Miễn phụ thu (cá ${formatK(totalSellBackVnd)} <= mốc về bờ ${formatK(breakEven)})`;
    } else if (reduced > 0) {
        explain = `Gốc ${formatK(maxSurcharge)} - Giảm ${formatK(reduced)} về bờ ${formatK(breakEven)}`;
    } else {
        explain = `Thu đủ ${formatK(maxSurcharge)} (vượt mốc về bờ ${formatK(breakEven)})`;
    }

    return {
        hasFish: true,
        hasTakeHome: false,
        totalWeightKg,
        sellBackWeightKg,
        takeHomeWeightKg,
        totalSellBackVnd,
        surchargeVnd,
        explain,
    };
}

export interface CheckoutSettlementInput {
    surchargeActualVnd: number;
    drinksAndBaitVnd: number;
    totalSellBackFishVnd: number;
    prizeBonusVnd?: number;
}

export interface CheckoutSettlementResult {
    /**
     * TienThanhToanCuoiCa = (PhuThuThucTe + TienNuocMoi) - (TongTienCaBanLai + TienThuong)
     * > 0: Khách đóng thêm (THU_PHAT_SINH)
     * < 0: Nhân viên rút két trả khách (CHI_TRA_CA)
     * = 0: Hòa (không cần thu/chi thêm)
     */
    settlementVnd: number;
    absAmountVnd: number;
    direction: "COLLECT_MORE" | "PAY_CUSTOMER" | "EVEN";
    transactionType: "THU_PHAT_SINH" | "CHI_TRA_CA" | null;
}

export function calculateCheckoutSettlement(
    input: CheckoutSettlementInput,
): CheckoutSettlementResult {
    const surcharge = Math.max(0, Math.trunc(input.surchargeActualVnd));
    const drinks = Math.max(0, Math.trunc(input.drinksAndBaitVnd));
    const fish = Math.max(0, Math.trunc(input.totalSellBackFishVnd));
    const prize = Math.max(0, Math.trunc(input.prizeBonusVnd ?? 0));

    const settlementVnd = surcharge + drinks - (fish + prize);
    if (settlementVnd > 0) {
        return {
            settlementVnd,
            absAmountVnd: settlementVnd,
            direction: "COLLECT_MORE",
            transactionType: "THU_PHAT_SINH",
        };
    }
    if (settlementVnd < 0) {
        return {
            settlementVnd,
            absAmountVnd: Math.abs(settlementVnd),
            direction: "PAY_CUSTOMER",
            transactionType: "CHI_TRA_CA",
        };
    }
    return {
        settlementVnd: 0,
        absAmountVnd: 0,
        direction: "EVEN",
        transactionType: null,
    };
}

function formatVndFull(vnd: number): string {
    return `${new Intl.NumberFormat("vi-VN").format(Math.max(0, Math.trunc(vnd)))}đ`;
}

/**
 * Tạo câu giải thích trực quan cho khung Xem trước Phụ thu (Live Preview) trên Pop-up cân cá.
 */
export function buildLiveSurchargePreviewText(
    calc: SurchargeCalculationResult,
    config: Pick<
        PondPricingConfig,
        "maxFishSurchargeVnd" | "surchargeMode" | "breakEvenThresholdVnd" | "weightThresholdKg"
    >,
): string | null {
    if (!calc.hasFish) return null;
    const maxSurcharge = Math.max(0, Math.trunc(config.maxFishSurchargeVnd));
    if (maxSurcharge === 0) return "Hồ không áp dụng phụ thu có cá (0đ).";

    if (calc.hasTakeHome) {
        return `Khách mang cá về (${calc.takeHomeWeightKg}kg) → Phụ thu ${formatVndFull(calc.surchargeVnd)} (không áp dụng mốc về bờ)`;
    }

    if (config.surchargeMode === "BREAK_EVEN") {
        const breakEven = Math.max(0, Math.trunc(config.breakEvenThresholdVnd));
        if (calc.surchargeVnd === 0) {
            return `Tổng cá: ${formatVndFull(calc.totalSellBackVnd)} → Miễn phụ thu 0đ (Bảo vệ mốc về bờ ${formatK(breakEven)})`;
        }
        if (calc.surchargeVnd < maxSurcharge) {
            return `Tổng cá: ${formatVndFull(calc.totalSellBackVnd)} → Phụ thu giảm còn ${formatVndFull(calc.surchargeVnd)} (Bảo vệ mốc về bờ ${formatK(breakEven)})`;
        }
        return `Tổng cá: ${formatVndFull(calc.totalSellBackVnd)} → Thu đủ phụ thu ${formatVndFull(calc.surchargeVnd)} (chạm trần ${formatK(maxSurcharge)})`;
    }

    if (config.surchargeMode === "WEIGHT_THRESHOLD") {
        const limit = Math.max(0, Number(config.weightThresholdKg) || 0);
        return calc.surchargeVnd > 0
            ? `Tổng ${calc.totalWeightKg}kg > ${limit}kg → Thu đủ phụ thu ${formatVndFull(calc.surchargeVnd)}`
            : `Tổng ${calc.totalWeightKg}kg ≤ ${limit}kg → Miễn phụ thu 0đ`;
    }

    return `Thu thẳng khi có cá → Phụ thu ${formatVndFull(calc.surchargeVnd)}`;
}
