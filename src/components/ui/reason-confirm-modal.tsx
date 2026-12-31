"use client";

import React, { useEffect, useRef, useState } from "react";
import { ModalPortal } from "@/components/ui/modal-portal";

export type ReasonConfirmActionType = "delete" | "edit" | "cancel";

export interface ReasonConfirmModalProps {
    isOpen: boolean;
    title: string;
    description?: string;
    warning?: string;
    actionType: ReasonConfirmActionType;
    confirmLabel?: string;
    cancelLabel?: string;
    reasonPlaceholder?: string;
    defaultReason?: string;
    suggestions?: string[];
    minReasonLength?: number;
    isLoading?: boolean;
    error?: string | null;
    onCancel: () => void;
    onConfirm: (reason: string) => void | Promise<void>;
}

const ACTION_BADGE: Record<
    ReasonConfirmActionType,
    { label: string; className: string; buttonClassName: string }
> = {
    delete: {
        label: "Thao tác xóa",
        className: "bg-red-50 text-[#B91C1C] border border-red-200",
        buttonClassName:
            "bg-[#B91C1C] text-white hover:bg-[#991B1B] focus-visible:ring-[#B91C1C]",
    },
    cancel: {
        label: "Thao tác hủy",
        className: "bg-red-50 text-[#B91C1C] border border-red-200",
        buttonClassName:
            "bg-[#B91C1C] text-white hover:bg-[#991B1B] focus-visible:ring-[#B91C1C]",
    },
    edit: {
        label: "Thao tác sửa",
        className: "bg-[#E8F0EC] text-[#1B3B2B] border border-[#C7DBD0]",
        buttonClassName:
            "bg-[#1B3B2B] text-white hover:bg-[#142d20] focus-visible:ring-[#1B3B2B]",
    },
};

const DEFAULT_SUGGESTIONS: Record<ReasonConfirmActionType, string[]> = {
    delete: ["Nhập nhầm dữ liệu", "Không còn sử dụng", "Trùng lặp thông tin"],
    cancel: ["Khách đổi ý", "Thao tác nhầm", "Sai thông tin giao dịch"],
    edit: ["Cập nhật lại thông tin", "Điều chỉnh theo thực tế", "Sửa lỗi nhập liệu"],
};

export function ReasonConfirmModal(props: ReasonConfirmModalProps) {
    if (!props.isOpen) return null;
    return <ReasonConfirmModalContent {...props} />;
}

