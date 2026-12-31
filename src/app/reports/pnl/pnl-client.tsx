"use client";

import { useCallback, useEffect, useState } from "react";
import { MobileAppHeader } from "@/components/layout/mobile-app-header";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";

interface PnlPayload {
    monthKey: string;
    overview: {
        netRevenueVnd: number;
        grossRevenueVnd: number;
        refundCancelledVnd: number;
        totalPayoutVnd: number;
        netCashFlowVnd: number;
        pettyCashTotalVnd: number;
        pettyCashExcludingAdvanceVnd: number;
        staffAdvanceTotalVnd: number;
    };
    costs: {
        fishRestockVnd: number;
        drinksBaitRestockVnd: number;
        staffSalaryTotalVnd: number;
        fixedOverheadVnd: number;
        note: string | null;
    };
    pnl: {
        netRevenueVnd: number;
        totalPayoutVnd: number;
        operatingExpensesTotalVnd: number;
        netProfitVnd: number;
        estimatedFishInventoryValueVnd: number;
        payoutRatioPercent: number;
        catchRatePercent: number;
        avgRevenuePerTicketVnd: number;
    };
    fishInventory: {
        fishStockKg: number;
        fishStockAvgCostPerKg: number;
        estimatedValueVnd: number;
    };
    staffAdvances: Array<{
        staffUserId: string;
        staffName: string;
        totalAdvanceVnd: number;
    }>;
}

function formatVnd(n: number): string {
    return new Intl.NumberFormat("vi-VN").format(Math.round(n)) + " ₫";
}

function currentMonthKey(): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Ho_Chi_Minh",
        year: "numeric",
        month: "2-digit",
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === "year")?.value ?? "2026";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    return `${y}-${m}`;
}

