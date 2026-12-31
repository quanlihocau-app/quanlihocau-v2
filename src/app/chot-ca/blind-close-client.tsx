"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MobileAppHeader } from "@/components/layout/mobile-app-header";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { LiveCameraCapture } from "@/components/ui/live-camera-capture";
import { ModalPortal } from "@/components/ui/modal-portal";
import { ReasonConfirmModal } from "@/components/ui/reason-confirm-modal";
import {
    PETTY_CASH_CATEGORY_LABELS,
    type PettyCashCategory,
} from "@/lib/pos/shift-ledger-core";
import { usePrinter } from "@/lib/printing/use-printer";
import {
    CASH_DENOMINATIONS,
    calculateDenominationsTotal,
    type CashDifferenceSeverity,
    type DenominationCountMap,
    type HandedOverSessionItem,
} from "@/lib/shift-blind-close";

interface OpenSessionRow {
    id: string;
    hutName: string;
    customerName: string;
    packageName: string;
    startTime: string;
    plannedEndAt: string;
    overtimeLabel: string | null;
    itemsTotalVnd: number;
}

interface PettyCashRow {
    id?: string;
    amountVnd: number;
    category?: PettyCashCategory;
    paymentMethod?: "CASH" | "BANK_TRANSFER";
    reason: string;
    receiptImageUrl?: string | null;
    hasReceiptImage?: boolean;
}

interface ShiftCloseRecord {
    id: string;
    shiftId: string;
    startTime?: string;
    endTime?: string | null;
    status: string;
    closedBy: string | null;
    submittedAt: string;
    reviewedByName?: string | null;
    reviewedAt?: string | null;
    reviewNote?: string | null;
    openingFloatVnd: number;
    actualCashVnd: number;
    pettyCashTotalVnd: number;
    pettyCashItems: PettyCashRow[];
    denominations: DenominationCountMap | null;
    handedOverSessions: HandedOverSessionItem[];
    note: string | null;
    // Owner / Manager fields only (never present in blind mode for STAFF)
    expectedCashVnd?: number;
    cashDifferenceVnd?: number;
    differenceSeverity?: CashDifferenceSeverity;
    totalTransferVnd?: number;
    totalRevenueVnd?: number;
    fishBuybackVnd?: number;
    otherExpenseVnd?: number;
}

interface BlindClosePayload {
    lakeName: string;
    role: string;
    userName: string;
    blindMode: boolean;
    cashDiffThresholdVnd: number;
    currentShift: { id: string; startTime: string };
    suggestedOpeningFloatVnd: number;
    openSessions: OpenSessionRow[];
    recentCloses: ShiftCloseRecord[];
}

function formatVnd(amount: number): string {
    return new Intl.NumberFormat("vi-VN").format(Math.round(amount)) + " ₫";
}

function formatTimeHm(iso: string): string {
    return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
    }).format(new Date(iso));
}

function formatDateTime(iso: string): string {
    return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
    }).format(new Date(iso));
}

