"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { QuickPettyCashModal } from "@/components/shifts/quick-petty-cash-modal";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";
import { SessionActions, getCachedProducts } from "./session-actions";
import { sessionBalancePresentation } from "@/lib/money";
import {
    SessionGridCard,
    computeSessionFinancials,
    formatVnd,
    formatDuration,
    formatDateTime,
    formatOvertimeDuration,
} from "./session-grid-card";
import { useNetworkStatus } from "@/lib/network/use-network-status";
import { useModalDismiss } from "@/hooks/use-modal-dismiss";
import { useSessionAlarms } from "@/hooks/use-session-alarms";
import type { ActionPackage, ExtensionResult } from "./session-actions";

const SettlementCheckoutModal = dynamic(
    () =>
        import("./settlement-checkout-modal").then(
            (m) => m.SettlementCheckoutModal,
        ),
    { ssr: false },
);

// ── Serializable types ────────────────────────────────────────────────────────
export interface SerializableInvoiceLine {
    id: string;
    productId: string | null;
    fishBuybackId: string | null;
    name: string;
    unitPrice: number;
    quantity: number;
    totalVnd: number;
    createdAt: string;
    product?: {
        id: string;
        name: string;
        priceVnd: number;
    } | null;
    fishBuyback?: {
        id: string;
        weight: number;
        pricePerKg: number;
        totalVnd: number;
        fishType: {
            id: string;
            name: string;
        };
    } | null;
}

export interface SerializablePayment {
    id: string;
    amountVnd: number;
    method: "CASH" | "BANK_TRANSFER";
    direction: "IN" | "OUT";
    createdAt: string;
}

export interface SerializableSession {
    id: string;
    paymentTiming?: "PREPAID" | "POSTPAID";
    startAt: string;
    plannedEndAt: string;
    customer: {
        id: string;
        name: string;
        phoneNormalized: string | null;
    } | null;
    package: {
        id: string;
        name: string;
        durationMinutes: number;
        priceVnd: number;
        overtimeHourlyVnd?: number;
    };
    packageNameSnapshot?: string;
    packageDurationMinutesSnapshot?: number;
    packagePriceVndSnapshot?: number;
    overtimeHourlyVndSnapshot?: number;
    hutLinks: Array<{
        hut: {
            id: string;
            name: string;
            area: { id: string; name: string } | null;
        };
    }>;
    invoices: Array<{
        id: string;
        totalAmountVnd: number;
        paidAmountVnd?: number;
        lines?: SerializableInvoiceLine[];
        payments?: SerializablePayment[];
    }>;
}

export interface SerializableFishType {
    id: string;
    name: string;
    pricePerKg: number;
}

export type SerializablePackage = ActionPackage;

interface SessionsClientProps {
    initialSessionId?: string;
    activeSessions: SerializableSession[];
    packages: SerializablePackage[];
    fishTypes?: SerializableFishType[];
    canComplete: boolean;
    canCancel: boolean;
    canOpenSession: boolean;
}



