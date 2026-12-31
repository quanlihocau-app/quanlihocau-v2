import { z } from "zod";

const SAFE_DATA_IMAGE_REGEX =
    /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;

/**
 * Xác thực URL ảnh hóa đơn / ảnh cân cá để chặn XSS (SVG/JavaScript URI)
 * và chặn payload không hợp lệ.
 */
export function isSafeImageUrl(value: string | null | undefined): boolean {
    if (!value) return true;
    const trimmed = value.trim();
    if (!trimmed) return true;

    if (trimmed.startsWith("data:")) {
        return SAFE_DATA_IMAGE_REGEX.test(trimmed);
    }

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:") return false;
        if (parsed.username || parsed.password) return false;
        return true;
    } catch {
        return false;
    }
}

export const safeImageUrlSchema = z
    .string()
    .max(1_500_000, "Ảnh đính kèm vượt quá dung lượng cho phép.")
    .refine((val) => isSafeImageUrl(val), {
        message: "Định dạng ảnh không hợp lệ (chỉ chấp nhận ảnh JPEG/PNG/WebP hoặc link HTTPS).",
    })
    .nullable()
    .optional();
