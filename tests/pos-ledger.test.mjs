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
    vm.runInNewContext(code, { exports, module, Intl, Date });
    return module.exports;
}

const ledger = loadTs("src/lib/pos/shift-ledger-core.ts");

test("Phần 1: Báo cáo giao ca CHỈ cộng trừ từ ShiftTransaction theo đúng shiftId (không trùng vé vắt qua 2 ca)", () => {
    const txs = [
        // Ca 1: Khách A mở vé 320k tiền mặt
        { shiftId: "shift-1", type: "THU_VE", paymentMethod: "CASH", amountVnd: 320_000 },
        // Ca 1: Khách B mở vé 320k chuyển khoản
        { shiftId: "shift-1", type: "THU_VE", paymentMethod: "BANK_TRANSFER", amountVnd: 320_000 },
        // Ca 1: Chi vặt mua đá 50k tiền mặt
        { shiftId: "shift-1", type: "CHI_VAT", paymentMethod: "CASH", amountVnd: 50_000, category: "ICE_SUPPLIES" },
        // Ca 2: Khách A (mở vé từ Ca 1!) ngồi sang Ca 2 -> thu phát sinh nước 40k TM & chi trả cá 300k TM
        { shiftId: "shift-2", type: "THU_PHAT_SINH", paymentMethod: "CASH", amountVnd: 40_000 },
        { shiftId: "shift-2", type: "CHI_TRA_CA", paymentMethod: "CASH", amountVnd: 300_000 },
        // Ca 2: Hủy vé hoàn tiền 280k tiền mặt (vé mở từ Ca 1)
        { shiftId: "shift-2", type: "HOAN_HUY_VE", paymentMethod: "CASH", amountVnd: 280_000 },
        // Ca 2: Nhân viên ứng lương 200k tiền mặt
        { shiftId: "shift-2", type: "CHI_VAT", paymentMethod: "CASH", amountVnd: 200_000, category: "STAFF_ADVANCE", staffUserId: "u-staff" },
    ];

    // Ca 1 với quỹ đầu ca 500k
    const s1 = ledger.summarizeShiftTransactions("shift-1", txs, 500_000);
    assert.equal(s1.cashInTotalVnd, 320_000);
    assert.equal(s1.cashChiVatVnd, 50_000);
    assert.equal(s1.expectedCashBalanceVnd, 500_000 + 320_000 - 50_000);
    assert.equal(s1.transferInTotalVnd, 320_000);
    assert.equal(s1.transferNetVnd, 320_000);
    assert.equal(s1.netRevenueVnd, 640_000);

    // Ca 2 với quỹ đầu ca 770k (tiền để lại két từ Ca 1): KHÔNG bị cộng lại 320k vé Ca 1!
    const s2 = ledger.summarizeShiftTransactions("shift-2", txs, 770_000);
    assert.equal(s2.totalThuVeVnd, 0);
    assert.equal(s2.cashThuPhatSinhVnd, 40_000);
    assert.equal(s2.cashChiTraCaVnd, 300_000);
    assert.equal(s2.cashHoanHuyVeVnd, 280_000);
    assert.equal(s2.cashChiVatVnd, 200_000);
    assert.equal(s2.totalStaffAdvanceVnd, 200_000);
    assert.equal(s2.totalChiVatExcludingAdvanceVnd, 0);
    assert.equal(s2.expectedCashBalanceVnd, 770_000 + 40_000 - 300_000 - 280_000 - 200_000);
});

test("Phần 1: vnMonthKey chuẩn UTC+7", () => {
    // 2026-12-31T18:00:00Z = 2027-01-01 01:00 UTC+7
    assert.equal(ledger.vnMonthKey(new Date("2026-12-31T18:00:00Z")), "2027-01");
});