export function PnlReportClient({ lakeName }: { lakeName: string }) {
    const [monthKey, setMonthKey] = useState(currentMonthKey);
    const [data, setData] = useState<PnlPayload | null>(null);
    const [loading, setLoading] = useState(true);
    const [fishRestockVnd, setFishRestockVnd] = useState(0);
    const [drinksBaitRestockVnd, setDrinksBaitRestockVnd] = useState(0);
    const [staffSalaryTotalVnd, setStaffSalaryTotalVnd] = useState(0);
    const [fixedOverheadVnd, setFixedOverheadVnd] = useState(0);
    const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

    const loadPnl = useCallback(async (targetMonth: string) => {
        const res = await fetch(`/api/reports/pnl?month=${encodeURIComponent(targetMonth)}`, {
            cache: "no-store",
        });
        if (res.ok) {
            const json = (await res.json()) as PnlPayload;
            setData(json);
            setFishRestockVnd(json.costs.fishRestockVnd);
            setDrinksBaitRestockVnd(json.costs.drinksBaitRestockVnd);
            setStaffSalaryTotalVnd(json.costs.staffSalaryTotalVnd);
            setFixedOverheadVnd(json.costs.fixedOverheadVnd);
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        let cancelled = false;
        fetch(`/api/reports/pnl?month=${encodeURIComponent(monthKey)}`, { cache: "no-store" })
            .then((res) => (res.ok ? res.json() : null))
            .then((json: PnlPayload | null) => {
                if (cancelled || !json) return;
                setData(json);
                setFishRestockVnd(json.costs.fishRestockVnd);
                setDrinksBaitRestockVnd(json.costs.drinksBaitRestockVnd);
                setStaffSalaryTotalVnd(json.costs.staffSalaryTotalVnd);
                setFixedOverheadVnd(json.costs.fixedOverheadVnd);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [monthKey]);

    async function handleSaveCosts(reason: string) {
        setSaving(true);
        setSaveError(null);
        setSaveSuccess(null);
        try {
            const res = await fetch("/api/reports/pnl", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    monthKey,
                    fishRestockVnd,
                    drinksBaitRestockVnd,
                    staffSalaryTotalVnd,
                    fixedOverheadVnd,
                    reason,
                }),
            });
            const json = await res.json();
            if (!res.ok) {
                setSaveError(json.error || "Không lưu được chi phí tháng.");
                return;
            }
            setConfirmSaveOpen(false);
            setSaveSuccess(json.message || "Đã cập nhật chi phí tháng.");
            await loadPnl(monthKey);
        } catch {
            setSaveError("Lỗi kết nối mạng.");
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="min-h-screen bg-[#F8FAF8] pb-28 text-[#111827] font-sans">
            <MobileAppHeader lakeName={lakeName} roleBadge="Lời / Lỗ" />

            <main className="mx-auto max-w-2xl px-4 py-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h1 className="font-serif text-2xl font-bold text-[#111827]">
                            Báo cáo 3 Chỉ số &amp; Lời/Lỗ Tháng
                        </h1>
                        <p className="text-xs text-[#4B5563]">
                            Chỉ hiển thị với Chủ hồ · Số liệu từ Sổ Giao Dịch chuẩn (VNĐ)
                        </p>
                    </div>
                    <input
                        type="month"
                        value={monthKey}
                        onChange={(e) => {
                            setLoading(true);
                            setMonthKey(e.target.value);
                        }}
                        className="h-12 rounded-lg border border-[#E5E7EB] bg-white px-3 text-sm font-bold text-[#111827]"
                    />
                </div>

                {loading || !data ? (
                    <div className="rounded-xl border border-[#E5E7EB] bg-white p-8 text-center text-sm text-[#4B5563]">
                        Đang tổng hợp số liệu tháng {monthKey}...
                    </div>
                ) : (
                    <>
                        {/* 3 Chỉ số Tổng quan */}
                        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="rounded-xl border border-[#E5E7EB] bg-white p-4">
                                <p className="text-xs font-bold uppercase text-[#4B5563]">
                                    1. Doanh Thu Thuần
                                </p>
                                <p className="mt-1 font-serif text-2xl font-bold tabular-nums text-[#166534]">
                                    {formatVnd(data.overview.netRevenueVnd)}
                                </p>
                                <p className="mt-1 text-xs text-[#4B5563]">
                                    Đã trừ hoàn hủy {formatVnd(data.overview.refundCancelledVnd)}
                                </p>
                            </div>

                            <div className="rounded-xl border border-[#E5E7EB] bg-white p-4">
                                <p className="text-xs font-bold uppercase text-[#4B5563]">
                                    2. Chi Trả Khách (Cá)
                                </p>
                                <p className="mt-1 font-serif text-2xl font-bold tabular-nums text-[#B91C1C]">
                                    {formatVnd(data.overview.totalPayoutVnd)}
                                </p>
                                <p className="mt-1 text-xs text-[#4B5563]">
                                    Mua lại cá &amp; thưởng giải
                                </p>
                            </div>

                            <div className="rounded-xl border border-[#1B3B2B] bg-[#E8F0EC] p-4">
                                <p className="text-xs font-bold uppercase text-[#1B3B2B]">
                                    3. Thực Thu / Kết Két
                                </p>
                                <p className="mt-1 font-serif text-2xl font-bold tabular-nums text-[#1B3B2B]">
                                    {formatVnd(data.overview.netCashFlowVnd)}
                                </p>
                                <p className="mt-1 text-xs text-[#1B3B2B]">
                                    Đã trừ chi vặt {formatVnd(data.overview.pettyCashTotalVnd)}
                                </p>
                            </div>
                        </section>

                        {/* 3 Chỉ số sức khỏe hồ kèm thanh tiến trình trực quan */}
                        <section className="rounded-xl border border-[#E5E7EB] bg-white p-4 space-y-3.5">
                            <h2 className="text-sm font-bold uppercase tracking-wide text-[#4B5563]">
                                Sức khỏe vận hành hồ câu
                            </h2>
                            <div className="space-y-3">
                                <div className="space-y-1">
                                    <div className="flex items-center justify-between text-sm">
                                        <span className="font-semibold text-[#111827]">Tỷ lệ trả cá (Payout / Doanh thu)</span>
                                        <span className="font-bold tabular-nums text-[#111827]">{data.pnl.payoutRatioPercent}%</span>
                                    </div>
                                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5E7EB]">
                                        <div
                                            className={`h-full rounded-full transition-all ${
                                                data.pnl.payoutRatioPercent > 60
                                                    ? "bg-[#B91C1C]"
                                                    : data.pnl.payoutRatioPercent > 40
                                                    ? "bg-amber-500"
                                                    : "bg-[#15803D]"
                                            }`}
                                            style={{ width: `${Math.min(100, Math.max(0, data.pnl.payoutRatioPercent))}%` }}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-1">
                                    <div className="flex items-center justify-between text-sm">
                                        <span className="font-semibold text-[#111827]">Tỷ lệ khách có cá</span>
                                        <span className="font-bold tabular-nums text-[#111827]">{data.pnl.catchRatePercent}%</span>
                                    </div>
                                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5E7EB]">
                                        <div
                                            className="h-full rounded-full bg-[#1B3B2B] transition-all"
                                            style={{ width: `${Math.min(100, Math.max(0, data.pnl.catchRatePercent))}%` }}
                                        />
                                    </div>
                                </div>

                                <div className="space-y-1">
                                    <div className="flex items-center justify-between text-sm">
                                        <span className="font-semibold text-[#111827]">Doanh thu trung bình / vé</span>
                                        <span className="font-bold tabular-nums text-[#166534]">
                                            {formatVnd(data.pnl.avgRevenuePerTicketVnd)}
                                        </span>
                                    </div>
                                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5E7EB]">
                                        <div
                                            className="h-full rounded-full bg-[#15803D] transition-all"
                                            style={{
                                                width: `${Math.min(100, Math.max(0, Math.round((data.pnl.avgRevenuePerTicketVnd / 600_000) * 100)))}%`,
                                            }}
                                        />
                                    </div>
                                </div>
                            </div>
                        </section>

                        {/* Báo cáo Lợi nhuận cuối tháng (P&L) */}
                        <section className="rounded-xl border border-[#E5E7EB] bg-white overflow-hidden">
                            <div className="border-b border-[#E5E7EB] bg-[#F8FAF8] px-5 py-3.5">
                                <h2 className="font-serif text-lg font-bold text-[#111827]">
                                    Lợi nhuận ròng tháng {monthKey} (P&amp;L)
                                </h2>
                            </div>
                            <div className="divide-y divide-[#E5E7EB] px-5 text-sm">
                                <div className="flex justify-between py-3">
                                    <span className="text-[#4B5563]">Doanh Thu Thuần</span>
                                    <span className="font-bold tabular-nums text-[#166534]">
                                        +{formatVnd(data.pnl.netRevenueVnd)}
                                    </span>
                                </div>
                                <div className="flex justify-between py-3">
                                    <span className="text-[#4B5563]">Chi Trả Khách (Thu mua cá)</span>
                                    <span className="font-bold tabular-nums text-[#B91C1C]">
                                        −{formatVnd(data.pnl.totalPayoutVnd)}
                                    </span>
                                </div>
                                <div className="flex justify-between py-3">
                                    <span className="text-[#4B5563]">
                                        Chi vặt vận hành (đã loại trừ ứng lương {formatVnd(data.overview.staffAdvanceTotalVnd)})
                                    </span>
                                    <span className="font-bold tabular-nums text-[#B91C1C]">
                                        −{formatVnd(data.overview.pettyCashExcludingAdvanceVnd)}
                                    </span>
                                </div>
                                <div className="flex justify-between py-3">
                                    <span className="text-[#4B5563]">Tổng chi phí vận hành tháng</span>
                                    <span className="font-bold tabular-nums text-[#B91C1C]">
                                        −{formatVnd(data.pnl.operatingExpensesTotalVnd)}
                                    </span>
                                </div>
                                <div
                                    className={`-mx-5 flex items-center justify-between px-5 py-4 ${
                                        data.pnl.netProfitVnd >= 0
                                            ? "bg-[#E8F0EC] text-[#166534]"
                                            : "bg-red-50 text-[#B91C1C]"
                                    }`}
                                >
                                    <span className="text-base font-bold">LỢI NHUẬN RÒNG THÁNG</span>
                                    <span className="font-serif text-2xl font-bold tabular-nums">
                                        {formatVnd(data.pnl.netProfitVnd)}
                                    </span>
                                </div>
                                <div className="flex items-center justify-between py-3.5 bg-amber-50/70 -mx-5 px-5">
                                    <div>
                                        <p className="text-sm font-bold text-[#92400E]">
                                            Giá trị cá tồn ước tính dưới hồ
                                        </p>
                                        <p className="text-xs text-[#92400E]">
                                            {data.fishInventory.fishStockKg} kg × {formatVnd(data.fishInventory.fishStockAvgCostPerKg)}/kg (tránh hiểu nhầm lỗ ảo khi mới thả cá)
                                        </p>
                                    </div>
                                    <span className="font-serif text-lg font-bold tabular-nums text-[#92400E]">
                                        {formatVnd(data.fishInventory.estimatedValueVnd)}
                                    </span>
                                </div>
                            </div>
                        </section>

                        {/* Danh sách Nhân viên ứng lương cần trừ cuối tháng */}
                        {data.staffAdvances.length > 0 && (
                            <section className="rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-3">
                                <h3 className="font-serif text-base font-bold text-[#111827]">
                                    Nhân viên ứng lương trong tháng (trừ khi phát lương)
                                </h3>
                                <div className="divide-y divide-[#E5E7EB]">
                                    {data.staffAdvances.map((adv) => (
                                        <div
                                            key={adv.staffUserId}
                                            className="flex items-center justify-between py-2.5 text-sm"
                                        >
                                            <span className="font-semibold text-[#111827]">
                                                {adv.staffName}
                                            </span>
                                            <span className="font-bold tabular-nums text-[#B91C1C]">
                                                {formatVnd(adv.totalAdvanceVnd)}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </section>
                        )}

                        {/* Nhập chi phí vận hành tháng */}
                        <section className="rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-4">
                            <h3 className="font-serif text-lg font-bold text-[#111827]">
                                Nhập chi phí vận hành tháng {monthKey}
                            </h3>
                            {saveSuccess && (
                                <p className="rounded-lg bg-[#E8F0EC] px-3.5 py-2.5 text-xs font-bold text-[#166534]">
                                    ✓ {saveSuccess}
                                </p>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <label className="space-y-1">
                                    <span className="block text-sm font-semibold">Nhập cá mới (VNĐ)</span>
                                    <input
                                        type="number"
                                        value={fishRestockVnd}
                                        onChange={(e) => setFishRestockVnd(Math.max(0, Number(e.target.value) || 0))}
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="block text-sm font-semibold">Nhập nước / mồi (VNĐ)</span>
                                    <input
                                        type="number"
                                        value={drinksBaitRestockVnd}
                                        onChange={(e) => setDrinksBaitRestockVnd(Math.max(0, Number(e.target.value) || 0))}
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="block text-sm font-semibold">Tổng lương NV (VNĐ)</span>
                                    <input
                                        type="number"
                                        value={staffSalaryTotalVnd}
                                        onChange={(e) => setStaffSalaryTotalVnd(Math.max(0, Number(e.target.value) || 0))}
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold"
                                    />
                                </label>
                                <label className="space-y-1">
                                    <span className="block text-sm font-semibold">Chi phí cố định (Mặt bằng, điện...)</span>
                                    <input
                                        type="number"
                                        value={fixedOverheadVnd}
                                        onChange={(e) => setFixedOverheadVnd(Math.max(0, Number(e.target.value) || 0))}
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold"
                                    />
                                </label>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setSaveError(null);
                                    setConfirmSaveOpen(true);
                                }}
                                className="min-h-14 w-full rounded-lg bg-[#1B3B2B] px-5 text-base font-bold text-white cursor-pointer"
                            >
                                Lưu chi phí vận hành tháng
                            </button>
                        </section>
                    </>
                )}
            </main>

            <ReasonConfirmModal
                isOpen={confirmSaveOpen}
                actionType="edit"
                title={`Xác nhận lưu chi phí tháng ${monthKey}`}
                description="Cập nhật số liệu chi phí vận hành để tính lại Lợi nhuận ròng (P&L)."
                confirmLabel="Đồng ý lưu"
                isLoading={saving}
                error={saveError}
                onCancel={() => setConfirmSaveOpen(false)}
                onConfirm={handleSaveCosts}
            />

            <MobileBottomNav />
        </div>
    );
}
