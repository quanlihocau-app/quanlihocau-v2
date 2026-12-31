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

test("Phần 2: Kiểu 2 (Bảo vệ mốc về bờ) khớp 100% 4 ví dụ kiểm chuẩn (giá cá 60k/kg, mốc 300k, phụ thu tối đa 200k)", () => {
    // 4kg (240k) -> Phụ thu 0đ -> Khách nhận 240k
    const r4 = engine.calculateFishSurcharge(
        [{ weightKg: 4, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r4.totalSellBackVnd, 240_000);
    assert.equal(r4.surchargeVnd, 0);

    // 7kg (420k) -> Phụ thu 120k -> Khách nhận đúng 300k
    const r7 = engine.calculateFishSurcharge(
        [{ weightKg: 7, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r7.totalSellBackVnd, 420_000);
    assert.equal(r7.surchargeVnd, 120_000);
    assert.equal(r7.totalSellBackVnd - r7.surchargeVnd, 300_000);
    assert.match(r7.explain, /Gốc 200k - Giảm 80k về bờ 300k/);

    // 8kg (480k) -> Phụ thu 180k -> Khách nhận đúng 300k
    const r8 = engine.calculateFishSurcharge(
        [{ weightKg: 8, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r8.totalSellBackVnd, 480_000);
    assert.equal(r8.surchargeVnd, 180_000);
    assert.equal(r8.totalSellBackVnd - r8.surchargeVnd, 300_000);

    // 10kg (600k) -> Phụ thu 200k -> Khách nhận 400k
    const r10 = engine.calculateFishSurcharge(
        [{ weightKg: 10, pricePerKg: 60_000, disposition: "SELL_BACK" }],
        breakEvenCfg,
    );
    assert.equal(r10.totalSellBackVnd, 600_000);
    assert.equal(r10.surchargeVnd, 200_000);
    assert.equal(r10.totalSellBackVnd - r10.surchargeVnd, 400_000);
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
