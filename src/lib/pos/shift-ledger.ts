import type { PaymentMethod, Prisma, ShiftTransactionType } from "@/generated/prisma/client";
import { shiftStartInstant } from "@/lib/money";
import { prisma } from "@/lib/prisma";
import { startOfVnDay } from "@/lib/reports/date-utils";
import {
    directionForTransactionType,
    type PettyCashCategory,
    type ShiftTransactionKind,
} from "@/lib/pos/shift-ledger-core";

export * from "@/lib/pos/shift-ledger-core";

type DbClient = Prisma.TransactionClient | typeof prisma;

/**
 * Luôn trả về Mã Ca đang mở hiện tại của hồ (tự mở ca mới nếu chưa có).
 */
export async function getOrCreateOpenShift(db: DbClient, lakeId: string) {
    const existing = await db.shift.findFirst({
        where: { lakeId, endTime: null },
        orderBy: { startTime: "desc" },
    });
    if (existing) return existing;

    const lastClosed = await db.shift.findFirst({
        where: { lakeId, endTime: { not: null } },
        orderBy: { endTime: "desc" },
    });
    const now = new Date();
    return db.shift.create({
        data: {
            lakeId,
            startTime: shiftStartInstant(
                now,
                lastClosed?.endTime ?? null,
                startOfVnDay(now),
            ),
        },
    });
}

export interface RecordShiftTransactionInput {
    lakeId: string;
    shiftId?: string;
    type: ShiftTransactionKind;
    paymentMethod: "CASH" | "BANK_TRANSFER";
    amountVnd: number;
    sessionId?: string | null;
    invoiceId?: string | null;
    pettyCashId?: string | null;
    category?: PettyCashCategory | null;
    staffUserId?: string | null;
    note?: string | null;
    receiptImageUrl?: string | null;
    createdByUserId: string;
    createdByName?: string | null;
}

/**
 * Ghi 1 dòng giao dịch append-only vào bảng ShiftTransaction gắn cố định với shiftId hiện tại.
 */
export async function recordShiftTransaction(
    db: DbClient,
    input: RecordShiftTransactionInput,
) {
    const amount = Math.max(0, Math.trunc(input.amountVnd));
    if (amount <= 0) return null;

    const shiftId =
        input.shiftId || (await getOrCreateOpenShift(db, input.lakeId)).id;
    const direction = directionForTransactionType(input.type);

    return db.shiftTransaction.create({
        data: {
            lakeId: input.lakeId,
            shiftId,
            type: input.type as ShiftTransactionType,
            direction,
            paymentMethod: input.paymentMethod as PaymentMethod,
            amountVnd: amount,
            sessionId: input.sessionId ?? null,
            invoiceId: input.invoiceId ?? null,
            pettyCashId: input.pettyCashId ?? null,
            category: input.category ?? null,
            staffUserId: input.staffUserId ?? null,
            note: input.note ?? null,
            receiptImageUrl: input.receiptImageUrl ?? null,
            createdByUserId: input.createdByUserId,
            createdByName: input.createdByName ?? null,
        },
    });
}
