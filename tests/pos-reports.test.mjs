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
    vm.runInNewContext(code, { exports, module });
    return module.exports;
}

const reports = loadTs("src/lib/pos/reports-engine.ts");

test("Phần 6: 3 Chỉ số Tổng quan & P&L cuối tháng loại trừ Ứng lương và tính đúng 3 chỉ số sức khỏe hồ", () => {
    const txs = [
        // 10 vé x 320k = 3,200,000đ
        { shiftId: "s1", type: "THU_VE", paymentMethod: "CASH", amountVnd: 3_200_000 },
        // Nối ca 640,000đ
        { shiftId: "s1", type: "THU_NOI_CA", paymentMethod: "BANK_TRANSFER", amountVnd: 640_000 },
        // Phát sinh nước/mồi/phụ thu 1,160,000đ -> Tổng thu gộp = 5,000,000đ
        { shiftId: "s1", type: "THU_PHAT_SINH", paymentMethod: "CASH", amountVnd: 1_160_000 },
        // Hoàn hủy vé 200,000đ -> Doanh thu thuần = 4,800,000đ
        { shiftId: "s1", type: "HOAN_HUY_VE", paymentMethod: "CASH", amountVnd: 200_000 },
        // Chi trả cá 1,440,000đ -> Tỷ lệ trả cá = 1,440,000 / 4,800,000 = 30.0%
        { shiftId: "s1", type: "CHI_TRA_CA", paymentMethod: "CASH", amountVnd: 1_440_000 },
        // Chi vặt mua đá 150,000đ
        { shiftId: "s1", type: "CHI_VAT", paymentMethod: "CASH", amountVnd: 150_000, category: "ICE_SUPPLIES" },
        // Nhân viên ứng lương 500,000đ (trừ két tiền mặt nhưng KHÔNG tính trùng vào chi phí vận hành P&L!)
        { shiftId: "s1", type: "CHI_VAT", paymentMethod: "CASH", amountVnd: 500_000, category: "STAFF_ADVANCE", staffUserId: "u1" },
    ];

    const overview = reports.calculateOverview3Metrics(txs);
    assert.equal(overview.netRevenueVnd, 4_800_000);
    assert.equal(overview.totalPayoutVnd, 1_440_000);
    assert.equal(overview.pettyCashTotalVnd, 650_000);
    assert.equal(overview.staffAdvanceTotalVnd, 500_000);
    assert.equal(overview.pettyCashExcludingAdvanceVnd, 150_000);
    assert.equal(overview.netCashFlowVnd, 4_800_000 - 1_440_000 - 650_000);

    const pnl = reports.calculateMonthlyPnL({
        overview,
        fishRestockVnd: 1_000_000,
        drinksBaitRestockVnd: 200_000,
        staffSalaryTotalVnd: 800_000, // đã bao gồm tổng lương (500k ứng sẽ trừ khi phát lương)
        fixedOverheadVnd: 300_000,
        fishStockKg: 200,
        fishStockAvgCostPerKg: 50_000,
        totalTicketsCount: 10,
        ticketsWithFishCount: 6,
    });

    // Chi phí vận hành = 1,000k + 200k + 800k + 150k (đã loại trừ 500k ứng lương) + 300k = 2,450,000đ
    assert.equal(pnl.operatingExpensesTotalVnd, 2_450_000);
    // Lợi nhuận ròng = 4,800,000 - 1,440,000 - 2,450,000 = 910,000đ
    assert.equal(pnl.netProfitVnd, 910_000);
    // Giá trị cá tồn ước tính = 200kg * 50,000đ = 10,000,000đ
    assert.equal(pnl.estimatedFishInventoryValueVnd, 10_000_000);
    // 3 chỉ số sức khỏe
    assert.equal(pnl.payoutRatioPercent, 30);
    assert.equal(pnl.catchRatePercent, 60);
    assert.equal(pnl.avgRevenuePerTicketVnd, 480_000);
});
