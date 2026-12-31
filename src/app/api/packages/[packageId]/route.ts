import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/client";
import { actionReasonSchema, parseActionReasonFromRequest } from "@/lib/action-reason";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { recordFraudAlert } from "@/lib/fraud-alerts";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const updatePackageSchema = z.object({
    name: z
        .string()
        .trim()
        .min(2, "Tên gói câu tối thiểu 2 ký tự")
        .max(100, "Tên gói câu tối đa 100 ký tự")
        .optional(),
    durationMinutes: z
        .number({ message: "Thời lượng phải là số" })
        .int("Thời lượng phải là số nguyên")
        .min(15, "Thời lượng tối thiểu 15 phút")
        .max(1440, "Thời lượng tối đa 1440 phút (24 giờ)")
        .optional(),
    priceVnd: z
        .number({ message: "Giá gói phải là số" })
        .int("Giá gói phải là số nguyên")
        .min(0, "Giá gói không được âm")
        .optional(),
    overtimeHourlyVnd: z
        .number({ message: "Giá quá giờ phải là số" })
        .int("Giá quá giờ phải là số nguyên")
        .min(0, "Giá quá giờ không được âm")
        .optional(),
    reason: actionReasonSchema,
});

interface RouteParams {
    params: Promise<{
        packageId: string;
    }>;
}

export async function PATCH(request: Request, { params }: RouteParams) {
    try {
        const { packageId } = await params;
        const tenantContext = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
        ]);

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: "Dữ liệu JSON không hợp lệ." },
                { status: 400 },
            );
        }

        const parsed = updatePackageSchema.safeParse(body);
        if (!parsed.success) {
            const firstError =
                parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ.";
            return NextResponse.json({ error: firstError }, { status: 400 });
        }

        const existingPackage = await prisma.package.findFirst({
            where: {
                id: packageId,
                lakeId: tenantContext.lakeId,
                deletedAt: null,
            },
        });

        if (!existingPackage) {
            return NextResponse.json(
                { error: "Gói câu không tồn tại hoặc đã bị vô hiệu hóa." },
                { status: 404 },
            );
        }

        const { reason, ...packageData } = parsed.data;
        const updatedPackage = await prisma.package.update({
            where: {
                id: packageId,
            },
            data: packageData,
        });

        const meta = await readRequestMeta();
        await writeStaffAudit(prisma, {
            lakeId: tenantContext.lakeId,
            entityType: "Package",
            entityId: packageId,
            action: "PACKAGE_UPDATED",
            createdBy: tenantContext.userId,
            actorName: tenantContext.userName,
            actorRole: tenantContext.role,
            before: {
                name: existingPackage.name,
                durationMinutes: existingPackage.durationMinutes,
                priceVnd: existingPackage.priceVnd,
                overtimeHourlyVnd: existingPackage.overtimeHourlyVnd,
            },
            after: {
                name: updatedPackage.name,
                durationMinutes: updatedPackage.durationMinutes,
                priceVnd: updatedPackage.priceVnd,
                overtimeHourlyVnd: updatedPackage.overtimeHourlyVnd,
            },
            extra: { reason },
            ip: meta.ip,
            userAgent: meta.userAgent,
        }, { bestEffort: true });

        // Fraud Alert #3: MANUAL_PRICE_REDUCED (RED)
        if (
            (packageData.priceVnd !== undefined && packageData.priceVnd < existingPackage.priceVnd) ||
            (packageData.durationMinutes !== undefined && packageData.durationMinutes < existingPackage.durationMinutes)
        ) {
            await recordFraudAlert(
                prisma,
                {
                    lakeId: tenantContext.lakeId,
                    actorId: tenantContext.userId,
                    actorName: tenantContext.userName,
                    type: "MANUAL_PRICE_REDUCED",
                    severity: "RED",
                    message: `${tenantContext.userName} sửa giảm gói câu "${existingPackage.name}" (giá: ${new Intl.NumberFormat("vi-VN").format(existingPackage.priceVnd)}đ → ${new Intl.NumberFormat("vi-VN").format(updatedPackage.priceVnd)}đ). Lý do: "${reason}".`,
                    metadata: {
                        packageId,
                        oldPriceVnd: existingPackage.priceVnd,
                        newPriceVnd: updatedPackage.priceVnd,
                        oldDurationMinutes: existingPackage.durationMinutes,
                        newDurationMinutes: updatedPackage.durationMinutes,
                        reason,
                    },
                },
                { bestEffort: true },
            );
        }

        return NextResponse.json(updatedPackage, { status: 200 });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Lỗi hệ thống." }, { status: 500 });
    }
}

export async function DELETE(request: Request, { params }: RouteParams) {
    try {
        const { packageId } = await params;
        const tenantContext = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
        ]);

        const reasonCheck = await parseActionReasonFromRequest(request);
        if (!reasonCheck.ok) {
            return NextResponse.json(
                { error: reasonCheck.error },
                { status: 400 },
            );
        }

        const existingPackage = await prisma.package.findFirst({
            where: {
                id: packageId,
                lakeId: tenantContext.lakeId,
                deletedAt: null,
            },
        });

        if (!existingPackage) {
            return NextResponse.json(
                { error: "Gói câu không tồn tại hoặc đã bị vô hiệu hóa." },
                { status: 404 },
            );
        }

        await prisma.package.update({
            where: {
                id: packageId,
            },
            data: {
                deletedAt: new Date(),
            },
        });

        const meta = await readRequestMeta();
        await writeStaffAudit(prisma, {
            lakeId: tenantContext.lakeId,
            entityType: "Package",
            entityId: packageId,
            action: "PACKAGE_UPDATED",
            createdBy: tenantContext.userId,
            actorName: tenantContext.userName,
            actorRole: tenantContext.role,
            before: {
                name: existingPackage.name,
                durationMinutes: existingPackage.durationMinutes,
                priceVnd: existingPackage.priceVnd,
            },
            after: {
                deletedAt: new Date().toISOString(),
            },
            extra: {
                reason: reasonCheck.reason,
            },
            ip: meta.ip,
            userAgent: meta.userAgent,
        }, { bestEffort: true });

        return NextResponse.json(
            { message: "Đã vô hiệu hóa gói câu thành công." },
            { status: 200 },
        );
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Lỗi hệ thống." }, { status: 500 });
    }
}
