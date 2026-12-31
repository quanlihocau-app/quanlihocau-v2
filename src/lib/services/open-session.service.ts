import { z } from "zod";
import {
    InvoiceStatus,
    PaymentDirection,
    PaymentMethod,
    Prisma,
    SessionStatus,
} from "@/generated/prisma/client";
import { readRequestMeta, writeStaffAudit } from "@/lib/audit-log";
import {
    getPondAlertSettings,
    isOutsideOperatingHours,
    recordFraudAlert,
} from "@/lib/fraud-alerts";
import {
    getOrCreateOpenShift,
    recordShiftTransaction,
} from "@/lib/pos/shift-ledger";
import { prisma } from "@/lib/prisma";
import type { TenantContext } from "@/lib/tenant";

export const openSessionSchema = z.object({
    clientMutationId: z.string().uuid("clientMutationId không hợp lệ.").optional(),
    packageId: z.string().uuid("ID gói câu không hợp lệ."),
    hutIds: z
        .array(z.string().uuid("ID ô số không hợp lệ."))
        .min(1, "Phải chọn ít nhất 1 ô số.")
        .max(10, "Tối đa 10 ô số mỗi phiên.")
        .refine(
            (ids) => new Set(ids).size === ids.length,
            "Danh sách ô số không được trùng lặp.",
        ),
    customer: z
        .object({
            mode: z.enum(["GUEST", "EXISTING", "NEW"]).default("GUEST"),
            id: z.string().uuid().nullable().optional(),
            name: z
                .string()
                .trim()
                .min(2, "Tên khách hàng phải có ít nhất 2 ký tự.")
                .nullable()
                .optional(),
            phone: z.string().trim().nullable().optional(),
        })
        .optional(),
    // Backward compatibility for flat customerId
    customerId: z.string().uuid().nullable().optional(),
    paymentMode: z.enum(["PREPAID", "POSTPAID"]).default("POSTPAID").optional(),
    paymentTiming: z.enum(["PREPAID", "POSTPAID"]).optional(),
    payments: z
        .array(
            z.object({
                method: z.nativeEnum(PaymentMethod),
                amountVnd: z
                    .number()
                    .int("Số tiền thanh toán phải là số nguyên.")
                    .positive("Số tiền thanh toán phải lớn hơn 0."),
                reference: z.string().nullable().optional(),
            }),
        )
        .optional(),
    items: z
        .array(
            z.object({
                productId: z.string().uuid("ID sản phẩm không hợp lệ."),
                quantity: z
                    .number()
                    .positive("Số lượng sản phẩm phải lớn hơn 0."),
            }),
        )
        .optional(),
    customStartAt: z
        .string()
        .refine((val) => !val || !val.trim() || !isNaN(new Date(val).getTime()), {
            message: "Giờ vào tùy chọn không đúng định dạng ngày giờ.",
        })
        .nullable()
        .optional(),
});

export type OpenSessionInput = z.infer<typeof openSessionSchema>;

export interface OpenSessionResult {
    ok: boolean;
    data: {
        session: {
            id: string;
            status: SessionStatus;
            startTime: string;
            endTime: string;
            paymentTiming: "PREPAID" | "POSTPAID";
        };
        invoice: {
            id: string;
            status: InvoiceStatus;
            totalAmountVnd: number;
            paidAmountVnd: number;
            balanceDueVnd: number;
        };
        serverNow: string;
    };
    id: string;
    startTime: string;
    endTime: string;
    startAt: string;
    plannedEndAt: string;
    invoiceId: string;
    totalAmountVnd: number;
    paymentTiming: "PREPAID" | "POSTPAID";
    paidAmountVnd: number;
    balanceDueVnd: number;
    packageNameSnapshot: string;
    packagePriceVndSnapshot: number;
    packageDurationMinutesSnapshot: number;
    customer: {
        id: string;
        name: string;
        phoneNormalized: string | null;
    } | null;
    requestId: string;
}

