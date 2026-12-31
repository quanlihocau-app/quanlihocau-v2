"use client";

import { useEffect } from "react";

/**
 * VirtualKeyboardHandler
 * Chỉ đưa ô nhập liệu (input/textarea/select) ra khỏi vùng bị bàn phím ảo che khuất
 * khi bàn phím ảo thực sự mở trên iOS/Android.
 *
 * Nguyên tắc an toàn cho cuộn trang mobile:
 * - Không bao giờ tự cuộn khi người dùng đang vuốt (touchmove hủy timer ngay).
 * - Không tự cuộn nếu ô nhập liệu đã nằm gọn trong vùng nhìn thấy.
 * - Dùng `block: "nearest"` để tránh kéo giật màn hình về giữa.
 */
export function VirtualKeyboardHandler() {
    useEffect(() => {
        if (typeof window === "undefined") return;

        const viewport = window.visualViewport;
        if (!viewport) return;

        let scrollTimer: ReturnType<typeof setTimeout> | null = null;
        let baselineHeight = viewport.height;

        function cancelPendingScroll() {
            if (scrollTimer !== null) {
                clearTimeout(scrollTimer);
                scrollTimer = null;
            }
        }

        function isEditableInput(el: Element | null): el is HTMLElement {
            if (!el || !(el instanceof HTMLElement)) return false;
            const tag = el.tagName.toLowerCase();
            if (tag === "textarea" || tag === "select") return true;
            if (tag !== "input") return false;
            const type = (el.getAttribute("type") || "text").toLowerCase();
            return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color"].includes(type);
        }

        function ensureVisibleIfObscured(el: Element | null, delayMs: number) {
            if (!isEditableInput(el)) return;
            if (el.closest('[class*="fixed"]')) return;

            cancelPendingScroll();
            scrollTimer = setTimeout(() => {
                scrollTimer = null;
                if (document.activeElement !== el) return;
                const vp = window.visualViewport;
                const visibleHeight = vp ? vp.height : window.innerHeight;
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) return;

                const topSafe = 72;
                const bottomSafe = visibleHeight - 24;
                const isObscured = rect.top < topSafe || rect.bottom > bottomSafe;
                if (!isObscured) return;

                try {
                    el.scrollIntoView({
                        behavior: "smooth",
                        block: "nearest",
                        inline: "nearest",
                    });
                } catch {
                    el.scrollIntoView(false);
                }
            }, delayMs);
        }

        function handleViewportResize() {
            const currentHeight = viewport?.height ?? window.innerHeight;
            const keyboardOpened = baselineHeight - currentHeight > 120;
            if (currentHeight > baselineHeight) {
                baselineHeight = currentHeight;
            }
            if (!keyboardOpened) return;
            ensureVisibleIfObscured(document.activeElement, 80);
        }

        function handleFocusIn(e: FocusEvent) {
            const target = e.target as Element | null;
            if (!isEditableInput(target)) return;
            ensureVisibleIfObscured(target, 320);
        }

        viewport.addEventListener("resize", handleViewportResize);
        document.addEventListener("focusin", handleFocusIn);
        window.addEventListener("touchmove", cancelPendingScroll, { passive: true });
        window.addEventListener("wheel", cancelPendingScroll, { passive: true });

        return () => {
            viewport.removeEventListener("resize", handleViewportResize);
            document.removeEventListener("focusin", handleFocusIn);
            window.removeEventListener("touchmove", cancelPendingScroll);
            window.removeEventListener("wheel", cancelPendingScroll);
            cancelPendingScroll();
        };
    }, []);

    return null;
}