export function SessionsClient({
    initialSessionId,
    activeSessions,
    packages,
    fishTypes = [],
    canComplete,
    canCancel,
    canOpenSession,
}: SessionsClientProps) {
    const router = useRouter();
    const [sessions, setSessions] = useState<SerializableSession[]>(activeSessions);
    const [prevActiveSessions, setPrevActiveSessions] = useState(activeSessions);
    const [selectedId, setSelectedId] = useState<string>(
        initialSessionId
            ? activeSessions.find((s) => s.id === initialSessionId)?.id ?? ""
            : activeSessions[0]?.id ?? "",
    );
    const [settlementSessionId, setSettlementSessionId] = useState<string | null>(null);

    if (activeSessions !== prevActiveSessions) {
        setPrevActiveSessions(activeSessions);
        setSessions(activeSessions);
    }

    // Modal Chi tiết phiên câu khi nhấn giữ
    const [detailSession, setDetailSession] = useState<SerializableSession | null>(null);

    const { onBackdropClick: onDetailBackdropClick } = useModalDismiss({
        isOpen: Boolean(detailSession),
        onClose: () => setDetailSession(null),
    });

    // Modal Tùy chỉnh phóng to giữa màn hình khi bấm chọn ô
    const [isActionModalOpen, setIsActionModalOpen] = useState<boolean>(
        () => Boolean(initialSessionId && activeSessions.some((s) => s.id === initialSessionId)),
    );

    // Hướng dẫn nhanh cho người mới (mặc định mở, có thể thu gọn)
    const [isGuideOpen, setIsGuideOpen] = useState<boolean>(() => {
        if (typeof window !== "undefined") {
            const saved = localStorage.getItem("pos_sessions_guide_open");
            return saved !== null ? saved === "true" : true;
        }
        return true;
    });

    // Pre-warm product catalog in background so tapping "+ Thêm món" opens in 0ms
    useEffect(() => {
        if (sessions.length === 0) return;
        const timer = setTimeout(() => {
            getCachedProducts().catch(() => { });
        }, 350);
        return () => clearTimeout(timer);
    }, [sessions.length]);

    // Sync guide class when state changes
    useEffect(() => {
        if (isGuideOpen) {
            document.documentElement.classList.add("guide-open");
        } else {
            document.documentElement.classList.remove("guide-open");
        }
    }, [isGuideOpen]);

    const toggleGuide = () => {
        setIsGuideOpen((prev) => {
            const next = !prev;
            localStorage.setItem("pos_sessions_guide_open", String(next));
            return next;
        });
    };

    const { onBackdropClick: onActionModalBackdropClick } = useModalDismiss({
        isOpen: isActionModalOpen,
        onClose: () => setIsActionModalOpen(false),
    });

    // ── Đồng hồ thời gian thực đồng bộ máy chủ để tính phụ thu quá giờ ───────
    const { isOnline, serverOffsetMs } = useNetworkStatus();
    const [nowMs, setNowMs] = useState(() => Date.now() + (serverOffsetMs || 0));

    useEffect(() => {
        const timer = setInterval(() => {
            setNowMs(Date.now() + (serverOffsetMs || 0));
        }, 10_000);
        return () => clearInterval(timer);
    }, [serverOffsetMs]);

    const selectedSession =
        sessions.find((s) => s.id === selectedId) ??
        (initialSessionId ? null : sessions[0]) ??
        null;
    const selectedSessionFinancials = selectedSession
        ? computeSessionFinancials(selectedSession, nowMs)
        : null;

    // ── Auto Re-sync khi có mạng lại hoặc khi mở lại màn hình ─────────────────
    const wasOfflineRef = useRef(false);
    const lastSyncTimeRef = useRef(0);

    useEffect(() => {
        lastSyncTimeRef.current = Date.now();
    }, []);

    useEffect(() => {
        if (!isOnline) {
            wasOfflineRef.current = true;
        } else if (wasOfflineRef.current) {
            wasOfflineRef.current = false;
            // Vừa khôi phục kết nối mạng -> Làm mới danh sách phiên câu
            router.refresh();
            lastSyncTimeRef.current = Date.now();
        }
    }, [isOnline, router]);

    useEffect(() => {
        const handleVisibilityOrFocus = () => {
            if (document.visibilityState === "visible") {
                const now = Date.now();
                // Nếu quay lại sau hơn 30 giây thì refresh lại dữ liệu các ô câu
                if (now - lastSyncTimeRef.current > 30_000) {
                    lastSyncTimeRef.current = now;
                    router.refresh();
                }
            }
        };

        document.addEventListener("visibilitychange", handleVisibilityOrFocus);
        window.addEventListener("focus", handleVisibilityOrFocus);
        return () => {
            document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
            window.removeEventListener("focus", handleVisibilityOrFocus);
        };
    }, [router]);

    const handleSelect = useCallback((id: string) => {
        setSelectedId(id);
        setIsActionModalOpen(true);
    }, []);

    // ── Cảnh báo chuông & rung khi phiên câu sắp hết giờ / lố giờ ──────────────
    useSessionAlarms({
        sessions,
        onSelectSession: handleSelect,
    });

    const handleLongPress = useCallback((session: SerializableSession) => {
        setDetailSession(session);
    }, []);

    const handleSettlement = useCallback((id: string) => {
        setSettlementSessionId(id);
    }, []);
    const [extensionSessionId, setExtensionSessionId] = useState<string | null>(null);
    const handleExtend = useCallback((id: string) => {
        setSelectedId(id);
        setExtensionSessionId(id);
    }, []);
    const handleExtensionRequestHandled = useCallback(() => setExtensionSessionId(null), []);

    // ── Tự động đồng bộ thời gian thực danh sách phiên câu mỗi 30 giây ────────
    // Chỉ đồng bộ khi tab đang mở, có mạng và không mở hộp thoại thao tác/thanh toán
    useEffect(() => {
        const hasOpenModal =
            isActionModalOpen ||
            Boolean(settlementSessionId) ||
            Boolean(detailSession) ||
            Boolean(extensionSessionId);

        if (!isOnline || hasOpenModal) return;

        const interval = setInterval(() => {
            if (document.visibilityState === "visible") {
                lastSyncTimeRef.current = Date.now();
                router.refresh();
            }
        }, 30_000);

        return () => clearInterval(interval);
    }, [
        isOnline,
        isActionModalOpen,
        settlementSessionId,
        detailSession,
        extensionSessionId,
        router,
    ]);

    // ── Nạp & dọn dẹp vé mẫu dùng thử cho chủ hồ mới ─────────────────────────
    const [isSeedingSample, setIsSeedingSample] = useState(false);
    const [isClearingSample, setIsClearingSample] = useState(false);

    const handleSeedSampleSessions = useCallback(async () => {
        setIsSeedingSample(true);
        try {
            const res = await fetch("/api/fishing-sessions/sample", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
            });
            const data = await res.json();
            if (data.ok) {
                router.refresh();
            } else {
                alert(data.error || "Không thể nạp vé mẫu.");
            }
        } catch {
            alert("Lỗi kết nối khi nạp vé mẫu.");
        } finally {
            setIsSeedingSample(false);
        }
    }, [router]);

    const [isClearSampleModalOpen, setIsClearSampleModalOpen] = useState(false);
    const [clearSampleError, setClearSampleError] = useState<string | null>(null);
    const [isPettyCashModalOpen, setIsPettyCashModalOpen] = useState(false);

    const handleClearSampleSessions = useCallback(() => {
        setClearSampleError(null);
        setIsClearSampleModalOpen(true);
    }, []);

    const confirmClearSampleSessions = useCallback(async (reason: string) => {
        setIsClearingSample(true);
        setClearSampleError(null);
        try {
            const res = await fetch("/api/fishing-sessions/sample", {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reason }),
            });
            const data = await res.json();
            if (data.ok) {
                setIsClearSampleModalOpen(false);
                router.refresh();
            } else {
                setClearSampleError(data.error || "Không thể xoá vé mẫu.");
            }
        } catch {
            setClearSampleError("Lỗi kết nối khi xoá vé mẫu.");
        } finally {
            setIsClearingSample(false);
        }
    }, [router]);

    // ── Optimistic UI Handlers (Cập nhật tức thì 0ms trước khi server phản hồi) ─
    const handleOptimisticAddProduct = useCallback(
        (
            product: { id: string; name: string; priceVnd: number },
            quantity: number,
            options?: { paidNow?: boolean; paymentMethod?: "CASH" | "BANK_TRANSFER" },
        ) => {
            if (!selectedSession) return;
            const targetSessionId = selectedSession.id;
            setSessions((prev) =>
                prev.map((s) => {
                    if (s.id !== targetSessionId) return s;
                    const inv = s.invoices[0];
                    if (!inv) return s;

                    const nowIso = new Date().toISOString();
                    const newLine: SerializableInvoiceLine = {
                        id: `optimistic-${Date.now()}`,
                        productId: product.id,
                        fishBuybackId: null,
                        name: product.name,
                        unitPrice: product.priceVnd,
                        quantity,
                        totalVnd: product.priceVnd * quantity,
                        createdAt: nowIso,
                        product: {
                            id: product.id,
                            name: product.name,
                            priceVnd: product.priceVnd,
                        },
                    };

                    const updatedLines = [...(inv.lines ?? []), newLine];
                    const updatedPayments: SerializablePayment[] =
                        options?.paidNow && newLine.totalVnd > 0
                            ? [
                                ...(inv.payments ?? []),
                                {
                                    id: `optimistic-pay-${Date.now()}`,
                                    amountVnd: newLine.totalVnd,
                                    method: options.paymentMethod ?? "CASH",
                                    direction: "IN",
                                    createdAt: nowIso,
                                },
                            ]
                            : (inv.payments ?? []);

                    const updatedInv = {
                        ...inv,
                        totalAmountVnd: inv.totalAmountVnd + newLine.totalVnd,
                        lines: updatedLines,
                        payments: updatedPayments,
                    };

                    return {
                        ...s,
                        invoices: [updatedInv, ...s.invoices.slice(1)],
                    };
                }),
            );
        },
        [selectedSession],
    );

    const handleOptimisticExtend = useCallback(
        (result: ExtensionResult) => {
            const targetSessionId = result.session.id;
            setSessions((prev) =>
                prev.map((s) => {
                    if (s.id !== targetSessionId) return s;
                    const inv = s.invoices[0];
                    if (!inv) return s;

                    const updatedLines = [...(inv.lines ?? []).filter((line) => line.id !== result.line.id), result.line];
                    const updatedInv = {
                        ...inv,
                        totalAmountVnd: result.invoice.newTotalAmountVnd,
                        lines: updatedLines,
                    };

                    return {
                        ...s,
                        plannedEndAt: result.session.plannedEndAt,
                        invoices: [updatedInv, ...s.invoices.slice(1)],
                    };
                }),
            );
        },
        [],
    );

    const handleOptimisticFishBuyback = useCallback(
        (type: { id: string; name: string; pricePerKg: number }, weight: number, totalVnd: number) => {
            if (!selectedSession) return;
            const targetSessionId = selectedSession.id;
            setSessions((prev) =>
                prev.map((s) => {
                    if (s.id !== targetSessionId) return s;
                    const inv = s.invoices[0];
                    if (!inv) return s;

                    const newLine: SerializableInvoiceLine = {
                        id: `optimistic-fish-${Date.now()}`,
                        productId: null,
                        fishBuybackId: `optimistic-fb-${Date.now()}`,
                        name: `Thu cá: ${type.name} (${weight}kg)`,
                        unitPrice: type.pricePerKg,
                        quantity: weight,
                        totalVnd: -totalVnd,
                        createdAt: new Date().toISOString(),
                        fishBuyback: {
                            id: `optimistic-fb-${Date.now()}`,
                            weight,
                            pricePerKg: type.pricePerKg,
                            totalVnd: -totalVnd,
                            fishType: { id: type.id, name: type.name },
                        },
                    };

                    const updatedLines = [...(inv.lines ?? []), newLine];
                    const updatedInv = {
                        ...inv,
                        totalAmountVnd: inv.totalAmountVnd - totalVnd,
                        lines: updatedLines,
                    };

                    return {
                        ...s,
                        invoices: [updatedInv, ...s.invoices.slice(1)],
                    };
                }),
            );
        },
        [selectedSession],
    );

    // ── Empty state ───────────────────────────────────────────────────────────
    if (sessions.length === 0) {
        return (
            <div className="space-y-4 font-serif">
                <div className="rounded-xl border border-[#CFE0D6] bg-white p-5 sm:p-6 shadow-xs">
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F0EC] px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-[#1B3B2B]">
                                <span className="h-2 w-2 rounded-full bg-[#16A34A]" />
                                Quầy thu ngân sẵn sàng · Chưa có vé đang câu
                            </span>
                            <h2 className="mt-2 text-xl font-bold text-[#111827] sm:text-2xl">
                                {initialSessionId
                                    ? "Phiên được chọn đã kết thúc hoặc không còn khả dụng"
                                    : "Chạm vào ô số trống bất kỳ để mở vé đầu tiên"}
                            </h2>
                            <p className="mt-1 text-xs text-[#475569] sm:text-sm">
                                Hệ thống đã chuẩn bị sẵn các ô số câu và bảng giá. Bấm mở vé để trải nghiệm đồng hồ đếm ngược, thêm nước ngọt và cân cá cấn trừ.
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {canOpenSession ? (
                                <Link
                                    href="/sessions/new"
                                    className="inline-flex min-h-13 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#1B3B2B] px-5 py-3 text-sm font-bold text-white shadow-xs transition hover:bg-[#2C5E43] active:scale-95"
                                >
                                    <span>+ Mở vé câu mới</span>
                                </Link>
                            ) : null}

                            <button
                                type="button"
                                onClick={handleSeedSampleSessions}
                                disabled={isSeedingSample}
                                className="inline-flex min-h-13 shrink-0 items-center justify-center gap-2 rounded-lg border-2 border-[#1B3B2B] bg-[#E8F0EC] px-5 py-3 text-sm font-bold text-[#1B3B2B] shadow-xs transition hover:bg-[#D5E5DC] active:scale-95 cursor-pointer disabled:opacity-60"
                            >
                                {isSeedingSample ? (
                                    <span>Đang nạp vé mẫu...</span>
                                ) : (
                                    <span>✨ Nạp 2 vé mẫu dùng thử ngay</span>
                                )}
                            </button>
                        </div>
                    </div>

                    {/* Lưới ô số sẵn sàng bấm mở vé 1 chạm */}
                    {canOpenSession && (
                        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                            {["Ô số 1", "Ô số 2", "Ô số 3", "Ô số 4", "Ô số 5", "Ô số 6"].map((spotName) => (
                                <Link
                                    key={spotName}
                                    href="/sessions/new"
                                    className="group flex flex-col justify-between rounded-lg border border-[#CBD5E1] bg-[#F8FAF8] p-3.5 text-left transition hover:border-[#1B3B2B] hover:bg-[#E8F0EC]/60"
                                >
                                    <div className="flex items-center justify-between">
                                        <strong className="text-sm font-bold text-[#111827] group-hover:text-[#1B3B2B]">
                                            {spotName}
                                        </strong>
                                        <span className="rounded bg-[#E8F0EC] px-1.5 py-0.5 text-[10px] font-bold text-[#1B3B2B]">
                                            Trống
                                        </span>
                                    </div>
                                    <span className="mt-3 block text-[11px] font-semibold text-[#1B3B2B] underline">
                                        + Chạm mở vé ↗
                                    </span>
                                </Link>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="font-sans">
            {/* Thanh công cụ nhanh Phần 9: 2 nút lớn [+ Tạo vé mới] & [- Chi vặt] */}
            <div className="mb-3 grid grid-cols-2 gap-2.5 sm:flex sm:items-center sm:justify-between">
                {canOpenSession ? (
                    <Link
                        href="/sessions/new"
                        className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg bg-[#1B3B2B] px-4 text-sm font-bold text-white hover:bg-[#142d20] active:scale-[0.98] transition-all sm:flex-none sm:px-6"
                    >
                        <span>+ Tạo vé mới</span>
                    </Link>
                ) : (
                    <div />
                )}
                <button
                    type="button"
                    onClick={() => setIsPettyCashModalOpen(true)}
                    className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg bg-amber-600 px-4 text-sm font-bold text-white hover:bg-amber-700 active:scale-[0.98] transition-all cursor-pointer sm:flex-none sm:px-6"
                >
                    <span>− Chi vặt</span>
                </button>
            </div>
            {initialSessionId && !sessions.some((s) => s.id === initialSessionId) && (
                <p role="status" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                    Phiên được chọn đã kết thúc hoặc không còn khả dụng trong hồ này. Chọn phiên khác hoặc <Link href="/invoices/history" className="font-bold underline">xem lịch sử vé</Link>.
                </p>
            )}
            {sessions.some(
                (s) =>
                    Boolean((s as { isSample?: boolean }).isSample) ||
                    s.packageNameSnapshot?.includes("(Gói mẫu)") ||
                    s.customer?.name?.includes("VIP") ||
                    s.customer?.name?.includes("Mẫu") ||
                    s.customer?.name?.includes("Khách quen")
            ) && (
                    <div className="mb-3 flex items-center justify-between rounded-xl border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950 shadow-2xs font-serif">
                        <div className="flex items-center gap-2">
                            <span className="flex h-2 w-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                            <span>
                                Đang có <strong>vé mẫu trải nghiệm</strong> trên bàn POS. Bạn có thể bấm vào vé để thử gọi nước, cân cá cấn trừ hoặc thanh toán.
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={handleClearSampleSessions}
                            disabled={isClearingSample}
                            className="shrink-0 text-[11px] font-bold text-amber-900 hover:text-red-700 underline cursor-pointer ml-3 disabled:opacity-50"
                        >
                            {isClearingSample ? "Đang xoá..." : "Xoá vé mẫu"}
                        </button>
                    </div>
                )}
            {/* ── Bảng Hướng Dẫn Trực Quan Cho Người Mới (Dễ hiểu cho học sinh lớp 5) ── */}
            <div className="mb-3 rounded-2xl border border-emerald-200/90 bg-linear-to-r from-emerald-50/80 via-white to-emerald-50/80 p-3 shadow-2xs font-serif transition-all">
                <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#16A34A] flex items-center gap-1.5 uppercase tracking-wide">
                        <span>📖 Hướng dẫn nhanh cho người mới</span>
                    </span>
                    <button
                        type="button"
                        onClick={toggleGuide}
                        className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 underline cursor-pointer transition-colors"
                    >
                        {isGuideOpen ? "Thu gọn ▲" : "Xem chi tiết ▼"}
                    </button>
                </div>

                {isGuideOpen ? (
                    <div className="mt-2.5 space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                            <div className="bg-white rounded-xl p-2.5 border border-emerald-100 shadow-2xs space-y-1">
                                <div className="flex items-center gap-1.5 font-bold text-[#0F172A]">
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#16A34A] text-[11px] font-bold">1</span>
                                    <span>Khách mới vào</span>
                                </div>
                                <p className="text-[11px] text-slate-600 leading-relaxed">
                                    - Bấm nút <strong>&quot;+ Tạo vé&quot;</strong> ở góc trên để chọn ô số và gói giờ.
                                </p>
                            </div>

                            <div className="bg-white rounded-xl p-2.5 border border-emerald-100 shadow-2xs space-y-1">
                                <div className="flex items-center gap-1.5 font-bold text-[#0F172A]">
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#16A34A] text-[11px] font-bold">2</span>
                                    <span>Đang câu</span>
                                </div>
                                <p className="text-[11px] text-slate-600 leading-relaxed">
                                    - <strong>Chạm vào ô câu</strong> của khách để thêm nước ngọt, mồi câu, hoặc cộng thêm giờ.
                                </p>
                            </div>

                            <div className="bg-white rounded-xl p-2.5 border border-emerald-100 shadow-2xs space-y-1">
                                <div className="flex items-center gap-1.5 font-bold text-[#0F172A]">
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#DCFCE7] text-[#16A34A] text-[11px] font-bold">3</span>
                                    <span>Khách về</span>
                                </div>
                                <p className="text-[11px] text-slate-600 leading-relaxed">
                                    - Chạm nút đỏ <strong>&quot;Tính tiền&quot;</strong> trên ô câu để chốt tiền và in hóa đơn (bill).
                                </p>
                            </div>
                        </div>

                        {/* Mẹo xem màu sắc trực quan */}
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 border-t border-emerald-200/60 text-[11px] text-slate-600">
                            <span className="font-bold text-slate-700">🎨 Nhận diện màu ô câu:</span>
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2.5 w-2.5 rounded-full bg-[#16A34A] ring-2 ring-emerald-200" />
                                <span>Xanh lá = Đang câu bình thường</span>
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2.5 w-2.5 rounded-full bg-[#059669] ring-2 ring-emerald-400" />
                                <span className="font-bold text-[#065F46]">🐟 Xanh ngọc đậm = Đã thu cá từ cần thủ</span>
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2.5 w-2.5 rounded-full bg-[#EA580C] ring-2 ring-orange-200" />
                                <span className="font-bold text-[#C2410C]">⏳ Cam san hô = Sắp hết giờ (&lt;15p)</span>
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626] ring-2 ring-red-200 animate-pulse" />
                                <span className="font-black text-[#DC2626]">🚨 Đỏ thẫm = Đã quá giờ</span>
                            </span>
                        </div>
                    </div>
                ) : (
                    <p className="mt-1 text-[11px] text-slate-500 font-medium">
                        💡 <strong>Mẹo:</strong> Chạm vào ô câu để mở menu phóng to · Nhấn giữ để xem chi tiết ca câu · Nút đỏ để tính tiền
                    </p>
                )}
            </div>

            {/* Lưới thẻ phiên (2 cột trên mobile, 4-6 cột trên tablet/desktop PC thoáng đãng) */}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2 sm:gap-3">
                {sessions.map((s) => (
                    <SessionGridCard
                        key={s.id}
                        session={s}
                        isSelected={selectedSession?.id === s.id}
                        nowMs={nowMs}
                        canComplete={canComplete}
                        onSelect={handleSelect}
                        onLongPress={handleLongPress}
                        onSettlement={handleSettlement}
                        onExtend={handleExtend}
                    />
                ))}
            </div>

            {/* Gợi ý thao tác dưới chân lưới */}
            <p className="text-center text-[11px] text-slate-500 font-medium mt-2.5 font-serif">
                💡 Chạm vào ô để chỉnh giờ &amp; thêm món · Nhấn giữ để xem chi tiết lịch sử ca câu
            </p>

            {/* ── Modal Tùy Chỉnh Phóng To Ra Giữa Màn Hình Khi Bấm Chọn Phiên Câu ── */}
            {isActionModalOpen && selectedSession && (
                <div
                    className="fixed inset-0 z-90 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-2xs modal-backdrop-animate font-serif"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Tùy chỉnh phiên câu"
                    onClick={onActionModalBackdropClick}
                >
                    <div className="relative my-auto w-full max-w-lg md:max-w-2xl lg:max-w-3xl rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] modal-content-animate">
                        {/* Header Modal Tùy chỉnh */}
                        <div className="flex items-center justify-between border-b border-slate-100 bg-[#F0FDF4] px-4 py-3 shrink-0">
                            <div>
                                <h3 className="text-sm font-bold text-[#0F172A] uppercase flex items-center gap-1.5 font-serif">
                                    <span>🎣 {selectedSession.hutLinks.map((hl) => hl.hut.name).join(" + ") || "—"}</span>
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#16A34A] border border-[#BBF7D0]">
                                        {formatDuration(selectedSession.package.durationMinutes)}
                                    </span>
                                </h3>
                                <p className="text-xs text-slate-600 font-medium mt-0.5 font-serif">
                                    Khách: <strong className="text-slate-900">{selectedSession.customer?.name ?? "Khách lẻ"}</strong>
                                    {selectedSession.customer?.phoneNormalized ? ` (${selectedSession.customer.phoneNormalized})` : ""}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsActionModalOpen(false)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 hover:text-slate-900 active:scale-95 transition-all cursor-pointer"
                                aria-label="Quay lại"
                            >
                                <span aria-hidden="true">←</span>
                                <span>Quay lại</span>
                            </button>
                        </div>

                        {/* Nội dung các tùy chỉnh phóng to giữa màn hình */}
                        <div className="p-3.5 sm:p-4 overflow-y-auto space-y-3 font-serif">
                            <SessionActions
                                key={selectedSession.id}
                                sessionId={selectedSession.id}
                                canComplete={canComplete}
                                canCancel={canCancel}
                                invoiceId={selectedSession.invoices[0]?.id ?? null}
                                packages={packages}
                                fishTypes={fishTypes}
                                netBalance={selectedSessionFinancials?.netBalance}
                                onOptimisticAddProduct={handleOptimisticAddProduct}
                                onOptimisticExtend={handleOptimisticExtend}
                                extensionRequested={extensionSessionId === selectedSession.id}
                                onExtensionRequestHandled={handleExtensionRequestHandled}
                                onOptimisticFishBuyback={handleOptimisticFishBuyback}
                            />
                        </div>

                        {/* Footer Modal Tùy chỉnh */}
                        <div className="p-3 border-t border-slate-100 bg-slate-50 flex items-center gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => {
                                    setIsActionModalOpen(false);
                                    setDetailSession(selectedSession);
                                }}
                                className="mobile-pos-btn mobile-pos-btn-secondary flex-1 py-2 text-xs font-semibold"
                            >
                                📋 Xem chi tiết ca câu
                            </button>
                            <button
                                type="button"
                                onClick={() => setIsActionModalOpen(false)}
                                className="mobile-pos-btn flex-1 py-2 text-xs bg-slate-800 text-white hover:bg-slate-900 font-semibold"
                            >
                                Đóng
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Thanh thao tác nhanh (Quick Action Toolbar ở dưới cho ai muốn dùng trực tiếp) */}
            {selectedSession && (
                <div className="mt-3 pt-2.5 border-t border-slate-100 font-serif">
                    <div className="mb-2.5 text-center">
                        <button
                            type="button"
                            onClick={() => setIsActionModalOpen(true)}
                            className="inline-block text-xs font-bold text-[#16A34A] bg-[#DCFCE7] border border-[#BBF7D0] rounded-full px-4 py-1 shadow-2xs font-serif hover:bg-[#BBF7D0] transition-colors cursor-pointer"
                        >
                            🎣 Đang chọn:{" "}
                            {selectedSession.hutLinks
                                .map((hl) => hl.hut.name)
                                .join(" + ")}
                            {selectedSession.customer?.name
                                ? ` · ${selectedSession.customer.name}`
                                : ""}{" "}
                            (Bấm để phóng to 🔍)
                        </button>
                    </div>

                    <SessionActions
                        key={selectedSession.id}
                        sessionId={selectedSession.id}
                        canComplete={canComplete}
                        canCancel={canCancel}
                        invoiceId={selectedSession.invoices[0]?.id ?? null}
                        packages={packages}
                        fishTypes={fishTypes}
                        netBalance={selectedSessionFinancials?.netBalance}
                        onOptimisticAddProduct={handleOptimisticAddProduct}
                        onOptimisticExtend={handleOptimisticExtend}
                        extensionRequested={extensionSessionId === selectedSession.id}
                        onExtensionRequestHandled={handleExtensionRequestHandled}
                        onOptimisticFishBuyback={handleOptimisticFishBuyback}
                    />
                </div>
            )}

            {/* ── Modal Chi Tiết Phiên Câu Khi Nhấn Giữ (Long-Press Modal) ──────── */}
            {detailSession && (
                <div
                    className="fixed inset-0 z-100 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/50 backdrop-blur-2xs modal-backdrop-animate font-serif"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Chi tiết phiên câu"
                    onClick={onDetailBackdropClick}
                >
                    <div className="relative my-auto w-full max-w-lg md:max-w-2xl rounded-[28px] bg-white border border-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] modal-content-animate">
                        {/* Header Modal */}
                        <div className="flex items-center justify-between border-b border-slate-100 bg-white px-5 py-3 shrink-0 font-serif">
                            <div>
                                <h3 className="text-sm font-bold text-[#0F172A] font-serif uppercase">
                                    CHI TIẾT: {detailSession.hutLinks.map((hl) => hl.hut.name).join(" + ")}
                                </h3>
                                <p className="text-xs text-[#16A34A] font-bold font-serif mt-0.5">
                                    Khách: {detailSession.customer?.name ?? "Khách lẻ"}
                                    {detailSession.customer?.phoneNormalized ? ` (${detailSession.customer.phoneNormalized})` : ""}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setDetailSession(null)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200 active:scale-95 transition-all cursor-pointer"
                                aria-label="Quay lại"
                            >
                                <span aria-hidden="true">←</span>
                                <span>Quay lại</span>
                            </button>
                        </div>

                        {/* Nội dung chi tiết */}
                        <div className="p-3.5 overflow-y-auto space-y-3 text-xs text-[#1A1A1A] font-serif">
                            {/* Card: Thông tin cơ bản */}
                            <div className="rounded-xs bg-[#FAFAF7] p-3 border border-[#E0E0E0] space-y-1.5 font-serif">
                                <div className="flex justify-between">
                                    <span className="text-[#555555]">Gói câu áp dụng:</span>
                                    <span className="font-bold text-[#1A1A1A]">
                                        {detailSession.package.name} ({formatDuration(detailSession.package.durationMinutes)})
                                    </span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-[#555555]">Giá gói:</span>
                                    <span className="font-bold font-serif text-[#1A1A1A]">
                                        {formatVnd(detailSession.packagePriceVndSnapshot ?? detailSession.package.priceVnd)}
                                    </span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-[#555555]">Giờ vào:</span>
                                    <span className="font-medium text-[#1A1A1A]">
                                        {formatDateTime(detailSession.startAt)}
                                    </span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-[#555555]">Dự kiến kết thúc:</span>
                                    <span className="font-medium text-[#1A1A1A]">
                                        {formatDateTime(detailSession.plannedEndAt)}
                                    </span>
                                </div>
                            </div>

                            {/* Card: Danh sách sản phẩm & dịch vụ */}
                            {(() => {
                                const detailFinancials = computeSessionFinancials(detailSession, nowMs);
                                const {
                                    productLines,
                                    extensionLines,
                                    fishBuybackLines,
                                    totalProductsVnd,
                                    totalExtensionsVnd,
                                    fishBuybackTotal,
                                    liveOvertimeVnd,
                                    liveOvertimeMinutes,
                                    overtimeRate,
                                    hutCount,
                                    totalCharges,
                                    totalPaid,
                                    netBalance,
                                } = detailFinancials;

                                return (
                                    <>
                                        {/* Phụ thu quá giờ */}
                                        {liveOvertimeVnd > 0 && (
                                            <div className="rounded-xs bg-[#FDF7EB] p-3 border border-[#E8D1A3] space-y-1 font-serif">
                                                <h4 className="font-bold text-[#8C5C00] flex justify-between border-b border-[#E8D1A3] pb-1">
                                                    <span>⏱️ Phụ thu quá giờ {liveOvertimeMinutes > 0 ? `(+${formatOvertimeDuration(liveOvertimeMinutes)})` : ""}</span>
                                                    <span className="font-serif text-[#8C5C00] font-bold">+{formatVnd(liveOvertimeVnd)}</span>
                                                </h4>
                                                <div className="flex justify-between py-0.5 text-[#8C5C00] text-[11px]">
                                                    <span>Đơn giá phụ thu:</span>
                                                    <span className="font-serif">{formatVnd(overtimeRate)}/h {hutCount > 1 ? `× ${hutCount} ô` : ""}</span>
                                                </div>
                                            </div>
                                        )}

                                        {/* Gia hạn */}
                                        {extensionLines.length > 0 && (
                                            <div className="rounded-xs bg-white p-3 border border-[#E0E0E0] space-y-1.5 font-serif">
                                                <h4 className="font-bold text-[#1A1A1A] flex justify-between border-b border-[#E0E0E0] pb-1">
                                                    <span>Gia hạn phiên</span>
                                                    <span className="font-serif text-[#2C4C3B] font-bold">+{formatVnd(totalExtensionsVnd)}</span>
                                                </h4>
                                                {extensionLines.map((l) => (
                                                    <div key={l.id} className="flex justify-between py-0.5">
                                                        <span>{l.name}</span>
                                                        <span className="font-serif font-medium">{formatVnd(l.totalVnd)}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {/* Sản phẩm */}
                                        <div className="rounded-xs bg-white p-3 border border-[#E0E0E0] space-y-1.5 font-serif">
                                            <h4 className="font-bold text-[#1A1A1A] flex justify-between border-b border-[#E0E0E0] pb-1">
                                                <span>Sản phẩm & Đồ uống</span>
                                                <span className="font-serif font-bold text-[#1A1A1A]">+{formatVnd(totalProductsVnd)}</span>
                                            </h4>
                                            {productLines.length === 0 ? (
                                                <p className="text-[#777777] italic py-0.5">Chưa có sản phẩm nào được thêm.</p>
                                            ) : (
                                                productLines.map((l) => (
                                                    <div key={l.id} className="flex justify-between py-0.5">
                                                        <span className="truncate pr-2">
                                                            {l.name} <span className="text-[#555555]">× {l.quantity}</span>
                                                        </span>
                                                        <span className="font-serif font-medium shrink-0">{formatVnd(l.totalVnd)}</span>
                                                    </div>
                                                ))
                                            )}
                                        </div>

                                        {/* Tiền cọc / Đã thu trước */}
                                        {totalPaid > 0 && (
                                            <div className="rounded-xs bg-white p-3 border border-[#E0E0E0] space-y-1 font-serif">
                                                <h4 className="font-bold text-[#2C4C3B] flex justify-between border-b border-[#E0E0E0] pb-1">
                                                    <span>Tiền cọc / Đã thu trước</span>
                                                    <span className="font-serif font-bold text-[#2C4C3B]">-{formatVnd(totalPaid)}</span>
                                                </h4>
                                                <div className="flex justify-between py-0.5 text-[#2C4C3B]">
                                                    <span>Đã thanh toán lúc mở vé</span>
                                                    <span className="font-serif font-medium">-{formatVnd(totalPaid)}</span>
                                                </div>
                                            </div>
                                        )}

                                        {/* Thu mua cá */}
                                        {fishBuybackLines.length > 0 && (
                                            <div className="rounded-xs bg-[#ECFDF5] p-3 border border-[#A7F3D0] space-y-1 font-serif">
                                                <h4 className="font-bold text-[#064E3B] flex justify-between border-b border-[#A7F3D0] pb-1">
                                                    <span className="flex items-center gap-1">
                                                        <span>🐟</span>
                                                        <span>Thu cá từ cần thủ</span>
                                                    </span>
                                                    <span className="font-serif font-extrabold text-[#064E3B]">-{formatVnd(fishBuybackTotal)}</span>
                                                </h4>
                                                {fishBuybackLines.map((l) => (
                                                    <div key={l.id} className="flex justify-between py-0.5 text-[#065F46] text-xs font-semibold">
                                                        <span>{l.name} {l.fishBuyback ? `(${l.fishBuyback.weight} kg)` : ""}</span>
                                                        <span className="font-serif font-bold">-{formatVnd(Math.abs(l.totalVnd))}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {/* Tổng kết toàn bộ bill dạng sổ cái */}
                                        <div className="rounded-xs bg-[#FAFAF7] text-[#1A1A1A] p-3 border border-[#CCCCCC] space-y-1.5 font-serif">
                                            <div className="flex justify-between text-xs text-[#555555]">
                                                <span>Tổng chi phí (Gói + SP + Gia hạn + Quá giờ):</span>
                                                <span className="font-serif font-bold text-[#1A1A1A]">+{formatVnd(totalCharges)}</span>
                                            </div>
                                            {totalPaid > 0 && (
                                                <div className="flex justify-between text-xs text-[#2C4C3B]">
                                                    <span>Tiền cọc / Đã thu trước:</span>
                                                    <span className="font-serif font-medium">-{formatVnd(totalPaid)}</span>
                                                </div>
                                            )}
                                            {fishBuybackTotal > 0 && (
                                                <div className="flex justify-between text-xs text-[#065F46] font-semibold">
                                                    <span>🐟 Tiền thu mua cá từ khách:</span>
                                                    <span className="font-serif font-bold text-[#064E3B]">-{formatVnd(fishBuybackTotal)}</span>
                                                </div>
                                            )}
                                            <div className="border-t border-[#CCCCCC] pt-2 flex items-center justify-between">
                                                {(() => {
                                                    const balanceView = sessionBalancePresentation({
                                                        netBalanceVnd: netBalance,
                                                        elapsedOvertimeMs: detailFinancials.elapsedOvertimeMs,
                                                        recordedOvertimeVnd: liveOvertimeVnd,
                                                    });
                                                    return (
                                                        <>
                                                            <div>
                                                                <p className={`text-xs font-bold ${netBalance < 0 && fishBuybackTotal > 0 ? "text-[#064E3B]" : "text-[#1A1A1A]"}`}>
                                                                    {balanceView.kind === "refund"
                                                                        ? (fishBuybackTotal > 0 ? "🐟 HỒ TRẢ LẠI TIỀN CHO KHÁCH (THU CÁ)" : "HỒ THỐI LẠI TIỀN CHO KHÁCH")
                                                                        : balanceView.kind === "due"
                                                                            ? "CẦN THU THÊM CỦA KHÁCH"
                                                                            : balanceView.label}
                                                                </p>
                                                                <p className="text-[10px] text-[#777777]">
                                                                    (Chi phí - Đã thu trước - Thu cá)
                                                                </p>
                                                            </div>
                                                            {balanceView.showAmount && (
                                                                <span className={`text-base font-bold font-serif ${netBalance < 0
                                                                    ? (fishBuybackTotal > 0 ? "text-[#064E3B]" : "text-[#9E2A2B]")
                                                                    : "text-[#8C5C00]"
                                                                    }`}>
                                                                    {netBalance < 0
                                                                        ? `-${formatVnd(Math.abs(netBalance))}`
                                                                        : `+${formatVnd(netBalance)}`}
                                                                </span>
                                                            )}
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                        </div>
                                    </>
                                );
                            })()}
                        </div>

                        {/* Footer Modal */}
                        <div className="p-3 border-t border-[#EAE4D7] bg-white flex items-center gap-2">

                            <button
                                type="button"
                                onClick={() => setDetailSession(null)}
                                className="mobile-pos-btn mobile-pos-btn-secondary flex-1 py-2.5"
                            >
                                Đóng
                            </button>
                            {canComplete && (() => {
                                const detailFin = computeSessionFinancials(detailSession);
                                return (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const targetId = detailSession.id;
                                            setDetailSession(null);
                                            setSettlementSessionId(targetId);
                                        }}
                                        className={`mobile-pos-btn flex-1 py-2.5 flex items-center justify-center gap-1.5 font-bold transition-all ${detailFin.netBalance < 0
                                            ? "bg-[#C84B31] hover:bg-[#A33820] text-white shadow-sm"
                                            : detailFin.netBalance === 0
                                                ? "bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm"
                                                : "mobile-pos-btn-primary"
                                            }`}
                                    >
                                        <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18.75a60.07 60.07 0 0 1 15.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 0 1 3 6H2.25m0 0H3m-1.5 0h1.5m0 0v10.5m0 0h1.5m-1.5 0H2.25m0 0a.75.75 0 0 0 .75.75h.75m10.5-12v.75a.75.75 0 0 1-.75.75h-.75m0 0h.75m-1.5 0h1.5m0 0v10.5m0 0h1.5m-1.5 0h-.75m0 0a.75.75 0 0 0 .75.75h.75M6 10.5h12m-12 3h12" />
                                        </svg>
                                        <span>
                                            {detailFin.netBalance < 0
                                                ? `Thối tiền ${formatVnd(Math.abs(detailFin.netBalance))} & In bill`
                                                : detailFin.netBalance > 0
                                                    ? `Thu thêm ${formatVnd(detailFin.netBalance)} & In bill`
                                                    : "Hoàn tất & In bill"}
                                        </span>
                                    </button>
                                );
                            })()}
                        </div>
                    </div>
                </div>
            )}

            {/* ── Modal Thanh toán & In bill trực tiếp ──────────────────────── */}
            {settlementSessionId && (
                <SettlementCheckoutModal
                    sessionId={settlementSessionId}
                    isOpen={true}
                    onClose={() => setSettlementSessionId(null)}
                    onCompleted={(completedId) => {
                        const targetId = completedId || settlementSessionId;
                        if (targetId) {
                            setSessions((prev) => prev.filter((s) => s.id !== targetId));
                        }
                        setSettlementSessionId(null);
                        router.refresh();
                    }}
                />
            )}
            <QuickPettyCashModal
                isOpen={isPettyCashModalOpen}
                onClose={() => setIsPettyCashModalOpen(false)}
                onSuccess={() => router.refresh()}
            />

            <ReasonConfirmModal
                isOpen={isClearSampleModalOpen}
                actionType="delete"
                title="Xác nhận xóa vé câu mẫu"
                description="Toàn bộ các vé câu mẫu trải nghiệm sẽ bị xóa khỏi danh sách phiên đang hoạt động."
                confirmLabel="Đồng ý xóa"
                isLoading={isClearingSample}
                error={clearSampleError}
                onCancel={() => setIsClearSampleModalOpen(false)}
                onConfirm={confirmClearSampleSessions}
            />
        </div>
    );
}
