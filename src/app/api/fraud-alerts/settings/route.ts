import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { actionReasonSchema } from "@/lib/action-reason";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { getPondAlertSettings } from "@/lib/fraud-alerts";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const updateAlertSettingsSchema = z.object({
    allowStaffViewExpectedCash: z.boolean().optional(),
    cashDiffThresholdVnd: z.number().int().min(0).max(5_000_000).optional(),
    itemRemoveMinutesThreshold: z.number().int().min(0).max(120).optional(),
    itemRemoveAmountThresholdVnd: z.number().int().min(0).max(10_000_000).optional(),
    fishBuybackMaxKg: z.number().min(0.5).max(500).optional(),
    zeroCloseMinutesThreshold: z.number().int().min(0).max(120).optional(),
    operatingStartHour: z.number().int().min(0).max(23).optional(),
    operatingEndHour: z.number().int().min(0).max(23).optional(),
    reason: actionReasonSchema,
});

export async function GET() {
    try {
        const tenant = await requireTenantContext([Role.OWNER, Role.MANAGER]);
        const settings = await getPondAlertSettings(tenant.lakeId);
        return NextResponse.json({
            settings,
            canEdit: tenant.role === Role.OWNER,
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Không tải được cấu hình cảnh báo." }, { status: 500 });
    }
}

export async function PATCH(request: Request) {
    try {
        const tenant = await requireTenantContext([Role.OWNER]);
        const body = await request.json().catch(() => null);
        const parsed = updateAlertSettingsSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu cấu hình không hợp lệ." },
                { status: 400 },
            );
        }

        const { reason, ...fields } = parsed.data;
        const before = await getPondAlertSettings(tenant.lakeId);
        const meta = await readRequestMeta();

        const updated = await prisma.$transaction(async (tx) => {
            const row = await tx.pondAlertSettings.upsert({
                where: { lakeId: tenant.lakeId },
                create: {
                    lakeId: tenant.lakeId,
                    ...before,
                    ...fields,
                },
                update: fields,
            });

            await writeStaffAudit(tx, {
                lakeId: tenant.lakeId,
                entityType: "PondAlertSettings",
                entityId: row.id,
                action: "LAKE_SETTINGS_UPDATED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                before: before as unknown as Record<string, unknown>,
                after: { ...before, ...fields },
                extra: { reason, setting: "pondAlertSettings" },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            return row;
        });

        return NextResponse.json({
            ok: true,
            message: "Đã lưu cấu hình cảnh báo & chốt ca.",
            settings: {
                allowStaffViewExpectedCash: updated.allowStaffViewExpectedCash,
                cashDiffThresholdVnd: updated.cashDiffThresholdVnd,
                itemRemoveMinutesThreshold: updated.itemRemoveMinutesThreshold,
                itemRemoveAmountThresholdVnd: updated.itemRemoveAmountThresholdVnd,
                fishBuybackMaxKg: updated.fishBuybackMaxKg,
                zeroCloseMinutesThreshold: updated.zeroCloseMinutesThreshold,
                operatingStartHour: updated.operatingStartHour,
                operatingEndHour: updated.operatingEndHour,
            },
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json(
                { error: "Chỉ Chủ hồ mới có quyền chỉnh cấu hình cảnh báo." },
                { status: 403 },
            );
        }
        return NextResponse.json({ error: "Không lưu được cấu hình cảnh báo." }, { status: 500 });
    }
}
