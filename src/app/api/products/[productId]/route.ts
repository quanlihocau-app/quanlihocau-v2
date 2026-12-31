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

const uuidSchema = z.string().uuid({
    message: "ID sản phẩm không đúng định dạng UUID.",
});

const updateProductSchema = z
    .object({
        name: z
            .string({
                message: "Tên sản phẩm không được để trống.",
            })
            .trim()
            .min(1, "Tên sản phẩm không được để trống.")
            .max(120, "Tên sản phẩm tối đa 120 ký tự.")
            .optional(),
        priceVnd: z
            .number({
                message: "Giá sản phẩm phải là số.",
            })
            .int("Giá sản phẩm phải là số nguyên.")
            .positive("Giá sản phẩm phải lớn hơn 0.")
            .optional(),
        sku: z
            .string()
            .trim()
            .max(50, "Mã SKU tối đa 50 ký tự.")
            .optional()
            .nullable(),
        stockMode: z.enum(["ADD", "SET"]).optional(),
        stockQuantity: z
            .number({
                message: "Số lượng tồn kho phải là số hợp lệ.",
            })
            .finite("Số lượng tồn kho không hợp lệ.")
            .optional(),
        stockReason: z
            .string()
            .trim()
            .max(200, "Lý do điều chỉnh tối đa 200 ký tự.")
            .optional()
            .nullable(),
        reason: actionReasonSchema,
    })
    .strict()
    .refine(
        (data) =>
            data.name !== undefined ||
            data.priceVnd !== undefined ||
            data.sku !== undefined ||
            (data.stockMode !== undefined && data.stockQuantity !== undefined),
        {
            message: "Phải cung cấp ít nhất một thông tin cần cập nhật.",
        },
    );

interface RouteParams {
    params: Promise<{
        productId: string;
    }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
    try {
        const tenantContext = await requireTenantContext([
            Role.OWNER,
            Role.MANAGER,
        ]);

        const { productId } = await params;
        const idParse = uuidSchema.safeParse(productId);
        if (!idParse.success) {
            return NextResponse.json(
                { error: "ID sản phẩm không hợp lệ." },
                { status: 400 },
            );
        }

        const product = await prisma.product.findFirst({
            where: {
                id: productId,
                lakeId: tenantContext.lakeId,
                deletedAt: null,
            },
            select: {
                id: true,
                name: true,
                sku: true,
                priceVnd: true,
            },
        });

        if (!product) {
            return NextResponse.json(
                { error: "Không tìm thấy sản phẩm trong hồ câu này." },
                { status: 404 },
            );
        }

        const [stockAgg, movements, audits] = await Promise.all([
            prisma.inventoryMovement.aggregate({
                where: {
                    lakeId: tenantContext.lakeId,
                    productId: product.id,
                },
                _sum: { quantity: true },
            }),
            prisma.inventoryMovement.findMany({
                where: {
                    lakeId: tenantContext.lakeId,
                    productId: product.id,
                },
                orderBy: { createdAt: "desc" },
                take: 15,
                select: {
                    id: true,
                    quantity: true,
                    reason: true,
                    createdBy: true,
                    createdAt: true,
                },
            }),
            prisma.auditEvent.findMany({
                where: {
                    lakeId: tenantContext.lakeId,
                    entityType: "Product",
                    entityId: product.id,
                },
                orderBy: { createdAt: "desc" },
                take: 15,
                select: {
                    id: true,
                    action: true,
                    payload: true,
                    createdBy: true,
                    createdAt: true,
                },
            }),
        ]);

        const userIds = Array.from(
            new Set(
                [
                    ...movements.map((m) => m.createdBy),
                    ...audits.map((a) => a.createdBy),
                ].filter((id): id is string => Boolean(id)),
            ),
        );

        const users = userIds.length
            ? await prisma.user.findMany({
                where: { id: { in: userIds } },
                select: { id: true, name: true },
            })
            : [];
        const userNameMap = new Map(users.map((u) => [u.id, u.name]));

        const currentStock = stockAgg._sum.quantity
            ? Number(stockAgg._sum.quantity)
            : 0;

        return NextResponse.json({
            product: { ...product, stock: currentStock },
            movements: movements.map((m) => ({
                id: m.id,
                quantity: Number(m.quantity),
                reason: m.reason,
                actorName: (m.createdBy && userNameMap.get(m.createdBy)) || "Hệ thống",
                createdAt: m.createdAt,
            })),
            audits: audits.map((a) => {
                let parsedPayload: Record<string, unknown> | null = null;
                try {
                    parsedPayload = JSON.parse(a.payload) as Record<string, unknown>;
                } catch {
                    parsedPayload = null;
                }
                return {
                    id: a.id,
                    action: a.action,
                    actorName:
                        (typeof parsedPayload?.actorName === "string" &&
                            parsedPayload.actorName) ||
                        userNameMap.get(a.createdBy) ||
                        "Hệ thống",
                    before: parsedPayload?.before ?? null,
                    after: parsedPayload?.after ?? null,
                    extra: parsedPayload?.extra ?? null,
                    createdAt: a.createdAt,
                };
            }),
        });
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Không tải được lịch sử sản phẩm." },
            { status: 500 },
        );
    }
}

