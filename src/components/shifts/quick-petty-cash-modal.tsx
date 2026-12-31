"use client";

import { useEffect, useState } from "react";
import { LiveCameraCapture } from "@/components/ui/live-camera-capture";
import { ModalPortal } from "@/components/ui/modal-portal";
import {
    PETTY_CASH_CATEGORY_LABELS,
    type PettyCashCategory,
} from "@/lib/pos/shift-ledger-core";

interface StaffOption {
    userId: string;
    name: string;
    role: string;
}

export function QuickPettyCashModal({
    isOpen,
    onClose,
    onSuccess,
}: {
    isOpen: boolean;
    onClose: () => void;
    onSuccess?: () => void;
}) {
    const [amountInput, setAmountInput] = useState("");
    const [paymentMethod, setPaymentMethod] = useState<"CASH" | "BANK_TRANSFER">("CASH");
    const [category, setCategory] = useState<PettyCashCategory>("ICE_SUPPLIES");
    const [staffUserId, setStaffUserId] = useState("");
    const [staffList, setStaffList] = useState<StaffOption[]>([]);
    const [reason, setReason] = useState("");
    const [receiptImageUrl, setReceiptImageUrl] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        fetch("/api/shifts/petty-cash", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((json) => {
                if (!cancelled && Array.isArray(json?.staffList)) {
                    setStaffList(json.staffList);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [isOpen]);

    if (!isOpen) return null;

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (submitting) return;
        setError(null);

        const amountVnd = parseInt(amountInput.replace(/[^\d]/g, ""), 10);
        if (!amountVnd || amountVnd <= 0) {
            setError("Vui lòng nhập số tiền chi vặt hợp lệ.");
            return;
        }
        if (category === "STAFF_ADVANCE" && !staffUserId) {
            setError("Khi chọn 'Nhân viên ứng lương', bắt buộc chọn tên nhân viên.");
            return;
        }
        if (reason.trim().length < 3) {
            setError("Vui lòng nhập lý do chi vặt (ít nhất 3 ký tự).");
            return;
        }
        if (!receiptImageUrl) {
            setError("Bắt buộc chụp ảnh hóa đơn trực tiếp từ Camera.");
            return;
        }

        setSubmitting(true);
        try {
            const res = await fetch("/api/shifts/petty-cash", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    amountVnd,
                    paymentMethod,
                    category,
                    staffUserId: category === "STAFF_ADVANCE" ? staffUserId : null,
                    reason: reason.trim(),
                    receiptImageUrl,
                }),
            });
            const json = await res.json();
            if (!res.ok) {
                setError(json.error || "Không thể ghi phiếu chi vặt.");
                return;
            }
            setAmountInput("");
            setReason("");
            setReceiptImageUrl(null);
            setStaffUserId("");
            onSuccess?.();
            onClose();
        } catch {
            setError("Lỗi kết nối mạng. Vui lòng thử lại.");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <ModalPortal>
            <div
                className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 p-4 font-sans"
                role="dialog"
                aria-modal="true"
                onClick={() => !submitting && onClose()}
            >
                <form
                    onSubmit={handleSubmit}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full max-w-md max-h-[90dvh] flex flex-col overflow-hidden rounded-xl border border-[#E5E7EB] bg-white"
                >
                    <div className="flex items-center justify-between border-b border-[#E5E7EB] bg-amber-50 px-5 py-4 shrink-0">
                        <div>
                            <span className="inline-flex rounded-md bg-amber-600 px-2 py-0.5 text-xs font-bold text-white">
                                − Chi vặt trong ca
                            </span>
                            <h2 className="mt-1 text-lg font-bold text-[#111827]">
                                Lập phiếu chi vặt
                            </h2>
                        </div>
                        <button
                            type="button"
                            disabled={submitting}
                            onClick={onClose}
                            className="flex h-11 w-11 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white text-base font-bold text-[#4B5563] cursor-pointer"
                        >
                            ✕
                        </button>
                    </div>

                    <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                        <div className="space-y-1.5">
                            <label className="block text-sm font-bold text-[#111827]">
                                Số tiền chi (VNĐ) <span className="text-[#B91C1C]">*</span>
                            </label>
                            <input
                                type="tel"
                                inputMode="numeric"
                                value={amountInput}
                                onChange={(e) => setAmountInput(e.target.value)}
                                placeholder="VD: 50000"
                                className="h-14 w-full rounded-lg border border-[#E5E7EB] bg-white px-4 text-xl font-bold tabular-nums text-[#111827]"
                            />
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => setPaymentMethod("CASH")}
                                className={`min-h-12 rounded-lg border text-sm font-bold cursor-pointer ${
                                    paymentMethod === "CASH"
                                        ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                        : "border-[#E5E7EB] bg-white text-[#4B5563]"
                                }`}
                            >
                                Tiền mặt (Két)
                            </button>
                            <button
                                type="button"
                                onClick={() => setPaymentMethod("BANK_TRANSFER")}
                                className={`min-h-12 rounded-lg border text-sm font-bold cursor-pointer ${
                                    paymentMethod === "BANK_TRANSFER"
                                        ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                        : "border-[#E5E7EB] bg-white text-[#4B5563]"
                                }`}
                            >
                                Chuyển khoản
                            </button>
                        </div>

                        <div className="space-y-1.5">
                            <label className="block text-sm font-bold text-[#111827]">
                                Phân loại chi
                            </label>
                            <select
                                value={category}
                                onChange={(e) => setCategory(e.target.value as PettyCashCategory)}
                                className="h-12 w-full rounded-lg border border-[#E5E7EB] bg-white px-3.5 text-sm font-semibold text-[#111827]"
                            >
                                {(Object.keys(PETTY_CASH_CATEGORY_LABELS) as PettyCashCategory[]).map(
                                    (cat) => (
                                        <option key={cat} value={cat}>
                                            {PETTY_CASH_CATEGORY_LABELS[cat]}
                                        </option>
                                    ),
                                )}
                            </select>
                        </div>

                        {category === "STAFF_ADVANCE" && (
                            <div className="space-y-1.5">
                                <label className="block text-sm font-bold text-[#111827]">
                                    Tên nhân viên ứng lương <span className="text-[#B91C1C]">*</span>
                                </label>
                                <select
                                    value={staffUserId}
                                    onChange={(e) => setStaffUserId(e.target.value)}
                                    className="h-12 w-full rounded-lg border border-[#E5E7EB] bg-white px-3.5 text-sm font-semibold text-[#111827]"
                                >
                                    <option value="">-- Chọn nhân viên --</option>
                                    {staffList.map((s) => (
                                        <option key={s.userId} value={s.userId}>
                                            {s.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="space-y-1.5">
                            <label className="block text-sm font-bold text-[#111827]">
                                Lý do chi <span className="text-[#B91C1C]">*</span>
                            </label>
                            <input
                                type="text"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                placeholder="VD: Mua đá cây, mua bao bì..."
                                className="h-12 w-full rounded-lg border border-[#E5E7EB] bg-white px-4 text-sm text-[#111827]"
                            />
                        </div>

                        <LiveCameraCapture
                            label="Chụp ảnh hóa đơn chi vặt"
                            required
                            value={receiptImageUrl}
                            onChange={setReceiptImageUrl}
                            disabled={submitting}
                        />

                        {error && (
                            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-[#B91C1C]">
                                {error}
                            </div>
                        )}
                    </div>

                    <div className="flex gap-3 border-t border-[#E5E7EB] bg-white px-5 py-4 shrink-0">
                        <button
                            type="button"
                            disabled={submitting}
                            onClick={onClose}
                            className="min-h-12 flex-1 rounded-lg border border-[#E5E7EB] bg-white text-sm font-bold text-[#111827] cursor-pointer"
                        >
                            Đóng
                        </button>
                        <button
                            type="submit"
                            disabled={submitting}
                            className="min-h-12 flex-2 rounded-lg bg-amber-600 px-4 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                        >
                            {submitting ? "Đang lưu..." : "Xác nhận chi vặt"}
                        </button>
                    </div>
                </form>
            </div>
        </ModalPortal>
    );
}