function ReasonConfirmModalContent({
    title,
    description,
    warning,
    actionType,
    confirmLabel = "Đồng ý",
    cancelLabel = "Đóng",
    reasonPlaceholder = "Nhập lý do thực hiện (bắt buộc, tối thiểu 3 ký tự)...",
    defaultReason = "",
    suggestions,
    minReasonLength = 3,
    isLoading = false,
    error = null,
    onCancel,
    onConfirm,
}: ReasonConfirmModalProps) {
    const [reason, setReason] = useState(defaultReason);
    const [touched, setTouched] = useState(false);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    useEffect(() => {
        const timer = setTimeout(() => {
            textareaRef.current?.focus();
        }, 40);
        return () => clearTimeout(timer);
    }, []);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !isLoading) {
                onCancel();
            }
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [isLoading, onCancel]);

    const trimmedReason = reason.trim();
    const isValid = trimmedReason.length >= minReasonLength;
    const badge = ACTION_BADGE[actionType];
    const quickChips = suggestions ?? DEFAULT_SUGGESTIONS[actionType];

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setTouched(true);
        if (!isValid || isLoading) return;
        await onConfirm(trimmedReason);
    };

    return (
        <ModalPortal>
            <div
                className="fixed inset-0 z-[220] flex items-center justify-center bg-black/40 p-4"
                role="dialog"
                aria-modal="true"
                aria-labelledby="reason-confirm-title"
                onClick={() => {
                    if (!isLoading) onCancel();
                }}
            >
                <form
                    onSubmit={handleSubmit}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full max-w-md overflow-hidden rounded-xl border border-[#E5E7EB] bg-white font-sans"
                >
                    {/* Header */}
                    <div className="flex items-start justify-between gap-3 border-b border-[#E5E7EB] bg-[#F8FAF8] px-5 py-4">
                        <div className="space-y-1">
                            <span
                                className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${badge.className}`}
                            >
                                {badge.label}
                            </span>
                            <h2
                                id="reason-confirm-title"
                                className="font-serif text-lg font-bold text-[#111827]"
                            >
                                {title}
                            </h2>
                        </div>
                        <button
                            type="button"
                            disabled={isLoading}
                            onClick={onCancel}
                            aria-label="Đóng hộp thoại"
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[#4B5563] hover:bg-white hover:text-[#111827] disabled:opacity-40 cursor-pointer"
                        >
                            <svg
                                className="h-5 w-5"
                                fill="none"
                                viewBox="0 0 24 24"
                                strokeWidth={2}
                                stroke="currentColor"
                            >
                                <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M6 18 18 6M6 6l12 12"
                                />
                            </svg>
                        </button>
                    </div>

                    {/* Body */}
                    <div className="max-h-[65dvh] space-y-4 overflow-y-auto px-5 py-4">
                        {description && (
                            <p className="text-sm leading-relaxed text-[#111827]">
                                {description}
                            </p>
                        )}

                        {warning && (
                            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-[#92400E]">
                                {warning}
                            </div>
                        )}

                        <div className="space-y-2">
                            <label
                                htmlFor="action-reason-input"
                                className="block text-sm font-semibold text-[#111827]"
                            >
                                Lý do thực hiện{" "}
                                <span className="text-[#B91C1C]">*</span>
                            </label>
                            <textarea
                                ref={textareaRef}
                                id="action-reason-input"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                onBlur={() => setTouched(true)}
                                disabled={isLoading}
                                rows={3}
                                maxLength={500}
                                placeholder={reasonPlaceholder}
                                className="w-full rounded-lg border border-[#E5E7EB] bg-white px-3.5 py-2.5 text-sm text-[#111827] placeholder:text-[#4B5563] focus:border-[#1B3B2B] focus:outline-none focus:ring-1 focus:ring-[#1B3B2B] disabled:bg-[#F8FAF8]"
                            />

                            {quickChips.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pt-0.5">
                                    {quickChips.map((chip) => (
                                        <button
                                            key={chip}
                                            type="button"
                                            disabled={isLoading}
                                            onClick={() => {
                                                setReason(chip);
                                                setTouched(true);
                                            }}
                                            className="rounded-md border border-[#E5E7EB] bg-[#F8FAF8] px-2.5 py-1.5 text-xs font-medium text-[#4B5563] hover:border-[#1B3B2B] hover:text-[#1B3B2B] transition-colors cursor-pointer"
                                        >
                                            {chip}
                                        </button>
                                    ))}
                                </div>
                            )}

                            {touched && !isValid && (
                                <p className="text-sm font-medium text-[#B91C1C]">
                                    Vui lòng nhập lý do ít nhất {minReasonLength} ký tự.
                                </p>
                            )}
                        </div>

                        {error && (
                            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-[#B91C1C]">
                                {error}
                            </div>
                        )}
                    </div>

                    {/* Footer */}
                    <div className="flex items-center gap-3 border-t border-[#E5E7EB] bg-white px-5 py-4">
                        <button
                            type="button"
                            disabled={isLoading}
                            onClick={onCancel}
                            className="inline-flex min-h-12 flex-1 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-4 text-sm font-medium text-[#111827] hover:bg-[#F8FAF8] active:scale-[0.98] transition-all disabled:opacity-40 cursor-pointer"
                        >
                            {cancelLabel}
                        </button>
                        <button
                            type="submit"
                            disabled={isLoading || !isValid}
                            className={`inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-offset-1 transition-all disabled:opacity-40 cursor-pointer ${badge.buttonClassName}`}
                        >
                            {isLoading ? "Đang xử lý..." : confirmLabel}
                        </button>
                    </div>
                </form>
            </div>
        </ModalPortal>
    );
}
