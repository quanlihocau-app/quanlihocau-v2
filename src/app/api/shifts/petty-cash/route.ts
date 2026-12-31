import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { recordFraudAlert } from "@/lib/fraud-alerts";
import {
    getOrCreateOpenShift,
    PETTY_CASH_CATEGORY_LABELS,
    recordShiftTransaction,
    type PettyCashCategory,
} from "@/lib/pos/shift-ledger";
import { prisma } from "@/lib/prisma";
import { safeImageUrlSchema } from "@/lib/security/safe-media";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const createPettyCashSchema = z.object({
    amountVnd: z.number().int().positive("Số tiền chi vặt phải lớn hơn 0."),
    paymentMethod: z.enum(["CASH", "BANK_TRANSFER"]).default("CASH"),
    category: z
        .enum(["ICE_SUPPLIES", "RESTOCK_DRINKS_BAIT", "STAFF_ADVANCE", "OTHER"])
        .default("OTHER"),
    staffUserId: z.string().uuid().nullable().optional(),
    reason: z.string().trim().min(3, "Vui lòng nhập lý do chi vặt (ít nhất 3 ký tự).").max(300),
    receiptImageUrl: safeImageUrlSchema,
});

/**
 * Append-only API cho Phiếu Chi Vặt trong ca (Phần 4 & 7).
 * KHÔNG cung cấp DELETE/PUT để chống sửa/xóa dấu vết.
 */
export async function GET() {
    try {
        const tenant = await requireTenantContext([Role.OWNER, Role.MANAGER, Role.STAFF]);
        const openShift = await getOrCreateOpenShift(prisma, tenant.lakeId);
        const [items, members] = await Promise.all([
            prisma.shiftPettyCash.findMany({
                where: { lakeId: tenant.lakeId, shiftId: openShift.id },
                orderBy: { createdAt: "desc" },
            }),
            prisma.membership.findMany({
                where: { lakeId: tenant.lakeId, deletedAt: null },
                include: { user: { select: { id: true, name: true } } },
            }),
        ]);
        return NextResponse.json({
            shiftId: openShift.id,
            items,
            staffList: members.map((m) => ({
                userId: m.user.id,
                name: m.user.name,
                role: m.role,
            })),
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Không tải được danh sách chi vặt." }, { status: 500 });
    }
}

export async function POST(request: Request) {
    try {
        const tenant = await requireTenantContext([Role.OWNER, Role.MANAGER, Role.STAFF]);
        const body = await request.json().catch(() => null);
        const parsed = createPettyCashSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu phiếu chi vặt không hợp lệ." },
                { status: 400 },
            );
        }

        const data = parsed.data;
        if (data.category === "STAFF_ADVANCE" && !data.staffUserId) {
            return NextResponse.json(
                { error: "Khi chọn 'Nhân viên ứng lương', bắt buộc chọn tên nhân viên." },
                { status: 400 },
            );
        }

        let staffName: string | null = null;
        if (data.staffUserId) {
            const member = await prisma.membership.findFirst({
                where: { lakeId: tenant.lakeId, userId: data.staffUserId, deletedAt: null },
                include: { user: { select: { name: true } } },
            });
            if (!member) {
                return NextResponse.json(
                    { error: "Nhân viên được chọn không thuộc hồ câu này." },
                    { status: 400 },
                );
            }
            staffName = member.user.name;
        }

        const hasReceipt = Boolean(data.receiptImageUrl && data.receiptImageUrl.trim().length > 0);
        const meta = await readRequestMeta();

        const created = await prisma.$transaction(async (tx) => {
            const openShift = await getOrCreateOpenShift(tx, tenant.lakeId);
            const slip = await tx.shiftPettyCash.create({
                data: {
                    lakeId: tenant.lakeId,
                    shiftId: openShift.id,
                    amountVnd: data.amountVnd,
                    paymentMethod: data.paymentMethod,
                    category: data.category,
                    staffUserId: data.staffUserId ?? null,
                    staffName,
                    reason: data.reason,
                    receiptImageUrl: hasReceipt ? data.receiptImageUrl : null,
                    hasReceiptImage: hasReceipt,
                    createdByUserId: tenant.userId,
                    createdByName: tenant.userName,
                },
            });

            await recordShiftTransaction(tx, {
                lakeId: tenant.lakeId,
                shiftId: openShift.id,
                type: "CHI_VAT",
                paymentMethod: data.paymentMethod,
                amountVnd: data.amountVnd,
                pettyCashId: slip.id,
                category: data.category as PettyCashCategory,
                staffUserId: data.staffUserId ?? null,
                note: `${PETTY_CASH_CATEGORY_LABELS[data.category as PettyCashCategory]}: ${data.reason}${staffName ? ` (NV: ${staffName})` : ""}`,
                receiptImageUrl: hasReceipt ? data.receiptImageUrl : null,
                createdByUserId: tenant.userId,
                createdByName: tenant.userName,
            });

            await writeStaffAudit(tx, {
                lakeId: tenant.lakeId,
                entityType: "ShiftPettyCash",
                entityId: slip.id,
                action: "EXPENSE_CREATED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                before: null,
                after: {
                    amountVnd: data.amountVnd,
                    category: data.category,
                    paymentMethod: data.paymentMethod,
                    staffName,
                    hasReceiptImage: hasReceipt,
                },
                extra: { reason: data.reason, shiftId: openShift.id },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            if (!hasReceipt) {
                await recordFraudAlert(
                    tx,
                    {
                        lakeId: tenant.lakeId,
                        shiftId: openShift.id,
                        actorId: tenant.userId,
                        actorName: tenant.userName,
                        type: "PETTY_CASH_NO_RECEIPT",
                        severity: "YELLOW",
                        message: `${tenant.userName} lập phiếu chi vặt ${new Intl.NumberFormat("vi-VN").format(data.amountVnd)}đ ("${data.reason}") không có ảnh chụp hóa đơn.`,
                        metadata: { pettyCashId: slip.id, amountVnd: data.amountVnd, category: data.category },
                    },
                    { bestEffort: true },
                );
            }

            return slip;
        });

        return NextResponse.json(
            { ok: true, message: "Đã ghi phiếu chi vặt vào ca hiện tại.", item: created },
            { status: 201 },
        );
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Không thể tạo phiếu chi vặt." }, { status: 500 });
    }
}