export async function openSession(
    rawInput: unknown,
    tenantContext: TenantContext,
    idempotencyKey?: string | null,
): Promise<OpenSessionResult> {
    const parsed = openSessionSchema.safeParse(rawInput);
    if (!parsed.success) {
        const firstError =
            parsed.error.issues[0]?.message ?? "Dữ liệu mở phiên không hợp lệ.";
        throw new Error(`VALIDATION_ERROR: ${firstError}`);
    }

    const input = parsed.data;
    const effectiveKey = idempotencyKey || input.clientMutationId;
    const requestMeta = await readRequestMeta();

    // Retry loop for Serializable P2034 conflicts
    const MAX_RETRIES = 3;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            return await prisma.$transaction(
                async (tx) => {
                    // 1. Idempotency Check inside transaction
                    if (effectiveKey) {
                        const existingKey = await tx.idempotencyKey.findUnique({
                            where: {
                                lakeId_key: {
                                    lakeId: tenantContext.lakeId,
                                    key: effectiveKey,
                                },
                            },
                        });

                        if (existingKey) {
                            try {
                                return JSON.parse(
                                    existingKey.responseBody,
                                ) as OpenSessionResult;
                            } catch {
                                // proceed if parse fails
                            }
                        }
                    }

                    // 2. Validate Package belongs to lake and is not deleted
                    const pkg = await tx.package.findFirst({
                        where: {
                            id: input.packageId,
                            lakeId: tenantContext.lakeId,
                            deletedAt: null,
                        },
                    });

                    if (!pkg) {
                        throw new Error(
                            "PACKAGE_NOT_FOUND: Gói câu không tồn tại hoặc đã ngừng áp dụng.",
                        );
                    }

                    // 3. Handle Customer (GUEST, EXISTING, NEW)
                    let resolvedCustomerId: string | null = null;
                    let customerRecord: {
                        id: string;
                        name: string;
                        phoneNormalized: string | null;
                    } | null = null;

                    const customerMode = input.customer?.mode ?? (input.customerId ? "EXISTING" : "GUEST");

                    if (customerMode === "NEW") {
                        const cleanName = (input.customer?.name || "").replace(/\s+/g, " ").trim();
                        if (cleanName.length < 2) {
                            throw new Error(
                                "VALIDATION_ERROR: Tên khách hàng mới phải có ít nhất 2 ký tự.",
                            );
                        }
                        let phone: string | null = input.customer?.phone?.trim() || null;
                        if (phone) {
                            try {
                                const { normalizeVietnamesePhone } = await import("@/lib/phone");
                                phone = normalizeVietnamesePhone(phone);
                            } catch {
                                // Giữ nguyên nếu người dùng nhập định dạng đặc biệt
                            }
                        }

                        if (phone) {
                            const existingCust = await tx.customer.findFirst({
                                where: {
                                    lakeId: tenantContext.lakeId,
                                    phoneNormalized: phone,
                                    deletedAt: null,
                                },
                            });
                            if (existingCust) {
                                resolvedCustomerId = existingCust.id;
                                customerRecord = {
                                    id: existingCust.id,
                                    name: existingCust.name,
                                    phoneNormalized: existingCust.phoneNormalized,
                                };
                            }
                        }

                        // Chống trùng tên khách hàng: nếu tên đã có trong danh bạ thì tự gắn về khách có sẵn
                        if (!resolvedCustomerId) {
                            const existingByName = await tx.customer.findFirst({
                                where: {
                                    lakeId: tenantContext.lakeId,
                                    name: {
                                        equals: cleanName,
                                        mode: "insensitive",
                                    },
                                    deletedAt: null,
                                },
                            });
                            if (existingByName) {
                                resolvedCustomerId = existingByName.id;
                                customerRecord = {
                                    id: existingByName.id,
                                    name: existingByName.name,
                                    phoneNormalized: existingByName.phoneNormalized,
                                };
                            }
                        }

                        if (!resolvedCustomerId) {
                            const createdCustomer = await tx.customer.create({
                                data: {
                                    lakeId: tenantContext.lakeId,
                                    name: cleanName,
                                    phoneNormalized: phone,
                                },
                            });
                            resolvedCustomerId = createdCustomer.id;
                            customerRecord = {
                                id: createdCustomer.id,
                                name: createdCustomer.name,
                                phoneNormalized: createdCustomer.phoneNormalized,
                            };
                        }
                    } else if (customerMode === "EXISTING" || input.customerId) {
                        const targetId = input.customer?.id || input.customerId;
                        if (targetId) {
                            const existingCust = await tx.customer.findFirst({
                                where: {
                                    id: targetId,
                                    lakeId: tenantContext.lakeId,
                                    deletedAt: null,
                                },
                            });
                            if (!existingCust) {
                                throw new Error(
                                    "CUSTOMER_NOT_FOUND: Khách hàng không tồn tại trong hồ này.",
                                );
                            }
                            resolvedCustomerId = existingCust.id;
                            customerRecord = {
                                id: existingCust.id,
                                name: existingCust.name,
                                phoneNormalized: existingCust.phoneNormalized,
                            };
                        }
                    } else {
                        // GUEST: Do not create any customer record
                        resolvedCustomerId = null;
                        customerRecord = null;
                    }

                    // 4. Calculate Server-Authoritative Times
                    const now = new Date();
                    let effectiveStartAt = now;
                    let isCustomStart = false;

                    const customStartStr = input.customStartAt?.trim();
                    if (customStartStr) {
                        const parsedCustomStart = new Date(customStartStr);
                        if (isNaN(parsedCustomStart.getTime())) {
                            throw new Error("VALIDATION_ERROR: Giờ vào không đúng định dạng hợp lệ.");
                        }

                        // Chặn giờ vào nằm trong tương lai (cho phép dung sai lệch đồng hồ client/server tối đa 60 giây)
                        const maxAllowedFutureMs = now.getTime() + 60_000;
                        if (parsedCustomStart.getTime() > maxAllowedFutureMs) {
                            throw new Error("VALIDATION_ERROR: Giờ vào không được nằm trong tương lai.");
                        }

                        effectiveStartAt = parsedCustomStart;
                        isCustomStart = true;
                    }

                    const plannedEndAt = new Date(
                        effectiveStartAt.getTime() + pkg.durationMinutes * 60 * 1000,
                    );

                    // 5. Create FishingSession
                    const resolvedPaymentTiming =
                        input.paymentTiming || input.paymentMode || "POSTPAID";
                    const currentOpenShift = await getOrCreateOpenShift(
                        tx,
                        tenantContext.lakeId,
                    );

                    const session = await tx.fishingSession.create({
                        data: {
                            lakeId: tenantContext.lakeId,
                            customerId: resolvedCustomerId,
                            packageId: pkg.id,
                            startAt: effectiveStartAt,
                            plannedEndAt,
                            status: SessionStatus.ACTIVE,
                            packageNameSnapshot: pkg.name,
                            packageDurationMinutesSnapshot: pkg.durationMinutes,
                            packagePriceVndSnapshot: pkg.priceVnd,
                            overtimeHourlyVndSnapshot: pkg.overtimeHourlyVnd,
                            paymentTiming: resolvedPaymentTiming === "PREPAID" ? "PREPAID" : "POSTPAID",
                            openedShiftId: currentOpenShift.id,
                        },
                    });

                    // 6. Atomically claim each Hut — fails if any hut is occupied
                    for (const hutId of input.hutIds) {
                        const updated = await tx.hut.updateMany({
                            where: {
                                id: hutId,
                                lakeId: tenantContext.lakeId,
                                currentSessionId: null,
                                deletedAt: null,
                            },
                            data: {
                                currentSessionId: session.id,
                                version: { increment: 1 },
                            },
                        });

                        if (updated.count === 0) {
                            throw new Error("SPOT_OCCUPIED");
                        }
                    }

                    // 7. Create FishingSessionHut records
                    await tx.fishingSessionHut.createMany({
                        data: input.hutIds.map((hutId) => ({
                            lakeId: tenantContext.lakeId,
                            fishingSessionId: session.id,
                            hutId,
                        })),
                    });

                    // 8. Prepare Invoice lines and calculate total
                    const totalPackageVnd = pkg.priceVnd * input.hutIds.length;
                    const initialPackageLineName = `Tiền ca: ${pkg.name}${input.hutIds.length > 1 ? ` (${input.hutIds.length} ô)` : ""}`;

                    const linesToCreate: Array<{
                        productId?: string;
                        name: string;
                        unitPrice: number;
                        quantity: Prisma.Decimal | number;
                        totalVnd: number;
                    }> = [
                        {
                            name: initialPackageLineName,
                            unitPrice: pkg.priceVnd,
                            quantity: input.hutIds.length,
                            totalVnd: totalPackageVnd,
                        },
                    ];

                    let totalItemsVnd = 0;
                    if (input.items && input.items.length > 0) {
                        for (const item of input.items) {
                            const product = await tx.product.findFirst({
                                where: {
                                    id: item.productId,
                                    lakeId: tenantContext.lakeId,
                                    deletedAt: null,
                                },
                            });
                            if (!product) {
                                throw new Error(
                                    `PRODUCT_NOT_FOUND: Sản phẩm không tồn tại trong hồ câu.`,
                                );
                            }

                            const itemTotal = product.priceVnd * item.quantity;
                            totalItemsVnd += itemTotal;

                            linesToCreate.push({
                                productId: product.id,
                                name: product.name,
                                unitPrice: product.priceVnd,
                                quantity: new Prisma.Decimal(item.quantity),
                                totalVnd: itemTotal,
                            });

                            await tx.inventoryMovement.create({
                                data: {
                                    lakeId: tenantContext.lakeId,
                                    productId: product.id,
                                    quantity: new Prisma.Decimal(-item.quantity),
                                    reason: `Bán kèm mở ca câu (${session.id})`,
                                    createdBy: tenantContext.userId,
                                },
                            });
                        }
                    }

                    const totalGrossAmountVnd = totalPackageVnd + totalItemsVnd;

                    // 9. Initial payments if prepaid
                    let totalPaidVnd = 0;
                    const paymentsToCreate: Array<{
                        lakeId: string;
                        amountVnd: number;
                        method: PaymentMethod;
                        direction: PaymentDirection;
                        createdAt: Date;
                    }> = [];

                    if (input.payments && input.payments.length > 0) {
                        for (const p of input.payments) {
                            totalPaidVnd += p.amountVnd;
                            paymentsToCreate.push({
                                lakeId: tenantContext.lakeId,
                                amountVnd: p.amountVnd,
                                method: p.method,
                                direction: PaymentDirection.IN,
                                createdAt: now,
                            });
                        }
                    }

                    const balanceDueVnd = Math.max(0, totalGrossAmountVnd - totalPaidVnd);
                    const invoiceStatus =
                        totalPaidVnd >= totalGrossAmountVnd
                            ? InvoiceStatus.PAID
                            : totalPaidVnd > 0
                              ? InvoiceStatus.PARTIALLY_PAID
                              : InvoiceStatus.DRAFT;

                    // 10. Atomically create Invoice with lines and payments
                    const invoice = await tx.invoice.create({
                        data: {
                            lakeId: tenantContext.lakeId,
                            customerId: resolvedCustomerId,
                            fishingSessionId: session.id,
                            status: invoiceStatus,
                            totalAmountVnd: totalGrossAmountVnd,
                            subtotalVnd: totalGrossAmountVnd,
                            discountAmountVnd: 0,
                            paidAmountVnd: totalPaidVnd,
                            refundedAmountVnd: 0,
                            balanceDueVnd,
                            lines: {
                                create: linesToCreate,
                            },
                            payments:
                                paymentsToCreate.length > 0
                                    ? {
                                          create: paymentsToCreate,
                                      }
                                    : undefined,
                        },
                    });

                    // 10b. Record ShiftTransaction (THU_VE) tied strictly to currentOpenShift.id
                    if (paymentsToCreate.length > 0) {
                        await tx.fishingSession.update({
                            where: { id: session.id },
                            data: { baseTicketPaidVnd: totalPaidVnd },
                        });
                        for (const p of paymentsToCreate) {
                            await recordShiftTransaction(tx, {
                                lakeId: tenantContext.lakeId,
                                shiftId: currentOpenShift.id,
                                type: "THU_VE",
                                paymentMethod: p.method === "BANK_TRANSFER" ? "BANK_TRANSFER" : "CASH",
                                amountVnd: p.amountVnd,
                                sessionId: session.id,
                                invoiceId: invoice.id,
                                note: `Thu vé đầu ca: ${pkg.name}`,
                                createdByUserId: tenantContext.userId,
                                createdByName: tenantContext.userName,
                            });
                        }
                    }

                    // 11. Audit logs — same two inserts as before, now with a compact diff.
                    const defaultPlannedEndAt = new Date(now.getTime() + pkg.durationMinutes * 60 * 1000);
                    await writeStaffAudit(tx, {
                        lakeId: tenantContext.lakeId,
                        entityType: "FishingSession",
                        entityId: session.id,
                        action: "FISHING_SESSION_OPENED",
                        createdBy: tenantContext.userId,
                        actorName: tenantContext.userName,
                        actorRole: tenantContext.role,
                        before: isCustomStart
                            ? {
                                startAt: now.toISOString(),
                                plannedEndAt: defaultPlannedEndAt.toISOString(),
                            }
                            : null,
                        after: {
                            startAt: effectiveStartAt.toISOString(),
                            plannedEndAt: plannedEndAt.toISOString(),
                            status: session.status,
                        },
                        extra: {
                            packageId: pkg.id,
                            hutIds: input.hutIds,
                            customerId: resolvedCustomerId,
                            paymentTiming: session.paymentTiming,
                            startAt: effectiveStartAt.toISOString(),
                            plannedEndAt: plannedEndAt.toISOString(),
                            createdAt: now.toISOString(),
                            isCustomStart,
                        },
                        ip: requestMeta.ip,
                        userAgent: requestMeta.userAgent,
                    });

                    // Fraud Alert #8: Opening ticket outside operating hours (YELLOW)
                    const alertSettings = await getPondAlertSettings(tenantContext.lakeId, tx);
                    if (isOutsideOperatingHours(now, alertSettings)) {
                        const vnTime = new Intl.DateTimeFormat("vi-VN", {
                            timeZone: "Asia/Ho_Chi_Minh",
                            hour: "2-digit",
                            minute: "2-digit",
                        }).format(now);
                        await recordFraudAlert(
                            tx,
                            {
                                lakeId: tenantContext.lakeId,
                                ticketId: session.id,
                                actorId: tenantContext.userId,
                                actorName: tenantContext.userName,
                                type: "OFF_HOURS_OR_NEW_DEVICE",
                                severity: "YELLOW",
                                message: `${tenantContext.userName} mở vé ngoài khung giờ hoạt động (${vnTime}, khung giờ hồ: ${alertSettings.operatingStartHour}h–${alertSettings.operatingEndHour}h).`,
                                metadata: {
                                    sessionId: session.id,
                                    openedAt: now.toISOString(),
                                    operatingStartHour: alertSettings.operatingStartHour,
                                    operatingEndHour: alertSettings.operatingEndHour,
                                },
                            },
                            { bestEffort: true },
                        );
                    }

                    await writeStaffAudit(tx, {
                        lakeId: tenantContext.lakeId,
                        entityType: "Invoice",
                        entityId: invoice.id,
                        action: resolvedPaymentTiming === "PREPAID" ? "INVOICE_PREPAID" : "INVOICE_CREATED",
                        createdBy: tenantContext.userId,
                        actorName: tenantContext.userName,
                        actorRole: tenantContext.role,
                        before: null,
                        after: {
                            status: invoice.status,
                            totalAmountVnd: totalGrossAmountVnd,
                            paidAmountVnd: totalPaidVnd,
                            balanceDueVnd,
                        },
                        extra: {
                            fishingSessionId: session.id,
                            status: invoice.status,
                            paymentTiming: session.paymentTiming,
                            totalAmountVnd: totalGrossAmountVnd,
                            paidAmountVnd: totalPaidVnd,
                            balanceDueVnd,
                            payments: paymentsToCreate.map((p) => ({
                                method: p.method,
                                amountVnd: p.amountVnd,
                            })),
                        },
                        ip: requestMeta.ip,
                        userAgent: requestMeta.userAgent,
                    });

                    const requestId = crypto.randomUUID();

                    const result: OpenSessionResult = {
                        ok: true,
                        data: {
                            session: {
                                id: session.id,
                                status: session.status,
                                startTime: session.startAt.toISOString(),
                                endTime: session.plannedEndAt.toISOString(),
                                paymentTiming: session.paymentTiming,
                            },
                            invoice: {
                                id: invoice.id,
                                status: invoice.status,
                                totalAmountVnd: totalGrossAmountVnd,
                                paidAmountVnd: totalPaidVnd,
                                balanceDueVnd: balanceDueVnd,
                            },
                            serverNow: now.toISOString(),
                        },
                        // Direct root fields for backward compatibility
                        id: session.id,
                        startTime: session.startAt.toISOString(),
                        endTime: session.plannedEndAt.toISOString(),
                        startAt: session.startAt.toISOString(),
                        plannedEndAt: session.plannedEndAt.toISOString(),
                        invoiceId: invoice.id,
                        totalAmountVnd: totalGrossAmountVnd,
                        paymentTiming: session.paymentTiming,
                        paidAmountVnd: totalPaidVnd,
                        balanceDueVnd: balanceDueVnd,
                        packageNameSnapshot: pkg.name,
                        packagePriceVndSnapshot: pkg.priceVnd,
                        packageDurationMinutesSnapshot: pkg.durationMinutes,
                        customer: customerRecord,
                        requestId,
                    };

                    // 12. Save IdempotencyKey record
                    if (effectiveKey) {
                        await tx.idempotencyKey.create({
                            data: {
                                lakeId: tenantContext.lakeId,
                                key: effectiveKey,
                                responseStatus: 201,
                                responseBody: JSON.stringify(result),
                            },
                        });
                    }

                    return result;
                },
                {
                    isolationLevel: "Serializable",
                },
            );
        } catch (err: unknown) {
            const isP2034 =
                typeof err === "object" &&
                err !== null &&
                "code" in err &&
                (err as { code: string }).code === "P2034";

            if (isP2034 && attempt < MAX_RETRIES) {
                // Backoff retry on serialization conflict
                await new Promise((r) => setTimeout(r, 50 * Math.pow(2, attempt)));
                continue;
            }

            // Check if concurrent request completed with idempotency key
            if (effectiveKey) {
                const concurrentKey = await prisma.idempotencyKey.findUnique({
                    where: {
                        lakeId_key: {
                            lakeId: tenantContext.lakeId,
                            key: effectiveKey,
                        },
                    },
                });
                if (concurrentKey) {
                    try {
                        return JSON.parse(
                            concurrentKey.responseBody,
                        ) as OpenSessionResult;
                    } catch {
                        // proceed with original error
                    }
                }
            }

            throw err;
        }
    }

    throw new Error("Không thể mở phiên câu do xung đột hệ thống.");
}
