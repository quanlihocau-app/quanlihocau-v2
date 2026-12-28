import { NextResponse } from "next/server";
import { z } from "zod";

import {
    FinancialAccountType,
    PaymentDirection,
    PlanTier,
    Role,
    SubscriptionStatus,
} from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import { prisma } from "@/lib/prisma";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";
import { TRIAL_DAYS } from "@/lib/vietqr";

export const dynamic = "force-dynamic";

const ACTIVE_LAKE_COOKIE = "active_lake_id";
const ACTIVE_LAKE_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

const switchLakeSchema = z.object({
    lakeId: z.string().uuid("Mã hồ câu không hợp lệ."),
});

const createBranchSchema = z.object({
    name: z
        .string({ message: "Vui lòng nhập tên hồ câu mới." })
        .trim()
        .min(2, "Tên hồ câu tối thiểu 2 ký tự.")
        .max(100, "Tên hồ câu tối đa 100 ký tự."),
    contactPhone: z.string().trim().max(20).optional().nullable(),
    includeExistingStaff: z.boolean().optional().default(true),
});

function setActiveLakeCookie(response: NextResponse, lakeId: string) {
    response.cookies.set(ACTIVE_LAKE_COOKIE, lakeId, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: ACTIVE_LAKE_COOKIE_MAX_AGE,
        secure: process.env.NODE_ENV === "production",
    });
}

/**
 * GET /api/me/lakes
 * Trả về toàn bộ danh sách hồ câu (chi nhánh) mà tài khoản hiện tại có quyền truy cập.
 */
export async function GET() {
    try {
        const tenant = await requireTenantContext();

        const memberships = await prisma.membership.findMany({
            where: {
                userId: tenant.userId,
                deletedAt: null,
                lake: {
                    deletedAt: null,
                },
            },
            select: {
                role: true,
                lake: {
                    select: {
                        id: true,
                        name: true,
                        contactPhone: true,
                        subscriptionPlan: true,
                        subscriptionStatus: true,
                        organization: {
                            select: {
                                id: true,
                                name: true,
                            },
                        },
                    },
                },
            },
            orderBy: {
                createdAt: "asc",
            },
        });

        return NextResponse.json({
            currentLakeId: tenant.lakeId,
            lakes: memberships.map((m) => ({
                id: m.lake.id,
                name: m.lake.name,
                contactPhone: m.lake.contactPhone,
                role: m.role,
                subscriptionPlan: m.lake.subscriptionPlan,
                subscriptionStatus: m.lake.subscriptionStatus,
                organizationId: m.lake.organization.id,
                organizationName: m.lake.organization.name,
                isCurrent: m.lake.id === tenant.lakeId,
            })),
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Không tải được danh sách hồ câu." },
            { status: 500 },
        );
    }
}

/**
 * PATCH /api/me/lakes
 * Chuyển đổi hồ câu (chi nhánh) đang làm việc hiện tại.
 */
export async function PATCH(request: Request) {
    try {
        const tenant = await requireTenantContext();
        const rawBody = await request.json().catch(() => null);
        const parsed = switchLakeSchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ." },
                { status: 400 },
            );
        }

        const membership = await prisma.membership.findFirst({
            where: {
                userId: tenant.userId,
                lakeId: parsed.data.lakeId,
                deletedAt: null,
                lake: { deletedAt: null },
            },
            select: {
                role: true,
                lake: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
        });

        if (!membership) {
            return NextResponse.json(
                { error: "Bạn không có quyền truy cập vào hồ câu này." },
                { status: 403 },
            );
        }

        const response = NextResponse.json({
            ok: true,
            lakeId: membership.lake.id,
            lakeName: membership.lake.name,
            role: membership.role,
        });
        setActiveLakeCookie(response, membership.lake.id);
        return response;
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Không thể chuyển hồ câu lúc này." },
            { status: 500 },
        );
    }
}

/**
 * POST /api/me/lakes
 * Tạo thêm hồ câu mới (chi nhánh mới) thuộc cùng doanh nghiệp (Organization) — chỉ OWNER.
 */
