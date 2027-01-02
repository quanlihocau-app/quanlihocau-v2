import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadTs(path) {
    const code = ts.transpileModule(fs.readFileSync(path, "utf8"), {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
    }).outputText;
    const exports = {};
    const module = { exports };
    vm.runInNewContext(code, { exports, module, Intl });
    return module.exports;
}

const engine = loadTs("src/lib/pos/surcharge-engine.ts");

const breakEvenCfg = {
    maxFishSurchargeVnd: 200_000,
    surchargeMode: "BREAK_EVEN",
    breakEvenThresholdVnd: 300_000,
    weightThresholdKg: 3,
};

test("Phần 2: 6 ví dụ kiểm chuẩn bắt buộc (Vé 320k, Giá cá 60k/kg, Phụ thu tối đa 200k, Mốc về bờ 300k)", () => {
    // 1. Cá 4kg (240k - Bán lại) -> Phụ thu: 0đ | Tiền trả khách: 240,000đ
    const r4 = engine.calculateFishSurcharge(
        [{ weightKg: 4, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r4.totalSellBackVnd, 240_000);
    assert.equal(r4.surchargeVnd, 0);
    const s4 = engine.calculateCheckoutSettlement({
        surchargeActualVnd: r4.surchargeVnd,
        drinksAndBaitVnd: 0,
        totalSellBackFishVnd: r4.totalSellBackVnd,
    });
    assert.equal(s4.direction, "PAY_CUSTOMER");
    assert.equal(s4.absAmountVnd, 240_000);

    // 2. Cá 7kg (420k - Bán lại) -> Phụ thu: 120,000đ (giảm 80k) | Tiền trả khách: 300,000đ
    const r7 = engine.calculateFishSurcharge(
        [{ weightKg: 7, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r7.totalSellBackVnd, 420_000);
    assert.equal(r7.surchargeVnd, 120_000);
    assert.match(r7.explain, /Gốc 200k - Giảm 80k về bờ 300k/);
    const s7 = engine.calculateCheckoutSettlement({
        surchargeActualVnd: r7.surchargeVnd,
        drinksAndBaitVnd: 0,
        totalSellBackFishVnd: r7.totalSellBackVnd,
    });
    assert.equal(s7.direction, "PAY_CUSTOMER");
    assert.equal(s7.absAmountVnd, 300_000);
    assert.match(
        engine.buildLiveSurchargePreviewText(r7, breakEvenCfg),
        /420\.000đ.*120\.000đ.*300k/,
    );

    // 3. Cá 8kg (480k - Bán lại) -> Phụ thu: 180,000đ (giảm 20k) | Tiền trả khách: 300,000đ
    const r8 = engine.calculateFishSurcharge(
        [{ weightKg: 8, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r8.totalSellBackVnd, 480_000);
    assert.equal(r8.surchargeVnd, 180_000);
    assert.match(r8.explain, /Gốc 200k - Giảm 20k về bờ 300k/);
    const s8 = engine.calculateCheckoutSettlement({
        surchargeActualVnd: r8.surchargeVnd,
        drinksAndBaitVnd: 0,
        totalSellBackFishVnd: r8.totalSellBackVnd,
    });
    assert.equal(s8.direction, "PAY_CUSTOMER");
    assert.equal(s8.absAmountVnd, 300_000);

    // 4. 2 con 4kg cộng dồn (Tổng 480k - Bán lại) -> Phụ thu: 180,000đ | Tiền trả khách: 300,000đ
    const r2x4 = engine.calculateFishSurcharge(
        [
            { weightKg: 4, pricePerKg: 60_000, disposition: "SELL_BACK" },
            { weightKg: 4, pricePerKg: 60_000, disposition: "SELL_BACK" },
        ],
        breakEvenCfg,
    );
    assert.equal(r2x4.totalWeightKg, 8);
    assert.equal(r2x4.totalSellBackVnd, 480_000);
    assert.equal(r2x4.surchargeVnd, 180_000);
    const s2x4 = engine.calculateCheckoutSettlement({
        surchargeActualVnd: r2x4.surchargeVnd,
        drinksAndBaitVnd: 0,
        totalSellBackFishVnd: r2x4.totalSellBackVnd,
    });
    assert.equal(s2x4.direction, "PAY_CUSTOMER");
    assert.equal(s2x4.absAmountVnd, 300_000);

    // 5. Cá 10kg (600k - Bán lại) -> Phụ thu: 200,000đ (chạm trần) | Tiền trả khách: 400,000đ
    const r10 = engine.calculateFishSurcharge(
        [{ weightKg: 10, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r10.totalSellBackVnd, 600_000);
    assert.equal(r10.surchargeVnd, 200_000);
    const s10 = engine.calculateCheckoutSettlement({
        surchargeActualVnd: r10.surchargeVnd,
        drinksAndBaitVnd: 0,
        totalSellBackFishVnd: r10.totalSellBackVnd,
    });
    assert.equal(s10.direction, "PAY_CUSTOMER");
    assert.equal(s10.absAmountVnd, 400_000);

    // 6. Cá 6kg (Khách mang về) -> Phụ thu: 200,000đ | Tiền thu cá: 0đ | Khách đóng thêm: 200,000đ
    const rTakeHome = engine.calculateFishSurcharge(
        [{ weightKg: 6, pricePerKg: 60_000, disposition: "TAKE_HOME" }],
        breakEvenCfg,
    );
    assert.equal(rTakeHome.hasTakeHome, true);
    assert.equal(rTakeHome.totalSellBackVnd, 0);
    assert.equal(rTakeHome.surchargeVnd, 200_000);
    const sTakeHome = engine.calculateCheckoutSettlement({
        surchargeActualVnd: rTakeHome.surchargeVnd,
        drinksAndBaitVnd: 0,
        totalSellBackFishVnd: rTakeHome.totalSellBackVnd,
    });
    assert.equal(sTakeHome.direction, "COLLECT_MORE");
    assert.equal(sTakeHome.absAmountVnd, 200_000);
});

test("Phần 2 & 3: Cộng dồn nhiều con cá trong 1 vé chỉ thu phụ thu 1 lần duy nhất", () => {
    const res = engine.calculateFishSurcharge(
        [
            { weightKg: 3, pricePerKg: 60_000, disposition: "SELL_BACK" }, // 180k
            { weightKg: 4, pricePerKg: 60_000, disposition: "SELL_BACK" }, // 240k -> tổng 420k
        ],
        breakEvenCfg,
    );
    assert.equal(res.totalWeightKg, 7);
    assert.equal(res.totalSellBackVnd, 420_000);
    assert.equal(res.surchargeVnd, 120_000);
});

test("Phần 3: Khách mang về -> Tiền thu cá = 0đ, chốt thẳng Phụ thu tối đa (không áp dụng mốc về bờ)", () => {
    const res = engine.calculateFishSurcharge(
        [{ weightKg: 2, pricePerKg: 60_000, disposition: "TAKE_HOME" }],
        breakEvenCfg,
    );
    assert.equal(res.hasTakeHome, true);
    assert.equal(res.takeHomeWeightKg, 2);
    assert.equal(res.totalSellBackVnd, 0);
    assert.equal(res.surchargeVnd, 200_000);
});

test("Phần 2: Kiểu 1 (FLAT) và Kiểu 3 (WEIGHT_THRESHOLD)", () => {
    const flat = engine.calculateFishSurcharge(
        [{ weightKg: 1, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        { ...breakEvenCfg, surchargeMode: "FLAT" },
    );
    assert.equal(flat.surchargeVnd, 200_000);

    const underWeight = engine.calculateFishSurcharge(
        [{ weightKg: 3, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        { ...breakEvenCfg, surchargeMode: "WEIGHT_THRESHOLD", weightThresholdKg: 3 },
    );
    assert.equal(underWeight.surchargeVnd, 0);

    const overWeight = engine.calculateFishSurcharge(
        [{ weightKg: 3.1, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        { ...breakEvenCfg, surchargeMode: "WEIGHT_THRESHOLD", weightThresholdKg: 3 },
    );
    assert.equal(overWeight.surchargeVnd, 200_000);
});

test("Phần 3: Công thức Quyết toán cuối ca (Checkout Settlement) dương -> THU_PHAT_SINH, âm -> CHI_TRA_CA", () => {
    // Khách câu 7kg (420k), phụ thu 120k, uống nước 40k, không thưởng -> (120 + 40) - 420 = -260k -> CHI_TRA_CA 260k
    const payCustomer = engine.calculateCheckoutSettlement({
        surchargeActualVnd: 120_000,
        drinksAndBaitVnd: 40_000,
        totalSellBackFishVnd: 420_000,
        prizeBonusVnd: 0,
    });
    assert.equal(payCustomer.settlementVnd, -260_000);
    assert.equal(payCustomer.direction, "PAY_CUSTOMER");
    assert.equal(payCustomer.transactionType, "CHI_TRA_CA");
    assert.equal(payCustomer.absAmountVnd, 260_000);

    // Khách mang cá về (phụ thu 200k, cá bán lại 0đ), uống nước 50k -> +250k -> THU_PHAT_SINH 250k
    const collectMore = engine.calculateCheckoutSettlement({
        surchargeActualVnd: 200_000,
        drinksAndBaitVnd: 50_000,
        totalSellBackFishVnd: 0,
        prizeBonusVnd: 0,
    });
    assert.equal(collectMore.settlementVnd, 250_000);
    assert.equal(collectMore.direction, "COLLECT_MORE");
    assert.equal(collectMore.transactionType, "THU_PHAT_SINH");
    assert.equal(collectMore.absAmountVnd, 250_000);
});
