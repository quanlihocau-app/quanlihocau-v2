"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";

export function VoidInvoiceButton({ invoiceId }: { invoiceId: string }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    async function handleConfirmVoid(reason: string) {
        setSaving(true);
        setError(null);
        try {
            const response = await fetch(`/api/invoices/${invoiceId}/void`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reason }),
            });
            const data = await response.json();
            if (!response.ok) {
                setError(data.error || "Không hủy được hóa đơn.");
                setSaving(false);
                return;
            }
            setOpen(false);
            setSaving(false);
            router.refresh();
        } catch {
            setError("Lỗi kết nối.");
            setSaving(false);
        }
    }

    return (
        <div className="print:hidden">
            <button
                type="button"
                onClick={() => {
                    setError(null);
                    setOpen(true);
                }}
                className="min-h-12 rounded-lg border border-red-300 bg-red-50 px-4 text-sm font-semibold text-[#B91C1C] hover:bg-red-100 transition-colors cursor-pointer"
            >
                Hủy hóa đơn
            </button>

            <ReasonConfirmModal
                isOpen={open}
                actionType="cancel"
                title="Xác nhận hủy hóa đơn"
                description="Hủy hóa đơn đã chốt. Khoản tiền đã thu (nếu có) sẽ được tự động ghi nhận phiếu chi hoàn."
                warning="Thao tác này không thể hoàn tác và sẽ được lưu vào Nhật ký thao tác."
                confirmLabel="Đồng ý hủy hóa đơn"
                isLoading={saving}
                error={error}
                onCancel={() => {
                    setOpen(false);
                    setError(null);
                }}
                onConfirm={handleConfirmVoid}
            />
        </div>
    );
}
