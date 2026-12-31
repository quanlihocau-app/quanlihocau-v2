"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InlineAlert } from "@/components/ui/inline-alert";
import { ModalPortal } from "@/components/ui/modal-portal";
import { usePrinter } from "@/lib/printing/use-printer";
import { PaymentReceiptData } from "@/lib/printing/types";
import { useNetworkStatus } from "@/lib/network/use-network-status";
import { useModalDismiss } from "@/hooks/use-modal-dismiss";
import { PondTransferQr } from "@/components/payments/pond-transfer-qr";

interface SettlementPreviewData {
    session: {
        id: string;
        status: string;
        customerName: string;
        customerPhone: string | null;
        packageName: string;
        packageDurationMinutes: number;
        huts: Array<{ id: string; name: string; areaName: string | null }>;
    };
    invoice: {
        id: string;
        status: string;
        lines: Array<{
            id: string;
            name: string;
            quantity: number;
            unitPrice: number;
            totalVnd: number;
            productId: string | null;
        }>;
        payments: Array<{
            id: string;
            amountVnd: number;
            direction: "IN" | "OUT";
            method: string;
            createdAt: string;
        }>;
    } | null;
    financials: {
        packageTotalVnd: number;
        itemsTotalVnd: number;
        extensionsTotalVnd: number;
        overtimeTotalVnd?: number;
        overtimeMinutes?: number;
        fishBuybackTotalVnd?: number;
        otherTotalVnd: number;
        grossChargeVnd: number;
        invoiceTotalVnd?: number;
        totalPaidVnd: number;
        totalDeductionsVnd?: number;
        netBalanceVnd?: number;
        netDueVnd: number;
        refundVnd: number;
    };
}

interface SettlementCheckoutModalProps {
    sessionId: string;
    isOpen: boolean;
    onClose: () => void;
    onCompleted?: (sessionId?: string) => void;
}

function formatVnd(amount: number): string {
    return new Intl.NumberFormat("vi-VN").format(amount) + " đ";
}

