import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { FRAUD_ALERT_META, type FraudAlertType } from "@/lib/fraud-alerts-core";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

const ALLOWED_ROLES = [Role.OWNER, Role.MANAGER];

const patchSchema = z.object({
    id: z.string().uuid().optional(),
    markAllRead: z.boolean().optional(),
});

export async function GET(request: Request) {
    try {
        const tenant = await requireTenantContext(ALLOWED_ROLES);
        const { searchParams } = new URL(request.url);
        const severity = searchParams.get("severity");
        const type = searchParams.get("type");
        const unreadOnly = searchParams.get("unreadOnly") === "true";
        const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "50", 10) || 50));

        const where = {
            lakeId: tenant.lakeId,
            ...(severity === "RED" || severity === "YELLOW" ? { severity } : {}),
            ...(type && type !== "ALL" ? { type } : {}),
            ...(unreadOnly ? { isRead: false } : {}),
        };

        const [alerts, unreadRedCount, unreadYellowCount] = await Promise.all([
            prisma.fraudAlert.findMany({
                where,
                orderBy: { createdAt: "desc" },
                take: limit,
            }),
            prisma.fraudAlert.count({
                where: { lakeId: tenant.lakeId, severity: "RED", isRead: false },
            }),
            prisma.fraudAlert.count({
                where: { lakeId: tenant.lakeId, severity: "YELLOW", isRead: false },
            }),
        ]);

        return NextResponse.json({
            alerts: alerts.map((a) => {
                let parsedMeta: Record<string, unknown> | null = null;
                try {
                    if (a.metadata) parsedMeta = JSON.parse(a.metadata);
                } catch {}
                const metaInfo = FRAUD_ALERT_META[a.type as FraudAlertType];
                return {
                    id: a.id,
                    lakeId: a.lakeId,
                    shiftId: a.shiftId,
                    ticketId: a.ticketId,
                    actorId: a.actorId,
                    actorName: a.actorName,
                    type: a.type,
                    typeLabel: metaInfo?.label ?? a.type,
                    severity: a.severity,
                    message: a.message,
                    metadata: parsedMeta,
                    isRead: a.isRead,
                    createdAt: a.createdAt.toISOString(),
                };
            }),
            unreadRedCount,
            unreadYellowCount,
            totalUnreadCount: unreadRedCount + unreadYellowCount,
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json(
                { error: "Chỉ Chủ hồ hoặc Quản lý mới được xem cảnh báo." },
                { status: 403 },
            );
        }
        return NextResponse.json({ error: "Không tải được danh sách cảnh báo." }, { status: 500 });
    }
}

export async function PATCH(request: Request) {
    try {
        const tenant = await requireTenantContext(ALLOWED_ROLES);
        const body = await request.json().catch(() => null);
        const parsed = patchSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: "Dữ liệu không hợp lệ." }, { status: 400 });
        }

        if (parsed.data.id) {
            await prisma.fraudAlert.updateMany({
                where: { id: parsed.data.id, lakeId: tenant.lakeId },
                data: { isRead: true },
            });
            return NextResponse.json({ ok: true });
        }

        if (parsed.data.markAllRead) {
            const res = await prisma.fraudAlert.updateMany({
                where: { lakeId: tenant.lakeId, isRead: false },
                data: { isRead: true },
            });
            return NextResponse.json({ ok: true, updated: res.count });
        }

        return NextResponse.json({ error: "Thiếu thông tin cập nhật." }, { status: 400 });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Không thể cập nhật trạng thái cảnh báo." }, { status: 500 });
    }
}
