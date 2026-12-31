import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { recordFraudAlert } from "@/lib/fraud-alerts";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

interface RouteParams {
    params: Promise<{ sessionId: string }>;
}

/**
 * Phần 7: Đếm số lần in lại hóa đơn. Nếu in lại > 2 lần -> ghi Audit + Cảnh báo Đỏ.
 */
export async function POST(_request: Request, { params }: RouteParams) {
    try {
        const tenant = await requireTenantContext([Role.OWNER, Role.MANAGER, Role.STAFF]);
        const { sessionId } = await params;
        if (!z.string().uuid().safeParse(sessionId).success) {
            return NextResponse.json({ error: "Mã phiên câu không hợp lệ." }, { status: 400 });
        }

        const existing = await prisma.fishingSession.findFirst({
            where: { id: sessionId, lakeId: tenant.lakeId },
            select: { id: true, reprintCount: true },
        });
        if (!existing) {
            return NextResponse.json({ error: "Không tìm thấy phiên câu." }, { status: 404 });
        }

        const meta = await readRequestMeta();
        const nextCount = existing.reprintCount + 1;

        await prisma.$transaction(async (tx) => {
            await tx.fishingSession.update({
                where: { id: existing.id },
                data: { reprintCount: nextCount },
            });

            await writeStaffAudit(tx, {
                lakeId: tenant.lakeId,
                entityType: "FishingSession",
                entityId: existing.id,
                action: "RECEIPT_REPRINTED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                before: { reprintCount: existing.reprintCount },
                after: { reprintCount: nextCount },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            if (nextCount > 2) {
                await recordFraudAlert(
                    tx,
                    {
                        lakeId: tenant.lakeId,
                        ticketId: existing.id,
                        actorId: tenant.userId,
                        actorName: tenant.userName,
                        type: "MANUAL_PRICE_REDUCED",
                        severity: "RED",
                        message: `${tenant.userName} đã in lại hóa đơn vé #${existing.id.slice(0, 8)} lần thứ ${nextCount} (> 2 lần).`,
                        metadata: { sessionId: existing.id, reprintCount: nextCount },
                    },
                    { bestEffort: true },
                );
            }
        });

        return NextResponse.json({ ok: true, reprintCount: nextCount });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Không ghi nhận được lượt in lại." }, { status: 500 });
    }
}
