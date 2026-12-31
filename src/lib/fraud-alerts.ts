import type { Prisma } from "@/generated/prisma/client";
import { sendOwnerAlertWebhook } from "@/lib/alerts/webhook";
import { prisma } from "@/lib/prisma";
import {
    DEFAULT_POND_ALERT_THRESHOLDS,
    FRAUD_ALERT_META,
    type FraudAlertSeverity,
    type FraudAlertType,
    type PondAlertThresholds,
} from "@/lib/fraud-alerts-core";

export * from "@/lib/fraud-alerts-core";

type DbClient = Prisma.TransactionClient | typeof prisma;

export async function getPondAlertSettings(
    lakeId: string,
    db: DbClient = prisma,
): Promise<PondAlertThresholds> {
    try {
        const row = await db.pondAlertSettings.findUnique({
            where: { lakeId },
        });
        if (!row) return { ...DEFAULT_POND_ALERT_THRESHOLDS };
        return {
            allowStaffViewExpectedCash: row.allowStaffViewExpectedCash,
            cashDiffThresholdVnd: row.cashDiffThresholdVnd,
            itemRemoveMinutesThreshold: row.itemRemoveMinutesThreshold,
            itemRemoveAmountThresholdVnd: row.itemRemoveAmountThresholdVnd,
            fishBuybackMaxKg: row.fishBuybackMaxKg,
            zeroCloseMinutesThreshold: row.zeroCloseMinutesThreshold,
            operatingStartHour: row.operatingStartHour,
            operatingEndHour: row.operatingEndHour,
        };
    } catch {
        return { ...DEFAULT_POND_ALERT_THRESHOLDS };
    }
}

export interface CreateFraudAlertInput {
    lakeId: string;
    shiftId?: string | null;
    ticketId?: string | null;
    actorId?: string | null;
    actorName?: string | null;
    type: FraudAlertType;
    severity?: FraudAlertSeverity;
    message: string;
    metadata?: Record<string, unknown> | null;
}

/**
 * Append-only fraud alert writer.
 * - RED alerts immediately create an in-app Notification for the Owner (badge đỏ).
 * - YELLOW alerts are stored silently and bundled into 1 summary notification at shift close.
 */
export async function recordFraudAlert(
    db: DbClient,
    input: CreateFraudAlertInput,
    options?: { bestEffort?: boolean },
): Promise<void> {
    const severity: FraudAlertSeverity =
        input.severity ?? FRAUD_ALERT_META[input.type].defaultSeverity;

    try {
        await db.fraudAlert.create({
            data: {
                lakeId: input.lakeId,
                shiftId: input.shiftId ?? null,
                ticketId: input.ticketId ?? null,
                actorId: input.actorId ?? null,
                actorName: input.actorName ?? null,
                type: input.type,
                severity,
                message: input.message,
                metadata: input.metadata ? JSON.stringify(input.metadata) : null,
                isRead: false,
            },
        });

        // Quy tắc gửi cảnh báo: RED gửi ngay lập tức (In-app + Webhook Telegram/Zalo nếu có); YELLOW gom cuối ca
        if (severity === "RED") {
            const label = FRAUD_ALERT_META[input.type].label;
            const title = `🔴 Cảnh báo: ${label}`;
            await db.notification.create({
                data: {
                    lakeId: input.lakeId,
                    title,
                    body: input.message,
                    read: false,
                },
            });

            // Fire-and-forget webhook to Owner Telegram/Zalo if configured
            void prisma.pondPricingSettings
                .findUnique({
                    where: { lakeId: input.lakeId },
                    select: { alertWebhookUrl: true, lake: { select: { name: true } } },
                })
                .then((cfg) => {
                    if (cfg?.alertWebhookUrl) {
                        return sendOwnerAlertWebhook(cfg.alertWebhookUrl, {
                            lakeId: input.lakeId,
                            lakeName: cfg.lake?.name,
                            severity: "RED",
                            type: input.type,
                            title,
                            message: input.message,
                            actorName: input.actorName,
                            timestamp: new Date().toISOString(),
                            metadata: input.metadata ?? null,
                        });
                    }
                    return null;
                })
                .catch(() => {});
        }
    } catch (error) {
        console.error(
            "[fraud-alert]",
            input.type,
            error instanceof Error ? error.message : "failed",
        );
        if (!options?.bestEffort) throw error;
    }
}

/**
 * Gom toàn bộ cảnh báo mức YELLOW chưa gửi trong ca thành 1 thông báo tổng hợp duy nhất cho Chủ hồ.
 */
export async function flushYellowAlertDigest(
    db: DbClient,
    lakeId: string,
    shiftId: string | null,
    staffName: string,
): Promise<number> {
    try {
        const pendingYellow = await db.fraudAlert.findMany({
            where: {
                lakeId,
                severity: "YELLOW",
                digestSentAt: null,
            },
            orderBy: { createdAt: "asc" },
            take: 50,
        });

        if (pendingYellow.length === 0) return 0;

        const countsByType = new Map<string, number>();
        for (const alert of pendingYellow) {
            const meta = FRAUD_ALERT_META[alert.type as FraudAlertType];
            const label = meta?.label ?? alert.type;
            countsByType.set(label, (countsByType.get(label) ?? 0) + 1);
        }

        const summaryParts = Array.from(countsByType.entries()).map(
            ([label, count]) => `${label} (${count})`,
        );

        await db.notification.create({
            data: {
                lakeId,
                title: `🟡 Tổng hợp cuối ca (${pendingYellow.length} lưu ý)`,
                body: `Ca do ${staffName} bàn giao có ${pendingYellow.length} lưu ý cần xem: ${summaryParts.join(", ")}.`,
                read: false,
            },
        });

        const now = new Date();
        await db.fraudAlert.updateMany({
            where: {
                id: { in: pendingYellow.map((a) => a.id) },
                lakeId,
            },
            data: {
                digestSentAt: now,
                ...(shiftId ? { shiftId } : {}),
            },
        });

        return pendingYellow.length;
    } catch (error) {
        console.error("[fraud-alert-digest]", error instanceof Error ? error.message : "failed");
        return 0;
    }
}
