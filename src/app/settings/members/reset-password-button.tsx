"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ModalPortal } from "@/components/ui/modal-portal";

interface ResetPasswordButtonProps {
    membershipId: string;
    memberName: string;
    memberEmail: string;
}

export function ResetPasswordButton({
    membershipId,
    memberName,
    memberEmail,
}: ResetPasswordButtonProps) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [newPassword, setNewPassword] = useState("");
    const [reason, setReason] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        setError(null);

        if (newPassword.trim().length < 4) {
            setError("Mật khẩu phải có tối thiểu 4 ký tự.");
            return;
        }
        if (reason.trim().length < 3) {
            setError("Vui lòng nhập lý do thực hiện (ít nhất 3 ký tự).");
            return;
        }

        setLoading(true);

        try {
            const res = await fetch(`/api/members/${membershipId}`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    action: "RESET_PASSWORD",
                    newPassword: newPassword.trim(),
                    reason: reason.trim(),
                }),
            });

            const data = await res.json();

            if (!res.ok) {
                setError(data.error || "Không thể đặt lại mật khẩu.");
                return;
            }

            setOpen(false);
            setNewPassword("");
            setReason("");
            router.refresh();
        } catch {
            setError("Lỗi kết nối mạng, vui lòng thử lại sau.");
        } finally {
            setLoading(false);
        }
    }

    const canSubmit = newPassword.trim().length >= 4 && reason.trim().length >= 3 && !loading;

    return (
        <>
            <Button
                variant="outline"
                size="sm"
                onClick={() => {
                    setNewPassword("");
                    setReason("");
                    setError(null);
                    setOpen(true);
                }}
                disabled={loading}
                className="text-[11px] h-7 px-2 font-medium text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 border-emerald-200"
            >
                {loading ? "Đang lưu..." : "Đổi mật khẩu"}
            </Button>

            {open && (
                <ModalPortal>
                    <div
                        className="fixed inset-0 z-[220] flex items-center justify-center bg-black/40 p-4"
                        role="dialog"
                        aria-modal="true"
                        onClick={() => {
                            if (!loading) setOpen(false);
                        }}
                    >
                        <form
                            onSubmit={handleSubmit}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full max-w-md overflow-hidden rounded-xl border border-[#E5E7EB] bg-white font-sans"
                        >
                            <div className="flex items-center justify-between border-b border-[#E5E7EB] bg-[#F8FAF8] px-5 py-4">
                                <div>
                                    <span className="inline-flex items-center rounded-md border border-[#C7DBD0] bg-[#E8F0EC] px-2 py-0.5 text-xs font-semibold text-[#1B3B2B]">
                                        Thao tác sửa
                                    </span>
                                    <h3 className="mt-1 font-serif text-lg font-bold text-[#111827]">
                                        Đặt lại mật khẩu nhân sự
                                    </h3>
                                    <p className="text-xs text-[#4B5563]">
                                        {memberName} ({memberEmail})
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    disabled={loading}
                                    onClick={() => setOpen(false)}
                                    className="flex h-10 w-10 items-center justify-center rounded-lg text-[#4B5563] hover:bg-white cursor-pointer"
                                >
                                    ✕
                                </button>
                            </div>

                            <div className="space-y-4 px-5 py-4">
                                <div className="space-y-1.5">
                                    <label className="block text-sm font-semibold text-[#111827]">
                                        Mật khẩu mới <span className="text-[#B91C1C]">*</span>
                                    </label>
                                    <input
                                        type="text"
                                        value={newPassword}
                                        onChange={(e) => setNewPassword(e.target.value)}
                                        placeholder="Tối thiểu 4 ký tự (VD: 123456)"
                                        disabled={loading}
                                        className="h-12 w-full rounded-lg border border-[#E5E7EB] bg-white px-4 text-sm text-[#111827] focus:border-[#1B3B2B] focus:outline-none focus:ring-1 focus:ring-[#1B3B2B]"
                                    />
                                </div>

                                <div className="space-y-1.5">
                                    <label className="block text-sm font-semibold text-[#111827]">
                                        Lý do thực hiện <span className="text-[#B91C1C]">*</span>
                                    </label>
                                    <textarea
                                        value={reason}
                                        onChange={(e) => setReason(e.target.value)}
                                        rows={3}
                                        placeholder="Nhập lý do đặt lại mật khẩu (ít nhất 3 ký tự)..."
                                        disabled={loading}
                                        className="w-full rounded-lg border border-[#E5E7EB] bg-white px-3.5 py-2.5 text-sm text-[#111827] focus:border-[#1B3B2B] focus:outline-none focus:ring-1 focus:ring-[#1B3B2B]"
                                    />
                                </div>

                                {error && (
                                    <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-[#B91C1C]">
                                        {error}
                                    </div>
                                )}
                            </div>

                            <div className="flex items-center gap-3 border-t border-[#E5E7EB] bg-white px-5 py-4">
                                <button
                                    type="button"
                                    disabled={loading}
                                    onClick={() => setOpen(false)}
                                    className="inline-flex min-h-12 flex-1 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-4 text-sm font-medium text-[#111827] hover:bg-[#F8FAF8] cursor-pointer"
                                >
                                    Đóng
                                </button>
                                <button
                                    type="submit"
                                    disabled={!canSubmit}
                                    className="inline-flex min-h-12 flex-1 items-center justify-center rounded-lg bg-[#1B3B2B] px-4 text-sm font-semibold text-white hover:bg-[#142d20] disabled:opacity-40 cursor-pointer"
                                >
                                    {loading ? "Đang lưu..." : "Đồng ý đổi mật khẩu"}
                                </button>
                            </div>
                        </form>
                    </div>
                </ModalPortal>
            )}
        </>
    );
}
