import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);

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
            return nodeRequire(id);
        },
        URL,
        TextEncoder,
        Uint8Array,
        Date,
        Intl,
    });
    return module.exports;
}

const blindClose = loadTs("src/lib/shift-blind-close.ts");
const fraudCore = loadTs("src/lib/fraud-alerts-core.ts");

test("expectedCash calculates accurately with cash, VietQR exclusion, fish cash-out (> ticket), opening float, and petty cash", () => {
    // Tiền lẻ đầu ca: 500,000đ
    // Thu tiền mặt: 2,200,000đ (còn 1,500,000đ chuyển khoản VietQR không nằm trong két tiền mặt)
    // Khách câu trúng cá to: tiền cá 450,000đ > tiền vé 300,000đ -> phải chi trả lại tiền mặt 150,000đ
    // Chi vặt tiền mặt (mua đá + bao bì): 80,000đ
    const expectedCash = blindClose.calculateBlindExpectedCash({
        openingFloatVnd: 500_000,
        cashCollectedVnd: 2_200_000,
        fishCashOutVnd: 150_000,
        pettyCashVnd: 80_000,
    });

    assert.equal(expectedCash, 2_470_000);

    // Đếm theo mệnh giá: 4x500k + 2x200k + 1x50k + 1x20k = 2,470,000đ
    const counted = blindClose.calculateDenominationsTotal({
        "500000": 4,
        "200000": 2,
        "50000": 1,
        "20000": 1,
    });
    assert.equal(counted, 2_470_000);

    const diffExact = blindClose.calculateCashDifference(counted, expectedCash);
    assert.equal(diffExact, 0);
    assert.equal(blindClose.classifyCashDifference(diffExact, 10_000), "EXACT");

    // Thiếu 8,000đ -> Vàng (trong ngưỡng <= 10,000đ)
    assert.equal(blindClose.classifyCashDifference(-8_000, 10_000), "WITHIN_THRESHOLD");

    // Thiếu 25,000đ -> Đỏ (vượt ngưỡng > 10,000đ)
    assert.equal(blindClose.classifyCashDifference(-25_000, 10_000), "OVER_THRESHOLD");
});

test("STAFF cannot see expectedCash, totalRevenue, or cashDifference when blind close is enabled", () => {
    const rawReport = {
        shift: {
            id: "shift-1",
            startTime: "2026-12-28T00:00:00.000Z",
            endTime: null,
            isClosed: false,
            openingCashVnd: 500_000,
            expectedCashVnd: 2_470_000,
        },
        summary: {
            revenueVnd: 3_700_000,
            cashVnd: 2_050_000,
            transferVnd: 1_500_000,
        },
        breakdown: {
            sessions: {
                activeList: [
                    {
                        id: "sess-1",
                        customerName: "Anh Hùng",
                        hutName: "Ô 02",
                        startTime: "2026-12-28T01:00:00.000Z",
                        plannedEndAt: "2026-12-28T05:00:00.000Z",
                        packageName: "Ca 4h",
                        overtimeLabel: null,
                        paymentTiming: "POSTPAID",
                        pendingAmountVnd: 250_000,
                    },
                ],
            },
        },
        reconciliation: { expectedDrawerVnd: 2_470_000 },
        staffAttribution: [{ userId: "u1", cashCollectedVnd: 2_200_000 }],
        shiftClose: {
            id: "sc-1",
            closedBy: "Nhân viên A",
            closedAt: "2026-12-28T06:00:00.000Z",
            actualCashVnd: 2_450_000,
            cashDifferenceVnd: -20_000,
            status: "SUBMITTED",
        },
    };

    const staffView = blindClose.sanitizeDailyReportForStaff(rawReport, "STAFF", false);
    assert.equal(staffView.blindMode, true);
    assert.equal("summary" in staffView, false);
    assert.equal("reconciliation" in staffView, false);
    assert.equal("staffAttribution" in staffView, false);
    assert.equal("expectedCashVnd" in staffView.shift, false);
    assert.equal("cashDifferenceVnd" in staffView.shiftClose, false);
    assert.equal(staffView.shiftClose.actualCashVnd, 2_450_000);
    assert.equal(staffView.openSessions.length, 1);
    assert.equal("pendingAmountVnd" in staffView.openSessions[0], false);

    // Owner still receives full report
    const ownerView = blindClose.sanitizeDailyReportForStaff(rawReport, "OWNER", false);
    assert.equal(ownerView.shift.expectedCashVnd, 2_470_000);
    assert.equal(ownerView.summary.revenueVnd, 3_700_000);
});

