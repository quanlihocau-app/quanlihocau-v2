"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { formatVnd } from "@/lib/reports/date-utils";
import type { DrilldownItem } from "@/app/api/reports/drilldown/route";
import { useModalDismiss } from "@/hooks/use-modal-dismiss";
import type { AdvancedFilterValues } from "./advanced-filter-sheet";

interface DrilldownDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    metric: string;
    lakeId: string;
    returnTo: string;
    advancedFilters?: AdvancedFilterValues;
    filterState: {
        preset: string;
        from?: string;
        to?: string;
        fromTime?: string;
        toTime?: string;
    };
}

export function DrilldownDrawer({
    isOpen,
    onClose,
    metric,
    filterState,
    lakeId,
    returnTo,
    advancedFilters,
}: DrilldownDrawerProps) {
    const [currentPage, setCurrentPage] = useState(1);
    const [searchQuery, setSearchQuery] = useState("");
    const params = new URLSearchParams({ metric, preset: filterState.preset, page: String(currentPage), limit: "30" });
    for (const key of ["from", "to", "fromTime", "toTime"] as const) if (filterState[key]) params.set(key, filterState[key]!);
    for (const [key, value] of Object.entries(advancedFilters || {})) if (value) params.set(key, value);
    const { data, isFetching: loading, error, refetch } = useQuery<{
        title: string; totalCount: number; items: DrilldownItem[]; page: number; totalPages: number;
    }>({
        queryKey: ["report-detail", lakeId, params.toString()], enabled: isOpen && Boolean(metric),
        queryFn: async ({ signal }) => {
            const r = await fetch(`/api/reports/drilldown?${params}`, { signal, cache: "no-store" });
            if (!r.ok) throw new Error("Không thể tải chi tiết báo cáo.");
            return r.json();
        }, staleTime: 10000, refetchOnWindowFocus: true,
    });

    useModalDismiss({
        isOpen,
        onClose,
    });

    if (!isOpen) return null;

    const filteredItems = (data?.items || []).filter((item) => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase();
        return (
            item.code.toLowerCase().includes(q) ||
            item.customerName.toLowerCase().includes(q) ||
            item.content.toLowerCase().includes(q) ||
            item.paymentMethod.toLowerCase().includes(q)
        );
    });

    return (
        <div className="finance-ui fixed inset-0 z-100 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/50 backdrop-blur-2xs modal-backdrop-animate font-serif">
            {/* Backdrop */}
            <div className="absolute inset-0" onClick={onClose} />

            {/* Centered Modal content */}
            <div className="relative z-10 my-auto w-full max-w-2xl rounded-[28px] border border-slate-100 bg-white p-4 sm:p-5 shadow-2xl modal-content-animate max-h-[90dvh] flex flex-col font-serif">
                {/* Drawer Header */}
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <div>
                        <h3 className="text-base font-bold text-slate-800">
                            {data?.title || "Chi tiết giao dịch"}
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                            Tổng số: <strong className="text-slate-800">{data?.totalCount ?? 0}</strong> giao dịch
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Quay lại"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200 active:scale-95 transition-all cursor-pointer"
                    >
                        <span aria-hidden="true">←</span>
                        <span>Quay lại</span>
                    </button>
                </div>

                {/* Search Bar */}
                <div className="my-2.5">
                    <input
                        type="text"
                        aria-label="Tìm trong trang hiện tại" placeholder="Tìm trong trang hiện tại…"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full min-h-12 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                </div>

                {error && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error.message}<button type="button" onClick={() => void refetch()} className="ml-3 underline">Thử lại</button></div>}
                {/* Items List */}
                <div className="flex-1 overflow-y-auto divide-y divide-slate-100 pr-1">
                    {loading ? (
                        <div className="flex flex-col items-center justify-center py-16 text-slate-400">
                            <div className="h-7 w-7 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent mb-2" />
                            <span className="text-xs font-medium">Đang tải dữ liệu chi tiết...</span>
                        </div>
                    ) : filteredItems.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-16 text-slate-400">
                            <svg className="h-10 w-10 text-slate-300 mb-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
                            </svg>
                            <span className="text-xs font-medium">Không có bản ghi nào trong khoảng thời gian này</span>
                        </div>
                    ) : (
                        filteredItems.map((item) => (
                            <div key={item.id} className="py-2.5 text-xs">
                                {item.href && <Link href={`${item.href}${item.href.includes("?") ? "&" : "?"}returnTo=${encodeURIComponent(returnTo)}`} className="mb-1 block font-semibold text-emerald-700 underline">Xem chi tiết chứng từ (Mã: {item.code}) →</Link>}
                                <div className="flex items-start justify-between gap-2">
                                    <div className="flex-1">
                                        <div className="flex items-center gap-1.5">
                                            <span className="font-bold text-slate-800 tracking-wide font-mono">
                                                Mã: {item.code}
                                            </span>
                                            <span className="text-[11px] text-slate-400">
                                                • {item.dateTime}
                                            </span>
                                        </div>
                                        <div className="mt-0.5 font-semibold text-slate-700">
                                            {item.content}
                                        </div>
                                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                                            <span>Khách hàng: <strong className="text-slate-700">{item.customerName}</strong></span>
                                            <span>Thanh toán: <span className="rounded bg-slate-100 px-1 py-0.5 text-slate-600 font-medium">{item.paymentMethod}</span></span>
                                        </div>
                                    </div>

                                    <div className="text-right shrink-0">
                                        <div className="text-sm font-bold text-emerald-700">
                                            {formatVnd(item.amountVnd)}
                                        </div>
                                        <span className="inline-block mt-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                                            {item.status}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        ))
                    )}
                </div>

                {/* Footer Pagination */}
                {data && data.totalPages > 1 && (
                    <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 mt-2">
                        <button
                            type="button"
                            disabled={currentPage <= 1 || loading}
                            onClick={() => setCurrentPage(p => p - 1)}
                            className="min-h-12 px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 disabled:opacity-40"
                        >
                            ← Trang trước
                        </button>
                        <span className="text-xs font-medium text-slate-500">
                            Trang {currentPage} / {data.totalPages}
                        </span>
                        <button
                            type="button"
                            disabled={currentPage >= data.totalPages || loading}
                            onClick={() => setCurrentPage(p => p + 1)}
                            className="min-h-12 px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 disabled:opacity-40"
                        >
                            Trang sau →
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
