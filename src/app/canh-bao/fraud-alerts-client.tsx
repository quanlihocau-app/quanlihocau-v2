"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { MobileAppHeader } from "@/components/layout/mobile-app-header";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";
import {
    DEFAULT_POND_ALERT_THRESHOLDS,
    FRAUD_ALERT_META,
    FRAUD_ALERT_TYPES,
    type PondAlertThresholds,
} from "@/lib/fraud-alerts-core";

interface FraudAlertItem {
    id: string;
    type: string;
    typeLabel: string;
    severity: "RED" | "YELLOW";
    message: string;
    actorName: string | null;
    isRead: boolean;
    createdAt: string;
}

function formatDateTime(iso: string): string {
    return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
    }).format(new Date(iso));
}

export function FraudAlertsClient({
    lakeName,
    canEditSettings,
}: {
    lakeName: string;
    canEditSettings: boolean;
}) {
    const [tab, setTab] = useState<"ALERTS" | "SETTINGS">("ALERTS");
    const [alerts, setAlerts] = useState<FraudAlertItem[]>([]);
    const [unreadRed, setUnreadRed] = useState(0);
    const [unreadYellow, setUnreadYellow] = useState(0);
    const [severityFilter, setSeverityFilter] = useState<"ALL" | "RED" | "YELLOW">("ALL");
    const [typeFilter, setTypeFilter] = useState<string>("ALL");
    const [loading, setLoading] = useState(true);

    // Settings state
    const [settings, setSettings] = useState<PondAlertThresholds>(DEFAULT_POND_ALERT_THRESHOLDS);
    const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);
    const [savingSettings, setSavingSettings] = useState(false);
    const [settingsError, setSettingsError] = useState<string | null>(null);
    const [settingsSuccess, setSettingsSuccess] = useState<string | null>(null);

    const reloadAlerts = useCallback(async () => {
        try {
            const params = new URLSearchParams();
            if (severityFilter !== "ALL") params.set("severity", severityFilter);
            if (typeFilter !== "ALL") params.set("type", typeFilter);
            const res = await fetch(`/api/fraud-alerts?${params.toString()}`, {
                cache: "no-store",
            });
            if (res.ok) {
                const json = await res.json();
                setAlerts(json.alerts || []);
                setUnreadRed(json.unreadRedCount || 0);
                setUnreadYellow(json.unreadYellowCount || 0);
            }
        } finally {
            setLoading(false);
        }
    }, [severityFilter, typeFilter]);

    useEffect(() => {
        let cancelled = false;
        const params = new URLSearchParams();
        if (severityFilter !== "ALL") params.set("severity", severityFilter);
        if (typeFilter !== "ALL") params.set("type", typeFilter);
        fetch(`/api/fraud-alerts?${params.toString()}`, { cache: "no-store" })
            .then((res) => (res.ok ? res.json() : null))
            .then((json) => {
                if (cancelled || !json) return;
                setAlerts(json.alerts || []);
                setUnreadRed(json.unreadRedCount || 0);
                setUnreadYellow(json.unreadYellowCount || 0);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [severityFilter, typeFilter]);

    useEffect(() => {
        let cancelled = false;
        fetch("/api/fraud-alerts/settings", { cache: "no-store" })
            .then((res) => (res.ok ? res.json() : null))
            .then((json) => {
                if (!cancelled && json?.settings) {
                    setSettings(json.settings);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, []);

    async function markRead(id?: string) {
        await fetch("/api/fraud-alerts", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(id ? { id } : { markAllRead: true }),
        });
        await reloadAlerts();
    }

    async function handleConfirmSaveSettings(reason: string) {
        setSavingSettings(true);
        setSettingsError(null);
        setSettingsSuccess(null);
        try {
            const res = await fetch("/api/fraud-alerts/settings", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...settings, reason }),
            });
            const json = await res.json();
            if (!res.ok) {
                setSettingsError(json.error || "Không lưu được cấu hình.");
                return;
            }
            if (json.settings) setSettings(json.settings);
            setConfirmSaveOpen(false);
            setSettingsSuccess("Đã lưu ngưỡng cảnh báo mới cho hồ câu.");
        } catch {
            setSettingsError("Lỗi kết nối mạng.");
        } finally {
            setSavingSettings(false);
        }
    }

    return (
        <div className="min-h-screen bg-[#F8FAF8] pb-28 text-[#111827] font-sans">
            <MobileAppHeader lakeName={lakeName} roleBadge="Cảnh báo" />

            <main className="mx-auto max-w-2xl px-4 py-5 space-y-5">
                {/* Quick links */}
                <div className="grid grid-cols-2 gap-3">
                    <Link
                        href="/chot-ca"
                        className="flex min-h-14 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-3 text-sm font-bold text-[#1B3B2B] hover:bg-[#E8F0EC]"
                    >
                        So khớp tiền cuối ca
                    </Link>
                    <Link
                        href="/settings/nhat-ky"
                        className="flex min-h-14 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-3 text-sm font-bold text-[#1B3B2B] hover:bg-[#E8F0EC]"
                    >
                        Lịch sử sửa/hủy vé
                    </Link>
                </div>

                {/* Tabs */}
                <div className="grid grid-cols-2 gap-3">
                    <button
                        type="button"
                        onClick={() => setTab("ALERTS")}
                        className={`min-h-14 rounded-lg border px-4 text-sm font-bold cursor-pointer flex items-center justify-center gap-2 ${
                            tab === "ALERTS"
                                ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                : "border-[#E5E7EB] bg-white text-[#111827]"
                        }`}
                    >
                        <span>Cảnh báo gian lận</span>
                        {unreadRed > 0 && (
                            <span className="rounded-md bg-[#B91C1C] px-2 py-0.5 text-xs font-bold text-white">
                                {unreadRed}
                            </span>
                        )}
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab("SETTINGS")}
                        className={`min-h-14 rounded-lg border px-4 text-sm font-bold cursor-pointer ${
                            tab === "SETTINGS"
                                ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                : "border-[#E5E7EB] bg-white text-[#111827]"
                        }`}
                    >
                        Cài đặt ngưỡng
                    </button>
                </div>

                {tab === "ALERTS" && (
                    <section className="space-y-4">
                        {/* Summary counters */}
                        <div className="grid grid-cols-2 gap-3">
                            <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                                <p className="text-xs font-bold uppercase text-[#B91C1C]">
                                    🔴 Báo ngay (Chưa đọc)
                                </p>
                                <p className="mt-1 font-serif text-3xl font-bold tabular-nums text-[#B91C1C]">
                                    {unreadRed}
                                </p>
                            </div>
                            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                                <p className="text-xs font-bold uppercase text-[#92400E]">
                                    🟡 Gom cuối ca (Chưa đọc)
                                </p>
                                <p className="mt-1 font-serif text-3xl font-bold tabular-nums text-[#92400E]">
                                    {unreadYellow}
                                </p>
                            </div>
                        </div>

                        {/* Filters */}
                        <div className="rounded-xl border border-[#E5E7EB] bg-white p-4 space-y-3">
                            <div className="grid grid-cols-3 gap-2">
                                {(["ALL", "RED", "YELLOW"] as const).map((sev) => (
                                    <button
                                        key={sev}
                                        type="button"
                                        onClick={() => setSeverityFilter(sev)}
                                        className={`min-h-12 rounded-lg border px-2 text-sm font-bold cursor-pointer ${
                                            severityFilter === sev
                                                ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                                : "border-[#E5E7EB] bg-white text-[#4B5563]"
                                        }`}
                                    >
                                        {sev === "ALL" ? "Tất cả" : sev === "RED" ? "🔴 Mức Đỏ" : "🟡 Mức Vàng"}
                                    </button>
                                ))}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <select
                                    value={typeFilter}
                                    onChange={(e) => setTypeFilter(e.target.value)}
                                    className="h-12 flex-1 rounded-lg border border-[#E5E7EB] bg-white px-3 text-sm font-medium text-[#111827]"
                                >
                                    <option value="ALL">Tất cả 8 loại cảnh báo</option>
                                    {FRAUD_ALERT_TYPES.map((t) => (
                                        <option key={t} value={t}>
                                            {FRAUD_ALERT_META[t].label}
                                        </option>
                                    ))}
                                </select>
                                {unreadRed + unreadYellow > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => markRead()}
                                        className="min-h-12 rounded-lg border border-[#E5E7EB] bg-[#F8FAF8] px-3.5 text-sm font-bold text-[#1B3B2B] cursor-pointer"
                                    >
                                        Đánh dấu đã xem hết
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Alert list */}
                        {loading ? (
                            <div className="rounded-xl border border-[#E5E7EB] bg-white p-8 text-center text-base text-[#4B5563]">
                                Đang tải danh sách cảnh báo...
                            </div>
                        ) : alerts.length === 0 ? (
                            <div className="rounded-xl border border-[#E5E7EB] bg-white p-8 text-center text-base font-medium text-[#4B5563]">
                                Không có cảnh báo nào khớp bộ lọc. Hồ câu đang vận hành bình thường.
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {alerts.map((a) => {
                                    const isRed = a.severity === "RED";
                                    return (
                                        <article
                                            key={a.id}
                                            className={`rounded-xl border p-4 space-y-2 ${
                                                a.isRead
                                                    ? "border-[#E5E7EB] bg-white"
                                                    : isRed
                                                    ? "border-red-300 bg-red-50/70"
                                                    : "border-amber-300 bg-amber-50/70"
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span
                                                        className={`rounded-md px-2.5 py-0.5 text-xs font-bold ${
                                                            isRed
                                                                ? "bg-[#B91C1C] text-white"
                                                                : "bg-amber-200 text-[#92400E]"
                                                        }`}
                                                    >
                                                        {isRed ? "🔴 Đỏ" : "🟡 Vàng"} · {a.typeLabel}
                                                    </span>
                                                    <span className="text-xs font-medium text-[#4B5563]">
                                                        {formatDateTime(a.createdAt)}
                                                    </span>
                                                </div>
                                                {!a.isRead && (
                                                    <button
                                                        type="button"
                                                        onClick={() => markRead(a.id)}
                                                        className="rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs font-bold text-[#1B3B2B] cursor-pointer"
                                                    >
                                                        Đã xem
                                                    </button>
                                                )}
                                            </div>
                                            <p className="text-base font-medium leading-relaxed text-[#111827]">
                                                {a.message}
                                            </p>
                                            {a.actorName && (
                                                <p className="text-xs font-semibold text-[#4B5563]">
                                                    Người thao tác: {a.actorName}
                                                </p>
                                            )}
                                        </article>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                )}

                {tab === "SETTINGS" && (
                    <section className="rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-5">
                        <div>
                            <h2 className="font-serif text-xl font-bold text-[#111827]">
                                Cài đặt ngưỡng cảnh báo & Chốt ca mù
                            </h2>
                            <p className="mt-1 text-sm text-[#4B5563]">
                                Tùy chỉnh riêng cho hồ câu của bạn. Mọi thay đổi đều được lưu vào lịch sử.
                            </p>
                        </div>

                        {settingsSuccess && (
                            <div className="rounded-lg border border-[#C7DBD0] bg-[#E8F0EC] p-3.5 text-sm font-bold text-[#166534]">
                                ✓ {settingsSuccess}
                            </div>
                        )}

                        <label className="flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[#E5E7EB] bg-[#F8FAF8] px-4 py-3">
                            <div>
                                <p className="text-base font-bold text-[#111827]">
                                    Cho phép nhân viên xem số tiền hệ thống
                                </p>
                                <p className="text-xs text-[#4B5563]">
                                    Mặc định TẮT (chế độ Chốt ca mù — nhân viên tự đếm tiền thực tế).
                                </p>
                            </div>
                            <input
                                type="checkbox"
                                disabled={!canEditSettings}
                                checked={settings.allowStaffViewExpectedCash}
                                onChange={(e) =>
                                    setSettings((s) => ({
                                        ...s,
                                        allowStaffViewExpectedCash: e.target.checked,
                                    }))
                                }
                                className="h-6 w-6 accent-[#1B3B2B]"
                            />
                        </label>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <label className="space-y-1.5">
                                <span className="block text-sm font-bold text-[#111827]">
                                    Ngưỡng lệch két báo Đỏ (VNĐ)
                                </span>
                                <input
                                    type="number"
                                    disabled={!canEditSettings}
                                    value={settings.cashDiffThresholdVnd}
                                    onChange={(e) =>
                                        setSettings((s) => ({
                                            ...s,
                                            cashDiffThresholdVnd: Math.max(0, Number(e.target.value) || 0),
                                        }))
                                    }
                                    className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-base font-bold"
                                />
                            </label>

                            <label className="space-y-1.5">
                                <span className="block text-sm font-bold text-[#111827]">
                                    Ngưỡng cân cá bất thường (kg)
                                </span>
                                <input
                                    type="number"
                                    step="0.5"
                                    disabled={!canEditSettings}
                                    value={settings.fishBuybackMaxKg}
                                    onChange={(e) =>
                                        setSettings((s) => ({
                                            ...s,
                                            fishBuybackMaxKg: Math.max(0.5, Number(e.target.value) || 5),
                                        }))
                                    }
                                    className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-base font-bold"
                                />
                            </label>

                            <label className="space-y-1.5">
                                <span className="block text-sm font-bold text-[#111827]">
                                    Xóa món sau bao nhiêu phút báo Đỏ
                                </span>
                                <input
                                    type="number"
                                    disabled={!canEditSettings}
                                    value={settings.itemRemoveMinutesThreshold}
                                    onChange={(e) =>
                                        setSettings((s) => ({
                                            ...s,
                                            itemRemoveMinutesThreshold: Math.max(0, Number(e.target.value) || 0),
                                        }))
                                    }
                                    className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-base font-bold"
                                />
                            </label>

                            <label className="space-y-1.5">
                                <span className="block text-sm font-bold text-[#111827]">
                                    Tổng tiền xóa món báo Đỏ (VNĐ)
                                </span>
                                <input
                                    type="number"
                                    disabled={!canEditSettings}
                                    value={settings.itemRemoveAmountThresholdVnd}
                                    onChange={(e) =>
                                        setSettings((s) => ({
                                            ...s,
                                            itemRemoveAmountThresholdVnd: Math.max(0, Number(e.target.value) || 0),
                                        }))
                                    }
                                    className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-base font-bold"
                                />
                            </label>

                            <label className="space-y-1.5">
                                <span className="block text-sm font-bold text-[#111827]">
                                    Đóng vé 0đ trong (phút) báo Vàng
                                </span>
                                <input
                                    type="number"
                                    disabled={!canEditSettings}
                                    value={settings.zeroCloseMinutesThreshold}
                                    onChange={(e) =>
                                        setSettings((s) => ({
                                            ...s,
                                            zeroCloseMinutesThreshold: Math.max(0, Number(e.target.value) || 0),
                                        }))
                                    }
                                    className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-base font-bold"
                                />
                            </label>

                            <div className="grid grid-cols-2 gap-2">
                                <label className="space-y-1.5">
                                    <span className="block text-sm font-bold text-[#111827]">
                                        Giờ mở cửa
                                    </span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={23}
                                        disabled={!canEditSettings}
                                        value={settings.operatingStartHour}
                                        onChange={(e) =>
                                            setSettings((s) => ({
                                                ...s,
                                                operatingStartHour: Math.min(23, Math.max(0, Number(e.target.value) || 0)),
                                            }))
                                        }
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3 text-base font-bold"
                                    />
                                </label>
                                <label className="space-y-1.5">
                                    <span className="block text-sm font-bold text-[#111827]">
                                        Giờ đóng cửa
                                    </span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={23}
                                        disabled={!canEditSettings}
                                        value={settings.operatingEndHour}
                                        onChange={(e) =>
                                            setSettings((s) => ({
                                                ...s,
                                                operatingEndHour: Math.min(23, Math.max(0, Number(e.target.value) || 0)),
                                            }))
                                        }
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3 text-base font-bold"
                                    />
                                </label>
                            </div>
                        </div>

                        {canEditSettings ? (
                            <button
                                type="button"
                                onClick={() => {
                                    setSettingsError(null);
                                    setConfirmSaveOpen(true);
                                }}
                                className="min-h-14 w-full rounded-lg bg-[#15803D] px-5 text-base font-bold text-white hover:bg-[#166534] cursor-pointer"
                            >
                                Lưu cài đặt cảnh báo
                            </button>
                        ) : (
                            <p className="text-sm font-medium text-[#4B5563]">
                                Chỉ Chủ hồ mới có quyền thay đổi ngưỡng cảnh báo.
                            </p>
                        )}
                    </section>
                )}
            </main>

            <ReasonConfirmModal
                isOpen={confirmSaveOpen}
                actionType="edit"
                title="Xác nhận thay đổi ngưỡng cảnh báo"
                description="Lưu cấu hình ngưỡng cảnh báo và chế độ chốt ca mù cho hồ câu."
                confirmLabel="Đồng ý lưu"
                isLoading={savingSettings}
                error={settingsError}
                onCancel={() => setConfirmSaveOpen(false)}
                onConfirm={handleConfirmSaveSettings}
            />

            <MobileBottomNav />
        </div>
    );
}
