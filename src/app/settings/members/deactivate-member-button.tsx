"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";

interface DeactivateMemberButtonProps {
    membershipId: string;
    memberName: string;
    memberEmail: string;
}

export function DeactivateMemberButton({
    membershipId,
    memberName,
    memberEmail,
}: DeactivateMemberButtonProps) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function handleConfirmDeactivate(reason: string) {
        setLoading(true);
        setError(null);

        try {
            const res = await fetch(`/api/members/${membershipId}`, {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    action: "DEACTIVATE",
                    reason,
                }),
            });

            const data = await res.json();

            if (!res.ok) {
                setError(data.error || "Không thể vô hiệu hóa nhân sự.");
                return;
            }

            setOpen(false);
            router.refresh();
        } catch {
            setError("Lỗi kết nối mạng, vui lòng thử lại sau.");
        } finally {
            setLoading(false);
        }
    }

    return (
        <>
            <Button
                type="button"
                size="sm"
                variant="danger"
                isLoading={loading}
                loadingText="Đang xử lý…"
                onClick={() => {
                    setError(null);
                    setOpen(true);
                }}
            >
                Vô hiệu hóa
            </Button>

            <ReasonConfirmModal
                isOpen={open}
                actionType="delete"
                title="Xác nhận vô hiệu hóa nhân sự"
                description={`Vô hiệu hóa tài khoản nhân sự "${memberName}" (${memberEmail}).`}
                warning="Sau khi vô hiệu hóa, tài khoản này sẽ bị đăng xuất và không còn quyền truy cập tại hồ câu."
                confirmLabel="Đồng ý vô hiệu hóa"
                isLoading={loading}
                error={error}
                onCancel={() => {
                    setOpen(false);
                    setError(null);
                }}
                onConfirm={handleConfirmDeactivate}
            />
        </>
    );
}
