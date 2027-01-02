"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ModalPortal } from "@/components/ui/modal-portal";
import { useModalDismiss } from "@/hooks/use-modal-dismiss";
import {
    buildLiveSurchargePreviewText,
    calculateFishSurcharge,
    DEFAULT_POND_PRICING_CONFIG,
    type FishCatchItem,
    type PondPricingConfig,
} from "@/lib/pos/surcharge-engine";

function formatPrice(vnd: number): string {
    return new Intl.NumberFormat("vi-VN").format(Math.max(0, Math.trunc(vnd))) + "đ";
}

function cleanWeightInput(raw: string): string {
    if (!raw) return "";
    let cleaned = raw.replace(/[^0-9.,]/g, "");
    if (cleaned.startsWith(",") || cleaned.startsWith(".")) {
        cleaned = "0" + cleaned;
    }
    const firstSepIndex = cleaned.search(/[.,]/);
    if (firstSepIndex !== -1) {
        const sep = cleaned[firstSepIndex];
        const before = cleaned.slice(0, firstSepIndex);
        const after = cleaned.slice(firstSepIndex + 1).replace(/[.,]/g, "");
        cleaned = before + sep + after.slice(0, 2);
    }
    if (
        cleaned.length > 1 &&
        cleaned.startsWith("0") &&
        !cleaned.startsWith("0.") &&
        !cleaned.startsWith("0,")
    ) {
        cleaned = cleaned.replace(/^0+/, "") || "0";
    }
    return cleaned;
}

function parseWeight(input: string): number {
    if (!input) return 0;
    const normalized = input.replace(",", ".");
    const parsed = parseFloat(normalized);
    return isNaN(parsed) || parsed <= 0 ? 0 : parsed;
}

export interface FishBuybackModalProps {
    sessionId?: string;
    invoiceId?: string | null;
    fishTypes?: Array<{ id: string; name: string; pricePerKg: number }>;
    onClose: () => void;
    onSuccess: () => void;
    onOptimisticBuyback?: (
        type: { id: string; name: string; pricePerKg: number },
        weight: number,
        totalVnd: number,
    ) => void;
}

