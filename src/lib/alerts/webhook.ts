/**
 * Webhook dispatcher cho cảnh báo ĐỎ về Telegram / Zalo chủ hồ (Phần 7).
 * Chạy best-effort với timeout ngắn (4s), không bao giờ làm treo giao dịch POS.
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

export async function sendOwnerAlertWebhook(
    webhookUrl: string | null | undefined,
    payload: OwnerWebhookPayload,
): Promise<{ sent: boolean; status?: number }> {
    const url = webhookUrl?.trim();
    if (!url || !/^https?:\/\//i.test(url)) {
        return { sent: false };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);

    try {
        const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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