export async function PATCH(request: Request, { params }: RouteParams) {
    try {
        const tenantContext = await requireTenantContext([Role.OWNER]);

        const { productId } = await params;
        const idParse = uuidSchema.safeParse(productId);
        if (!idParse.success) {
            return NextResponse.json(
                { error: "ID sản phẩm không hợp lệ." },
                { status: 400 },
            );
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: "Dữ liệu JSON không hợp lệ." },
                { status: 400 },
            );
        }

        const parsed = updateProductSchema.safeParse(body);
        if (!parsed.success) {
            const firstError =
                parsed.error.issues[0]?.message ?? "Dữ liệu gửi lên không hợp lệ.";
            return NextResponse.json({ error: firstError }, { status: 400 });
        }

        const existing = await prisma.product.findFirst({
            where: {
                id: productId,
                lakeId: tenantContext.lakeId,
                deletedAt: null,
            },
        });

        if (!existing) {
            return NextResponse.json(
                { error: "Không tìm thấy sản phẩm trong hồ câu này." },
                { status: 404 },
            );
        }

        const data = parsed.data;
        let normalizedSku: string | null | undefined = undefined;
        if (data.sku !== undefined) {
            if (data.sku === null) {
                normalizedSku = null;
            } else {
                const trimmed = data.sku.trim();
                normalizedSku = trimmed.length > 0 ? trimmed.toUpperCase() : null;
            }
        }

        if (
            normalizedSku !== undefined &&
            normalizedSku !== null &&
            normalizedSku !== existing.sku
        ) {
            const duplicate = await prisma.product.findFirst({
                where: {
                    lakeId: tenantContext.lakeId,
                    sku: normalizedSku,
                    deletedAt: null,
                    id: { not: existing.id },
                },
            });

            if (duplicate) {
                return NextResponse.json(
                    {
                        error: "Mã SKU này đã tồn tại cho một sản phẩm khác trong hồ câu.",
                    },
                    { status: 409 },
                );
            }
        }

        try {
            const updated = await prisma.$transaction(async (tx) => {
                // Đọc tồn kho hiện tại trước khi cập nhật để ghi nhận lịch sử chính xác
                const stockAgg = await tx.inventoryMovement.aggregate({
                    where: {
                        lakeId: tenantContext.lakeId,
                        productId: existing.id,
                    },
                    _sum: { quantity: true },
                });
                const stockBefore = stockAgg._sum.quantity
                    ? Number(stockAgg._sum.quantity)
                    : 0;

                let stockDelta = 0;
                if (data.stockMode && data.stockQuantity !== undefined) {
                    if (data.stockMode === "ADD") {
                        stockDelta = data.stockQuantity;
                    } else if (data.stockMode === "SET") {
                        stockDelta = data.stockQuantity - stockBefore;
                    }
                }
                const stockAfter = stockBefore + stockDelta;
                const cleanReason =
                    data.stockReason?.trim() ||
                    data.reason ||
                    (data.stockMode === "ADD"
                        ? stockDelta >= 0
                            ? "Nhập thêm hàng vào kho"
                            : "Điều chỉnh giảm tồn kho"
                        : "Kiểm kho / điều chỉnh lại số lượng tồn");

                const prod = await tx.product.update({
                    where: { id: existing.id },
                    data: {
                        ...(data.name !== undefined
                            ? { name: data.name.trim() }
                            : {}),
                        ...(data.priceVnd !== undefined
                            ? { priceVnd: data.priceVnd }
                            : {}),
                        ...(normalizedSku !== undefined
                            ? { sku: normalizedSku }
                            : {}),
                        ...(stockDelta !== 0 ? { updatedAt: new Date() } : {}),
                    },
                });

                let createdMovementId: string | null = null;
                if (stockDelta !== 0) {
                    const sign = stockDelta > 0 ? `+${stockDelta}` : `${stockDelta}`;
                    const movement = await tx.inventoryMovement.create({
                        data: {
                            lakeId: tenantContext.lakeId,
                            productId: prod.id,
                            quantity: stockDelta,
                            reason: `[Sửa sản phẩm · ${sign}] ${cleanReason} (Tồn: ${stockBefore} → ${stockAfter})`,
                            createdBy: tenantContext.userId,
                        },
                    });
                    createdMovementId = movement.id;
                }

                const meta = await readRequestMeta();
                await writeStaffAudit(tx, {
                    lakeId: tenantContext.lakeId,
                    entityType: "Product",
                    entityId: prod.id,
                    action: stockDelta !== 0 ? "PRODUCT_STOCK_AND_INFO_UPDATED" : "PRODUCT_UPDATED",
                    createdBy: tenantContext.userId,
                    actorName: tenantContext.userName,
                    actorRole: tenantContext.role,
                    before: {
                        name: existing.name,
                        priceVnd: existing.priceVnd,
                        sku: existing.sku,
                        stock: stockBefore,
                    },
                    after: {
                        name: prod.name,
                        priceVnd: prod.priceVnd,
                        sku: prod.sku,
                        stock: stockAfter,
                    },
                    extra: {
                        reason: data.reason,
                        ...(stockDelta !== 0
                            ? {
                                stockMode: data.stockMode,
                                stockDelta,
                                stockBefore,
                                stockAfter,
                                stockReason: cleanReason,
                                inventoryMovementId: createdMovementId,
                            }
                            : {}),
                    },
                    ip: meta.ip,
                    userAgent: meta.userAgent,
                });

                // Fraud Alert #3: MANUAL_PRICE_REDUCED (RED)
                if (data.priceVnd !== undefined && data.priceVnd < existing.priceVnd) {
                    await recordFraudAlert(
                        tx,
                        {
                            lakeId: tenantContext.lakeId,
                            actorId: tenantContext.userId,
                            actorName: tenantContext.userName,
                            type: "MANUAL_PRICE_REDUCED",
                            severity: "RED",
                            message: `${tenantContext.userName} giảm giá sản phẩm "${existing.name}" từ ${new Intl.NumberFormat("vi-VN").format(existing.priceVnd)}đ xuống ${new Intl.NumberFormat("vi-VN").format(data.priceVnd)}đ. Lý do: "${data.reason}".`,
                            metadata: {
                                productId: prod.id,
                                oldPriceVnd: existing.priceVnd,
                                newPriceVnd: data.priceVnd,
                                reason: data.reason,
                            },
                        },
                        { bestEffort: true },
                    );
                }

                return { ...prod, stock: stockAfter, stockDelta };
            });

            return NextResponse.json(
                {
                    message:
                        updated.stockDelta !== 0
                            ? `Đã cập nhật sản phẩm và ghi lịch sử kho (${updated.stockDelta > 0 ? `+${updated.stockDelta}` : updated.stockDelta}, tồn mới: ${updated.stock}).`
                            : "Cập nhật sản phẩm thành công.",
                    product: updated,
                },
                { status: 200 },
            );
        } catch (dbError: unknown) {
            if (
                typeof dbError === "object" &&
                dbError !== null &&
                "code" in dbError &&
                dbError.code === "P2002"
            ) {
                return NextResponse.json(
                    { error: "Mã SKU này đã tồn tại trong hồ câu." },
                    { status: 409 },
                );
            }
            throw dbError;
        }
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Đã xảy ra lỗi khi cập nhật sản phẩm." },
            { status: 500 },
        );
    }
}