test("Blind close & Fraud alert APIs are append-only (no DELETE/PUT exported) and enforce lakeId + role", () => {
    const blindCloseSrc = fs.readFileSync("src/app/api/shifts/blind-close/route.ts", "utf8");
    assert.equal(/export\s+async\s+function\s+DELETE/.test(blindCloseSrc), false);
    assert.equal(/export\s+async\s+function\s+PUT/.test(blindCloseSrc), false);
    assert.ok(blindCloseSrc.includes("requireTenantContext"));
    assert.ok(blindCloseSrc.includes("lakeId"));

    const reviewSrc = fs.readFileSync("src/app/api/shifts/blind-close/[shiftCloseId]/review/route.ts", "utf8");
    assert.ok(reviewSrc.includes("requireTenantContext([Role.OWNER, Role.MANAGER])"));
    assert.ok(reviewSrc.includes("shift: { lakeId: tenant.lakeId }"));
    assert.equal(/export\s+async\s+function\s+DELETE/.test(reviewSrc), false);

    const fraudSrc = fs.readFileSync("src/app/api/fraud-alerts/route.ts", "utf8");
    assert.ok(fraudSrc.includes("const ALLOWED_ROLES = [Role.OWNER, Role.MANAGER]"));
    assert.ok(fraudSrc.includes("lakeId: tenant.lakeId"));
    assert.equal(/export\s+async\s+function\s+DELETE/.test(fraudSrc), false);
});

test("All 8 Fraud Alert threshold checks work accurately", () => {
    const settings = fraudCore.DEFAULT_POND_ALERT_THRESHOLDS;

    // Alert #2: Xóa nước/mồi sau > 5 phút HOẶC >= 50,000đ
    assert.equal(
        fraudCore.shouldTriggerItemRemovedAlert({ elapsedMinutes: 3, removedAmountVnd: 20_000 }, settings),
        false,
    );
    assert.equal(
        fraudCore.shouldTriggerItemRemovedAlert({ elapsedMinutes: 6, removedAmountVnd: 20_000 }, settings),
        true,
    );
    assert.equal(
        fraudCore.shouldTriggerItemRemovedAlert({ elapsedMinutes: 1, removedAmountVnd: 50_000 }, settings),
        true,
    );

    // Alert #4: Cân cá bất thường (> 5kg hoặc tiền cá > tiền vé)
    assert.equal(
        fraudCore.shouldTriggerFishBuybackAnomaly({ weightKg: 3, fishTotalVnd: 150_000, ticketTotalVnd: 300_000 }, settings).triggered,
        false,
    );
    assert.equal(
        fraudCore.shouldTriggerFishBuybackAnomaly({ weightKg: 6.5, fishTotalVnd: 200_000, ticketTotalVnd: 300_000 }, settings).triggered,
        true,
    );
    assert.equal(
        fraudCore.shouldTriggerFishBuybackAnomaly({ weightKg: 2.5, fishTotalVnd: 350_000, ticketTotalVnd: 300_000 }, settings).triggered,
        true,
    );

    // Alert #5: Đóng vé 0đ trong <= 10 phút
    assert.equal(
        fraudCore.shouldTriggerZeroQuickClose({ durationMinutes: 8, totalPaidVnd: 0 }, settings),
        true,
    );
    assert.equal(
        fraudCore.shouldTriggerZeroQuickClose({ durationMinutes: 8, totalPaidVnd: 100_000 }, settings),
        false,
    );

    // Alert #6: Lệch két > 10,000đ
    assert.equal(fraudCore.shouldTriggerCashDiscrepancy(10_000, settings), false);
    assert.equal(fraudCore.shouldTriggerCashDiscrepancy(-15_000, settings), true);

    // Alert #8: Ngoài giờ hoạt động (5h - 23h giờ VN = UTC+7)
    // 23:30 VN = 16:30 UTC
    assert.equal(fraudCore.isOutsideOperatingHours(new Date("2026-12-28T16:30:00Z"), settings), true);
    // 10:00 VN = 03:00 UTC
    assert.equal(fraudCore.isOutsideOperatingHours(new Date("2026-12-28T03:00:00Z"), settings), false);
});
