import { NextResponse } from "next/server";
import { z } from "zod";

import { FinancialAccountType, Role } from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

const OWNER_FUND_NAME = "Quỹ chủ hồ";
const DEFAULT_DRAWER_NAME = "Két tiền mặt quầy";

const handoverSchema = z.object({
    amountVnd: z
        .number({ message: "Số tiền nộp phải là số." })
        .int("Số tiền nộp phải là số nguyên.")
        .positive("Số tiền nộp phải lớn hơn 0.")
        .max(2_147_483_647, "Số tiền nộp vượt giới hạn hợp lệ."),
    note: z.string().trim().max(200, "Ghi chú tối đa 200 ký tự.").optional(),
});

export async function POST(request: Request) {
    try {
        const tenantContext = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
            Role.STAFF,
        ]);

        let rawBody: unknown;
        try {
            rawBody = await request.json();
        } catch {
            return NextResponse.json(
                { error: "Dữ liệu JSON không hợp lệ." },
                { status: 400 },
            );
        }

        const parsed = handoverSchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ." },
                { status: 400 },
            );
        }

        const { amountVnd, note } = parsed.data;
        const cleanNote = note?.trim()
            ? `[Nộp chủ hồ] ${note.trim()}`
            : `[Nộp chủ hồ] ${tenantContext.userName || "Nhân viên"} bàn giao tiền mặt cho chủ hồ`;
        const meta = await readRequestMeta();

        const transfer = await prisma.$transaction(async (tx) => {
            // 1. Tìm hoặc tạo quỹ Két tiền mặt quầy (nguồn tiền mặt nhân viên giữ)
            let drawerAccount = await tx.financialAccount.findFirst({
                where: {
                    lakeId: tenantContext.lakeId,
                    accountType: FinancialAccountType.CASH,
                    name: { not: OWNER_FUND_NAME },
                    isActive: true,
                },
                orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
            });

            if (!drawerAccount) {
                drawerAccount = await tx.financialAccount.create({
                    data: {
                        lakeId: tenantContext.lakeId,
                        name: DEFAULT_DRAWER_NAME,
                        accountType: FinancialAccountType.CASH,
                        initialBalanceVnd: 0,
                        currentBalanceVnd: 0,
                        isDefault: true,
                        isActive: true,
                    },
                });
            }

            // 2. Tìm hoặc tạo Quỹ chủ hồ (đích nhận tiền nộp)
            let ownerAccount = await tx.financialAccount.findFirst({
                where: {
                    lakeId: tenantContext.lakeId,
                    name: OWNER_FUND_NAME,
                },
            });

            if (!ownerAccount) {
                ownerAccount = await tx.financialAccount.create({
                    data: {
                        lakeId: tenantContext.lakeId,
                        name: OWNER_FUND_NAME,
                        accountType: FinancialAccountType.CASH,
                        initialBalanceVnd: 0,
                        currentBalanceVnd: 0,
                        isDefault: false,
                        isActive: true,
                    },
                });
            }

            const now = new Date();
            const code = `CK-NOP-${now.getTime().toString().slice(-8)}`;

            const created = await tx.fundTransfer.create({
                data: {
                    lakeId: tenantContext.lakeId,
                    code,
                    fromAccountId: drawerAccount.id,
                    toAccountId: ownerAccount.id,
                    amountVnd,
                    feeAmountVnd: 0,
                    note: cleanNote,
                    transferredAt: now,
                    createdById: tenantContext.userId,
                },
                include: {
                    fromAccount: { select: { id: true, name: true } },
                    toAccount: { select: { id: true, name: true } },
                },
            });

            await tx.financialAccount.update({
                where: { id: drawerAccount.id },
                data: { currentBalanceVnd: { decrement: amountVnd } },
            });
            await tx.financialAccount.update({
                where: { id: ownerAccount.id },
                data: { currentBalanceVnd: { increment: amountVnd } },
            });

            await writeStaffAudit(tx, {
                lakeId: tenantContext.lakeId,
                entityType: "FundTransfer",
                entityId: created.id,
                action: "OWNER_CASH_HANDOVER",
                createdBy: tenantContext.userId,
                actorName: tenantContext.userName,
                actorRole: tenantContext.role,
                after: {
                    code,
                    amountVnd,
                    fromAccount: drawerAccount.name,
                    toAccount: ownerAccount.name,
                    note: cleanNote,
                },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            return created;
        });

        return NextResponse.json(
            {
                ok: true,
                message: "Đã ghi nhận nộp tiền mặt cho chủ hồ (không tính vào chi phí).",
                transfer,
            },
            { status: 201 },
        );
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Không thể ghi nhận nộp tiền cho chủ hồ lúc này." },
            { status: 500 },
        );
    }
}