export async function POST(request: Request) {
    try {
        const tenant = await requireTenantContext([Role.OWNER]);
        const rawBody = await request.json().catch(() => null);
        const parsed = createBranchSchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json(
                { error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ." },
                { status: 400 },
            );
        }

        const cleanName = parsed.data.name.replace(/\s+/g, " ").trim();
        const cleanPhone = parsed.data.contactPhone?.trim() || tenant.userPhone || null;
        const meta = await readRequestMeta();

        const created = await prisma.$transaction(async (tx) => {
            const existingCount = await tx.membership.count({
                where: {
                    userId: tenant.userId,
                    role: Role.OWNER,
                    deletedAt: null,
                    lake: { deletedAt: null },
                },
            });

            if (existingCount >= 10) {
                throw new Error("BRANCH_LIMIT_REACHED");
            }

            const trialExpiresAt = new Date(
                Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000,
            );

            const lake = await tx.lake.create({
                data: {
                    organizationId: tenant.organizationId,
                    name: cleanName,
                    contactPhone: cleanPhone,
                    subscriptionStatus: SubscriptionStatus.TRIAL,
                    subscriptionPlan: PlanTier.TRIAL,
                    subscriptionExpiresAt: trialExpiresAt,
                },
            });

            await tx.membership.create({
                data: {
                    userId: tenant.userId,
                    lakeId: lake.id,
                    role: Role.OWNER,
                },
            });

            // Tùy chọn cấp quyền cho nhân viên/quản lý hiện tại cùng truy cập chi nhánh mới
            if (parsed.data.includeExistingStaff) {
                const currentStaff = await tx.membership.findMany({
                    where: {
                        lakeId: tenant.lakeId,
                        userId: { not: tenant.userId },
                        deletedAt: null,
                        role: { in: [Role.MANAGER, Role.STAFF] },
                    },
                    select: { userId: true, role: true },
                });
                if (currentStaff.length > 0) {
                    await tx.membership.createMany({
                        data: currentStaff.map((s) => ({
                            userId: s.userId,
                            lakeId: lake.id,
                            role: s.role,
                        })),
                        skipDuplicates: true,
                    });
                }
            }

            // Khởi tạo sẵn Khu chính & Quỹ tiền mặt quầy để chi nhánh mới dùng được ngay
            await tx.area.create({
                data: {
                    lakeId: lake.id,
                    name: "Khu chính",
                },
            });

            await tx.financialAccount.create({
                data: {
                    lakeId: lake.id,
                    name: "Két tiền mặt quầy",
                    accountType: FinancialAccountType.CASH,
                    initialBalanceVnd: 0,
                    currentBalanceVnd: 0,
                    isDefault: true,
                    isActive: true,
                },
            });

            await tx.financialCategory.createMany({
                data: [
                    {
                        lakeId: lake.id,
                        type: PaymentDirection.IN,
                        name: "Thu tiền vé câu",
                        code: "THU_VE",
                        isSystem: true,
                        isActive: true,
                        displayOrder: 1,
                    },
                    {
                        lakeId: lake.id,
                        type: PaymentDirection.IN,
                        name: "Thu bán mồi, nước uống",
                        code: "THU_FNB",
                        isSystem: true,
                        isActive: true,
                        displayOrder: 2,
                    },
                    {
                        lakeId: lake.id,
                        type: PaymentDirection.OUT,
                        name: "Chi thu mua cá",
                        code: "CHI_MUA_CA",
                        isSystem: true,
                        isActive: true,
                        displayOrder: 1,
                    },
                    {
                        lakeId: lake.id,
                        type: PaymentDirection.OUT,
                        name: "Chi vận hành khác",
                        code: "CHI_QUAN_LY",
                        isSystem: true,
                        isActive: true,
                        displayOrder: 2,
                    },
                ],
                skipDuplicates: true,
            });

            await writeStaffAudit(tx, {
                lakeId: lake.id,
                entityType: "Lake",
                entityId: lake.id,
                action: "LAKE_BRANCH_CREATED",
                createdBy: tenant.userId,
                actorName: tenant.userName,
                actorRole: tenant.role,
                after: {
                    lakeId: lake.id,
                    name: lake.name,
                    organizationId: tenant.organizationId,
                },
                ip: meta.ip,
                userAgent: meta.userAgent,
            });

            return lake;
        });

        const response = NextResponse.json(
            {
                ok: true,
                message: `Đã tạo hồ câu mới "${created.name}" và chuyển sang làm việc tại hồ này.`,
                lake: {
                    id: created.id,
                    name: created.name,
                },
            },
            { status: 201 },
        );
        setActiveLakeCookie(response, created.id);
        return response;
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        if (error instanceof Error && error.message === "BRANCH_LIMIT_REACHED") {
            return NextResponse.json(
                { error: "Tài khoản đã đạt giới hạn 10 hồ câu. Liên hệ quản trị viên để mở rộng." },
                { status: 400 },
            );
        }
        return NextResponse.json(
            { error: "Không thể tạo hồ câu mới lúc này." },
            { status: 500 },
        );
    }
}
