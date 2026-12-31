"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface BottomSheetProps {
    isOpen: boolean;
    onClose: () => void;
    title?: React.ReactNode;
    description?: React.ReactNode;
    children: React.ReactNode;
    footer?: React.ReactNode;
    className?: string;
    position?: "center" | "bottom";
}

export function BottomSheet({
    isOpen,
    onClose,
    title,
    description,
    children,
    footer,
    className = "",
}: BottomSheetProps) {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => setMounted(true), 0);
        return () => clearTimeout(timer);
    }, []);

    // Handle Escape key to close & body scroll lock
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape" && isOpen) {
                onClose();
            }
        };
        if (isOpen) {
            const originalOverflow = document.body.style.overflow;
            document.body.style.overflow = "hidden";
            window.addEventListener("keydown", handleKeyDown);
            return () => {
                document.body.style.overflow = originalOverflow;
                window.removeEventListener("keydown", handleKeyDown);
            };
        }
    }, [isOpen, onClose]);

    if (!isOpen || !mounted) return null;

    const modalContent = (
        <div
            className="fixed inset-0 z-100 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/50 backdrop-blur-2xs modal-backdrop-animate font-serif"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
            aria-modal="true"
            role="dialog"
        >
            <div
                className={`relative my-auto flex max-h-[90dvh] w-full max-w-lg flex-col bg-white overflow-hidden rounded-xl border border-[#E5E7EB] shadow-xl modal-content-animate ${className}`}
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header — luôn hiển thị nút Quay lại rõ ràng trên mobile */}
                <div className="flex items-start justify-between gap-2 border-b border-[#E5E7EB] bg-[#FFFFFF] px-4 sm:px-6 py-3.5 shrink-0">
                    <div className="min-w-0 flex-1">
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Quay lại"
                            className="mb-1.5 inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F8FAF8] px-2.5 py-1 text-xs font-bold text-[#1B3B2B] hover:bg-[#E8F0EC] active:scale-95 transition-all cursor-pointer"
                        >
                            <span aria-hidden="true">←</span>
                            <span>Quay lại</span>
                        </button>
                        {title && (
                            <h3 className="text-base font-bold text-[#111827] font-serif">
                                {title}
                            </h3>
                        )}
                        {description && (
                            <p className="mt-0.5 text-xs text-[#1B3B2B] font-bold uppercase tracking-wider font-serif">
                                {description}
                            </p>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Đóng"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#F8FAF8] text-[#4B5563] hover:bg-[#E8F0EC] transition-colors cursor-pointer border border-[#E5E7EB]"
                    >
                        <svg
                            className="h-4 w-4"
                            fill="none"
                            viewBox="0 0 24 24"
                            strokeWidth={2.2}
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

                {/* Content */}
                <div
                    className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 scroll-smooth"
                >
                    {children}
                </div>

                {/* Optional Footer */}
                {footer && (
                    <div
                        className="border-t border-[#E5E7EB] bg-[#F8FAF8] px-5 py-3 shrink-0"
                    >
                        {footer}
                    </div>
                )}
            </div>
        </div>
    );

    return createPortal(modalContent, document.body);
}