export async function DELETE(request: Request, { params }: RouteParams) {
    try {
        const tenantContext = await requireTenantContext([Role.OWNER]);

        const { productId } = await params;
        const idParse = uuidSchema.safeParse(productId);
        if (!idParse.success) {
            return NextResponse.json(
                { error: "ID sản phẩm không hợp lệ." },
                { status: 400 },
            );
        }

        const reasonCheck = await parseActionReasonFromRequest(request);
        if (!reasonCheck.ok) {
            return NextResponse.json(
                { error: reasonCheck.error },
                { status: 400 },
            );
        }

        const existing = await prisma.product.findFirst({
            where: {
                id: productId,
                lakeId: tenantContext.lakeId,
                deletedAt: null,
            },
        });

        if (!existing) {
            return NextResponse.json(
                { error: "Không tìm thấy sản phẩm trong hồ câu này." },
                { status: 404 },
            );
        }

        const now = new Date();
        await prisma.$transaction(async (tx) => {
            const updateResult = await tx.product.updateMany({
                where: {
                    id: existing.id,
                    lakeId: tenantContext.lakeId,
                    deletedAt: null,
                },
                data: {
                    deletedAt: now,
                },
            });

            if (updateResult.count === 1) {
                const meta = await readRequestMeta();
                await writeStaffAudit(tx, {
                    lakeId: tenantContext.lakeId,
                    entityType: "Product",
                    entityId: existing.id,
                    action: "PRODUCT_UPDATED",
                    createdBy: tenantContext.userId,
                    actorName: tenantContext.userName,
                    actorRole: tenantContext.role,
                    before: {
                        name: existing.name,
                        sku: existing.sku,
                        priceVnd: existing.priceVnd,
                    },
                    after: {
                        deletedAt: now.toISOString(),
                    },
                    extra: {
                        reason: reasonCheck.reason,
                    },
                    ip: meta.ip,
                    userAgent: meta.userAgent,
                });
            }
        });

        return NextResponse.json(
            {
                message: `Đã vô hiệu hóa sản phẩm "${existing.name}" thành công.`,
            },
            { status: 200 },
        );
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json(
            { error: "Đã xảy ra lỗi khi vô hiệu hóa sản phẩm." },
            { status: 500 },
        );
    }
}