export function SettlementCheckoutModal({
    sessionId,
    isOpen,
    onClose,
    onCompleted,
}: SettlementCheckoutModalProps) {
    const { printPaymentReceipt } = usePrinter();
    const { isOnline } = useNetworkStatus();

    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [preview, setPreview] = useState<SettlementPreviewData | null>(null);

    // Form inputs
    const [collectAmount, setCollectAmount] = useState<number | string>("");
    const [paymentMethod, setPaymentMethod] = useState<"CASH" | "BANK_TRANSFER">("CASH");
    const [note, setNote] = useState("");
    const [showNoteInput, setShowNoteInput] = useState(false);

    // Submit state
    const [submittingMode, setSubmittingMode] = useState<"print" | "no-print" | null>(null);
    const [submitError, setSubmitError] = useState<string | null>(null);

    // Only shown if session closed successfully but printer failed (so user can retry printing)
    const [printRetryReceipt, setPrintRetryReceipt] = useState<PaymentReceiptData | null>(null);
    const [isRetryingPrint, setIsRetryingPrint] = useState(false);

    const isSubmitting = submittingMode !== null;

    const handleFinishAndClose = () => {
        if (onCompleted) onCompleted(sessionId);
        onClose();
    };

    const { onBackdropClick } = useModalDismiss({
        isOpen,
        onClose: () => {
            if (printRetryReceipt) {
                handleFinishAndClose();
            } else {
                onClose();
            }
        },
        disabled: isSubmitting || isRetryingPrint,
    });

    // Fetch live figures on open
    useEffect(() => {
        if (!isOpen) return;

        let active = true;
        setLoading(true);
        setLoadError(null);
        setSubmitError(null);
        setPrintRetryReceipt(null);
        setShowNoteInput(false);
        setNote("");

        async function fetchPreview() {
            try {
                const res = await fetch(`/api/fishing-sessions/${sessionId}`);
                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    if (active) {
                        setLoadError(errData.error || "Không thể tải bảng quyết toán phiên câu.");
                        setLoading(false);
                    }
                    return;
                }

                const data: SettlementPreviewData = await res.json();
                if (active) {
                    setPreview(data);
                    setCollectAmount(data.financials.netDueVnd > 0 ? data.financials.netDueVnd : 0);
                    setLoading(false);
                }
            } catch {
                if (active) {
                    setLoadError("Lỗi kết nối mạng khi tải dữ liệu quyết toán.");
                    setLoading(false);
                }
            }
        }

        fetchPreview();

        return () => {
            active = false;
        };
    }, [sessionId, isOpen]);

    async function handleRetryPrint() {
        if (!printRetryReceipt) return;
        setIsRetryingPrint(true);
        setSubmitError(null);
        try {
            const result = await printPaymentReceipt(
                { ...printRetryReceipt, isReprint: true },
                {
                    jobId: `checkout-retry-${printRetryReceipt.invoiceId}-${Date.now()}`,
                    manual: true,
                },
            );
            if (result.success) {
                handleFinishAndClose();
            } else {
                setSubmitError(result.error || "Chưa gửi được vé đến máy in.");
            }
        } catch (error) {
            setSubmitError(error instanceof Error ? error.message : "Chưa gửi được vé đến máy in.");
        } finally {
            setIsRetryingPrint(false);
        }
    }

    async function handleConfirmCheckout(shouldPrint: boolean) {
        if (!preview || isSubmitting) return;

        setSubmittingMode(shouldPrint ? "print" : "no-print");
        setSubmitError(null);

        const netDue = preview.financials.netDueVnd;
        const refundVnd = Math.round(preview.financials.refundVnd);
        const rawCollect = typeof collectAmount === "string" ? Number(collectAmount) : collectAmount;
        const numCollect = Math.round(rawCollect);

        const payload: {
            action: "COMPLETE";
            settlement?: {
                amountVnd?: number;
                paymentMethod?: "CASH" | "BANK_TRANSFER";
                refundVnd?: number;
                note?: string;
            };
        } = {
            action: "COMPLETE",
            settlement: {
                paymentMethod,
                note: note.trim() || undefined,
            },
        };

        if (netDue > 0 && numCollect > 0) {
            payload.settlement!.amountVnd = numCollect;
        } else if (refundVnd > 0) {
            payload.settlement!.refundVnd = refundVnd;
        }

        try {
            const res = await fetch(`/api/fishing-sessions/${sessionId}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });

            const result = await res.json();

            if (!res.ok) {
                const rawError =
                    typeof result.error === "object" && result.error !== null
                        ? result.error.message
                        : result.error;
                const errorMsg = result.details
                    ? `${rawError || "Không thể hoàn tất quyết toán phiên."} (${result.details})`
                    : rawError || "Không thể hoàn tất quyết toán phiên.";
                setSubmitError(errorMsg);
                setSubmittingMode(null);
                return;
            }

            if (shouldPrint && result.receiptData) {
                try {
                    const printResult = await printPaymentReceipt(result.receiptData, {
                        jobId: `checkout-${sessionId}-${result.receiptData.invoiceId}`,
                        manual: false,
                    });
                    if (!printResult.success) {
                        setPrintRetryReceipt(result.receiptData);
                        setSubmitError(
                            `Phiên đã đóng xong, nhưng máy in chưa nhận lệnh: ${printResult.error || "Kiểm tra kết nối máy in."}`,
                        );
                        setSubmittingMode(null);
                        return;
                    }
                } catch (error) {
                    setPrintRetryReceipt(result.receiptData);
                    setSubmitError(
                        `Phiên đã đóng xong, nhưng máy in chưa nhận lệnh: ${error instanceof Error ? error.message : "Kiểm tra kết nối máy in."}`,
                    );
                    setSubmittingMode(null);
                    return;
                }
            }

            // 1-step done: notify parent and close immediately
            if (onCompleted) onCompleted(sessionId);
            onClose();
        } catch {
            setSubmitError("Lỗi kết nối mạng khi ghi nhận thanh toán quyết toán.");
            setSubmittingMode(null);
        }
    }

    if (!isOpen) return null;

    const hasExtras =
        preview &&
        (preview.financials.extensionsTotalVnd > 0 ||
            preview.financials.itemsTotalVnd > 0 ||
            (preview.financials.overtimeTotalVnd ?? 0) > 0 ||
            (preview.financials.fishBuybackTotalVnd ?? 0) > 0);

    return (
        <ModalPortal>
            <div
                className="fixed inset-0 z-150 flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-xs modal-backdrop-animate font-sans"
                onClick={onBackdropClick}
                role="dialog"
                aria-modal="true"
            >
                <div
                    className="relative my-auto w-full max-w-md max-h-[92dvh] overflow-hidden rounded-2xl bg-white border border-[#E5E7EB] shadow-xl flex flex-col modal-content-animate"
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Header */}
                    <div className="flex items-center justify-between border-b border-[#E5E7EB] bg-[#F8FAF8] px-4 py-3 shrink-0">
                        <div className="min-w-0">
                            <h3 className="text-base font-bold font-serif uppercase tracking-wide text-[#111827]">
                                KẾT THÚC &amp; ĐÓNG PHIÊN
                            </h3>
                            {preview && (
                                <p className="text-sm font-medium text-[#4B5563] truncate">
                                    {preview.session.huts.map((h) => h.name).join(", ")} · {preview.session.customerName}
                                </p>
                            )}
                        </div>
                        {!isSubmitting && (
                            <button
                                type="button"
                                onClick={printRetryReceipt ? handleFinishAndClose : onClose}
                                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-bold text-[#111827] hover:bg-[#F3F4F6] active:scale-95 transition-all cursor-pointer"
                                aria-label="Quay lại"
                            >
                                <span aria-hidden="true">←</span>
                                <span>Quay lại</span>
                            </button>
                        )}
                    </div>

                    {/* Content Body */}
                    <div className="flex-1 overflow-y-auto p-4 space-y-3">
                        {printRetryReceipt ? (
                            <div className="space-y-4 py-2 text-center">
                                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#E8F0EC] text-[#166534] text-xl font-bold">
                                    ✓
                                </div>
                                <p className="text-base font-bold text-[#111827]">
                                    Phiên câu đã đóng thành công
                                </p>
                                {submitError && <InlineAlert type="error" message={submitError} />}
                                <div className="grid grid-cols-2 gap-3 pt-1">
                                    <Button
                                        type="button"
                                        size="md"
                                        variant="outline"
                                        onClick={handleFinishAndClose}
                                        className="min-h-12 w-full text-sm font-semibold"
                                    >
                                        Bỏ qua in
                                    </Button>
                                    <Button
                                        type="button"
                                        size="md"
                                        variant="primary"
                                        isLoading={isRetryingPrint}
                                        onClick={handleRetryPrint}
                                        className="min-h-12 w-full bg-[#1B3B2B] hover:bg-[#142d20] text-white text-sm font-semibold"
                                    >
                                        🖨️ Thử in lại
                                    </Button>
                                </div>
                            </div>
                        ) : loading ? (
                            <div className="flex flex-col items-center justify-center py-10 space-y-2">
                                <div className="h-7 w-7 animate-spin rounded-full border-2 border-[#1B3B2B] border-t-transparent" />
                                <p className="text-sm font-medium text-[#4B5563]">
                                    Đang tải số liệu…
                                </p>
                            </div>
                        ) : loadError ? (
                            <div className="space-y-3 py-2">
                                <InlineAlert type="error" message={loadError} />
                                <Button size="md" variant="outline" onClick={onClose} className="min-h-12 w-full">
                                    Đóng
                                </Button>
                            </div>
                        ) : preview ? (
                            <div className="space-y-3">
                                {submitError && <InlineAlert type="error" message={submitError} />}

                                {/* Highlight Amount Box */}
                                <div
                                    className={`rounded-xl p-3.5 text-center border ${
                                        preview.financials.refundVnd > 0
                                            ? (preview.financials.fishBuybackTotalVnd ?? 0) > 0
                                                ? "border-[#15803D]/40 bg-[#E8F0EC] text-[#1B3B2B]"
                                                : "border-[#B91C1C]/30 bg-red-50 text-[#B91C1C]"
                                            : preview.financials.netDueVnd > 0
                                            ? "border-[#15803D]/40 bg-[#E8F0EC] text-[#1B3B2B]"
                                            : "border-[#E5E7EB] bg-[#F8FAF8] text-[#111827]"
                                    }`}
                                >
                                    <span className="text-xs font-bold uppercase tracking-wider block">
                                        {preview.financials.refundVnd > 0
                                            ? (preview.financials.fishBuybackTotalVnd ?? 0) > 0
                                                ? "🐟 Trả khách thu cá"
                                                : "Cần thối lại khách"
                                            : preview.financials.netDueVnd > 0
                                            ? "Cần thu thêm"
                                            : "Đã thanh toán đủ"}
                                    </span>
                                    <span className="text-2xl font-bold font-serif tabular-nums block mt-0.5">
                                        {preview.financials.refundVnd > 0
                                            ? formatVnd(preview.financials.refundVnd)
                                            : preview.financials.netDueVnd > 0
                                            ? formatVnd(preview.financials.netDueVnd)
                                            : "0 đ"}
                                    </span>
                                </div>

                                {/* Compact Financial Summary */}
                                <div className="rounded-xl border border-[#E5E7EB] bg-[#F8FAF8] px-3.5 py-2.5 text-sm space-y-1">
                                    <div className="flex justify-between text-[#4B5563]">
                                        <span>Tiền gói:</span>
                                        <span className="font-semibold text-[#111827] tabular-nums">
                                            {formatVnd(preview.financials.packageTotalVnd)}
                                        </span>
                                    </div>
                                    {hasExtras && (
                                        <>
                                            {preview.financials.extensionsTotalVnd > 0 && (
                                                <div className="flex justify-between text-[#4B5563]">
                                                    <span>Gia hạn:</span>
                                                    <span className="font-semibold text-[#111827] tabular-nums">
                                                        +{formatVnd(preview.financials.extensionsTotalVnd)}
                                                    </span>
                                                </div>
                                            )}
                                            {preview.financials.itemsTotalVnd > 0 && (
                                                <div className="flex justify-between text-[#4B5563]">
                                                    <span>Đồ uống / mồi:</span>
                                                    <span className="font-semibold text-[#111827] tabular-nums">
                                                        +{formatVnd(preview.financials.itemsTotalVnd)}
                                                    </span>
                                                </div>
                                            )}
                                            {(preview.financials.overtimeTotalVnd ?? 0) > 0 && (
                                                <div className="flex justify-between text-[#B91C1C] font-semibold">
                                                    <span>Quá giờ ({preview.financials.overtimeMinutes}p):</span>
                                                    <span className="tabular-nums">
                                                        +{formatVnd(preview.financials.overtimeTotalVnd ?? 0)}
                                                    </span>
                                                </div>
                                            )}
                                            {(preview.financials.fishBuybackTotalVnd ?? 0) > 0 && (
                                                <div className="flex justify-between text-[#166534] font-semibold">
                                                    <span>Thu cá mua lại:</span>
                                                    <span className="tabular-nums">
                                                        -{formatVnd(preview.financials.fishBuybackTotalVnd ?? 0)}
                                                    </span>
                                                </div>
                                            )}
                                        </>
                                    )}
                                    <div className="border-t border-[#E5E7EB] pt-1 flex justify-between font-semibold text-[#111827]">
                                        <span>Đã thu trước:</span>
                                        <span className="text-[#166534] tabular-nums">
                                            {formatVnd(preview.financials.totalPaidVnd)}
                                        </span>
                                    </div>
                                </div>

                                {/* Payment / Refund Method Selector (only when money changes hands) */}
                                {(preview.financials.netDueVnd > 0 || preview.financials.refundVnd > 0) && (
                                    <div className="space-y-2">
                                        <div className="grid grid-cols-2 gap-2.5">
                                            <button
                                                type="button"
                                                onClick={() => setPaymentMethod("CASH")}
                                                className={`min-h-12 rounded-lg border text-sm font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                                                    paymentMethod === "CASH"
                                                        ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                                        : "border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F8FAF8]"
                                                }`}
                                            >
                                                💵 Tiền mặt
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setPaymentMethod("BANK_TRANSFER")}
                                                className={`min-h-12 rounded-lg border text-sm font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                                                    paymentMethod === "BANK_TRANSFER"
                                                        ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                                        : "border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F8FAF8]"
                                                }`}
                                            >
                                                🏦 {preview.financials.netDueVnd > 0 ? "Chuyển khoản QR" : "Chuyển khoản"}
                                            </button>
                                        </div>
                                        {paymentMethod === "BANK_TRANSFER" &&
                                            preview.financials.netDueVnd > 0 &&
                                            preview.invoice && (
                                                <PondTransferQr
                                                    amountVnd={preview.financials.netDueVnd}
                                                    orderCode={preview.invoice.id.slice(0, 8)}
                                                />
                                            )}
                                    </div>
                                )}

                                {/* Optional Note (collapsed by default to keep UI minimal) */}
                                {showNoteInput ? (
                                    <Input
                                        label="Ghi chú (tùy chọn)"
                                        type="text"
                                        value={note}
                                        onChange={(e) => setNote(e.target.value)}
                                        placeholder="Nhập ghi chú nếu có..."
                                    />
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => setShowNoteInput(true)}
                                        className="text-xs font-medium text-[#4B5563] hover:text-[#1B3B2B] hover:underline cursor-pointer"
                                    >
                                        + Thêm ghi chú
                                    </button>
                                )}

                                {/* Offline Alert */}
                                {!isOnline && (
                                    <div className="rounded-lg border border-[#B91C1C]/30 bg-red-50 p-2.5 text-xs text-[#B91C1C]">
                                        <strong>Đang mất mạng:</strong> Cần kết nối mạng để đóng phiên và lưu sổ quỹ.
                                    </div>
                                )}
                            </div>
                        ) : null}
                    </div>

                    {/* STICKY FOOTER: Direct 1-click Print or No-Print choice */}
                    {!printRetryReceipt && preview && (
                        <div className="border-t border-[#E5E7EB] bg-white px-4 py-3 shrink-0 space-y-2">
                            <p className="text-xs font-semibold text-center text-[#4B5563]">
                                {!isOnline
                                    ? "Đang mất mạng — Không thể đóng phiên"
                                    : "Bạn có muốn in vé khi đóng phiên?"}
                            </p>
                            <div className="grid grid-cols-2 gap-3">
                                <Button
                                    type="button"
                                    size="md"
                                    variant="outline"
                                    isLoading={submittingMode === "no-print"}
                                    loadingText="Đang đóng…"
                                    disabled={isSubmitting || !isOnline}
                                    onClick={() => handleConfirmCheckout(false)}
                                    className="min-h-12 w-full bg-[#E8F0EC] text-[#1B3B2B] border border-[#E5E7EB] hover:bg-[#dceae3] text-sm font-semibold"
                                >
                                    Không in
                                </Button>
                                <Button
                                    type="button"
                                    size="md"
                                    variant="primary"
                                    isLoading={submittingMode === "print"}
                                    loadingText="Đang in…"
                                    disabled={isSubmitting || !isOnline}
                                    onClick={() => handleConfirmCheckout(true)}
                                    className="min-h-12 w-full bg-[#1B3B2B] hover:bg-[#142d20] text-white text-sm font-semibold"
                                >
                                    🖨️ In vé
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </ModalPortal>
    );
}