export function FishBuybackModal({
    sessionId,
    invoiceId,
    fishTypes = [],
    onClose,
    onSuccess,
    onOptimisticBuyback,
}: FishBuybackModalProps) {
    const [types, setTypes] = useState(fishTypes);
    const [selectedTypeId, setSelectedTypeId] = useState(fishTypes[0]?.id ?? "");
    const [weightInput, setWeightInput] = useState("1");
    const weight = parseWeight(weightInput);
    const [disposition, setDisposition] = useState<"SELL_BACK" | "TAKE_HOME">("SELL_BACK");
    const [pricingConfig, setPricingConfig] = useState<PondPricingConfig>(DEFAULT_POND_PRICING_CONFIG);
    const [existingCatches, setExistingCatches] = useState<FishCatchItem[]>([]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState("");
    const [submitSuccess, setSubmitSuccess] = useState("");

    const { onBackdropClick } = useModalDismiss({
        isOpen: true,
        onClose,
        disabled: isSubmitting,
    });

    useEffect(() => {
        if (types.length === 0) {
            fetch("/api/fish-types")
                .then((r) => r.json())
                .then((data: { fishTypes?: Array<{ id: string; name: string; pricePerKg: number }> }) => {
                    if (data.fishTypes && data.fishTypes.length > 0) {
                        setTypes(data.fishTypes);
                        setSelectedTypeId(data.fishTypes[0].id);
                    }
                })
                .catch(() => {});
        }
    }, [types.length]);

    useEffect(() => {
        let cancelled = false;
        fetch("/api/settings/pricing", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
                if (!cancelled && d?.settings) setPricingConfig(d.settings);
            })
            .catch(() => {});

        if (sessionId) {
            fetch(`/api/fish-buybacks?sessionId=${encodeURIComponent(sessionId)}`, {
                cache: "no-store",
            })
                .then((r) => (r.ok ? r.json() : null))
                .then(
                    (d: {
                        buybacks?: Array<{
                            weight: number;
                            pricePerKg: number;
                            totalVnd: number;
                            disposition?: string;
                        }>;
                    } | null) => {
                        if (!cancelled && Array.isArray(d?.buybacks)) {
                            setExistingCatches(
                                d.buybacks.map((b) => ({
                                    weightKg: Number(b.weight) || 0,
                                    pricePerKg: Math.trunc(b.pricePerKg || 0),
                                    totalVnd: Math.trunc(b.totalVnd || 0),
                                    disposition: b.disposition === "TAKE_HOME" ? "TAKE_HOME" : "SELL_BACK",
                                })),
                            );
                        }
                    },
                )
                .catch(() => {});
        }

        return () => {
            cancelled = true;
        };
    }, [sessionId]);

    const selectedType = types.find((t) => t.id === selectedTypeId);

    const currentCatchValueVnd =
        disposition === "TAKE_HOME"
            ? 0
            : selectedType && weight > 0
            ? Math.round(weight * selectedType.pricePerKg)
            : 0;

    const priorSummary = useMemo(() => {
        if (existingCatches.length === 0) return null;
        return calculateFishSurcharge(existingCatches, pricingConfig);
    }, [existingCatches, pricingConfig]);

    const cumulativePreview = useMemo(() => {
        if (!selectedType || weight <= 0) return null;
        const combined: FishCatchItem[] = [
            ...existingCatches,
            {
                weightKg: weight,
                pricePerKg: selectedType.pricePerKg,
                totalVnd: currentCatchValueVnd,
                disposition,
            },
        ];
        const calc = calculateFishSurcharge(combined, pricingConfig);
        const previewText = buildLiveSurchargePreviewText(calc, pricingConfig);
        const netAfterSurcharge = calc.totalSellBackVnd - calc.surchargeVnd;
        return { calc, previewText, netAfterSurcharge };
    }, [selectedType, weight, existingCatches, currentCatchValueVnd, disposition, pricingConfig]);

    async function handleConfirm() {
        if (!selectedTypeId || !selectedType) {
            setSubmitError("Vui lòng chọn loại cá.");
            return;
        }
        if (weight <= 0) {
            setSubmitError("Số kg cá phải lớn hơn 0.");
            return;
        }

        setIsSubmitting(true);
        setSubmitError("");
        setSubmitSuccess("");

        try {
            const res = await fetch("/api/fish-buybacks", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    fishTypeId: selectedTypeId,
                    weight,
                    disposition,
                    sessionId: sessionId || undefined,
                    invoiceId: invoiceId || undefined,
                }),
            });

            const data = (await res.json()) as { error?: string; message?: string };

            if (!res.ok) {
                setSubmitError(data.error ?? "Không thể ghi nhận thu cá.");
                setIsSubmitting(false);
                return;
            }

            setSubmitSuccess(data.message ?? "Đã ghi nhận thu cá thành công!");
            setIsSubmitting(false);

            if (onOptimisticBuyback && selectedType) {
                onOptimisticBuyback(selectedType, weight, currentCatchValueVnd);
            }

            setTimeout(() => {
                onSuccess();
            }, 150);
        } catch {
            setSubmitError("Lỗi kết nối mạng. Vui lòng thử lại.");
            setIsSubmitting(false);
        }
    }

    return (
        <ModalPortal>
            <div
                className="fixed inset-0 z-150 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/60 backdrop-blur-xs modal-backdrop-animate font-sans"
                onClick={onBackdropClick}
            >
                <div className="relative my-auto w-full max-w-md rounded-xl bg-white border border-[#E5E7EB] p-4 sm:p-5 space-y-4 shadow-2xl max-h-[92dvh] overflow-y-auto modal-content-animate font-sans">
                    {/* Header */}
                    <div className="flex items-center justify-between border-b border-[#E5E7EB] pb-3">
                        <div>
                            <h3 className="text-base font-bold text-[#111827]">
                                Cân cá &amp; Thu cá
                            </h3>
                            <p className="text-xs text-[#6B7280]">
                                Tự cộng dồn cả vé · Đơn giá cố định theo cài đặt hồ
                            </p>
                        </div>
                        <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={onClose}
                            aria-label="Đóng"
                            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F8FAF8] px-3 text-xs font-bold text-[#111827] hover:bg-[#EAEAE6] active:scale-95 transition-all cursor-pointer"
                        >
                            ← Quay lại
                        </button>
                    </div>

                    {submitError && (
                        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-semibold text-[#B91C1C]">
                            {submitError}
                        </div>
                    )}
                    {submitSuccess && (
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm font-semibold text-[#15803D]">
                            {submitSuccess}
                        </div>
                    )}

                    {/* Nếu vé đã cân cá trước đó -> hiện tóm tắt cộng dồn */}
                    {priorSummary && priorSummary.hasFish && (
                        <div className="rounded-lg border border-[#C7DBD0] bg-[#F3F8F5] px-3 py-2 text-xs text-[#1B3B2B] flex items-center justify-between gap-2">
                            <span className="font-semibold">
                                Đã cân trước đó ({existingCatches.length} lần):
                            </span>
                            <span className="font-bold tabular-nums">
                                {priorSummary.totalWeightKg}kg · {formatPrice(priorSummary.totalSellBackVnd)}
                            </span>
                        </div>
                    )}

                    {/* Chọn loại cá (khóa đơn giá, không cho nhân viên tự sửa) */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-bold uppercase tracking-wide text-[#374151]">
                            Chọn loại cá (Đơn giá khóa cố định)
                        </label>
                        <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto pr-0.5">
                            {types.map((type) => {
                                const isSelected = selectedTypeId === type.id;
                                return (
                                    <button
                                        key={type.id}
                                        type="button"
                                        onClick={() => setSelectedTypeId(type.id)}
                                        className={`min-h-12 p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                                            isSelected
                                                ? "border-2 border-[#1B3B2B] bg-[#E8F0EC] text-[#111827]"
                                                : "border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F8FAF8]"
                                        }`}
                                    >
                                        <p className="truncate text-sm font-bold">{type.name}</p>
                                        <p className="text-xs font-semibold tabular-nums text-[#1B3B2B] mt-0.5">
                                            {formatPrice(type.pricePerKg)}/kg
                                        </p>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Nhập số kg to rõ, tự nhảy thành tiền ngay bên dưới */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <label className="text-xs font-bold uppercase tracking-wide text-[#374151]">
                                Số lượng cá (Kg)
                            </label>
                            {selectedType && weight > 0 && (
                                <span className="text-sm font-extrabold tabular-nums text-[#1B3B2B]">
                                    {disposition === "TAKE_HOME"
                                        ? "Tiền thu cá: 0đ"
                                        : `= ${formatPrice(currentCatchValueVnd)}`}
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => {
                                    const newW = Math.max(0.1, Math.round((weight - 0.5) * 100) / 100);
                                    const sep = weightInput.includes(".") ? "." : ",";
                                    setWeightInput(String(newW).replace(".", sep));
                                }}
                                className="h-12 w-12 rounded-lg border border-[#D1D5DB] bg-[#F3F4F6] font-bold text-[#111827] hover:bg-[#E5E7EB] cursor-pointer text-xl"
                            >
                                −
                            </button>
                            <input
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                value={weightInput}
                                onFocus={(e) => {
                                    const input = e.currentTarget;
                                    setTimeout(() => {
                                        try {
                                            input.select();
                                        } catch {}
                                    }, 50);
                                }}
                                onChange={(e) => setWeightInput(cleanWeightInput(e.target.value))}
                                className="h-12 flex-1 text-center font-bold tabular-nums text-xl text-[#111827] border border-[#D1D5DB] rounded-lg bg-white focus:outline-none focus:border-[#1B3B2B] focus:ring-2 focus:ring-[#1B3B2B]/20"
                            />
                            <button
                                type="button"
                                onClick={() => {
                                    const newW = Math.round((weight + 0.5) * 100) / 100;
                                    const sep = weightInput.includes(".") ? "." : ",";
                                    setWeightInput(String(newW).replace(".", sep));
                                }}
                                className="h-12 w-12 rounded-lg border border-[#D1D5DB] bg-[#F3F4F6] font-bold text-[#111827] hover:bg-[#E5E7EB] cursor-pointer text-xl"
                            >
                                +
                            </button>
                        </div>
                        {weight >= 8 && (
                            <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900">
                                Cá lớn ({weight}kg ≥ 8kg): Hệ thống sẽ tự động ghi nhật ký &amp; gửi cảnh báo đỏ cho Chủ hồ.
                            </p>
                        )}
                    </div>

                    {/* 2 nút thẻ lớn bắt buộc chọn: Bán lại hồ / Khách mang về */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-bold uppercase tracking-wide text-[#374151] block">
                            Hình thức xử lý cá
                        </label>
                        <div className="grid grid-cols-2 gap-2.5">
                            <button
                                type="button"
                                onClick={() => setDisposition("SELL_BACK")}
                                className={`min-h-14 rounded-xl border px-3 py-2 text-center cursor-pointer transition-all ${
                                    disposition === "SELL_BACK"
                                        ? "border-2 border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                        : "border-[#E5E7EB] bg-white text-[#4B5563]"
                                }`}
                            >
                                <span className="block text-sm font-extrabold">Bán lại hồ</span>
                                <span className="block text-[11px] font-medium opacity-80">
                                    Cộng tiền cá &amp; tính phụ thu
                                </span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setDisposition("TAKE_HOME")}
                                className={`min-h-14 rounded-xl border px-3 py-2 text-center cursor-pointer transition-all ${
                                    disposition === "TAKE_HOME"
                                        ? "border-2 border-[#B91C1C] bg-red-50 text-[#B91C1C]"
                                        : "border-[#E5E7EB] bg-white text-[#4B5563]"
                                }`}
                            >
                                <span className="block text-sm font-extrabold">Khách mang về</span>
                                <span className="block text-[11px] font-medium opacity-80">
                                    Tiền cá 0đ · Phụ thu tối đa
                                </span>
                            </button>
                        </div>
                    </div>

                    {/* Khung Xem trước Phụ thu cộng dồn (Live Preview) */}
                    {cumulativePreview && (
                        <div className="rounded-xl border border-[#E5E7EB] bg-[#F8FAF8] p-3.5 space-y-2 text-sm">
                            <div className="flex items-center justify-between">
                                <span className="text-[#4B5563] font-medium">
                                    Tổng tiền cá bán lại (cả vé):
                                </span>
                                <span className="font-bold tabular-nums text-[#15803D] text-base">
                                    {formatPrice(cumulativePreview.calc.totalSellBackVnd)}
                                </span>
                            </div>
                            <div className="flex items-center justify-between border-t border-[#E5E7EB] pt-2">
                                <span className="text-[#4B5563] font-medium">
                                    Phụ thu có cá (1 lần/vé):
                                </span>
                                <span className="font-bold tabular-nums text-[#1B3B2B] text-base">
                                    {formatPrice(cumulativePreview.calc.surchargeVnd)}
                                </span>
                            </div>
                            <div className="flex items-center justify-between border-t border-[#E5E7EB] pt-2">
                                <span className="text-[#111827] font-bold">
                                    {cumulativePreview.netAfterSurcharge >= 0
                                        ? "Khách thực nhận (chưa tính nước):"
                                        : "Khách đóng thêm (chưa tính nước):"}
                                </span>
                                <span
                                    className={`font-extrabold tabular-nums text-base ${
                                        cumulativePreview.netAfterSurcharge >= 0
                                            ? "text-[#B91C1C]"
                                            : "text-[#15803D]"
                                    }`}
                                >
                                    {formatPrice(Math.abs(cumulativePreview.netAfterSurcharge))}
                                </span>
                            </div>
                            {cumulativePreview.previewText && (
                                <p className="rounded-lg bg-[#E8F0EC] px-3 py-2 text-xs font-semibold text-[#1B3B2B] leading-relaxed">
                                    {cumulativePreview.previewText}
                                </p>
                            )}
                        </div>
                    )}

                    {/* Nút hành động */}
                    <div className="flex items-center gap-2.5 pt-1">
                        <Button
                            type="button"
                            size="lg"
                            variant="outline"
                            disabled={isSubmitting}
                            onClick={onClose}
                            className="flex-1 min-h-12"
                        >
                            Hủy
                        </Button>
                        <Button
                            type="button"
                            size="lg"
                            variant="primary"
                            isLoading={isSubmitting}
                            loadingText="Đang lưu…"
                            disabled={!selectedTypeId || weight <= 0}
                            onClick={handleConfirm}
                            className="flex-2 min-h-12"
                        >
                            Xác nhận thu cá
                        </Button>
                    </div>
                </div>
            </div>
        </ModalPortal>
    );
}
