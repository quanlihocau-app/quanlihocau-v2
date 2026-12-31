import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { actionReasonSchema } from "@/lib/action-reason";
import { validatePublicWebhookUrl } from "@/lib/alerts/webhook";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { getPondPricingSettings } from "@/lib/pos/pricing-settings";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const updatePricingSettingsSchema = z.object({
    baseTicketPriceVnd: z.number().int().min(0).max(50_000_000).optional(),
    maxFishSurchargeVnd: z.number().int().min(0).max(50_000_000).optional(),
    surchargeMode: z.enum(["FLAT", "BREAK_EVEN", "WEIGHT_THRESHOLD"]).optional(),
    breakEvenThresholdVnd: z.number().int().min(0).max(50_000_000).optional(),
    weightThresholdKg: z.number().min(0).max(500).optional(),
    extensionMode: z.enum(["NEW_TICKET", "MERGE_TICKET"]).optional(),
    fishStockKg: z.number().min(0).max(1_000_000).optional(),
    fishStockAvgCostPerKg: z.number().int().min(0).max(1_000_000).optional(),
    alertWebhookUrl: z.string().trim().max(500).nullable().optional(),
    reason: actionReasonSchema,
});

export async function GET() {
    try {
        const tenant = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
            Role.STAFF,
        ]);
        const settings = await getPondPricingSettings(tenant.lakeId);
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
        return NextResponse.json(
            { error: "Không tải được cài đặt giá vé & phụ thu." },
            { status: 500 },
        );
    }
}

export async function PATCH(request: Request) {
    try {
        const tenant = await requireTenantContext([Role.OWNER]);
        const body = await request.json().catch(() => null);
        const parsed = updatePricingSettingsSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu cài đặt không hợp lệ." },
                { status: 400 },
            );
        }

        const { reason, ...fields } = parsed.data;
        if (fields.alertWebhookUrl !== undefined && fields.alertWebhookUrl !== null && fields.alertWebhookUrl !== "") {
            const webhookCheck = validatePublicWebhookUrl(fields.alertWebhookUrl);
            if (!webhookCheck.ok) {
                return NextResponse.json(
                    { error: webhookCheck.error ?? "URL webhook không hợp lệ." },
                    { status: 400 },
                );
            }
            fields.alertWebhookUrl = webhookCheck.normalizedUrl ?? null;
        }
        const before = await getPondPricingSettings(tenant.lakeId);
        const meta = await readRequestMeta();

        const updated = await prisma.$transaction(async (tx) => {
            const row = await tx.pondPricingSettings.upsert({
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
                entityType: "PondPricingSettings",
                entityId: row.id,
                action: "LAKE_SETTINGS_UPDATED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                before: before as unknown as Record<string, unknown>,
                after: { ...before, ...fields },
                extra: { reason, setting: "pondPricingSettings" },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            return row;
        });

        return NextResponse.json({
            ok: true,
            message: "Đã lưu cài đặt giá vé & chế độ phụ thu.",
            settings: {
                baseTicketPriceVnd: updated.baseTicketPriceVnd,
                maxFishSurchargeVnd: updated.maxFishSurchargeVnd,
                surchargeMode: updated.surchargeMode,
                breakEvenThresholdVnd: updated.breakEvenThresholdVnd,
                weightThresholdKg: updated.weightThresholdKg,
                extensionMode: updated.extensionMode,
                fishStockKg: updated.fishStockKg,
                fishStockAvgCostPerKg: updated.fishStockAvgCostPerKg,
                alertWebhookUrl: updated.alertWebhookUrl,
            },
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json(
                { error: "Chỉ Chủ hồ mới có quyền chỉnh cài đặt giá vé & phụ thu." },
                { status: 403 },
            );
        }
        return NextResponse.json(
            { error: "Không lưu được cài đặt giá vé & phụ thu." },
            { status: 500 },
        );
    }
}
