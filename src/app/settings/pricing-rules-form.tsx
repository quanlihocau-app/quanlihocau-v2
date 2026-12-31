"use client";

import { useEffect, useState } from "react";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";
import {
    DEFAULT_POND_PRICING_CONFIG,
    type ExtensionMode,
    type PondPricingConfig,
    type SurchargeMode,
} from "@/lib/pos/surcharge-engine";

export function PricingRulesForm({ canEdit }: { canEdit: boolean }) {
    const [config, setConfig] = useState<PondPricingConfig>(DEFAULT_POND_PRICING_CONFIG);
    const [loaded, setLoaded] = useState(false);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        fetch("/api/settings/pricing", { cache: "no-store" })
            .then((res) => (res.ok ? res.json() : null))
            .then((json) => {
                if (!cancelled && json?.settings) {
                    setConfig(json.settings);
                }
            })
            .finally(() => {
                if (!cancelled) setLoaded(true);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    async function handleSave(reason: string) {
        setSaving(true);
        setError(null);
        setSuccess(null);
        try {
            const res = await fetch("/api/settings/pricing", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...config, reason }),
            });
            const json = await res.json();
            if (!res.ok) {
                setError(json.error || "Không lưu được cài đặt.");
                return;
            }
            if (json.settings) setConfig(json.settings);
            setConfirmOpen(false);
            setSuccess("Đã lưu cài đặt giá vé, phụ thu có cá và luật nối ca.");
        } catch {
            setError("Lỗi kết nối mạng.");
        } finally {
            setSaving(false);
        }
    }

    if (!loaded) return null;

    return (
        <section className="mb-4 rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-4 font-sans">
            <div>
                <h2 className="font-serif text-lg font-bold text-[#111827]">
                    Cài đặt Giá vé, Phụ thu có cá &amp; Luật Nối ca
                </h2>
                <p className="mt-0.5 text-xs text-[#4B5563]">
                    Linh hoạt áp dụng cho mọi quy chế hồ câu. Chỉ Chủ hồ được phép chỉnh sửa.
                </p>
            </div>

            {success && (
                <div className="rounded-lg border border-[#C7DBD0] bg-[#E8F0EC] px-3.5 py-2.5 text-xs font-bold text-[#166534]">
                    ✓ {success}
                </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="space-y-1">
                    <span className="block text-sm font-semibold text-[#111827]">
                        Giá vé cơ bản / Vé móm (VNĐ)
                    </span>
                    <input
                        type="number"
                        disabled={!canEdit}
                        value={config.baseTicketPriceVnd}
                        onChange={(e) =>
                            setConfig((c) => ({
                                ...c,
                                baseTicketPriceVnd: Math.max(0, Number(e.target.value) || 0),
                            }))
                        }
                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold text-[#111827] disabled:bg-[#F8FAF8]"
                    />
                </label>

                <label className="space-y-1">
                    <span className="block text-sm font-semibold text-[#111827]">
                        Phụ thu có cá tối đa (VNĐ · 0 = tắt)
                    </span>
                    <input
                        type="number"
                        disabled={!canEdit}
                        value={config.maxFishSurchargeVnd}
                        onChange={(e) =>
                            setConfig((c) => ({
                                ...c,
                                maxFishSurchargeVnd: Math.max(0, Number(e.target.value) || 0),
                            }))
                        }
                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold text-[#111827] disabled:bg-[#F8FAF8]"
                    />
                </label>
            </div>

            {/* 3 chế độ phụ thu */}
            <div className="space-y-2">
                <span className="block text-sm font-semibold text-[#111827]">
                    Chế độ tính phụ thu có cá
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                        [
                            {
                                id: "FLAT" as SurchargeMode,
                                title: "Kiểu 1: Thu thẳng",
                                desc: "Lên cá là thu đủ phụ thu tối đa",
                            },
                            {
                                id: "BREAK_EVEN" as SurchargeMode,
                                title: "Kiểu 2: Mốc về bờ",
                                desc: "Bảo vệ mốc tiền cá khách cầm về",
                            },
                            {
                                id: "WEIGHT_THRESHOLD" as SurchargeMode,
                                title: "Kiểu 3: Theo số kg",
                                desc: "Tổng kg vượt ngưỡng mới thu",
                            },
                        ] as const
                    ).map((mode) => (
                        <button
                            key={mode.id}
                            type="button"
                            disabled={!canEdit}
                            onClick={() => setConfig((c) => ({ ...c, surchargeMode: mode.id }))}
                            className={`min-h-14 rounded-lg border p-3 text-left transition-all cursor-pointer disabled:opacity-60 ${
                                config.surchargeMode === mode.id
                                    ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                    : "border-[#E5E7EB] bg-white text-[#111827]"
                            }`}
                        >
                            <p className="text-sm font-bold">{mode.title}</p>
                            <p className="text-xs text-[#4B5563] mt-0.5">{mode.desc}</p>
                        </button>
                    ))}
                </div>
            </div>

            {config.surchargeMode === "BREAK_EVEN" && (
                <label className="block space-y-1">
                    <span className="block text-sm font-semibold text-[#111827]">
                        Mốc về bờ (VNĐ — VD: 300.000đ)
                    </span>
                    <input
                        type="number"
                        disabled={!canEdit}
                        value={config.breakEvenThresholdVnd}
                        onChange={(e) =>
                            setConfig((c) => ({
                                ...c,
                                breakEvenThresholdVnd: Math.max(0, Number(e.target.value) || 0),
                            }))
                        }
                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold text-[#111827] disabled:bg-[#F8FAF8]"
                    />
                    <p className="text-xs text-[#4B5563]">
                        Công thức: Phụ thu = max(0, min(Phụ thu tối đa, Tổng tiền cá − Mốc về bờ)).
                    </p>
                </label>
            )}

            {config.surchargeMode === "WEIGHT_THRESHOLD" && (
                <label className="block space-y-1">
                    <span className="block text-sm font-semibold text-[#111827]">
                        Ngưỡng số kg bắt đầu thu phụ thu (kg)
                    </span>
                    <input
                        type="number"
                        step="0.5"
                        disabled={!canEdit}
                        value={config.weightThresholdKg}
                        onChange={(e) =>
                            setConfig((c) => ({
                                ...c,
                                weightThresholdKg: Math.max(0, Number(e.target.value) || 0),
                            }))
                        }
                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold text-[#111827] disabled:bg-[#F8FAF8]"
                    />
                </label>
            )}

            {/* Luật Nối ca */}
            <div className="space-y-2 pt-1">
                <span className="block text-sm font-semibold text-[#111827]">
                    Luật Nối thêm ca khi hết giờ
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(
                        [
                            {
                                id: "NEW_TICKET" as ExtensionMode,
                                title: "Chế độ 1 (Mặc định): Mở vé mới",
                                desc: "Chốt xong vé cũ rồi mở vé mới hoàn toàn",
                            },
                            {
                                id: "MERGE_TICKET" as ExtensionMode,
                                title: "Chế độ 2: Gộp vé ưu đãi",
                                desc: "Cộng giờ & gộp cá 2 ca, chỉ thu 1 lần phụ thu & giữ nguyên mốc về bờ",
                            },
                        ] as const
                    ).map((m) => (
                        <button
                            key={m.id}
                            type="button"
                            disabled={!canEdit}
                            onClick={() => setConfig((c) => ({ ...c, extensionMode: m.id }))}
                            className={`min-h-14 rounded-lg border p-3 text-left transition-all cursor-pointer disabled:opacity-60 ${
                                config.extensionMode === m.id
                                    ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                    : "border-[#E5E7EB] bg-white text-[#111827]"
                            }`}
                        >
                            <p className="text-sm font-bold">{m.title}</p>
                            <p className="text-xs text-[#4B5563] mt-0.5">{m.desc}</p>
                        </button>
                    ))}
                </div>
            </div>

            {/* Tồn kho cá ước tính & Webhook */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                <label className="space-y-1">
                    <span className="block text-sm font-semibold text-[#111827]">
                        Tồn kho cá dưới hồ ước tính (kg)
                    </span>
                    <input
                        type="number"
                        step="1"
                        disabled={!canEdit}
                        value={config.fishStockKg}
                        onChange={(e) =>
                            setConfig((c) => ({
                                ...c,
                                fishStockKg: Math.max(0, Number(e.target.value) || 0),
                            }))
                        }
                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold disabled:bg-[#F8FAF8]"
                    />
                </label>

                <label className="space-y-1">
                    <span className="block text-sm font-semibold text-[#111827]">
                        Giá vốn cá thả trung bình (VNĐ/kg)
                    </span>
                    <input
                        type="number"
                        disabled={!canEdit}
                        value={config.fishStockAvgCostPerKg}
                        onChange={(e) =>
                            setConfig((c) => ({
                                ...c,
                                fishStockAvgCostPerKg: Math.max(0, Number(e.target.value) || 0),
                            }))
                        }
                        className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm font-bold disabled:bg-[#F8FAF8]"
                    />
                </label>
            </div>

            <label className="block space-y-1">
                <span className="block text-sm font-semibold text-[#111827]">
                    Webhook cảnh báo đỏ (Telegram / Zalo — tùy chọn)
                </span>
                <input
                    type="url"
                    disabled={!canEdit}
                    value={config.alertWebhookUrl ?? ""}
                    onChange={(e) =>
                        setConfig((c) => ({ ...c, alertWebhookUrl: e.target.value || null }))
                    }
                    placeholder="https://..."
                    className="h-12 w-full rounded-lg border border-[#E5E7EB] px-3.5 text-sm disabled:bg-[#F8FAF8]"
                />
            </label>

            {canEdit && (
                <button
                    type="button"
                    onClick={() => {
                        setError(null);
                        setConfirmOpen(true);
                    }}
                    className="min-h-12 rounded-lg bg-[#1B3B2B] px-5 text-sm font-semibold text-white hover:bg-[#142d20] cursor-pointer"
                >
                    Lưu cài đặt giá vé &amp; phụ thu
                </button>
            )}

            <ReasonConfirmModal
                isOpen={confirmOpen}
                actionType="edit"
                title="Xác nhận lưu cài đặt giá vé & phụ thu"
                description="Áp dụng thay đổi giá vé cơ bản, chế độ phụ thu có cá và luật nối ca cho hồ."
                confirmLabel="Đồng ý lưu"
                isLoading={saving}
                error={error}
                onCancel={() => setConfirmOpen(false)}
                onConfirm={handleSave}
            />
        </section>
    );
}
