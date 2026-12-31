import { z } from "zod";

export const ACTION_REASON_MIN_LENGTH = 3;
export const ACTION_REASON_MAX_LENGTH = 500;

export const ACTION_REASON_ERROR_MESSAGE =
    "Vui lòng nhập lý do thực hiện (ít nhất 3 ký tự).";

export const actionReasonSchema = z
    .string({
        message: ACTION_REASON_ERROR_MESSAGE,
    })
    .trim()
    .min(ACTION_REASON_MIN_LENGTH, ACTION_REASON_ERROR_MESSAGE)
    .max(
        ACTION_REASON_MAX_LENGTH,
        `Lý do không được vượt quá ${ACTION_REASON_MAX_LENGTH} ký tự.`,
    );

export type ParsedActionReason =
    | { ok: true; reason: string }
    | { ok: false; error: string };

export function validateActionReason(value: unknown): ParsedActionReason {
    const parsed = actionReasonSchema.safeParse(value);
    if (!parsed.success) {
        return {
            ok: false,
            error: parsed.error.issues[0]?.message ?? ACTION_REASON_ERROR_MESSAGE,
        };
    }
    return { ok: true, reason: parsed.data };
}

/**
 * Extracts and validates `reason` from a DELETE or body-optional request.
 * Checks JSON body `{ reason }` first, then falls back to query string `?reason=`.
 */
export async function parseActionReasonFromRequest(
    request: Request,
): Promise<ParsedActionReason> {
    let rawReason: unknown = undefined;

    try {
        const text = await request.text();
        if (text.trim().length > 0) {
            const body = JSON.parse(text) as Record<string, unknown>;
            if (body && typeof body === "object" && "reason" in body) {
                rawReason = body.reason;
            }
        }
    } catch {
        // Ignore body parse errors and check query string fallback
    }

    if (rawReason === undefined) {
        try {
            const url = new URL(request.url);
            const queryReason = url.searchParams.get("reason");
            if (queryReason !== null) {
                rawReason = queryReason;
            }
        } catch {
            // Ignore URL parse errors
        }
    }

    return validateActionReason(rawReason);
}