export function BlindCloseClient() {
    const [data, setData] = useState<BlindClosePayload | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);

    // Tabs for Owner/Manager: "REVIEW" (Bước 4 So khớp & Duyệt ca) vs "CLOSE" (Tự chốt ca)
    const [activeTab, setActiveTab] = useState<"CLOSE" | "REVIEW">("CLOSE");

    // Stepper for Blind Close (1 = Rà soát ô, 2 = Đếm tiền & Chi vặt, 3 = Hoàn tất)
    const [step, setStep] = useState<1 | 2 | 3>(1);
    const [handoverOpenSessions, setHandoverOpenSessions] = useState(false);

    // Step 2: Cash counting (auto-restored from localStorage draft so staff never lose counts on phone lock)
    const DRAFT_KEY = "qlhc_blind_close_draft";
    const [countMode, setCountMode] = useState<"DENOMINATION" | "TOTAL">(() => {
        if (typeof window === "undefined") return "DENOMINATION";
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as { countMode?: string };
                if (parsed.countMode === "TOTAL") return "TOTAL";
            }
        } catch {}
        return "DENOMINATION";
    });
    const [denominations, setDenominations] = useState<DenominationCountMap>(() => {
        if (typeof window === "undefined") return {};
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as { denominations?: DenominationCountMap };
                if (parsed.denominations && typeof parsed.denominations === "object") {
                    return parsed.denominations;
                }
            }
        } catch {}
        return {};
    });
    const [directTotalInput, setDirectTotalInput] = useState(() => {
        if (typeof window === "undefined") return "";
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as { directTotalInput?: string };
                return typeof parsed.directTotalInput === "string" ? parsed.directTotalInput : "";
            }
        } catch {}
        return "";
    });
    const [openingFloatInput, setOpeningFloatInput] = useState(() => {
        if (typeof window === "undefined") return "";
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as { openingFloatInput?: string };
                return typeof parsed.openingFloatInput === "string" ? parsed.openingFloatInput : "";
            }
        } catch {}
        return "";
    });
    const [shiftNote, setShiftNote] = useState(() => {
        if (typeof window === "undefined") return "";
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (raw) {
                const parsed = JSON.parse(raw) as { shiftNote?: string };
                return typeof parsed.shiftNote === "string" ? parsed.shiftNote : "";
            }
        } catch {}
        return "";
    });
    const submitIdempotencyKeyRef = useRef<string | null>(null);

    // Step 2: Petty cash items
    const [pettyItems, setPettyItems] = useState<PettyCashRow[]>([]);
    const [pettyAmountInput, setPettyAmountInput] = useState("");
    const [pettyCategory, setPettyCategory] = useState<PettyCashCategory>("ICE_SUPPLIES");
    const [pettyReasonInput, setPettyReasonInput] = useState("");
    const [pettyPhotoUrl, setPettyPhotoUrl] = useState<string | null>(null);
    const [pettyError, setPettyError] = useState<string | null>(null);

    // Confirmation popup before submit
    const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [submittedClose, setSubmittedClose] = useState<ShiftCloseRecord | null>(null);

    // Printing 58mm
    const { printShiftHandoverSlip } = usePrinter();
    const [printing, setPrinting] = useState(false);
    const [printMsg, setPrintMsg] = useState<string | null>(null);

    // Owner Review (Step 4)
    const [reviewLoadingId, setReviewLoadingId] = useState<string | null>(null);
    const [flagTarget, setFlagTarget] = useState<ShiftCloseRecord | null>(null);
    const [flagError, setFlagError] = useState<string | null>(null);
    const [previewImage, setPreviewImage] = useState<string | null>(null);

    const refreshData = useCallback(async () => {
        try {
            const res = await fetch("/api/shifts/blind-close", { cache: "no-store" });
            const json = await res.json();
            if (!res.ok) {
                setLoadError(json.error || "Không tải được dữ liệu chốt ca.");
                return;
            }
            const payload = json as BlindClosePayload;
            setData(payload);
            setOpeningFloatInput((prev) =>
                prev === "" && payload.suggestedOpeningFloatVnd > 0
                    ? String(payload.suggestedOpeningFloatVnd)
                    : prev,
            );
            const isOwnerOrManagerRole =
                payload.role === "OWNER" || payload.role === "MANAGER";
            const hasSubmitted = payload.recentCloses.some((c) => c.status === "SUBMITTED");
            if (isOwnerOrManagerRole && hasSubmitted) {
                setActiveTab("REVIEW");
            }
        } catch {
            setLoadError("Lỗi kết nối mạng. Vui lòng thử lại.");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        fetch("/api/shifts/blind-close", { cache: "no-store" })
            .then(async (res) => ({ ok: res.ok, json: await res.json() }))
            .then(({ ok, json }) => {
                if (cancelled) return;
                if (!ok) {
                    setLoadError(json.error || "Không tải được dữ liệu chốt ca.");
                    return;
                }
                const payload = json as BlindClosePayload;
                setData(payload);
                setOpeningFloatInput((prev) =>
                    prev === "" && payload.suggestedOpeningFloatVnd > 0
                        ? String(payload.suggestedOpeningFloatVnd)
                        : prev,
                );
                const isOwnerOrManagerRole =
                    payload.role === "OWNER" || payload.role === "MANAGER";
                const hasSubmitted = payload.recentCloses.some((c) => c.status === "SUBMITTED");
                if (isOwnerOrManagerRole && hasSubmitted) {
                    setActiveTab("REVIEW");
                }
            })
            .catch(() => {
                if (!cancelled) setLoadError("Lỗi kết nối mạng. Vui lòng thử lại.");
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    // Persist cash-counting draft so staff never lose counts if phone locks or switches tab
    useEffect(() => {
        try {
            localStorage.setItem(
                DRAFT_KEY,
                JSON.stringify({
                    countMode,
                    denominations,
                    directTotalInput,
                    openingFloatInput,
                    shiftNote,
                }),
            );
        } catch {
            // Ignore storage quota errors
        }
    }, [countMode, denominations, directTotalInput, openingFloatInput, shiftNote]);

    const actualCashVnd = useMemo(() => {
        if (countMode === "DENOMINATION") {
            return calculateDenominationsTotal(denominations);
        }
        const cleaned = directTotalInput.replace(/[^\d]/g, "");
        return cleaned ? parseInt(cleaned, 10) : 0;
    }, [countMode, denominations, directTotalInput]);

    const openingFloatVnd = useMemo(() => {
        const cleaned = openingFloatInput.replace(/[^\d]/g, "");
        return cleaned ? parseInt(cleaned, 10) : 0;
    }, [openingFloatInput]);

    const pettyCashTotalVnd = useMemo(
        () => pettyItems.reduce((sum, item) => sum + item.amountVnd, 0),
        [pettyItems],
    );

    const isOwnerOrManager = data?.role === "OWNER" || data?.role === "MANAGER";

    function updateDenom(denom: number, delta: number) {
        setDenominations((prev) => {
            const key = String(denom);
            const current = prev[key] ?? 0;
            const next = Math.max(0, current + delta);
            return { ...prev, [key]: next };
        });
    }

    function setDenomDirect(denom: number, value: string) {
        const cleaned = value.replace(/[^\d]/g, "");
        const count = cleaned ? Math.min(9999, parseInt(cleaned, 10)) : 0;
        setDenominations((prev) => ({ ...prev, [String(denom)]: count }));
    }

    const ownerRemittanceVnd = Math.max(0, actualCashVnd - openingFloatVnd);

    function handleAddPettyItem() {
        setPettyError(null);
        const amount = parseInt(pettyAmountInput.replace(/[^\d]/g, ""), 10);
        if (!amount || amount <= 0) {
            setPettyError("Vui lòng nhập số tiền chi vặt hợp lệ.");
            return;
        }
        if (pettyReasonInput.trim().length < 2) {
            setPettyError("Vui lòng nhập lý do chi vặt (VD: mua đá, bao bì...).");
            return;
        }
        setPettyItems((prev) => [
            ...prev,
            {
                amountVnd: amount,
                category: pettyCategory,
                paymentMethod: "CASH",
                reason: pettyReasonInput.trim(),
                receiptImageUrl: pettyPhotoUrl,
                hasReceiptImage: Boolean(pettyPhotoUrl),
            },
        ]);
        setPettyAmountInput("");
        setPettyReasonInput("");
        setPettyPhotoUrl(null);
    }

    async function handleConfirmSubmit() {
        setSubmitting(true);
        setSubmitError(null);
        if (!submitIdempotencyKeyRef.current) {
            submitIdempotencyKeyRef.current = crypto.randomUUID();
        }
        try {
            const res = await fetch("/api/shifts/blind-close", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Idempotency-Key": submitIdempotencyKeyRef.current,
                },
                body: JSON.stringify({
                    openingFloatVnd,
                    ownerRemittanceVnd,
                    countMode,
                    denominations: countMode === "DENOMINATION" ? denominations : undefined,
                    actualCashVnd,
                    handoverOpenSessions,
                    pettyCashItems: pettyItems.map((p) => ({
                        amountVnd: p.amountVnd,
                        category: p.category ?? "OTHER",
                        paymentMethod: p.paymentMethod ?? "CASH",
                        reason: p.reason,
                        receiptImageUrl: p.receiptImageUrl ?? null,
                    })),
                    note: shiftNote.trim() || undefined,
                }),
            });
            const json = await res.json();
            if (!res.ok) {
                setSubmitError(json.error || "Không thể gửi chốt ca.");
                return;
            }
            submitIdempotencyKeyRef.current = null;
            try {
                localStorage.removeItem(DRAFT_KEY);
            } catch {}
            setDenominations({});
            setDirectTotalInput("");
            setPettyItems([]);
            setShiftNote("");
            setConfirmSubmitOpen(false);
            setSubmittedClose(json.shiftClose as ShiftCloseRecord);
            setStep(3);
            await refreshData();
        } catch {
            setSubmitError("Lỗi kết nối mạng. Vui lòng thử lại.");
        } finally {
            setSubmitting(false);
        }
    }

    async function handlePrintSlip(record: ShiftCloseRecord) {
        if (!data) return;
        setPrinting(true);
        setPrintMsg(null);
        try {
            const res = await printShiftHandoverSlip(
                {
                    shiftCloseId: record.id,
                    lakeName: data.lakeName,
                    staffName: record.closedBy || data.userName,
                    closedAt: record.submittedAt,
                    actualCashVnd: record.actualCashVnd,
                    openingFloatVnd: record.openingFloatVnd,
                    denominations: record.denominations,
                    pettyCashItems: record.pettyCashItems,
                    handedOverSessions: record.handedOverSessions,
                    note: record.note,
                },
                { manual: true },
            );
            if (res.success) {
                setPrintMsg("Đã in phiếu giao ca 58mm thành công!");
            } else {
                setPrintMsg(res.error || "Chưa kết nối máy in 58mm (kiểm tra Cài đặt máy in).");
            }
        } catch {
            setPrintMsg("Không thể gửi lệnh in 58mm.");
        } finally {
            setPrinting(false);
        }
    }

    async function handleApproveShift(record: ShiftCloseRecord) {
        setReviewLoadingId(record.id);
        try {
            const res = await fetch(`/api/shifts/blind-close/${record.id}/review`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "APPROVE" }),
            });
            if (res.ok) {
                await refreshData();
            }
        } finally {
            setReviewLoadingId(null);
        }
    }

    async function handleFlagShift(reason: string) {
        if (!flagTarget) return;
        setReviewLoadingId(flagTarget.id);
        setFlagError(null);
        try {
            const res = await fetch(`/api/shifts/blind-close/${flagTarget.id}/review`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "FLAG", reviewNote: reason }),
            });
            const json = await res.json();
            if (!res.ok) {
                setFlagError(json.error || "Không thể đánh dấu kiểm tra lại.");
                return;
            }
            setFlagTarget(null);
            await refreshData();
        } catch {
            setFlagError("Lỗi kết nối mạng.");
        } finally {
            setReviewLoadingId(null);
        }
    }

    const pendingReviewCount =
        data?.recentCloses.filter((c) => c.status === "SUBMITTED").length ?? 0;

    return (
        <div className="min-h-screen bg-[#F8FAF8] pb-28 text-[#111827] font-sans">
            <MobileAppHeader
                lakeName={data?.lakeName || "Quản Lý Hồ Câu"}
                roleBadge="Chốt ca"
            />

            <main className="mx-auto max-w-2xl px-4 py-5 space-y-5">
                {/* Owner / Manager mode switcher */}
                {isOwnerOrManager && (
                    <div className="grid grid-cols-2 gap-3">
                        <button
                            type="button"
                            onClick={() => setActiveTab("REVIEW")}
                            className={`min-h-14 rounded-lg border px-4 text-sm font-bold transition-all cursor-pointer flex items-center justify-center gap-2 ${
                                activeTab === "REVIEW"
                                    ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                    : "border-[#E5E7EB] bg-white text-[#111827]"
                            }`}
                        >
                            <span>So khớp & Duyệt ca</span>
                            {pendingReviewCount > 0 && (
                                <span className="rounded-md bg-[#B91C1C] px-2 py-0.5 text-xs font-bold text-white">
                                    {pendingReviewCount}
                                </span>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab("CLOSE")}
                            className={`min-h-14 rounded-lg border px-4 text-sm font-bold transition-all cursor-pointer ${
                                activeTab === "CLOSE"
                                    ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                    : "border-[#E5E7EB] bg-white text-[#111827]"
                            }`}
                        >
                            Tự chốt ca mới
                        </button>
                    </div>
                )}

                {loading && (
                    <div className="rounded-xl border border-[#E5E7EB] bg-white p-8 text-center text-base font-medium text-[#4B5563]">
                        Đang tải thông tin ca làm việc...
                    </div>
                )}

                {loadError && (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-[#B91C1C]">
                        {loadError}
                    </div>
                )}

                {/* ── LUỒNG CHỐT CA MÙ (BƯỚC 1 -> 2 -> 3) ────────────────────── */}
                {!loading && data && activeTab === "CLOSE" && (
                    <>
                        {/* Step indicator */}
                        <div className="grid grid-cols-3 gap-2">
                            {[
                                { n: 1 as const, label: "1. Rà ô đang câu" },
                                { n: 2 as const, label: "2. Đếm tiền & Chi" },
                                { n: 3 as const, label: "3. Hoàn tất" },
                            ].map((s) => (
                                <div
                                    key={s.n}
                                    className={`rounded-lg border px-3 py-2.5 text-center text-xs sm:text-sm font-bold ${
                                        step === s.n
                                            ? "border-[#1B3B2B] bg-[#E8F0EC] text-[#1B3B2B]"
                                            : step > s.n
                                            ? "border-[#15803D] bg-white text-[#166534]"
                                            : "border-[#E5E7EB] bg-white text-[#4B5563]"
                                    }`}
                                >
                                    {s.label}
                                </div>
                            ))}
                        </div>

                        {/* BƯỚC 1: Rà soát ô còn đang câu */}
                        {step === 1 && (
                            <section className="rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-5">
                                <div>
                                    <h1 className="font-serif text-2xl font-bold text-[#111827]">
                                        Bước 1: Rà soát các ô đang câu
                                    </h1>
                                    <p className="mt-1 text-sm font-medium text-[#4B5563]">
                                        Ca bắt đầu lúc {formatDateTime(data.currentShift.startTime)} · Người chốt: <strong>{data.userName}</strong>
                                    </p>
                                </div>

                                {data.openSessions.length === 0 ? (
                                    <div className="rounded-xl border border-[#C7DBD0] bg-[#E8F0EC] p-4 text-base font-semibold text-[#1B3B2B]">
                                        Tất cả các ô câu đã thu tiền xong. Bạn có thể chuyển sang bước đếm tiền mặt trong két.
                                    </div>
                                ) : (
                                    <div className="space-y-4">
                                        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
                                            <p className="text-base font-bold text-[#92400E]">
                                                Hiện còn {data.openSessions.length} ô đang câu chưa đóng:
                                            </p>
                                            <div className="mt-3 divide-y divide-amber-200 rounded-lg border border-amber-200 bg-white">
                                                {data.openSessions.map((s) => (
                                                    <div
                                                        key={s.id}
                                                        className="flex items-center justify-between px-3.5 py-3 text-sm"
                                                    >
                                                        <div>
                                                            <p className="font-bold text-[#111827]">
                                                                {s.hutName} — {s.customerName}
                                                            </p>
                                                            <p className="text-xs text-[#4B5563]">
                                                                {s.packageName} · Vào lúc {formatTimeHm(s.startTime)}
                                                            </p>
                                                        </div>
                                                        <div className="text-right">
                                                            <p className="text-xs font-medium text-[#4B5563]">Nước / mồi đã gọi</p>
                                                            <p className="font-bold tabular-nums text-[#111827]">
                                                                {formatVnd(s.itemsTotalVnd)}
                                                            </p>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        <div className="space-y-3">
                                            <Link
                                                href="/sessions"
                                                className="flex min-h-14 w-full items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-4 text-base font-bold text-[#111827] hover:bg-[#F8FAF8]"
                                            >
                                                Về màn hình Đang câu để thu tiền trước
                                            </Link>

                                            <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-[#1B3B2B] bg-[#E8F0EC] px-4 py-3">
                                                <input
                                                    type="checkbox"
                                                    checked={handoverOpenSessions}
                                                    onChange={(e) => setHandoverOpenSessions(e.target.checked)}
                                                    className="h-6 w-6 accent-[#1B3B2B]"
                                                />
                                                <span className="text-base font-bold text-[#1B3B2B]">
                                                    Bàn giao {data.openSessions.length} ô đang câu này sang ca sau
                                                </span>
                                            </label>
                                        </div>
                                    </div>
                                )}

                                <button
                                    type="button"
                                    disabled={data.openSessions.length > 0 && !handoverOpenSessions}
                                    onClick={() => setStep(2)}
                                    className="min-h-14 w-full rounded-lg bg-[#15803D] px-5 text-base font-bold text-white hover:bg-[#166534] disabled:opacity-40 cursor-pointer"
                                >
                                    Tiếp tục: Đếm tiền trong két →
                                </button>
                            </section>
                        )}

                        {/* BƯỚC 2: Đếm tiền thực tế & Chi vặt */}
                        {step === 2 && (
                            <div className="space-y-5">
                                <section className="rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-4">
                                    <div className="flex items-center justify-between gap-2">
                                        <h2 className="font-serif text-xl font-bold text-[#111827]">
                                            Bước 2: Đếm tiền mặt thực tế
                                        </h2>
                                        <button
                                            type="button"
                                            onClick={() => setStep(1)}
                                            className="min-h-12 rounded-lg border border-[#E5E7EB] px-3 text-sm font-semibold text-[#111827]"
                                        >
                                            ← Bước 1
                                        </button>
                                    </div>

                                    {/* 2 chế độ nhập tiền */}
                                    <div className="grid grid-cols-2 gap-3">
                                        <button
                                            type="button"
                                            onClick={() => setCountMode("DENOMINATION")}
                                            className={`min-h-14 rounded-lg border px-3 text-sm font-bold cursor-pointer ${
                                                countMode === "DENOMINATION"
                                                    ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                                    : "border-[#E5E7EB] bg-white text-[#111827]"
                                            }`}
                                        >
                                            Đếm theo mệnh giá
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setCountMode("TOTAL")}
                                            className={`min-h-14 rounded-lg border px-3 text-sm font-bold cursor-pointer ${
                                                countMode === "TOTAL"
                                                    ? "border-[#1B3B2B] bg-[#1B3B2B] text-white"
                                                    : "border-[#E5E7EB] bg-white text-[#111827]"
                                            }`}
                                        >
                                            Nhập thẳng tổng tiền
                                        </button>
                                    </div>

                                    {countMode === "DENOMINATION" ? (
                                        <div className="divide-y divide-[#E5E7EB] rounded-xl border border-[#E5E7EB]">
                                            {CASH_DENOMINATIONS.map((denom) => {
                                                const count = denominations[String(denom)] ?? 0;
                                                return (
                                                    <div
                                                        key={denom}
                                                        className="flex items-center justify-between gap-2 px-3.5 py-3"
                                                    >
                                                        <div className="min-w-24">
                                                            <p className="text-base font-bold tabular-nums text-[#111827]">
                                                                {new Intl.NumberFormat("vi-VN").format(denom)}đ
                                                            </p>
                                                            {count > 0 && (
                                                                <p className="text-xs font-semibold tabular-nums text-[#166534]">
                                                                    = {formatVnd(denom * count)}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            <button
                                                                type="button"
                                                                onClick={() => updateDenom(denom, -1)}
                                                                className="flex h-14 w-14 items-center justify-center rounded-lg border border-[#E5E7EB] bg-[#F8FAF8] text-xl font-bold text-[#111827] active:scale-95 cursor-pointer"
                                                                aria-label={`Giảm tờ ${denom}`}
                                                            >
                                                                −
                                                            </button>
                                                            <input
                                                                type="tel"
                                                                inputMode="numeric"
                                                                value={count === 0 ? "" : String(count)}
                                                                onChange={(e) => setDenomDirect(denom, e.target.value)}
                                                                placeholder="0"
                                                                className="h-14 w-16 rounded-lg border border-[#E5E7EB] bg-white text-center text-lg font-bold tabular-nums text-[#111827]"
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => updateDenom(denom, 1)}
                                                                className="flex h-14 w-14 items-center justify-center rounded-lg bg-[#1B3B2B] text-xl font-bold text-white active:scale-95 cursor-pointer"
                                                                aria-label={`Tăng tờ ${denom}`}
                                                            >
                                                                +
                                                            </button>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ) : (
                                        <div className="space-y-2">
                                            <label className="block text-sm font-bold text-[#111827]">
                                                Tổng tiền mặt đếm được trong két (VNĐ)
                                            </label>
                                            <input
                                                type="tel"
                                                inputMode="numeric"
                                                value={directTotalInput}
                                                onChange={(e) => setDirectTotalInput(e.target.value)}
                                                placeholder="VD: 2500000"
                                                className="h-14 w-full rounded-lg border border-[#E5E7EB] bg-white px-4 text-xl font-bold tabular-nums text-[#111827]"
                                            />
                                        </div>
                                    )}

                                    {/* Tổng tiền đếm được */}
                                    <div className="rounded-xl border border-[#1B3B2B] bg-[#E8F0EC] p-4 flex items-center justify-between">
                                        <span className="text-base font-bold text-[#1B3B2B]">
                                            Tổng tiền mặt thực đếm:
                                        </span>
                                        <span className="font-serif text-2xl font-bold tabular-nums text-[#1B3B2B]">
                                            {formatVnd(actualCashVnd)}
                                        </span>
                                    </div>

                                    {/* Chia tiền: Để lại két ca sau & Tiền nộp chủ hồ */}
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                                        <div className="space-y-1.5">
                                            <label className="block text-sm font-bold text-[#111827]">
                                                Tiền để lại két cho ca sau (VNĐ)
                                            </label>
                                            <input
                                                type="tel"
                                                inputMode="numeric"
                                                value={openingFloatInput}
                                                onChange={(e) => setOpeningFloatInput(e.target.value)}
                                                placeholder="VD: 500000"
                                                className="h-14 w-full rounded-lg border border-[#E5E7EB] bg-white px-4 text-lg font-bold tabular-nums text-[#111827]"
                                            />
                                        </div>
                                        <div className="space-y-1.5">
                                            <span className="block text-sm font-bold text-[#111827]">
                                                Tiền nộp Chủ hồ (tự tính)
                                            </span>
                                            <div className="flex h-14 items-center justify-between rounded-lg border border-[#1B3B2B] bg-[#F8FAF8] px-4">
                                                <span className="text-xs font-semibold text-[#4B5563]">Nộp chủ:</span>
                                                <span className="font-serif text-xl font-bold tabular-nums text-[#1B3B2B]">
                                                    {formatVnd(ownerRemittanceVnd)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                </section>

                                {/* Chi vặt tại hồ bằng tiền mặt */}
                                <section className="rounded-xl border border-[#E5E7EB] bg-white p-5 space-y-4">
                                    <div>
                                        <h3 className="font-serif text-lg font-bold text-[#111827]">
                                            Chi vặt tại hồ bằng tiền mặt (nếu có)
                                        </h3>
                                        <p className="text-sm text-[#4B5563]">
                                            Mua đá/vật tư, nhập nước/mồi, nhân viên ứng lương hoặc chi khác. Chụp ảnh trực tiếp từ Camera.
                                        </p>
                                    </div>

                                    <div className="space-y-3 rounded-xl border border-[#E5E7EB] bg-[#F8FAF8] p-4">
                                        <select
                                            value={pettyCategory}
                                            onChange={(e) => setPettyCategory(e.target.value as PettyCashCategory)}
                                            className="h-14 w-full rounded-lg border border-[#E5E7EB] bg-white px-4 text-base font-bold text-[#111827]"
                                        >
                                            {(Object.keys(PETTY_CASH_CATEGORY_LABELS) as PettyCashCategory[]).map(
                                                (cat) => (
                                                    <option key={cat} value={cat}>
                                                        {PETTY_CASH_CATEGORY_LABELS[cat]}
                                                    </option>
                                                ),
                                            )}
                                        </select>

                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <input
                                                type="tel"
                                                inputMode="numeric"
                                                value={pettyAmountInput}
                                                onChange={(e) => setPettyAmountInput(e.target.value)}
                                                placeholder="Số tiền chi (VD: 50000)"
                                                className="h-14 rounded-lg border border-[#E5E7EB] bg-white px-4 text-base font-bold text-[#111827]"
                                            />
                                            <input
                                                type="text"
                                                value={pettyReasonInput}
                                                onChange={(e) => setPettyReasonInput(e.target.value)}
                                                placeholder="Lý do chi (VD: Mua đá cây)"
                                                className="h-14 rounded-lg border border-[#E5E7EB] bg-white px-4 text-base text-[#111827]"
                                            />
                                        </div>

                                        <LiveCameraCapture
                                            label="Ảnh hóa đơn chi vặt (chụp trực tiếp)"
                                            value={pettyPhotoUrl}
                                            onChange={setPettyPhotoUrl}
                                        />

                                        <button
                                            type="button"
                                            onClick={handleAddPettyItem}
                                            className="min-h-14 w-full rounded-lg bg-[#1B3B2B] px-4 text-sm font-bold text-white cursor-pointer"
                                        >
                                            + Thêm khoản chi vặt
                                        </button>

                                        {pettyError && (
                                            <p className="text-sm font-semibold text-[#B91C1C]">{pettyError}</p>
                                        )}
                                    </div>

                                    {pettyItems.length > 0 && (
                                        <div className="divide-y divide-[#E5E7EB] rounded-xl border border-[#E5E7EB]">
                                            {pettyItems.map((item, idx) => (
                                                <div
                                                    key={idx}
                                                    className="flex items-center justify-between gap-3 px-4 py-3"
                                                >
                                                    <div>
                                                        <p className="text-base font-bold text-[#111827]">
                                                            {item.reason} — {formatVnd(item.amountVnd)}
                                                        </p>
                                                        <p className="text-xs font-medium text-[#4B5563]">
                                                            {item.hasReceiptImage
                                                                ? "✓ Đã kèm ảnh hóa đơn"
                                                                : "Chưa có ảnh hóa đơn (vẫn gửi được)"}
                                                        </p>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setPettyItems((prev) => prev.filter((_, i) => i !== idx))
                                                        }
                                                        className="min-h-12 rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-bold text-[#B91C1C] cursor-pointer"
                                                    >
                                                        Gỡ
                                                    </button>
                                                </div>
                                            ))}
                                            <div className="flex items-center justify-between bg-[#F8FAF8] px-4 py-3 text-sm font-bold">
                                                <span>Tổng chi vặt:</span>
                                                <span className="tabular-nums text-[#B91C1C]">
                                                    {formatVnd(pettyCashTotalVnd)}
                                                </span>
                                            </div>
                                        </div>
                                    )}

                                    <div className="space-y-1.5">
                                        <label className="block text-sm font-bold text-[#111827]">
                                            Ghi chú bàn giao (không bắt buộc)
                                        </label>
                                        <textarea
                                            rows={2}
                                            value={shiftNote}
                                            onChange={(e) => setShiftNote(e.target.value)}
                                            placeholder="Ghi chú thêm cho ca sau hoặc chủ hồ..."
                                            className="w-full rounded-lg border border-[#E5E7EB] bg-white px-4 py-3 text-base text-[#111827]"
                                        />
                                    </div>
                                </section>

                                {submitError && (
                                    <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-[#B91C1C]">
                                        {submitError}
                                    </div>
                                )}

                                <button
                                    type="button"
                                    onClick={() => {
                                        setSubmitError(null);
                                        setConfirmSubmitOpen(true);
                                    }}
                                    className="min-h-14 w-full rounded-lg bg-[#15803D] px-5 text-lg font-bold text-white hover:bg-[#166534] cursor-pointer"
                                >
                                    Gửi bàn giao ca ({formatVnd(actualCashVnd)})
                                </button>
                            </div>
                        )}

                        {/* BƯỚC 3: Màn hình hoàn tất bên phía nhân viên */}
                        {step === 3 && submittedClose && (
                            <section className="rounded-xl border border-[#E5E7EB] bg-white p-6 space-y-5 text-center">
                                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#E8F0EC] text-3xl text-[#166534]">
                                    ✓
                                </div>
                                <div className="space-y-2">
                                    <h2 className="font-serif text-2xl font-bold text-[#111827]">
                                        Đã gửi chốt ca lúc {formatTimeHm(submittedClose.submittedAt)}
                                    </h2>
                                    <p className="text-base font-medium text-[#4B5563]">
                                        Đang chờ chủ hồ kiểm tra. Bạn đã hoàn thành bàn giao ca!
                                    </p>
                                </div>

                                <div className="divide-y divide-[#E5E7EB] rounded-xl border border-[#E5E7EB] bg-[#F8FAF8] text-left">
                                    <div className="flex justify-between px-4 py-3.5 text-base">
                                        <span className="text-[#4B5563]">Tiền mặt thực đếm</span>
                                        <span className="font-bold tabular-nums text-[#111827]">
                                            {formatVnd(submittedClose.actualCashVnd)}
                                        </span>
                                    </div>
                                    <div className="flex justify-between px-4 py-3.5 text-base">
                                        <span className="text-[#4B5563]">Tiền lẻ để lại két</span>
                                        <span className="font-bold tabular-nums text-[#111827]">
                                            {formatVnd(submittedClose.openingFloatVnd)}
                                        </span>
                                    </div>
                                    {submittedClose.pettyCashTotalVnd > 0 && (
                                        <div className="flex justify-between px-4 py-3.5 text-base">
                                            <span className="text-[#4B5563]">Chi vặt tiền mặt</span>
                                            <span className="font-bold tabular-nums text-[#111827]">
                                                {formatVnd(submittedClose.pettyCashTotalVnd)}
                                            </span>
                                        </div>
                                    )}
                                    {submittedClose.handedOverSessions.length > 0 && (
                                        <div className="flex justify-between px-4 py-3.5 text-base">
                                            <span className="text-[#4B5563]">Ô bàn giao ca sau</span>
                                            <span className="font-bold text-[#111827]">
                                                {submittedClose.handedOverSessions.length} ô
                                            </span>
                                        </div>
                                    )}
                                </div>

                                {printMsg && (
                                    <p className="rounded-lg bg-[#E8F0EC] px-4 py-2.5 text-sm font-semibold text-[#1B3B2B]">
                                        {printMsg}
                                    </p>
                                )}

                                <div className="space-y-3 pt-2">
                                    <button
                                        type="button"
                                        disabled={printing}
                                        onClick={() => handlePrintSlip(submittedClose)}
                                        className="min-h-14 w-full rounded-lg bg-[#1B3B2B] px-5 text-base font-bold text-white hover:bg-[#142d20] disabled:opacity-50 cursor-pointer"
                                    >
                                        {printing ? "Đang in phiếu 58mm..." : "🖨️ In phiếu giao ca 58mm"}
                                    </button>
                                    <Link
                                        href="/sessions"
                                        className="flex min-h-14 w-full items-center justify-center rounded-lg border border-[#E5E7EB] bg-white px-5 text-base font-bold text-[#111827]"
                                    >
                                        Về màn hình Đang câu
                                    </Link>
                                </div>
                            </section>
                        )}
                    </>
                )}

                {/* ── BƯỚC 4: SO KHỚP TIỀN CUỐI CA & DUYỆT CA CHO CHỦ HỒ ─────── */}
                {!loading && data && isOwnerOrManager && activeTab === "REVIEW" && (
                    <section className="space-y-4">
                        <div className="flex items-center justify-between">
                            <h1 className="font-serif text-2xl font-bold text-[#111827]">
                                So khớp tiền cuối ca
                            </h1>
                            <Link
                                href="/canh-bao"
                                className="min-h-12 inline-flex items-center rounded-lg border border-[#E5E7EB] bg-white px-3.5 text-sm font-bold text-[#1B3B2B]"
                            >
                                Cảnh báo & Lịch sử →
                            </Link>
                        </div>

                        {data.recentCloses.length === 0 ? (
                            <div className="rounded-xl border border-[#E5E7EB] bg-white p-8 text-center text-base text-[#4B5563]">
                                Chưa có bản ghi chốt ca nào.
                            </div>
                        ) : (
                            data.recentCloses.map((rec) => {
                                const diff = rec.cashDifferenceVnd ?? 0;
                                const sev = rec.differenceSeverity ?? "EXACT";
                                const diffBoxClass =
                                    sev === "EXACT"
                                        ? "border-[#C7DBD0] bg-[#E8F0EC] text-[#166534]"
                                        : sev === "WITHIN_THRESHOLD"
                                        ? "border-amber-300 bg-amber-50 text-[#92400E]"
                                        : "border-red-300 bg-red-50 text-[#B91C1C]";
                                const diffLabel =
                                    diff === 0
                                        ? "Khớp 0 ₫"
                                        : diff > 0
                                        ? `Thừa +${formatVnd(diff)}`
                                        : `Thiếu -${formatVnd(Math.abs(diff))}`;

                                return (
                                    <article
                                        key={rec.id}
                                        className="rounded-xl border border-[#E5E7EB] bg-white overflow-hidden"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] bg-[#F8FAF8] px-5 py-3.5">
                                            <div>
                                                <p className="text-base font-bold text-[#111827]">
                                                    Ca của {rec.closedBy || "Nhân viên"}
                                                </p>
                                                <p className="text-sm text-[#4B5563]">
                                                    Gửi lúc {formatDateTime(rec.submittedAt)}
                                                </p>
                                            </div>
                                            <span
                                                className={`rounded-md px-3 py-1 text-xs font-bold ${
                                                    rec.status === "APPROVED"
                                                        ? "bg-[#E8F0EC] text-[#166534]"
                                                        : rec.status === "FLAGGED"
                                                        ? "bg-red-50 text-[#B91C1C]"
                                                        : "bg-amber-100 text-[#92400E]"
                                                }`}
                                            >
                                                {rec.status === "APPROVED"
                                                    ? "✓ Đã duyệt"
                                                    : rec.status === "FLAGGED"
                                                    ? "⚠ Cần kiểm tra lại"
                                                    : "● Chờ chủ hồ duyệt"}
                                            </span>
                                        </div>

                                        {/* ĐÚNG 4 DÒNG CHỮ LỚN RÕ RÀNG */}
                                        <div className="divide-y divide-[#E5E7EB] px-5">
                                            <div className="flex items-center justify-between py-4">
                                                <div>
                                                    <p className="text-base font-bold text-[#111827]">
                                                        1. Tiền mặt cần có trong két
                                                    </p>
                                                    <p className="text-xs text-[#4B5563]">
                                                        Tiền lẻ đầu ca + Thu tiền mặt − Trả cá tiền mặt − Chi vặt
                                                    </p>
                                                </div>
                                                <span className="font-serif text-xl font-bold tabular-nums text-[#111827]">
                                                    {formatVnd(rec.expectedCashVnd ?? 0)}
                                                </span>
                                            </div>

                                            <div className="flex items-center justify-between py-4">
                                                <p className="text-base font-bold text-[#111827]">
                                                    2. Tiền mặt nhân viên đếm được
                                                </p>
                                                <span className="font-serif text-xl font-bold tabular-nums text-[#111827]">
                                                    {formatVnd(rec.actualCashVnd)}
                                                </span>
                                            </div>

                                            <div className={`-mx-5 flex items-center justify-between px-5 py-4 border-y ${diffBoxClass}`}>
                                                <p className="text-base font-bold">
                                                    3. Chênh lệch (Thừa / Thiếu)
                                                </p>
                                                <span className="font-serif text-2xl font-bold tabular-nums">
                                                    {diffLabel}
                                                </span>
                                            </div>

                                            <div className="flex items-center justify-between py-4">
                                                <div>
                                                    <p className="text-base font-bold text-[#111827]">
                                                        4. Tổng tiền chuyển khoản (VietQR)
                                                    </p>
                                                    <p className="text-xs text-[#4B5563]">
                                                        Đối chiếu trực tiếp trên app ngân hàng
                                                    </p>
                                                </div>
                                                <span className="font-serif text-xl font-bold tabular-nums text-[#1B3B2B]">
                                                    {formatVnd(rec.totalTransferVnd ?? 0)}
                                                </span>
                                            </div>
                                        </div>

                                        {/* Chi vặt & Ô bàn giao */}
                                        {(rec.pettyCashItems.length > 0 || rec.handedOverSessions.length > 0) && (
                                            <div className="border-t border-[#E5E7EB] bg-[#F8FAF8] px-5 py-3.5 space-y-3 text-sm">
                                                {rec.pettyCashItems.length > 0 && (
                                                    <div className="space-y-1.5">
                                                        <p className="font-bold text-[#111827]">
                                                            Chi vặt tiền mặt ({rec.pettyCashItems.length} khoản · {formatVnd(rec.pettyCashTotalVnd)}):
                                                        </p>
                                                        {rec.pettyCashItems.map((p, i) => (
                                                            <div
                                                                key={p.id || i}
                                                                className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E7EB] bg-white px-3 py-2"
                                                            >
                                                                <span>
                                                                    {p.reason} — <strong>{formatVnd(p.amountVnd)}</strong>
                                                                </span>
                                                                {p.receiptImageUrl ? (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setPreviewImage(p.receiptImageUrl!)}
                                                                        className="rounded-md bg-[#E8F0EC] px-2.5 py-1 text-xs font-bold text-[#1B3B2B] cursor-pointer"
                                                                    >
                                                                        Xem ảnh HĐ
                                                                    </button>
                                                                ) : (
                                                                    <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-[#92400E]">
                                                                        Thiếu ảnh
                                                                    </span>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}

                                                {rec.handedOverSessions.length > 0 && (
                                                    <div>
                                                        <p className="font-bold text-[#111827]">
                                                            Ô bàn giao sang ca sau ({rec.handedOverSessions.length} ô):
                                                        </p>
                                                        <p className="mt-1 text-[#4B5563]">
                                                            {rec.handedOverSessions
                                                                .map((s) => `${s.hutName} (${s.customerName})`)
                                                                .join(", ")}
                                                        </p>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {rec.reviewNote && (
                                            <div className="border-t border-[#E5E7EB] bg-amber-50 px-5 py-3 text-sm font-medium text-[#92400E]">
                                                Ghi chú kiểm tra ({rec.reviewedByName}): {rec.reviewNote}
                                            </div>
                                        )}

                                        {/* Action buttons */}
                                        <div className="flex flex-wrap items-center gap-3 border-t border-[#E5E7EB] px-5 py-4">
                                            <button
                                                type="button"
                                                disabled={printing}
                                                onClick={() => handlePrintSlip(rec)}
                                                className="min-h-14 rounded-lg border border-[#E5E7EB] bg-white px-4 text-sm font-bold text-[#111827] cursor-pointer"
                                            >
                                                🖨️ In 58mm
                                            </button>
                                            {rec.status !== "APPROVED" && (
                                                <>
                                                    <button
                                                        type="button"
                                                        disabled={reviewLoadingId === rec.id}
                                                        onClick={() => {
                                                            setFlagError(null);
                                                            setFlagTarget(rec);
                                                        }}
                                                        className="min-h-14 flex-1 rounded-lg border border-red-300 bg-red-50 px-4 text-sm font-bold text-[#B91C1C] cursor-pointer"
                                                    >
                                                        Cần kiểm tra lại
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={reviewLoadingId === rec.id}
                                                        onClick={() => handleApproveShift(rec)}
                                                        className="min-h-14 flex-1 rounded-lg bg-[#15803D] px-4 text-sm font-bold text-white hover:bg-[#166534] cursor-pointer"
                                                    >
                                                        {reviewLoadingId === rec.id ? "Đang duyệt..." : "Duyệt ca"}
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    </article>
                                );
                            })
                        )}
                    </section>
                )}
            </main>

            {/* Popup xác nhận 1 lần trước khi gửi chốt ca */}
            {confirmSubmitOpen && (
                <ModalPortal>
                    <div
                        className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 p-4"
                        role="dialog"
                        aria-modal="true"
                        onClick={() => !submitting && setConfirmSubmitOpen(false)}
                    >
                        <div
                            onClick={(e) => e.stopPropagation()}
                            className="w-full max-w-md rounded-xl border border-[#E5E7EB] bg-white p-6 space-y-5"
                        >
                            <h3 className="font-serif text-xl font-bold text-[#111827]">
                                Xác nhận số tiền trong két
                            </h3>
                            <p className="text-base leading-relaxed text-[#111827]">
                                Bạn chắc chắn trong két có đúng{" "}
                                <strong className="font-serif text-xl text-[#1B3B2B]">
                                    {formatVnd(actualCashVnd)}
                                </strong>
                                ?
                            </p>
                            <p className="text-sm text-[#4B5563]">
                                Sau khi gửi, bản ghi chốt ca sẽ được khóa lại và chuyển cho chủ hồ kiểm tra.
                            </p>
                            {submitError && (
                                <p className="rounded-lg bg-red-50 p-3 text-sm font-bold text-[#B91C1C]">
                                    {submitError}
                                </p>
                            )}
                            <div className="flex gap-3">
                                <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={() => setConfirmSubmitOpen(false)}
                                    className="min-h-14 flex-1 rounded-lg border border-[#E5E7EB] bg-white px-4 text-base font-bold text-[#111827] cursor-pointer"
                                >
                                    Kiểm tra lại
                                </button>
                                <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={handleConfirmSubmit}
                                    className="min-h-14 flex-1 rounded-lg bg-[#15803D] px-4 text-base font-bold text-white cursor-pointer disabled:opacity-50"
                                >
                                    {submitting ? "Đang gửi..." : "Đồng ý gửi"}
                                </button>
                            </div>
                        </div>
                    </div>
                </ModalPortal>
            )}

            {/* Modal Cần kiểm tra lại (bắt buộc nhập ghi chú) */}
            <ReasonConfirmModal
                isOpen={Boolean(flagTarget)}
                actionType="cancel"
                title="Đánh dấu cần kiểm tra lại ca"
                description={
                    flagTarget
                        ? `Ghi chú lý do cần kiểm tra lại cho ca của ${flagTarget.closedBy || "nhân viên"}.`
                        : undefined
                }
                confirmLabel="Đồng ý đánh dấu"
                suggestions={[
                    "Chênh lệch tiền mặt cần đếm lại",
                    "Thiếu ảnh hóa đơn chi vặt",
                    "Cần đối chiếu lại tiền chuyển khoản",
                ]}
                isLoading={reviewLoadingId !== null}
                error={flagError}
                onCancel={() => {
                    setFlagTarget(null);
                    setFlagError(null);
                }}
                onConfirm={handleFlagShift}
            />

            {/* Modal xem ảnh hóa đơn chi vặt */}
            {previewImage && (
                <ModalPortal>
                    <div
                        className="fixed inset-0 z-[230] flex items-center justify-center bg-black/75 p-4"
                        onClick={() => setPreviewImage(null)}
                    >
                        <div
                            className="max-w-lg w-full rounded-xl bg-white p-3 space-y-3"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                src={previewImage}
                                alt="Ảnh hóa đơn chi vặt"
                                className="max-h-[70dvh] w-full rounded-lg object-contain"
                            />
                            <button
                                type="button"
                                onClick={() => setPreviewImage(null)}
                                className="min-h-12 w-full rounded-lg bg-[#1B3B2B] text-sm font-bold text-white cursor-pointer"
                            >
                                Đóng ảnh
                            </button>
                        </div>
                    </div>
                </ModalPortal>
            )}

            <MobileBottomNav />
        </div>
    );
}
