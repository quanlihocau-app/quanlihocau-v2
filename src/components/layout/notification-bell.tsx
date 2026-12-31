"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { ModalPortal } from "@/components/ui/modal-portal";

interface NotificationItem {
    id: string;
    title: string | null;
    body: string | null;
    read: boolean;
    createdAt: string;
}

interface NotificationBellProps {
    theme?: "dark" | "light";
}

interface PanelPosition {
    top: number;
    right: number;
    isMobile: boolean;
}

export function NotificationBell({ theme = "dark" }: NotificationBellProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [notifications, setNotifications] = useState<NotificationItem[]>([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [loading, setLoading] = useState(false);
    const [position, setPosition] = useState<PanelPosition>({ top: 64, right: 12, isMobile: false });

    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);

    const fetchNotifications = useCallback(async () => {
        try {
            const res = await fetch("/api/notifications?limit=15");
            if (!res.ok) return;
            const data = await res.json();
            setNotifications(data.notifications || []);
            setUnreadCount(data.unreadCount || 0);
        } catch {
            // Ignore background fetch error
        }
    }, []);

    // Initial fetch & slow poll every 60s
    useEffect(() => {
        fetchNotifications();
        const interval = setInterval(fetchNotifications, 60000);
        return () => clearInterval(interval);
    }, [fetchNotifications]);

    const updatePanelPosition = useCallback(() => {
        if (!buttonRef.current || typeof window === "undefined") return;
        const rect = buttonRef.current.getBoundingClientRect();
        const isMobile = window.innerWidth < 640;
        const top = Math.min(rect.bottom + 8, Math.max(12, window.innerHeight - 240));
        const right = isMobile ? 12 : Math.max(12, window.innerWidth - rect.right);
        setPosition({ top, right, isMobile });
    }, []);

    // Position panel & refresh on open, close on Escape / scroll-resize
    useEffect(() => {
        if (!isOpen) return;

        updatePanelPosition();
        fetchNotifications();

        function handleKeyDown(event: KeyboardEvent) {
            if (event.key === "Escape") {
                setIsOpen(false);
            }
        }

        function handleResize() {
            updatePanelPosition();
        }

        document.addEventListener("keydown", handleKeyDown);
        window.addEventListener("resize", handleResize);
        return () => {
            document.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("resize", handleResize);
        };
    }, [isOpen, updatePanelPosition, fetchNotifications]);

    const handleMarkAllRead = async () => {
        setLoading(true);
        try {
            const res = await fetch("/api/notifications", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ markAllRead: true }),
            });
            if (res.ok) {
                setUnreadCount(0);
                setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
            }
        } catch {
            // Best effort
        } finally {
            setLoading(false);
        }
    };

    const handleItemClick = async (notif: NotificationItem) => {
        if (!notif.read) {
            try {
                await fetch("/api/notifications", {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ id: notif.id }),
                });
                setNotifications((prev) =>
                    prev.map((n) => (n.id === notif.id ? { ...n, read: true } : n)),
                );
                setUnreadCount((prev) => Math.max(0, prev - 1));
            } catch {}
        }
    };

    const isLight = theme === "light";

    return (
        <div className="relative inline-block">
            {/* Bell Icon Button */}
            <button
                ref={buttonRef}
                type="button"
                onClick={() => setIsOpen((prev) => !prev)}
                className={`relative inline-flex h-8 w-8 items-center justify-center rounded-xl border text-sm font-bold transition-all cursor-pointer active:scale-95 ${
                    isLight
                        ? "bg-amber-400 text-black border-black ring-1 ring-amber-300"
                        : "border-emerald-700/50 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/80 hover:text-white hover:border-emerald-400"
                }`}
                aria-label="Thông báo"
                aria-expanded={isOpen}
                title={unreadCount > 0 ? `Có ${unreadCount} thông báo mới` : "Thông báo"}
            >
                <span aria-hidden="true" className="text-sm">🔔</span>

                {/* Unread Badge */}
                {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-black text-white shadow-md animate-pulse">
                        {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                )}
            </button>

            {/* Notification Panel rendered via Portal so header overflow-hidden NEVER clips it */}
            {isOpen && (
                <ModalPortal>
                    {/* Click-outside backdrop */}
                    <div
                        style={{ zIndex: 9998 }}
                        className="fixed inset-0 bg-black/30 sm:bg-black/15"
                        onClick={() => setIsOpen(false)}
                        aria-hidden="true"
                    />

                    {/* Dropdown / Sheet Panel */}
                    <div
                        ref={panelRef}
                        role="dialog"
                        aria-label="Danh sách thông báo"
                        style={
                            position.isMobile
                                ? {
                                      zIndex: 9999,
                                      top: `${position.top}px`,
                                      left: "12px",
                                      right: "12px",
                                      maxHeight: `calc(100dvh - ${position.top + 16}px)`,
                                  }
                                : {
                                      zIndex: 9999,
                                      top: `${position.top}px`,
                                      right: `${position.right}px`,
                                      width: "24rem",
                                      maxHeight: `calc(100dvh - ${position.top + 20}px)`,
                                  }
                        }
                        className="fixed max-w-[calc(100vw-24px)] rounded-2xl border border-[#E5E7EB] bg-white text-[#111827] shadow-2xl overflow-hidden font-sans flex flex-col"
                    >
                        {/* Header */}
                        <div className="flex items-center justify-between gap-2 border-b border-[#E5E7EB] bg-[#F8FAF8] px-4 py-3 shrink-0">
                            <div className="flex items-center gap-2 min-w-0">
                                <span className="text-base font-bold text-[#1B3B2B] truncate">Thông báo</span>
                                {unreadCount > 0 && (
                                    <span className="shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-[#B91C1C]">
                                        {unreadCount} mới
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                {unreadCount > 0 && (
                                    <button
                                        type="button"
                                        onClick={handleMarkAllRead}
                                        disabled={loading}
                                        className="text-xs font-semibold text-[#15803D] hover:underline cursor-pointer disabled:opacity-50 px-1.5 py-1"
                                    >
                                        Đã đọc hết
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setIsOpen(false)}
                                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E7EB] bg-white text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#111827] cursor-pointer"
                                    aria-label="Đóng thông báo"
                                >
                                    ✕
                                </button>
                            </div>
                        </div>

                        {/* Notification List */}
                        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#E5E7EB] bg-white">
                            {notifications.length === 0 ? (
                                <div className="p-6 text-center text-sm text-[#4B5563]">
                                    <div className="text-2xl mb-1.5">🛡️</div>
                                    <p className="font-semibold text-[#111827]">Chưa có thông báo nào</p>
                                    <p className="mt-1 text-xs text-[#6B7280]">
                                        Hệ thống đang theo dõi mọi thao tác trên hồ.
                                    </p>
                                </div>
                            ) : (
                                notifications.map((notif) => {
                                    const isRedAlert =
                                        notif.title?.includes("🔴") ||
                                        notif.title?.includes("⚠️") ||
                                        notif.title?.includes("Cảnh báo");
                                    const isYellowDigest = notif.title?.includes("🟡");
                                    return (
                                        <div
                                            key={notif.id}
                                            onClick={() => handleItemClick(notif)}
                                            className={`px-4 py-3.5 text-left transition-colors cursor-pointer hover:bg-[#F8FAF8] ${
                                                !notif.read
                                                    ? isRedAlert
                                                        ? "bg-red-50 border-l-4 border-l-[#B91C1C]"
                                                        : isYellowDigest
                                                        ? "bg-amber-50 border-l-4 border-l-[#92400E]"
                                                        : "bg-[#E8F0EC]/70 border-l-4 border-l-[#15803D]"
                                                    : "bg-white"
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <p
                                                    className={`text-sm font-bold leading-snug break-words ${
                                                        isRedAlert
                                                            ? "text-[#B91C1C]"
                                                            : isYellowDigest
                                                            ? "text-[#92400E]"
                                                            : "text-[#111827]"
                                                    }`}
                                                >
                                                    {notif.title || "Thông báo hệ thống"}
                                                </p>
                                                <span className="text-xs font-medium text-[#6B7280] shrink-0 mt-0.5">
                                                    {formatTimeAgo(notif.createdAt)}
                                                </span>
                                            </div>
                                            {notif.body && (
                                                <p className="mt-1.5 text-sm text-[#374151] leading-relaxed whitespace-pre-line break-words">
                                                    {notif.body}
                                                </p>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        {/* Footer */}
                        <div className="border-t border-[#E5E7EB] bg-[#F8FAF8] px-4 py-3 flex items-center justify-between gap-2 shrink-0">
                            <Link
                                href="/canh-bao"
                                onClick={() => setIsOpen(false)}
                                className="inline-flex items-center gap-1 text-xs font-bold text-[#B91C1C] hover:underline"
                            >
                                <span>Cảnh báo &amp; Lịch sử</span>
                            </Link>
                            <Link
                                href="/chot-ca"
                                onClick={() => setIsOpen(false)}
                                className="inline-flex items-center gap-1 text-xs font-bold text-[#1B3B2B] hover:text-[#15803D]"
                            >
                                <span>So khớp cuối ca →</span>
                            </Link>
                        </div>
                    </div>
                </ModalPortal>
            )}
        </div>
    );
}

function formatTimeAgo(dateStr: string): string {
    try {
        const diffMs = Date.now() - new Date(dateStr).getTime();
        const diffSec = Math.floor(diffMs / 1000);
        if (diffSec < 60) return "Vừa xong";
        const diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return `${diffMin}p trước`;
        const diffHour = Math.floor(diffMin / 60);
        if (diffHour < 24) return `${diffHour}h trước`;
        const diffDay = Math.floor(diffHour / 24);
        return `${diffDay} ngày trước`;
    } catch {
        return "";
    }
}
