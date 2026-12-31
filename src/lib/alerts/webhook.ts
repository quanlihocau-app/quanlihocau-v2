/**
 * Webhook dispatcher cho cảnh báo ĐỎ về Telegram / Zalo chủ hồ (Phần 7).
 * Chạy best-effort với timeout ngắn (4s), có lớp chống SSRF bảo vệ mạng nội bộ VPS iNET.
 */

export interface OwnerWebhookPayload {
    lakeId: string;
    lakeName?: string;
    severity: "RED" | "YELLOW";
    type: string;
    title: string;
    message: string;
    actorName?: string | null;
    timestamp: string;
    metadata?: Record<string, unknown> | null;
}

const BLOCKED_HOSTNAMES = new Set([
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata.google.internal",
    "metadata",
    "db",
    "app",
    "caddy",
    "scheduler",
    "postgres",
    "redis",
]);

function isPrivateOrReservedIpv4(host: string): boolean {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match) return false;
    const octets = match.slice(1).map((n) => Number(n));
    if (octets.some((n) => n < 0 || n > 255)) return true;

    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 Docker / private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 LAN
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
}

function isPrivateOrReservedIpv6(host: string): boolean {
    const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
    if (!normalized.includes(":")) return false;
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA fc00::/7
    if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) return true; // link-local fe80::/10
    if (normalized.startsWith("::ffff:")) {
        const mapped = normalized.slice("::ffff:".length);
        if (isPrivateOrReservedIpv4(mapped)) return true;
    }
    return false;
}

/**
 * Kiểm tra URL webhook công khai an toàn (chống SSRF vào mạng nội bộ Docker / VPS).
 */
export function validatePublicWebhookUrl(
    rawUrl: string | null | undefined,
): { ok: boolean; normalizedUrl?: string; error?: string } {
    const trimmed = rawUrl?.trim();
    if (!trimmed) return { ok: true, normalizedUrl: undefined };

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { ok: false, error: "URL webhook không đúng định dạng." };
    }

    if (parsed.protocol !== "https:") {
        return { ok: false, error: "URL webhook bắt buộc dùng giao thức HTTPS an toàn." };
    }

    if (parsed.username || parsed.password) {
        return { ok: false, error: "URL webhook không được chứa thông tin đăng nhập." };
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
        !hostname ||
        BLOCKED_HOSTNAMES.has(hostname) ||
        !hostname.includes(".") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".internal") ||
        isPrivateOrReservedIpv4(hostname) ||
        isPrivateOrReservedIpv6(hostname)
    ) {
        return {
            ok: false,
            error: "URL webhook không được trỏ tới địa chỉ nội bộ hoặc mạng riêng tư.",
        };
    }

    return { ok: true, normalizedUrl: parsed.toString() };
}

export async function sendOwnerAlertWebhook(
    webhookUrl: string | null | undefined,
    payload: OwnerWebhookPayload,
): Promise<{ sent: boolean; status?: number }> {
    const checked = validatePublicWebhookUrl(webhookUrl);
    if (!checked.ok || !checked.normalizedUrl) {
        return { sent: false };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);

    try {
        const res = await fetch(checked.normalizedUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            redirect: "error",
            body: JSON.stringify({
                // Tương thích cả Telegram/Zalo webhook relay & generic JSON webhook
                text: `${payload.title}\n${payload.message}\nThời gian: ${payload.timestamp}`,
                ...payload,
            }),
            signal: controller.signal,
        });
        return { sent: res.ok, status: res.status };
    } catch {
        return { sent: false };
    } finally {
        clearTimeout(timer);
    }
}
