import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { validatePublicWebhookUrl } from "../src/lib/alerts/webhook.ts";
import { isSafeImageUrl } from "../src/lib/security/safe-media.ts";

test("SSRF guard blocks loopback, private LAN, Docker service names, metadata, and HTTP webhooks", () => {
    const blocked = [
        "http://hooks.example.com/alert",
        "https://localhost/hook",
        "https://127.0.0.1:3000/api/health",
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.5/internal",
        "https://172.17.0.2:5432/",
        "https://192.168.1.10/admin",
        "https://db:5432/",
        "https://app:3000/api/admin",
        "https://[::1]/hook",
        "https://user:pass@hooks.slack.com/services/1/2/3",
        "https://foo.local/hook",
        "https://service.internal/hook",
    ];
    for (const url of blocked) {
        const res = validatePublicWebhookUrl(url);
        assert.equal(res.ok, false, `Expected SSRF guard to block: ${url}`);
    }

    const allowed = [
        "https://api.telegram.org/bot123456/sendMessage",
        "https://hooks.slack.com/services/T000/B000/XXXX",
        "",
        null,
    ];
    for (const url of allowed) {
        const res = validatePublicWebhookUrl(url);
        assert.equal(res.ok, true, `Expected public webhook to be allowed: ${String(url)}`);
    }
});

test("Safe image validator accepts JPEG/PNG/WebP base64 & HTTPS, blocks SVG/JS XSS", () => {
    assert.equal(isSafeImageUrl("data:image/jpeg;base64,/9j/4AAQSkZJRg=="), true);
    assert.equal(isSafeImageUrl("data:image/png;base64,iVBORw0KGgo="), true);
    assert.equal(isSafeImageUrl("data:image/webp;base64,UklGRh4="), true);
    assert.equal(isSafeImageUrl("https://cdn.quanlihocau.com/receipts/1.jpg"), true);
    assert.equal(isSafeImageUrl(null), true);

    assert.equal(isSafeImageUrl("data:image/svg+xml;base64,PHN2Zy8+"), false);
    assert.equal(isSafeImageUrl("javascript:alert(1)"), false);
    assert.equal(isSafeImageUrl("http://insecure.example.com/a.jpg"), false);
    assert.equal(isSafeImageUrl("https://user:pass@example.com/a.jpg"), false);
});

test("Proxy enforces strict CSRF host match, protects /chot-ca & /canh-bao, and allows camera=(self)", () => {
    const proxy = fs.readFileSync("src/proxy.ts", "utf8");
    assert.match(proxy, /'\/chot-ca'/);
    assert.match(proxy, /'\/canh-bao'/);
    assert.match(proxy, /camera=\(self\)/);
    assert.doesNotMatch(proxy, /originHost\.includes\('localhost'\)/);
    assert.match(proxy, /process\.env\.NODE_ENV !== 'production'/);
    assert.match(proxy, /rateLimitMap\.size >= 10_000/);
});

test("iNET VPS Caddyfile, docker-compose and harden.sh include edge, container and kernel hardening", () => {
    const caddy = fs.readFileSync("deploy/Caddyfile", "utf8");
    assert.match(caddy, /@blocked_probes/);
    assert.match(caddy, /max_size 5MB/);
    assert.match(caddy, /camera=\(self\)/);

    const compose = fs.readFileSync("deploy/docker-compose.yml", "utf8");
    assert.equal((compose.match(/no-new-privileges:true/g) || []).length, 4);
    assert.equal((compose.match(/pids_limit:/g) || []).length, 4);

    const harden = fs.readFileSync("deploy/scripts/harden.sh", "utf8");
    assert.match(harden, /net\.ipv4\.tcp_syncookies = 1/);
    assert.match(harden, /MaxAuthTries 3/);
    assert.match(harden, /X11Forwarding no/);
});
