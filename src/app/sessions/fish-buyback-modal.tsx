"use client";

import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { LiveCameraCapture } from "@/components/ui/live-camera-capture";
import { ModalPortal } from "@/components/ui/modal-portal";
import { useModalDismiss } from "@/hooks/use-modal-dismiss";
import {
    calculateFishSurcharge,
    DEFAULT_POND_PRICING_CONFIG,
    type PondPricingConfig,
} from "@/lib/pos/surcharge-engine";

function formatPrice(vnd: number): string {
    return new Intl.NumberFormat("vi-VN").format(vnd) + "đ";
}

function cleanWeightInput(raw: string): string {
    if (!raw) return "";

    // 1. Chỉ giữ số, dấu chấm và dấu phẩy
    let cleaned = raw.replace(/[^0-9.,]/g, "");

    // 2. Nếu bắt đầu bằng dấu phân tách (. hoặc ,), tự động thêm "0" ở trước: ví dụ ",5" -> "0,5"
    if (cleaned.startsWith(",") || cleaned.startsWith(".")) {
        cleaned = "0" + cleaned;
    }

    // 3. Chỉ giữ dấu phân tách đầu tiên (. hoặc ,), loại bỏ các dấu chấm/phẩy dư thừa phía sau
    const firstSepIndex = cleaned.search(/[.,]/);
    if (firstSepIndex !== -1) {
        const sep = cleaned[firstSepIndex];
        const before = cleaned.slice(0, firstSepIndex);
        const after = cleaned.slice(firstSepIndex + 1).replace(/[.,]/g, "");
        // Giới hạn tối đa 2 chữ số phần thập phân (hỗ trợ nhập 0,5 ; 3,4 ; 1,25 ; 12,50)
        const trimmedAfter = after.slice(0, 2);
        cleaned = before + sep + trimmedAfter;
    }

    // 4. Xử lý số 0 ở đầu số nguyên: "03" -> "3", "00" -> "0", nhưng giữ "0," và "0."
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
    const [photoUrl, setPhotoUrl] = useState<string | null>(null);
    const [pricingConfig, setPricingConfig] = useState<PondPricingConfig>(DEFAULT_POND_PRICING_CONFIG);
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
        fetch("/api/settings/pricing", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
                if (d?.settings) setPricingConfig(d.settings);
            })
            .catch(() => {});
    }, []);

    const selectedType = types.find((t) => t.id === selectedTypeId);
    const liveSurchargePreview =
        selectedType && weight > 0
            ? calculateFishSurcharge(
                  [{ weightKg: weight, pricePerKg: selectedType.pricePerKg, disposition }],
                  pricingConfig,
              )
            : null;
    const totalPayout =
        disposition === "TAKE_HOME"
            ? 0
            : selectedType
            ? Math.round(weight * selectedType.pricePerKg)
            : 0;
    const requiresLivePhoto = weight >= 5;

    async function handleConfirm() {
        if (!selectedTypeId || !selectedType) {
            setSubmitError("Vui lòng chọn loại cá.");
            return;
        }
        if (weight <= 0) {
            setSubmitError("Số kg cá phải lớn hơn 0.");
            return;
        }
        if (requiresLivePhoto && !photoUrl) {
            setSubmitError("Cá từ 5kg trở lên bắt buộc chụp ảnh trực tiếp từ Camera.");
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
                    photoUrl: photoUrl || null,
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
                onOptimisticBuyback(selectedType, weight, totalPayout);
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
            className="fixed inset-0 z-150 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/60 backdrop-blur-xs modal-backdrop-animate font-serif"
            onClick={onBackdropClick}
        >
            <div className="relative my-auto w-full max-w-sm rounded-[28px] bg-white border border-slate-100 p-4 sm:p-5 space-y-3.5 shadow-2xl max-h-[90dvh] overflow-y-auto modal-content-animate font-serif">
                <div className="flex items-center justify-between border-b border-[#E0E0E0] pb-2.5">
                    <div className="flex items-center gap-2">
                        <div className="flex h-7 w-7 items-center justify-center rounded-xs bg-[#FBEBEB] text-[#9E2A2B] border border-[#E9B6B7]">
                            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                            </svg>
                        </div>
                        <h3 className="text-sm font-bold uppercase tracking-wider text-[#1A1A1A] font-serif">
                            THU CÁ TỪ CẦN THỦ
                        </h3>
                    </div>
                    <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={onClose}
                        aria-label="Quay lại"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#CCCCCC] bg-[#F2F2F0] px-2.5 py-1.5 text-xs font-bold text-[#1A1A1A] hover:bg-[#EAEAE6] active:scale-95 transition-all cursor-pointer"
                    >
                        <span aria-hidden="true">←</span>
                        <span>Quay lại</span>
                    </button>
                </div>

                {submitError && (
                    <div className="rounded-xs border border-[#9E2A2B]/40 bg-[#FBEBEB] p-2 text-xs text-[#9E2A2B] font-bold font-serif">
                        {submitError}
                    </div>
                )}
                {submitSuccess && (
                    <div className="rounded-xs border border-[#2C4C3B]/40 bg-[#EAEFEA] p-2 text-xs text-[#2C4C3B] font-bold font-serif">
                        {submitSuccess}
                    </div>
                )}

                {/* Chọn loại cá */}
                <div className="space-y-1.5 font-serif">
                    <label className="text-xs font-bold text-[#1A1A1A] uppercase tracking-wide">
                        Chọn loại cá:
                    </label>
                    <div className="grid grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                        {types.map((type) => {
                            const isSelected = selectedTypeId === type.id;
                            return (
                                <button
                                    key={type.id}
                                    type="button"
                                    onClick={() => setSelectedTypeId(type.id)}
                                    className={`p-2 rounded-xs border text-left text-xs transition-colors font-serif cursor-pointer ${
                                        isSelected
                                            ? "border-2 border-[#2C4C3B] bg-[#EAEFEA] font-bold text-[#1A1A1A]"
                                            : "border-[#CCCCCC] bg-white text-[#1A1A1A] hover:bg-[#FAFAF7]"
                                    }`}
                                >
                                    <p className="truncate font-bold">{type.name}</p>
                                    <p className="font-serif text-[11px] text-[#2C4C3B] mt-0.5">{formatPrice(type.pricePerKg)}/kg</p>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Nhập số kg */}
                <div className="space-y-1.5 font-serif">
                    <label className="text-xs font-bold text-[#1A1A1A] uppercase tracking-wide">
                        Số lượng cá (Kg):
                    </label>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                const newW = Math.max(0.1, Math.round((weight - 0.5) * 100) / 100);
                                const sep = weightInput.includes(".") ? "." : ",";
                                setWeightInput(String(newW).replace(".", sep));
                            }}
                            className="h-10 w-10 rounded-xs border border-[#CCCCCC] bg-[#F2F2F0] font-bold text-[#1A1A1A] hover:bg-[#EAEAE6] cursor-pointer text-lg font-serif"
                        >
                            -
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
                            onChange={(e) => {
                                setWeightInput(cleanWeightInput(e.target.value));
                            }}
                            className="h-10 flex-1 text-center font-serif font-bold text-base text-[#1A1A1A] border border-[#CCCCCC] rounded-xs bg-white focus:outline-none focus:border-[#2C4C3B] focus:ring-1 focus:ring-[#2C4C3B]"
                        />
                        <button
                            type="button"
                            onClick={() => {
                                const newW = Math.round((weight + 0.5) * 100) / 100;
                                const sep = weightInput.includes(".") ? "." : ",";
                                setWeightInput(String(newW).replace(".", sep));
                            }}
                            className="h-10 w-10 rounded-xs border border-[#CCCCCC] bg-[#F2F2F0] font-bold text-[#1A1A1A] hover:bg-[#EAEAE6] cursor-pointer text-lg font-serif"
                        >
                            +
                        </button>
                    </div>
                </div>

                {/* 2 nút bắt buộc chọn: Bán lại hồ / Khách mang về */}
                <div className="space-y-1.5">
                    <label className="text-xs font-bold text-[#1A1A1A] block">
                        Hình thức xử lý cá:
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                        <button
                            type="button"
                            onClick={() => setDisposition("SELL_BACK")}
                            className={`min-h-12 rounded-lg border px-3 text-xs font-bold cursor-pointer transition-all ${
                                disposition === "SELL_BACK"
                                    ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                    : "border-[#DDDDDD] bg-white text-[#4B5563]"
                            }`}
                        >
                            Bán lại hồ
                        </button>
                        <button
                            type="button"
                            onClick={() => setDisposition("TAKE_HOME")}
                            className={`min-h-12 rounded-lg border px-3 text-xs font-bold cursor-pointer transition-all ${
                                disposition === "TAKE_HOME"
                                    ? "border-[#B91C1C] bg-red-50 text-[#B91C1C]"
                                    : "border-[#DDDDDD] bg-white text-[#4B5563]"
                            }`}
                        >
                            Khách mang về
                        </button>
                    </div>
                    {disposition === "TAKE_HOME" && (
                        <p className="text-[11px] font-semibold text-[#B91C1C]">
                            Tiền thu cá = 0đ · Tự động chốt Phụ thu có cá tối đa &amp; trừ tồn kho cá dưới hồ.
                        </p>
                    )}
                </div>

                {requiresLivePhoto && (
                    <LiveCameraCapture
                        label="Ảnh cân cá (>= 5kg bắt buộc chụp trực tiếp)"
                        required
                        value={photoUrl}
                        onChange={setPhotoUrl}
                        disabled={isSubmitting}
                    />
                )}

                {/* Tạm tính tiền cá & Xem trước Phụ thu (Live Preview) */}
                {selectedType && liveSurchargePreview && (
                    <div className="rounded-xl border border-[#E5E7EB] bg-[#F8FAF8] p-3.5 space-y-2 text-sm font-sans">
                        <div className="flex items-center justify-between">
                            <span className="text-[#4B5563] font-medium">Tiền cá trả khách:</span>
                            <span className="font-bold tabular-nums text-[#B91C1C] text-base">
                                {totalPayout > 0 ? `−${formatPrice(totalPayout)}` : "0đ"}
                            </span>
                        </div>
                        <div className="flex items-center justify-between border-t border-[#E5E7EB] pt-2">
                            <span className="text-[#4B5563] font-medium">Phụ thu có cá dự kiến:</span>
                            <span className="font-bold tabular-nums text-[#1B3B2B] text-base">
                                {formatPrice(liveSurchargePreview.surchargeVnd)}
                            </span>
                        </div>
                        {liveSurchargePreview.explain && (
                            <p className="rounded-lg bg-[#E8F0EC] px-2.5 py-1.5 text-xs font-semibold text-[#1B3B2B]">
                                {liveSurchargePreview.explain}
                            </p>
                        )}
                    </div>
                )}

                {/* Nút hành động */}
                <div className="flex items-center gap-2 pt-1 font-serif">
                    <Button
                        type="button"
                        size="md"
                        variant="outline"
                        disabled={isSubmitting}
                        onClick={onClose}
                        className="flex-1"
                    >
                        Hủy
                    </Button>
                    <Button
                        type="button"
                        size="md"
                        variant="primary"
                        isLoading={isSubmitting}
                        loadingText="Đang ghi nhận…"
                        disabled={!selectedTypeId || weight <= 0}
                        onClick={handleConfirm}
                        className="flex-2"
                    >
                        Xác nhận thu cá
                    </Button>
                </div>
            </div>
        </div>
        </ModalPortal>
    );
}
