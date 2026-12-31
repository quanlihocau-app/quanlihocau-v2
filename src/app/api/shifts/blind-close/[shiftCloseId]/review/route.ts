import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { validateActionReason } from "@/lib/action-reason";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const reviewSchema = z.object({
    action: z.enum(["APPROVE", "FLAG"]),
    reviewNote: z.string().trim().max(500).optional(),
});

interface RouteParams {
    params: Promise<{ shiftCloseId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
    try {
        const tenant = await requireTenantContext([Role.OWNER, Role.MANAGER]);
        const { shiftCloseId } = await params;

        if (!z.string().uuid().safeParse(shiftCloseId).success) {
            return NextResponse.json({ error: "Mã chốt ca không hợp lệ." }, { status: 400 });
        }

        const body = await request.json().catch(() => null);
        const parsed = reviewSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: "Thao tác không hợp lệ." }, { status: 400 });
        }

        const { action, reviewNote } = parsed.data;
        if (action === "FLAG") {
            const check = validateActionReason(reviewNote);
            if (!check.ok) {
                return NextResponse.json(
                    { error: "Vui lòng nhập ghi chú lý do cần kiểm tra lại (ít nhất 3 ký tự)." },
                    { status: 400 },
                );
            }
        }

        // Strict pond_id (lakeId) isolation check to prevent BOLA/IDOR
        const shiftClose = await prisma.shiftClose.findFirst({
            where: {
                id: shiftCloseId,
                shift: { lakeId: tenant.lakeId },
            },
        });

        if (!shiftClose) {
            return NextResponse.json(
                { error: "Không tìm thấy bản ghi chốt ca trong hồ này." },
                { status: 404 },
            );
        }

        const nextStatus = action === "APPROVE" ? "APPROVED" : "FLAGGED";
        const now = new Date();
        const meta = await readRequestMeta();

        const updated = await prisma.$transaction(async (tx) => {
            const row = await tx.shiftClose.update({
                where: { id: shiftClose.id },
                data: {
                    status: nextStatus,
                    reviewedByUserId: tenant.userId,
                    reviewedByName: tenant.userName,
                    reviewedAt: now,
                    reviewNote: reviewNote?.trim() || null,
                },
            });

            await writeStaffAudit(tx, {
                lakeId: tenant.lakeId,
                entityType: "ShiftClose",
                entityId: shiftClose.id,
                action: action === "APPROVE" ? "SHIFT_CLOSE_APPROVED" : "SHIFT_CLOSE_FLAGGED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                before: { status: shiftClose.status },
                after: { status: nextStatus, reviewNote: reviewNote?.trim() || null },
                extra: {
                    shiftId: shiftClose.shiftId,
                    reason: reviewNote?.trim() || "Chủ hồ duyệt ca",
                },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            return row;
        });

        return NextResponse.json({
            ok: true,
            message:
                action === "APPROVE"
                    ? "Đã duyệt ca bàn giao thành công."
                    : "Đã đánh dấu cần kiểm tra lại ca bàn giao.",
            shiftClose: {
                id: updated.id,
                status: updated.status,
                reviewedByName: updated.reviewedByName,
                reviewedAt: updated.reviewedAt?.toISOString() ?? null,
                reviewNote: updated.reviewNote,
            },
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json(
                { error: "Chỉ Chủ hồ hoặc Quản lý được duyệt chốt ca." },
                { status: 403 },
            );
        }
        return NextResponse.json(
            { error: "Không thể cập nhật trạng thái duyệt ca." },
            { status: 500 },
        );
    }
}
