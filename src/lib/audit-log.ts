import { headers } from "next/headers";

import { prisma } from "@/lib/prisma";
import {
    loginAuditTargets,
    writeStaffAudit,
} from "@/lib/audit-log-core";
import {
    getPondAlertSettings,
    isOutsideOperatingHours,
    recordFraudAlert,
} from "@/lib/fraud-alerts";

export type LoginMembership = {
    lakeId: string;
    role: string;
};

export { writeStaffAudit };

export async function readRequestMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
    try {
        const headerStore = await headers();
        const forwarded = headerStore.get("x-forwarded-for");
        const ip = (forwarded?.split(",")[0] || headerStore.get("x-real-ip") || "").trim();
        return {
            ip: ip ? ip.slice(0, 64) : null,
            userAgent: headerStore.get("user-agent")?.slice(0, 160) ?? null,
        };
    } catch {
        return { ip: null, userAgent: null };
    }
}

/**
 * Login rows are best-effort and never throw.
 * Unknown accounts are not written: they belong to no pond, and a scanner
 * rotating emails would burn the database quota. Failures against a real
 * membership are written, one row per pond (at most 3).
 */
export async function recordLoginAudit(input: {
    success: boolean;
    userId: string | null;
    name?: string | null;
    account: string;
    reason: string;
    memberships?: LoginMembership[] | null;
}): Promise<void> {
    try {
        const targets = loginAuditTargets(input.success, input.memberships);
        if (!targets) return;

        const meta = await readRequestMeta();
        const account = input.account.trim().toLowerCase().slice(0, 120);

        for (const target of targets) {
            await writeStaffAudit(prisma, {
                lakeId: target.lakeId,
                action: input.success ? "LOGIN_SUCCEEDED" : "LOGIN_FAILED",
                entityType: "User",
                entityId: input.userId || "anonymous",
                createdBy: input.userId || "anonymous",
                actorName: input.name ?? null,
                actorRole: target.role,
                before: null,
                after: {
                    result: input.success ? "success" : "failure",
                    reason: input.success ? null : input.reason,
                    account,
                },
                ip: meta.ip,
                userAgent: meta.userAgent,
            }, { bestEffort: true });

            // Fraud Alert #8: OFF_HOURS_OR_NEW_DEVICE (YELLOW) on successful login
            if (input.success && target.lakeId && input.userId) {
                const alertSettings = await getPondAlertSettings(target.lakeId);
                const now = new Date();
                const isOffHours = isOutsideOperatingHours(now, alertSettings);
                let isNewDevice = false;
                if (meta.userAgent) {
                    const prevLogin = await prisma.auditEvent.findFirst({
                        where: {
                            lakeId: target.lakeId,
                            action: "LOGIN_SUCCEEDED",
                            createdBy: input.userId,
                            payload: { contains: meta.userAgent.slice(0, 40) },
                        },
                        select: { id: true },
                    });
                    // Check if user has any previous login at all before flagging new device
                    if (!prevLogin) {
                        const anyPrev = await prisma.auditEvent.count({
                            where: {
                                lakeId: target.lakeId,
                                action: "LOGIN_SUCCEEDED",
                                createdBy: input.userId,
                            },
                        });
                        if (anyPrev > 1) {
                            isNewDevice = true;
                        }
                    }
                }
                if (isOffHours || isNewDevice) {
                    const reasons: string[] = [];
                    if (isNewDevice) reasons.push("đăng nhập từ thiết bị lạ");
                    if (isOffHours) reasons.push("đăng nhập ngoài giờ hoạt động của hồ");
                    await recordFraudAlert(
                        prisma,
                        {
                            lakeId: target.lakeId,
                            actorId: input.userId,
                            actorName: input.name ?? account,
                            type: "OFF_HOURS_OR_NEW_DEVICE",
                            severity: "YELLOW",
                            message: `${input.name || account} ${reasons.join(" và ")}.`,
                            metadata: { ip: meta.ip, userAgent: meta.userAgent, isOffHours, isNewDevice },
                        },
                        { bestEffort: true },
                    );
                }
            }
        }
    } catch (error) {
        console.error("[audit] login", error instanceof Error ? error.message : "failed");
    }
}
