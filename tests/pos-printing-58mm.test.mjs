import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadTs(path, customModules = {}) {
    const code = ts.transpileModule(fs.readFileSync(path, "utf8"), {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
        },
    }).outputText;
    const exports = {};
    const module = { exports };
    vm.runInNewContext(code, {
        exports,
        module,
        require: (id) => {
            if (id in customModules) return customModules[id];
            throw new Error(`Unexpected import: ${id}`);
        },
        Intl,
        Date,
        Uint8Array,
        TextEncoder,
    });
    return module.exports;
}

const escpos = loadTs("src/lib/printing/escpos.ts");
const renderer = loadTs("src/lib/printing/canvas-bitmap-renderer.ts", {
    "@/lib/printing/escpos": escpos,
});

test("Phần 8: Mẫu 1 (Phiếu Thanh Toán Trả Cần) ẩn dòng 0đ, hiện giải thích phụ thu và đổi TRẢ LẠI KHÁCH / KHÁCH ĐÓNG THÊM", () => {
    const linesPayCustomer = renderer.buildCheckoutSlipLines({
        lakeName: "Hồ Câu Minh Phát",
        hutName: "Ô 05",
        customerName: "Anh Hùng",
        cashierName: "NV Lan",
        printedAt: "2026-12-31T10:00:00.000Z",
        baseTicketPaidVnd: 320_000,
        extensionPaidVnd: 0, // phải tự ẩn!
        drinksAndBaitVnd: 40_000,
        surchargeActualVnd: 120_000,
        surchargeExplain: "Gốc 200k - Giảm 80k về bờ 300k",
        fishSellBackVnd: 420_000,
        fishWeightKg: 7,
        prizeBonusVnd: 0, // phải tự ẩn!
        settlementVnd: -260_000,
    });

    assert.equal(linesPayCustomer.some((l) => l.left === "Tiền nối ca"), false);
    assert.equal(linesPayCustomer.some((l) => l.left === "Tiền thưởng giải"), false);
    assert.equal(linesPayCustomer.some((l) => l.text?.includes("Gốc 200k - Giảm 80k")), true);
    const totalBox = linesPayCustomer.find((l) => l.kind === "total-box");
    assert.equal(totalBox?.left, "TRẢ LẠI KHÁCH");
    assert.equal(totalBox?.right, "260.000đ");

    const linesCollect = renderer.buildCheckoutSlipLines({
        lakeName: "Hồ Câu Minh Phát",
        hutName: "Ô 08",
        customerName: "Anh Nam",
        cashierName: "NV Lan",
        printedAt: "2026-12-31T10:00:00.000Z",
        baseTicketPaidVnd: 320_000,
        extensionPaidVnd: 0,
        drinksAndBaitVnd: 50_000,
        surchargeActualVnd: 200_000,
        fishSellBackVnd: 0,
        settlementVnd: 250_000,
    });
    const collectBox = linesCollect.find((l) => l.kind === "total-box");
    assert.equal(collectBox?.left, "KHÁCH ĐÓNG THÊM");
    assert.equal(collectBox?.right, "250.000đ");
});

test("Phần 8: Mẫu 2 (Phiếu Báo Cáo Giao Ca) đủ 4 khối, NỘP CHỦ HỒ và 4 dòng ký tên", () => {
    const lines = renderer.buildShiftReportSlipLines({
        lakeName: "Hồ Câu Minh Phát",
        staffName: "NV Lan",
        shiftStart: "2026-12-31T00:00:00.000Z",
        shiftEnd: "2026-12-31T06:00:00.000Z",
        openingFloatVnd: 500_000,
        cashInTotalVnd: 2_000_000,
        cashChiTraCaVnd: 300_000,
        cashChiVatVnd: 50_000,
        cashHoanHuyVeVnd: 0,
        expectedCashVnd: 2_150_000,
        actualCashVnd: 2_150_000,
        cashDifferenceVnd: 0,
        transferInVnd: 640_000,
        transferOutVnd: 0,
        transferNetVnd: 640_000,
        pettyCashItems: [{ reason: "Mua đá cây", amountVnd: 50_000 }],
        keepForNextShiftVnd: 500_000,
        ownerRemittanceVnd: 1_650_000,
    });

    assert.equal(lines.some((l) => l.text === "1. KÉT TIỀN MẶT"), true);
    assert.equal(lines.some((l) => l.text === "2. CHUYỂN KHOẢN ĐỐI CHIẾU"), true);
    assert.equal(lines.some((l) => l.text?.startsWith("3. CHI TIẾT CHI VẶT")), true);
    assert.equal(lines.some((l) => l.text === "4. BÀN GIAO TIỀN MẶT"), true);
    assert.equal(lines.some((l) => l.left === "Hoàn hủy vé TM"), false); // ẩn dòng 0đ
    const totalBox = lines.find((l) => l.kind === "total-box");
    assert.equal(totalBox?.left, "NỘP CHỦ HỒ");
    assert.equal(lines.filter((l) => l.kind === "spacer").length, 4);
});

test("Phần 8: EscPosBuilder.rasterBitmap sinh đúng header lệnh GS v 0 chuẩn PT-210", () => {
    const b = new escpos.EscPosBuilder(32);
    const bytes = b.rasterBitmap(48, 2, new Uint8Array(96)).build();
    // Sau ESC @ (0x1b, 0x40) là GS v 0 0 xL xH yL yH = 0x1d 0x76 0x30 0x00 48 0 2 0
    assert.equal(bytes[2], 0x1d);
    assert.equal(bytes[3], 0x76);
    assert.equal(bytes[4], 0x30);
    assert.equal(bytes[5], 0x00);
    assert.equal(bytes[6], 48);
    assert.equal(bytes[8], 2);
});
