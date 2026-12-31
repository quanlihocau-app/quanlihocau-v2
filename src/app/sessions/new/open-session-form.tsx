"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InlineAlert } from "@/components/ui/inline-alert";
import { usePrinter } from "@/lib/printing/use-printer";
import { PrintResult } from "@/lib/printing/types";
import { useNetworkStatus } from "@/lib/network/use-network-status";

import { BottomSheet } from "@/components/ui/bottom-sheet";
import { useToast } from "@/components/ui/toast";
import { useFishingSpots, useFishingPackages } from "@/hooks/use-fishing-catalog";
import { useModalDismiss } from "@/hooks/use-modal-dismiss";
import {
    addQuickHutAction,
    addQuickPackageAction,
    addQuickProductAction,
    addQuickFishTypeAction,
} from "../quick-create-actions";
import { RetailProduct } from "./retail-pos-form";
import { PondTransferQr } from "@/components/payments/pond-transfer-qr";
import { CheckInTimeSection, type CheckInTimeState } from "./check-in-time-section";

function normalizeCustomerNameKey(name: string): string {
    return name.replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeSearchText(text: string): string {
    return text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

function normalizePhoneDigitsForMatch(raw: string): string {
    const digits = raw.replace(/\D/g, "");
    if (digits.startsWith("84") && digits.length >= 10) {
        return "0" + digits.slice(2);
    }
    return digits;
}

function matchesCustomerQuery(customer: SelectCustomer, rawQuery: string): boolean {
    const trimmed = rawQuery.trim();
    if (!trimmed) return true;
    if (normalizeSearchText(customer.name).includes(normalizeSearchText(trimmed))) {
        return true;
    }
    if (customer.phoneNormalized) {
        const queryDigits = trimmed.replace(/\D/g, "");
        if (queryDigits.length >= 2) {
            const customerDigits = customer.phoneNormalized.replace(/\D/g, "");
            const customerLocal = normalizePhoneDigitsForMatch(customer.phoneNormalized);
            const queryLocal = normalizePhoneDigitsForMatch(trimmed);
            if (
                customerDigits.includes(queryDigits) ||
                customerLocal.includes(queryDigits) ||
                (queryLocal.length >= 2 && customerLocal.includes(queryLocal))
            ) {
                return true;
            }
        }
    }
    return false;
}

function findExactDuplicateCustomerByName(
    customers: SelectCustomer[],
    rawName: string,
): SelectCustomer | undefined {
    const key = normalizeCustomerNameKey(rawName);
    if (key.length < 2) return undefined;
    return customers.find((c) => normalizeCustomerNameKey(c.name) === key);
}

function findExactDuplicateCustomerByPhone(
    customers: SelectCustomer[],
    rawPhone: string,
): SelectCustomer | undefined {
    const localDigits = normalizePhoneDigitsForMatch(rawPhone);
    if (localDigits.length < 9) return undefined;
    return customers.find(
        (c) =>
            c.phoneNormalized !== null &&
            normalizePhoneDigitsForMatch(c.phoneNormalized) === localDigits,
    );
}



export interface SelectCustomer {
    id: string;
    name: string;
    phoneNormalized: string | null;
}

export interface SelectPackage {
    id: string;
    name: string;
    durationMinutes: number;
    priceVnd: number;
}

export interface SelectHut {
    id: string;
    name: string;
    currentSessionId: string | null;
    area: { id: string; name: string };
}

export interface SelectFishType {
    id: string;
    name: string;
    pricePerKg: number;
}

const emptySubscribe = () => () => {};

function ModalPortal({ children }: { children: React.ReactNode }) {
    const isMounted = useSyncExternalStore(
        emptySubscribe,
        () => true,
        () => false
    );
    if (!isMounted) return null;
    return createPortal(children, document.body);
}

interface OpenSessionFormProps {
    initialCustomerId?: string;
    customers: SelectCustomer[];
    packages: SelectPackage[];
    huts: SelectHut[];
    products?: RetailProduct[];
    fishTypes?: SelectFishType[];
    lakeName?: string;
    cashierName?: string;
}

function formatPrice(vnd: number): string {
    return new Intl.NumberFormat("vi-VN").format(vnd) + "đ";
}

function formatDuration(minutes: number): string {
    if (!minutes || isNaN(minutes)) return "0 phút";
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    if (hours > 0 && remainingMinutes > 0) {
        return `${hours} giờ ${remainingMinutes} phút (${minutes}p)`;
    }
    if (hours > 0) {
        return `${hours} tiếng (${minutes}p)`;
    }
    return `${minutes} phút`;
}

export interface CreatedSessionTicket {
    sessionId: string;
    ticketCode: string;
    lakeName: string;
    huts: Array<{ name: string; areaName?: string }>;
    packageName: string;
    packagePriceVnd: number;
    durationMinutes: number;
    customerName: string;
    customerPhone?: string | null;
    startAt: string;
    plannedEndAt?: string | null;
    cashierName: string;
    note?: string | null;
    items?: Array<{ name: string; quantity: number; unitPrice: number; totalVnd: number }>;
}

const quickCustomerSchema = z.object({
    name: z
        .string({ message: "Tên khách hàng là bắt buộc." })
        .trim()
        .min(2, "Tên khách hàng tối thiểu 2 ký tự.")
        .max(100, "Tên khách hàng tối đa 100 ký tự."),
    phone: z
        .string()
        .trim()
        .optional()
        .refine(
            (val) => !val || /^[0-9+()\-.\s]{9,15}$/.test(val),
            "Số điện thoại không đúng định dạng.",
        ),
});

export function OpenSessionForm({
    initialCustomerId,
    customers: initialCustomers,
    packages,
    huts: initialHuts,
    products: initialProducts = [],
    fishTypes: initialFishTypes = [],
    lakeName,
    cashierName,
}: OpenSessionFormProps) {
    const router = useRouter();
    const toast = useToast();
    const { printSessionTicket } = usePrinter();

    // Customer state
    const [customerList, setCustomerList] =
        useState<SelectCustomer[]>(initialCustomers);
    const initialCustomer = initialCustomers.find((c) => c.id === initialCustomerId);
    const [customerSearch, setCustomerSearch] = useState(initialCustomer?.name || "");
    const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(
        initialCustomer?.id ?? null,
    );
    const [showQuickAddCustomer, setShowQuickAddCustomer] = useState(false);
    const [newCustomerName, setNewCustomerName] = useState("");
    const [newCustomerPhone, setNewCustomerPhone] = useState("");
    const [customerError, setCustomerError] = useState("");
    const [isCreatingCustomer, setIsCreatingCustomer] = useState(false);
    // Tên & SĐT khách vãng lai nhanh (khi không tạo bản ghi khách hàng riêng)
    const [guestName, setGuestName] = useState("");
    const [guestPhone, setGuestPhone] = useState("");
    const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
    const [quickAddFocusField, setQuickAddFocusField] = useState<"name" | "phone" | null>(null);
    const customerBoxRef = useRef<HTMLDivElement>(null);

    // SWR / TanStack Query Caching with LocalStorage Persistence
    useFishingSpots(initialHuts as unknown as import("@/hooks/use-fishing-catalog").FishingHut[]);
    useFishingPackages(packages);

    // Package state
    const [packageList, setPackageList] = useState<SelectPackage[]>(packages);
    const [selectedPackageId, setSelectedPackageId] = useState<string>(
        packages[0]?.id ?? "",
    );

    // Hut state
    const [hutList, setHutList] = useState<SelectHut[]>(initialHuts);
    const [selectedHutIds, setSelectedHutIds] = useState<string[]>([]);

    // Quick open state (1 chạm mở vé tại chòi)
    const quickOpenInFlightRef = useRef(false);
    const [isQuickOpening, setIsQuickOpening] = useState(false);

    // Product items state (Mục 5)
    const [productList, setProductList] = useState<RetailProduct[]>(initialProducts);
    const [selectedItems, setSelectedItems] = useState<
        Array<{ productId: string; name: string; priceVnd: number; quantity: number }>
    >([]);

    // Fish buyback state (Mục 6)
    const [, setFishTypeList] = useState<SelectFishType[]>(initialFishTypes);
    const [selectedFishTypeId, setSelectedFishTypeId] = useState<string>("");

    // General Form state
    const [note, setNote] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [formError, setFormError] = useState("");

    // Bottom Sheet Quick-Add States
    const [isHutSheetOpen, setIsHutSheetOpen] = useState(false);
    const [isPackageSheetOpen, setIsPackageSheetOpen] = useState(false);
    const [isProductSheetOpen, setIsProductSheetOpen] = useState(false);
    const [isFishTypeSheetOpen, setIsFishTypeSheetOpen] = useState(false);

    // Ticket & Payment timing state
    const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
    const [selectedPaymentTiming, setSelectedPaymentTiming] = useState<"PREPAID" | "POSTPAID">("PREPAID");
    const [isCheckoutModalOpen, setIsCheckoutModalOpen] = useState(false);
    const [paymentMethodChoice, setPaymentMethodChoice] = useState<"CASH" | "BANK_TRANSFER" | "VIETQR" | "SPLIT">("CASH");
    const [cashCustomerGives, setCashCustomerGives] = useState<number | "">("");
    const [splitCashAmount, setSplitCashAmount] = useState<number | "">("");
    const [splitBankAmount, setSplitBankAmount] = useState<number | "">("");
    const [transferConfirmed, setTransferConfirmed] = useState(false);
    const [tempOrderCode, setTempOrderCode] = useState("");

    // Custom check-in time & overtime acknowledgment
    const [checkInState, setCheckInState] = useState<CheckInTimeState | null>(null);
    const [acknowledgedOvertime, setAcknowledgedOvertime] = useState(false);

    const handleCloseConfirmModal = useCallback(() => {
        if (!isSubmitting) setIsConfirmModalOpen(false);
    }, [isSubmitting]);

    const { onBackdropClick: onConfirmBackdropClick } = useModalDismiss({
        isOpen: isConfirmModalOpen,
        onClose: handleCloseConfirmModal,
        closeOnEscape: !isSubmitting,
    });

    const handleCloseCheckoutModal = useCallback(() => {
        if (!isSubmitting) {
            setIsCheckoutModalOpen(false);
            setIsConfirmModalOpen(true);
        }
    }, [isSubmitting]);

    const { onBackdropClick: onCheckoutBackdropClick } = useModalDismiss({
        isOpen: isCheckoutModalOpen,
        onClose: handleCloseCheckoutModal,
        closeOnEscape: !isSubmitting,
    });

    // ── Offline & Network Synchronization State ──────────────────────────────
    const { isOnline } = useNetworkStatus();
    const wasOfflineRef = useRef(false);
    const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);
    const [isDraftRestored, setIsDraftRestored] = useState(false);

    // A ticket opened for a specific customer must not inherit another draft's
    // customer, goods or money. Keep the general draft intact under its old key.
    const DRAFT_KEY = initialCustomer
        ? `qlhc_ticket_form_draft:customer:${initialCustomer.id}`
        : "qlhc_ticket_form_draft";

    // Khôi phục draft từ localStorage sau khi mount
    useEffect(() => {
        const restoreTimer = setTimeout(() => {
            try {
                const raw = localStorage.getItem(DRAFT_KEY);
                if (!raw) return;
                const draft = JSON.parse(raw);
                let restoredAny = false;

                if (draft.packageId && packageList.some((p) => p.id === draft.packageId)) {
                    setSelectedPackageId(draft.packageId);
                    restoredAny = true;
                }
                if (Array.isArray(draft.hutIds) && draft.hutIds.length > 0) {
                    const validIds = draft.hutIds.filter((id: string) =>
                        hutList.some((h) => h.id === id && h.currentSessionId === null),
                    );
                    if (validIds.length > 0) {
                        setSelectedHutIds(validIds);
                        restoredAny = true;
                    }
                }
                if (
                    draft.customerId &&
                    customerList.some((c) => c.id === draft.customerId)
                ) {
                    setSelectedCustomerId(draft.customerId);
                    restoredAny = true;
                }
                if (Array.isArray(draft.selectedItems) && draft.selectedItems.length > 0) {
                    setSelectedItems(draft.selectedItems);
                    restoredAny = true;
                }
                if (draft.selectedFishTypeId) {
                    setSelectedFishTypeId(draft.selectedFishTypeId);
                    restoredAny = true;
                }
                if (typeof draft.note === "string" && draft.note.trim()) {
                    setNote(draft.note);
                    restoredAny = true;
                }
                if (restoredAny) {
                    setIsDraftRestored(true);
                }
            } catch {
                // Không chặn nếu lỗi localStorage
            }
        }, 0);

        return () => clearTimeout(restoreTimer);
    }, [packageList, hutList, customerList, DRAFT_KEY]);

    // Tự động lưu draft khi người dùng thay đổi dữ liệu
    useEffect(() => {
        try {
            if (
                selectedHutIds.length > 0 ||
                note ||
                selectedCustomerId ||
                selectedItems.length > 0 ||
                selectedFishTypeId
            ) {
                localStorage.setItem(
                    DRAFT_KEY,
                    JSON.stringify({
                        packageId: selectedPackageId,
                        hutIds: selectedHutIds,
                        customerId: selectedCustomerId,
                        selectedItems,
                        selectedFishTypeId,
                        note,
                    }),
                );
            }
        } catch {
            // bỏ qua
        }
    }, [
        DRAFT_KEY,
        selectedPackageId,
        selectedHutIds,
        selectedCustomerId,
        selectedItems,
        selectedFishTypeId,
        note,
    ]);

    // Keep local lists in sync when server revalidates or passes updated props
    useEffect(() => {
        if (typeof document === "undefined") return;
        function handleClickOutside(event: MouseEvent) {
            if (
                customerBoxRef.current &&
                !customerBoxRef.current.contains(event.target as Node)
            ) {
                setIsCustomerDropdownOpen(false);
                setQuickAddFocusField(null);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);
    const [prevInitialHuts, setPrevInitialHuts] = useState(initialHuts);
    if (prevInitialHuts !== initialHuts) {
        setPrevInitialHuts(initialHuts);
        if (initialHuts && initialHuts.length > 0) {
            setHutList((prev) => {
                const map = new Map<string, SelectHut>();
                for (const h of initialHuts) {
                    map.set(h.id, h);
                }
                for (const h of prev) {
                    if (!map.has(h.id)) {
                        map.set(h.id, h);
                    }
                }
                return Array.from(map.values());
            });
        }
    }

    const [prevPackages, setPrevPackages] = useState(packages);
    if (prevPackages !== packages) {
        setPrevPackages(packages);
        if (packages && packages.length > 0) {
            setPackageList(packages);
        }
    }

    const [prevInitialProducts, setPrevInitialProducts] = useState(initialProducts);
    if (prevInitialProducts !== initialProducts) {
        setPrevInitialProducts(initialProducts);
        if (initialProducts && initialProducts.length > 0) {
            setProductList(initialProducts);
        }
    }

    const [prevInitialFishTypes, setPrevInitialFishTypes] = useState(initialFishTypes);
    if (prevInitialFishTypes !== initialFishTypes) {
        setPrevInitialFishTypes(initialFishTypes);
        if (initialFishTypes && initialFishTypes.length > 0) {
            setFishTypeList(initialFishTypes);
        }
    }

    function clearDraft() {
        try {
            localStorage.removeItem(DRAFT_KEY);
            setIsDraftRestored(false);
        } catch {}
    }

    function handleDiscardDraft() {
        clearDraft();
        setSelectedHutIds([]);
        setSelectedCustomerId(null);
        setGuestName("");
        setGuestPhone("");
        setSelectedItems([]);
        setSelectedFishTypeId("");
        setNote("");
    }

    const availableHuts = hutList.filter((h) => h.currentSessionId === null);

    const selectedCustomer = customerList.find(
        (c) => c.id === selectedCustomerId,
    );
    const selectedPackage = packageList.find((p) => p.id === selectedPackageId);

    // Search filter for customers (bấm vào ô hoặc gõ tên có/không dấu, SĐT 0.../+84... đều xổ xuống)
    const filteredCustomers = useMemo(() => {
        const query = customerSearch.trim();
        if (!query) {
            return isCustomerDropdownOpen ? customerList.slice(0, 6) : [];
        }
        return customerList
            .filter((c) => matchesCustomerQuery(c, query))
            .slice(0, 8);
    }, [customerList, customerSearch, isCustomerDropdownOpen]);

    // Phát hiện trùng chính xác tên hoặc SĐT ngay khi nhập ở ô chính
    const exactMainDuplicate = useMemo(() => {
        const query = customerSearch.trim();
        if (query.length < 2) return undefined;
        return (
            findExactDuplicateCustomerByName(customerList, query) ||
            findExactDuplicateCustomerByPhone(customerList, query)
        );
    }, [customerList, customerSearch]);

    // Gợi ý khách hàng có sẵn khi bấm/nhập ở form thêm nhanh (cả ô Tên lẫn ô SĐT)
    const quickAddFilteredCustomers = useMemo(() => {
        if (!showQuickAddCustomer) return [];
        const activeQuery =
            quickAddFocusField === "phone"
                ? newCustomerPhone.trim()
                : quickAddFocusField === "name"
                  ? newCustomerName.trim()
                  : (newCustomerName.trim() || newCustomerPhone.trim());

        if (!activeQuery) {
            return quickAddFocusField ? customerList.slice(0, 5) : [];
        }
        return customerList
            .filter((c) => matchesCustomerQuery(c, activeQuery))
            .slice(0, 6);
    }, [
        showQuickAddCustomer,
        quickAddFocusField,
        newCustomerName,
        newCustomerPhone,
        customerList,
    ]);

    const exactQuickAddDuplicate = useMemo(() => {
        if (!showQuickAddCustomer) return undefined;
        return (
            findExactDuplicateCustomerByName(customerList, newCustomerName) ||
            findExactDuplicateCustomerByPhone(customerList, newCustomerPhone)
        );
    }, [showQuickAddCustomer, customerList, newCustomerName, newCustomerPhone]);

    function handleSelectExistingCustomer(c: SelectCustomer) {
        setSelectedCustomerId(c.id);
        setCustomerSearch("");
        setGuestName("");
        setGuestPhone("");
        setNewCustomerName("");
        setNewCustomerPhone("");
        setCustomerError("");
        setShowQuickAddCustomer(false);
        setIsCustomerDropdownOpen(false);
        setQuickAddFocusField(null);
    }

    function toggleHut(hutId: string) {
        setSelectedHutIds((prev) => {
            const next = prev.includes(hutId)
                ? prev.filter((id) => id !== hutId)
                : prev.length < 10
                  ? [...prev, hutId]
                  : prev;
            // Tự động gán gói mặc định hợp lệ nếu chưa chọn gói nào
            if (!selectedPackageId && packageList.length > 0) {
                setSelectedPackageId(packageList[0].id);
            }
            return next;
        });
        setFormError("");
    }

    // ── Luồng Mở Vé Nhanh (1 chạm chọn chòi -> 1 chạm mở vé tính giờ ngay) ──────
    async function handleQuickOpen() {
        if (isSubmitting || isQuickOpening || quickOpenInFlightRef.current) return;

        // 1. Kiểm tra chòi đã chọn
        if (selectedHutIds.length === 0) {
            setFormError("Vui lòng chạm chọn ít nhất một ô câu còn trống.");
            return;
        }

        // Kiểm tra xem có chòi nào đang bận không
        const occupiedHuts = hutList.filter(
            (h) => selectedHutIds.includes(h.id) && h.currentSessionId !== null,
        );
        if (occupiedHuts.length > 0) {
            setFormError(
                `Ô câu "${occupiedHuts.map((h) => h.name).join(", ")}" đã có khách đang câu. Vui lòng chọn ô trống khác.`,
            );
            return;
        }

        // 2. Kiểm tra gói câu mặc định
        const targetPackage =
            packageList.find((p) => p.id === selectedPackageId) ||
            packageList[0];

        if (!targetPackage) {
            setFormError(
                "Chưa có gói câu nào được cấu hình cho hồ câu. Vui lòng tạo gói câu trước khi mở vé.",
            );
            return;
        }

        setFormError("");
        quickOpenInFlightRef.current = true;
        setIsQuickOpening(true);
        setIsSubmitting(true);
        const loadingId = toast.loading("Đang mở vé nhanh (bắt đầu tính giờ ngay)...");

        try {
            const idempotencyKey = crypto.randomUUID();
            const response = await fetch("/api/fishing-sessions", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Idempotency-Key": idempotencyKey,
                },
                body: JSON.stringify({
                    clientMutationId: idempotencyKey,
                    customerId: selectedCustomerId || null,
                    packageId: targetPackage.id,
                    hutIds: selectedHutIds,
                    customer: { mode: "GUEST" },
                    paymentTiming: "POSTPAID",
                    paymentMode: "POSTPAID",
                }),
            });

            const result = (await response.json().catch(() => ({}))) as {
                ok?: boolean;
                id?: string;
                startTime?: string;
                plannedEndAt?: string;
                error?: string | { message?: string };
                data?: { session?: { id: string; startTime?: string; endTime?: string } };
            };

            if (!response.ok || result.error) {
                const errMsg =
                    typeof result.error === "object"
                        ? result.error?.message || "Không thể mở vé câu."
                        : (result.error || "Không thể mở vé câu.");
                toast.dismiss(loadingId);
                toast.error(errMsg);
                setFormError(errMsg);
                quickOpenInFlightRef.current = false;
                setIsQuickOpening(false);
                setIsSubmitting(false);
                return;
            }

            const resolvedSessionId = result.id || result.data?.session?.id || "";
            const resolvedStartTime = result.startTime || result.data?.session?.startTime || new Date().toISOString();
            const resolvedPlannedEnd = result.plannedEndAt || result.data?.session?.endTime || null;

            toast.dismiss(loadingId);
            toast.success(`Đã mở vé thành công cho ${selectedHutIds.length} ô câu! Bắt đầu tính giờ ngay.`);

            // In vé tự động nếu thiết lập
            try {
                const selectedHutsInfo = hutList
                    .filter((h) => selectedHutIds.includes(h.id))
                    .map((h) => ({ name: h.name, areaName: h.area?.name || undefined }));
                printSessionTicket(
                    {
                        sessionId: resolvedSessionId,
                        ticketCode: resolvedSessionId.slice(0, 8).toUpperCase(),
                        lakeName: lakeName || "Hồ câu dịch vụ",
                        huts: selectedHutsInfo,
                        packageName: targetPackage.name,
                        packagePriceVnd: targetPackage.priceVnd,
                        durationMinutes: targetPackage.durationMinutes,
                        customerName: selectedCustomer?.name || "Khách lẻ",
                        customerPhone: selectedCustomer?.phoneNormalized || null,
                        startAt: resolvedStartTime,
                        plannedEndAt: resolvedPlannedEnd,
                        cashierName: cashierName || "Thu ngân",
                        note: null,
                        paymentTiming: "POSTPAID",
                        balanceDueVnd: targetPackage.priceVnd * selectedHutIds.length,
                        prepaidAmountVnd: 0,
                    },
                    { manual: false, jobId: `quick-open-${resolvedSessionId}` },
                ).catch(() => {});
            } catch {
                // Non-blocking print error
            }

            clearDraft();
            setTimeout(() => {
                router.push("/sessions");
                router.refresh();
            }, 400);
        } catch (err) {
            toast.dismiss(loadingId);
            const msg = err instanceof Error ? err.message : "Đã có lỗi kết nối khi mở vé nhanh.";
            toast.error(msg);
            setFormError(msg);
            quickOpenInFlightRef.current = false;
            setIsQuickOpening(false);
            setIsSubmitting(false);
        }
    }

    const refreshHuts = useCallback(async () => {
        try {
            const res = await fetch("/api/huts");
            if (res.ok) {
                const data = (await res.json()) as SelectHut[];
                if (Array.isArray(data)) {
                    setHutList(data);
                    const occupiedIds = new Set(
                        data
                            .filter((h) => h.currentSessionId !== null)
                            .map((h) => h.id),
                    );
                    setSelectedHutIds((prev) =>
                        prev.filter((id) => !occupiedIds.has(id)),
                    );
                }
            }
        } catch {
            // fallback
        }
        router.refresh();
    }, [router]);

    // Tự động re-sync trạng thái ô khi mạng bật lại sau khi rớt mạng
    useEffect(() => {
        if (!isOnline) {
            wasOfflineRef.current = true;
        } else if (wasOfflineRef.current) {
            wasOfflineRef.current = false;
            setReconnectNotice("Đã có mạng trở lại! Đang làm mới danh sách ô câu trống…");
            refreshHuts().then(() => {
                setTimeout(() => setReconnectNotice(null), 3500);
            });
        }
    }, [isOnline, refreshHuts]);

    async function handleQuickCreateCustomer(e: FormEvent) {
        e.preventDefault();
        setCustomerError("");

        const validation = quickCustomerSchema.safeParse({
            name: newCustomerName,
            phone: newCustomerPhone.trim() || undefined,
        });

        if (!validation.success) {
            setCustomerError(
                validation.error.issues[0]?.message ??
                    "Thông tin khách hàng không hợp lệ.",
            );
            return;
        }

        // Chặn tạo trùng tên hoặc trùng SĐT khách hàng đã có trong danh bạ
        const dupByName = findExactDuplicateCustomerByName(customerList, validation.data.name);
        const dupByPhone = validation.data.phone
            ? findExactDuplicateCustomerByPhone(customerList, validation.data.phone)
            : undefined;
        const dupCustomer = dupByName || dupByPhone;
        if (dupCustomer) {
            setCustomerError(
                dupByName
                    ? `Tên khách "${dupCustomer.name}" đã có trong danh bạ. Vui lòng bấm chọn khách có sẵn bên dưới.`
                    : `Số điện thoại này đã thuộc về khách "${dupCustomer.name}". Vui lòng bấm chọn khách có sẵn bên dưới.`,
            );
            return;
        }

        setIsCreatingCustomer(true);

        try {
            const res = await fetch("/api/customers", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: validation.data.name,
                    phone: validation.data.phone,
                }),
            });

            const data = (await res.json().catch(() => ({}))) as {
                id?: string;
                name?: string;
                phoneNormalized?: string | null;
                error?: string;
                existingCustomer?: SelectCustomer;
            };

            if (!res.ok || !data.id) {
                if (data.existingCustomer) {
                    const existing = data.existingCustomer;
                    setCustomerList((prev) =>
                        prev.some((c) => c.id === existing.id) ? prev : [existing, ...prev],
                    );
                }
                setCustomerError(data.error ?? "Không thể tạo khách hàng.");
                setIsCreatingCustomer(false);
                return;
            }

            const newC: SelectCustomer = {
                id: data.id,
                name: data.name ?? validation.data.name,
                phoneNormalized: data.phoneNormalized ?? null,
            };

            setCustomerList((prev) => [newC, ...prev]);
            setSelectedCustomerId(newC.id);
            setShowQuickAddCustomer(false);
            setNewCustomerName("");
            setNewCustomerPhone("");
            setCustomerSearch("");
            setIsCreatingCustomer(false);
        } catch {
            setCustomerError("Lỗi kết nối khi tạo khách hàng.");
            setIsCreatingCustomer(false);
        }
    }

    const packagePriceTotal =
        (selectedPackage?.priceVnd || 0) * selectedHutIds.length;
    const itemsPriceTotal = selectedItems.reduce(
        (sum, it) => sum + it.priceVnd * it.quantity,
        0,
    );
    const grandTotalPrice = packagePriceTotal + itemsPriceTotal;

    function handleSubmit(e: FormEvent) {
        e.preventDefault();
        if (isSubmitting) return;
        setFormError("");

        if (!selectedPackageId) {
            setFormError("Vui lòng chọn một gói câu.");
            return;
        }

        if (!selectedHutIds.length) {
            setFormError("Vui lòng chọn ít nhất một ô câu.");
            return;
        }

        if (checkInState && !checkInState.isValid) {
            setFormError(checkInState.errorMessage || "Giờ vào không hợp lệ. Vui lòng kiểm tra lại.");
            return;
        }

        // Nếu người dùng gõ tên/SĐT trùng khớp khách có sẵn mà chưa bấm chọn -> tự động gắn vào khách có sẵn để không tạo trùng
        if (!selectedCustomerId && exactMainDuplicate) {
            handleSelectExistingCustomer(exactMainDuplicate);
            toast.info(`Đã tự động chọn khách có sẵn: ${exactMainDuplicate.name}`);
        }

        const randomCode = Date.now().toString().slice(-6);
        setTempOrderCode(randomCode);
        setCashCustomerGives(grandTotalPrice);
        setSplitCashAmount("");
        setSplitBankAmount("");
        setTransferConfirmed(false);
        setAcknowledgedOvertime(false);
        setIsConfirmModalOpen(true);
    }

    async function handleStartPostpaidSession() {
        if (isSubmitting) return;
        setIsSubmitting(true);
        const loadingId = toast.loading("Đang bắt đầu phiên câu (Thu sau)...");

        try {
            const idempotencyKey = crypto.randomUUID();
            const response = await fetch("/api/fishing-sessions", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Idempotency-Key": idempotencyKey,
                },
                body: JSON.stringify({
                    customerId: selectedCustomerId || null,
                    ...((!selectedCustomerId && guestName.trim().length >= 2) ? {
                        customer: {
                            mode: "NEW",
                            name: guestName.trim(),
                            phone: guestPhone.trim() || null,
                        },
                    } : {}),
                    packageId: selectedPackageId,
                    hutIds: selectedHutIds,
                    paymentTiming: "POSTPAID",
                    paymentMode: "POSTPAID",
                    customStartAt:
                        checkInState?.isCustom && checkInState?.customStartAt
                            ? checkInState.customStartAt
                            : undefined,
                    items:
                        selectedItems.length > 0
                            ? selectedItems.map((it) => ({
                                  productId: it.productId,
                                  quantity: it.quantity,
                              }))
                            : undefined,
                }),
            });

            const result = (await response.json().catch(() => ({}))) as {
                ok?: boolean;
                id?: string;
                invoiceId?: string;
                startAt?: string;
                startTime?: string;
                plannedEndAt?: string;
                endTime?: string;
                data?: {
                    session?: {
                        id: string;
                        startTime: string;
                        endTime: string;
                    };
                    invoice?: {
                        id: string;
                    };
                };
                packageNameSnapshot?: string;
                packagePriceVndSnapshot?: number;
                packageDurationMinutesSnapshot?: number;
                customer?: { name?: string; phoneNormalized?: string | null } | null;
                error?: string | { code?: string; message?: string };
                code?: string;
                requestId?: string;
            };

            const resolvedSessionId = result.id || result.data?.session?.id;
            const resolvedStartTime =
                result.startTime ||
                result.startAt ||
                result.data?.session?.startTime;
            const resolvedEndTime =
                result.endTime ||
                result.plannedEndAt ||
                result.data?.session?.endTime;

            if (
                !response.ok ||
                !resolvedSessionId ||
                !resolvedStartTime
            ) {
                toast.dismiss(loadingId);
                const errorText =
                    typeof result.error === "object" && result.error !== null
                        ? result.error.message
                        : result.error;
                if (response.status === 409 || result.code === "SPOT_OCCUPIED") {
                    const msg = errorText ?? "Ô câu đã có khách đang câu.";
                    setFormError(msg);
                    toast.error(msg);
                    await refreshHuts();
                } else {
                    const reqIdInfo = result.requestId
                        ? ` (Mã: ${result.requestId})`
                        : "";
                    const msg = (errorText ?? "Không thể mở phiên câu.") + reqIdInfo;
                    setFormError(msg);
                    toast.error(msg);
                }
                setIsSubmitting(false);
                return;
            }

            const selectedHutsInfo = hutList
                .filter((h) => selectedHutIds.includes(h.id))
                .map((h) => ({ name: h.name, areaName: h.area.name }));

            const ticketItems = selectedItems.map((it) => ({
                name: it.name,
                quantity: it.quantity,
                unitPrice: it.priceVnd,
                totalVnd: it.priceVnd * it.quantity,
            }));

            const ticketData: CreatedSessionTicket = {
                sessionId: resolvedSessionId,
                ticketCode: `#${resolvedSessionId.slice(0, 8).toUpperCase()}`,
                lakeName: lakeName || "HỒ CÂU KIM THÔNG",
                huts: selectedHutsInfo,
                packageName:
                    selectedPackage?.name ||
                    result.packageNameSnapshot ||
                    "Gói câu",
                packagePriceVnd: packagePriceTotal,
                durationMinutes:
                    selectedPackage?.durationMinutes ||
                    result.packageDurationMinutesSnapshot ||
                    0,
                customerName:
                    selectedCustomer?.name ||
                    result.customer?.name ||
                    (guestName.trim().length >= 2 ? guestName.trim() : null) ||
                    "Khách lẻ",
                customerPhone:
                    selectedCustomer?.phoneNormalized ||
                    result.customer?.phoneNormalized ||
                    null,
                startAt: resolvedStartTime,
                plannedEndAt: resolvedEndTime || null,
                cashierName: cashierName || "Thu ngân",
                note: note.trim() || null,
                items: ticketItems.length > 0 ? ticketItems : undefined,
            };

            clearDraft();
            setGuestName("");
            setGuestPhone("");
            setIsConfirmModalOpen(false);
            setIsSubmitting(false);
            toast.dismiss(loadingId);
            toast.success("Bắt đầu ca câu thành công (Thu sau)!");

            // In ra vé câu tự động mà không cần hỏi
            printSessionTicket(
                    {
                        sessionId: ticketData.sessionId,
                        ticketCode: ticketData.ticketCode,
                        lakeName: ticketData.lakeName,
                        huts: ticketData.huts,
                        packageName: ticketData.packageName,
                        packagePriceVnd: ticketData.packagePriceVnd,
                        durationMinutes: ticketData.durationMinutes,
                        customerName: ticketData.customerName,
                        customerPhone: ticketData.customerPhone,
                        startAt: ticketData.startAt,
                        plannedEndAt: ticketData.plannedEndAt,
                        cashierName: ticketData.cashierName,
                        note: ticketData.note,
                        items: ticketData.items,
                        paymentTiming: "POSTPAID",
                        balanceDueVnd: grandTotalPrice,
                        prepaidAmountVnd: 0,
                    },
                    { manual: false, jobId: `open-session-${ticketData.sessionId}` },
                ).then((result: PrintResult) => {
                    if (!result.success) toast.error(result.error || "Đã tạo ca câu, nhưng chưa in được vé. Có thể in lại trong chi tiết ca.");
                }).catch(() => toast.error("Đã tạo ca câu, nhưng chưa in được vé."));

            setTimeout(() => {
                router.push("/sessions");
                router.refresh();
            }, 600);
        } catch {
            toast.dismiss(loadingId);
            const msg = "Đã có lỗi xảy ra khi mở phiên câu.";
            setFormError(msg);
            toast.error(msg);
            setIsSubmitting(false);
        }
    }

    async function handleConfirmPrepaidPayment() {
        if (isSubmitting) return;

        // Validation based on chosen payment method
        if (paymentMethodChoice === "CASH") {
            const given =
                typeof cashCustomerGives === "number"
                    ? cashCustomerGives
                    : Number(cashCustomerGives);
            if (isNaN(given) || given < grandTotalPrice) {
                toast.error("Số tiền khách đưa chưa đủ để thanh toán vé câu.");
                return;
            }
        } else if (
            paymentMethodChoice === "BANK_TRANSFER" ||
            paymentMethodChoice === "VIETQR"
        ) {
            if (!transferConfirmed) {
                toast.error("Vui lòng tích xác nhận đã nhận đủ tiền chuyển khoản.");
                return;
            }
        } else if (paymentMethodChoice === "SPLIT") {
            const cashPart = Number(splitCashAmount) || 0;
            const bankPart = Number(splitBankAmount) || 0;
            if (cashPart + bankPart !== grandTotalPrice) {
                toast.error(
                    `Tổng số tiền kết hợp (${formatPrice(
                        cashPart + bankPart,
                    )}) phải bằng tổng hóa đơn (${formatPrice(grandTotalPrice)}).`,
                );
                return;
            }
        }

        setIsSubmitting(true);
        const loadingId = toast.loading("Đang ghi nhận thanh toán & Bắt đầu ca câu...");

        const paymentsPayload: Array<{
            method: "CASH" | "BANK_TRANSFER";
            amountVnd: number;
            reference?: string;
        }> = [];

        if (paymentMethodChoice === "CASH") {
            paymentsPayload.push({
                method: "CASH",
                amountVnd: grandTotalPrice,
            });
        } else if (
            paymentMethodChoice === "BANK_TRANSFER" ||
            paymentMethodChoice === "VIETQR"
        ) {
            paymentsPayload.push({
                method: "BANK_TRANSFER",
                amountVnd: grandTotalPrice,
                reference: tempOrderCode ? `VECAU_${tempOrderCode}` : undefined,
            });
        } else if (paymentMethodChoice === "SPLIT") {
            const cashPart = Number(splitCashAmount) || 0;
            const bankPart = Number(splitBankAmount) || 0;
            if (cashPart > 0) {
                paymentsPayload.push({
                    method: "CASH",
                    amountVnd: cashPart,
                });
            }
            if (bankPart > 0) {
                paymentsPayload.push({
                    method: "BANK_TRANSFER",
                    amountVnd: bankPart,
                    reference: tempOrderCode ? `VECAU_${tempOrderCode}` : undefined,
                });
            }
        }

        try {
            const idempotencyKey = crypto.randomUUID();
            const response = await fetch("/api/fishing-sessions", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Idempotency-Key": idempotencyKey,
                },
                body: JSON.stringify({
                    customerId: selectedCustomerId || null,
                    ...((!selectedCustomerId && guestName.trim().length >= 2) ? {
                        customer: {
                            mode: "NEW",
                            name: guestName.trim(),
                            phone: guestPhone.trim() || null,
                        },
                    } : {}),
                    packageId: selectedPackageId,
                    hutIds: selectedHutIds,
                    paymentTiming: "PREPAID",
                    paymentMode: "PREPAID",
                    customStartAt:
                        checkInState?.isCustom && checkInState?.customStartAt
                            ? checkInState.customStartAt
                            : undefined,
                    payments: paymentsPayload,
                    items:
                        selectedItems.length > 0
                            ? selectedItems.map((it) => ({
                                  productId: it.productId,
                                  quantity: it.quantity,
                              }))
                            : undefined,
                }),
            });

            const result = (await response.json().catch(() => ({}))) as {
                ok?: boolean;
                id?: string;
                invoiceId?: string;
                startAt?: string;
                startTime?: string;
                plannedEndAt?: string;
                endTime?: string;
                data?: {
                    session?: {
                        id: string;
                        startTime: string;
                        endTime: string;
                    };
                    invoice?: {
                        id: string;
                    };
                };
                packageNameSnapshot?: string;
                packagePriceVndSnapshot?: number;
                packageDurationMinutesSnapshot?: number;
                customer?: { name?: string; phoneNormalized?: string | null } | null;
                error?: string | { code?: string; message?: string };
                code?: string;
                requestId?: string;
            };

            const resolvedSessionId = result.id || result.data?.session?.id;
            const resolvedStartTime =
                result.startTime ||
                result.startAt ||
                result.data?.session?.startTime;
            const resolvedEndTime =
                result.endTime ||
                result.plannedEndAt ||
                result.data?.session?.endTime;

            if (
                !response.ok ||
                !resolvedSessionId ||
                !resolvedStartTime
            ) {
                toast.dismiss(loadingId);
                const errorText =
                    typeof result.error === "object" && result.error !== null
                        ? result.error.message
                        : result.error;
                if (response.status === 409 || result.code === "SPOT_OCCUPIED") {
                    const msg = errorText ?? "Ô câu đã có khách đang câu.";
                    setFormError(msg);
                    toast.error(msg);
                    await refreshHuts();
                } else {
                    const reqIdInfo = result.requestId
                        ? ` (Mã: ${result.requestId})`
                        : "";
                    const msg =
                        (errorText ?? "Không thể hoàn tất thanh toán và mở phiên.") +
                        reqIdInfo;
                    setFormError(msg);
                    toast.error(msg);
                }
                setIsSubmitting(false);
                return;
            }

            const selectedHutsInfo = hutList
                .filter((h) => selectedHutIds.includes(h.id))
                .map((h) => ({ name: h.name, areaName: h.area.name }));

            const ticketItems = selectedItems.map((it) => ({
                name: it.name,
                quantity: it.quantity,
                unitPrice: it.priceVnd,
                totalVnd: it.priceVnd * it.quantity,
            }));

            const ticketData: CreatedSessionTicket = {
                sessionId: resolvedSessionId,
                ticketCode: `#${resolvedSessionId.slice(0, 8).toUpperCase()}`,
                lakeName: lakeName || "HỒ CÂU KIM THÔNG",
                huts: selectedHutsInfo,
                packageName:
                    selectedPackage?.name ||
                    result.packageNameSnapshot ||
                    "Gói câu",
                packagePriceVnd: packagePriceTotal,
                durationMinutes:
                    selectedPackage?.durationMinutes ||
                    result.packageDurationMinutesSnapshot ||
                    0,
                customerName:
                    selectedCustomer?.name ||
                    result.customer?.name ||
                    (guestName.trim().length >= 2 ? guestName.trim() : null) ||
                    "Khách lẻ",
                customerPhone:
                    selectedCustomer?.phoneNormalized ||
                    result.customer?.phoneNormalized ||
                    null,
                startAt: resolvedStartTime,
                plannedEndAt: resolvedEndTime || null,
                cashierName: cashierName || "Thu ngân",
                note: note.trim() || null,
                items: ticketItems.length > 0 ? ticketItems : undefined,
            };

            clearDraft();
            setGuestName("");
            setGuestPhone("");
            setIsCheckoutModalOpen(false);
            setIsConfirmModalOpen(false);
            setIsSubmitting(false);
            toast.dismiss(loadingId);
            toast.success("Thanh toán thành công & Bắt đầu ca câu!");

            // In ra vé câu tự động mà không cần hỏi
            try {
                void (async () => {
                    const printResult = await printSessionTicket(
                        {
                            sessionId: ticketData.sessionId,
                            ticketCode: ticketData.ticketCode,
                            lakeName: ticketData.lakeName,
                            huts: ticketData.huts,
                            packageName: ticketData.packageName,
                            packagePriceVnd: ticketData.packagePriceVnd,
                            durationMinutes: ticketData.durationMinutes,
                            customerName: ticketData.customerName,
                            customerPhone: ticketData.customerPhone,
                            startAt: ticketData.startAt,
                            plannedEndAt: ticketData.plannedEndAt,
                            cashierName: ticketData.cashierName,
                            note: ticketData.note,
                            items: ticketData.items,
                            paymentTiming: "PREPAID",
                            prepaidAmountVnd: grandTotalPrice,
                            balanceDueVnd: 0,
                            paymentMethod: paymentMethodChoice === "VIETQR" ? "BANK_TRANSFER" : paymentMethodChoice === "SPLIT" ? "CASH" : paymentMethodChoice,
                        },
                        { manual: false, jobId: `open-session-${ticketData.sessionId}` },
                    );
                    if (printResult.success) toast.success("Đã gửi vé đến máy in!");
                    else toast.error(printResult.error || "Thanh toán đã ghi nhận, nhưng chưa in được vé. Có thể in lại trong chi tiết ca.");
                })();
            } catch (err: unknown) {
                console.error("Print prepaid ticket failed:", err);
                toast.error("Thanh toán thành công, in bill thất bại. Bạn có thể in lại trong chi tiết ca câu.");
            }

            // Navigate back to session list
            setTimeout(() => {
                router.push("/sessions");
                router.refresh();
            }, 800);
        } catch {
            toast.dismiss(loadingId);
            const msg = "Đã xảy ra lỗi kết nối khi xử lý thanh toán thu trước.";
            setFormError(msg);
            toast.error(msg);
            setIsSubmitting(false);
        }
    }

    // Group huts by area
    const hutsByArea = useMemo(() => {
        const map = new Map<
            string,
            { areaName: string; huts: SelectHut[] }
        >();
        for (const hut of hutList) {
            const areaId = hut.area?.id || "default-area";
            const areaName = hut.area?.name || "Khu chính";
            const existing = map.get(areaId);
            if (existing) {
                existing.huts.push(hut);
            } else {
                map.set(areaId, {
                    areaName,
                    huts: [hut],
                });
            }
        }
        return map;
    }, [hutList]);

    if (initialCustomerId && !initialCustomer) {
        return <div className="space-y-3">
            <InlineAlert type="error" message="Khách hàng này không còn trong danh bạ của hồ. Vui lòng chọn lại khách trước khi tạo vé." />
            <Link href="/customers" className="inline-flex min-h-11 items-center font-bold text-emerald-800 underline">Về danh bạ khách hàng</Link>
        </div>;
    }

    return (
        <>
            <form onSubmit={handleSubmit} className="space-y-4">
            {reconnectNotice && (
                <InlineAlert type="info" message={reconnectNotice} />
            )}

            {isDraftRestored && (
                <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <span className="flex items-center gap-1.5 font-medium">
                        <span>📝</span> Đã khôi phục thông tin vé đang soạn dở
                    </span>
                    <button
                        type="button"
                        onClick={handleDiscardDraft}
                        className="text-xs font-bold text-amber-900 underline hover:text-amber-950 cursor-pointer"
                    >
                        Xóa nháp
                    </button>
                </div>
            )}


            {/* 1. KHÁCH HÀNG */}
            <Card className="space-y-2.5 bg-white border-[#E3E8E3] rounded-2xl shadow-xs p-3.5">
                <div className="flex items-center justify-between">
                    <span className="section-title">1. Khách hàng</span>
                </div>
                <p className="text-[11px] text-slate-500 font-serif -mt-1">
                    👉 Tìm tên hoặc số điện thoại nếu là khách quen. Nếu là khách lẻ vãng lai có thể để trống và bấm sang bước 2.
                </p>

                {/* Customer Selection or Single-line Integrated Search */}
                {selectedCustomerId ? (
                    <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-[#F0FDF4] p-3 shadow-2xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#DCFCE7] text-[#16A34A] font-bold text-xs shrink-0">
                                👤
                            </div>
                            <div className="min-w-0">
                                <p className="text-xs font-bold text-[#0F172A] truncate">
                                    {selectedCustomer?.name}
                                </p>
                                {selectedCustomer?.phoneNormalized && (
                                    <p className="text-[11px] text-[#16A34A] font-mono">
                                        {selectedCustomer.phoneNormalized}
                                    </p>
                                )}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                setSelectedCustomerId(null);
                                setCustomerSearch("");
                                setGuestName("");
                            }}
                            className="text-xs font-semibold text-slate-500 hover:text-rose-600 transition-colors cursor-pointer px-2.5 py-1 rounded-lg hover:bg-white shrink-0 ml-2"
                        >
                            Đổi khách
                        </button>
                    </div>
                ) : (
                    <div ref={customerBoxRef} className="space-y-2">
                        <div className="relative">
                            <Input
                                placeholder="Bấm chọn hoặc nhập tên / số điện thoại khách..."
                                value={customerSearch}
                                onFocus={() => setIsCustomerDropdownOpen(true)}
                                onClick={() => setIsCustomerDropdownOpen(true)}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    setCustomerSearch(val);
                                    setGuestName(val);
                                    setIsCustomerDropdownOpen(true);
                                }}
                                className="pr-8"
                            />
                            {customerSearch && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setCustomerSearch("");
                                        setGuestName("");
                                        setIsCustomerDropdownOpen(false);
                                    }}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer text-xs"
                                >
                                    ✕
                                </button>
                            )}
                        </div>

                        {/* Cảnh báo trùng tên / SĐT ngay lập tức + nút chọn nhanh 1 chạm */}
                        {exactMainDuplicate && (
                            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs">
                                <div className="min-w-0">
                                    <p className="font-bold text-amber-900 truncate">
                                        ⚠️ Khách &ldquo;{exactMainDuplicate.name}&rdquo; đã có sẵn
                                    </p>
                                    <p className="text-[11px] text-amber-700 font-mono">
                                        {exactMainDuplicate.phoneNormalized || "Không trùng tên — bấm để chọn khách này"}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => handleSelectExistingCustomer(exactMainDuplicate)}
                                    className="shrink-0 rounded-lg bg-[#16A34A] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] cursor-pointer active:scale-95"
                                >
                                    Chọn ngay
                                </button>
                            </div>
                        )}

                        {/* Autocomplete dropdown for existing customers */}
                        {filteredCustomers.length > 0 && !showQuickAddCustomer && (
                            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white overflow-hidden shadow-md max-h-56 overflow-y-auto">
                                {!customerSearch.trim() && (
                                    <div className="bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 flex items-center justify-between">
                                        <span>Khách hàng trong danh bạ ({customerList.length})</span>
                                        <button
                                            type="button"
                                            onClick={() => setIsCustomerDropdownOpen(false)}
                                            className="text-slate-400 hover:text-slate-600 cursor-pointer"
                                        >
                                            Đóng
                                        </button>
                                    </div>
                                )}
                                {filteredCustomers.map((c) => {
                                    const isExact = exactMainDuplicate?.id === c.id;
                                    return (
                                        <button
                                            key={c.id}
                                            type="button"
                                            onClick={() => handleSelectExistingCustomer(c)}
                                            className={`w-full text-left cursor-pointer p-2.5 text-xs hover:bg-[#F0FDF4] flex items-center justify-between transition-colors ${
                                                isExact ? "bg-[#F0FDF4]" : ""
                                            }`}
                                        >
                                            <div className="flex items-center gap-2 min-w-0">
                                                <span className="text-slate-400 shrink-0">👤</span>
                                                <span className="font-bold text-[#0F172A] truncate">{c.name}</span>
                                                {isExact && (
                                                    <span className="shrink-0 rounded-full bg-[#DCFCE7] px-2 py-0.5 text-[10px] font-bold text-[#15803D]">
                                                        Đã có sẵn
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-[#16A34A] font-mono font-semibold shrink-0 ml-2">
                                                {c.phoneNormalized ?? "—"}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* Underneath: quick add toggle */}
                        {!showQuickAddCustomer ? (
                            <div className="flex items-center justify-between pt-0.5 px-0.5">
                                <span className="text-[11px] text-slate-400 italic">
                                    {exactMainDuplicate
                                        ? "Tên đã tồn tại — sẽ tự chọn khách có sẵn"
                                        : customerSearch.trim()
                                          ? "Tên sẽ được ghi nhận vào vé"
                                          : "Khách lẻ tự do"}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setShowQuickAddCustomer(true);
                                        setIsCustomerDropdownOpen(false);
                                        setCustomerError("");
                                        if (customerSearch.trim()) {
                                            const digitsOnly = customerSearch.replace(/[\s+().-]/g, "");
                                            if (/^\d{4,}$/.test(digitsOnly)) {
                                                setNewCustomerPhone(customerSearch.trim());
                                                setQuickAddFocusField("phone");
                                            } else {
                                                setNewCustomerName(customerSearch.trim());
                                                setQuickAddFocusField("name");
                                            }
                                        }
                                    }}
                                    className="text-[11px] font-bold text-[#16A34A] hover:underline cursor-pointer inline-flex items-center gap-1"
                                >
                                    <span>＋</span>
                                    <span>Thêm khách mới vào danh bạ</span>
                                </button>
                            </div>
                        ) : (
                            <div className="rounded-xl border border-emerald-200 bg-[#F0FDF4] p-3 space-y-2">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs font-bold text-[#16A34A]">Lưu vào danh bạ khách:</span>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowQuickAddCustomer(false);
                                            setQuickAddFocusField(null);
                                            setCustomerError("");
                                        }}
                                        className="text-slate-400 hover:text-slate-600 text-xs cursor-pointer"
                                    >
                                        Đóng ✕
                                    </button>
                                </div>
                                {customerError && <InlineAlert type="error" message={customerError} />}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <Input
                                        placeholder="Họ và tên khách *"
                                        value={newCustomerName}
                                        onFocus={() => setQuickAddFocusField("name")}
                                        onClick={() => setQuickAddFocusField("name")}
                                        onChange={(e) => {
                                            setNewCustomerName(e.target.value);
                                            setQuickAddFocusField("name");
                                            setCustomerError("");
                                        }}
                                    />
                                    <Input
                                        placeholder="Số điện thoại..."
                                        value={newCustomerPhone}
                                        onFocus={() => setQuickAddFocusField("phone")}
                                        onClick={() => setQuickAddFocusField("phone")}
                                        onChange={(e) => {
                                            setNewCustomerPhone(e.target.value);
                                            setQuickAddFocusField("phone");
                                            setCustomerError("");
                                        }}
                                        type="tel"
                                    />
                                </div>

                                {/* Nếu trùng tên hoặc SĐT trong form thêm nhanh -> hiện ngay khách có sẵn để chọn */}
                                {exactQuickAddDuplicate && (
                                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs">
                                        <div className="min-w-0">
                                            <p className="font-bold text-amber-900 truncate">
                                                ⚠️ Đã có khách &ldquo;{exactQuickAddDuplicate.name}&rdquo;
                                            </p>
                                            <p className="text-[11px] text-amber-700 font-mono">
                                                {exactQuickAddDuplicate.phoneNormalized || "Không thể tạo trùng tên — hãy chọn khách này"}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => handleSelectExistingCustomer(exactQuickAddDuplicate)}
                                            className="shrink-0 rounded-lg bg-[#16A34A] px-2.5 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] cursor-pointer"
                                        >
                                            Chọn khách này
                                        </button>
                                    </div>
                                )}

                                {/* Danh sách xổ xuống tự động tìm kiếm khi bấm vào Tên hoặc SĐT */}
                                {quickAddFilteredCustomers.length > 0 && (
                                    <div className="divide-y divide-slate-100 rounded-lg border border-emerald-200 bg-white overflow-hidden shadow-xs max-h-44 overflow-y-auto">
                                        <div className="bg-emerald-50/70 px-2.5 py-1 text-[10px] font-bold text-emerald-800 flex items-center justify-between">
                                            <span>Khách có sẵn tương ứng (bấm để chọn nhanh):</span>
                                            <button
                                                type="button"
                                                onClick={() => setQuickAddFocusField(null)}
                                                className="text-slate-400 hover:text-slate-600 cursor-pointer"
                                            >
                                                Ẩn
                                            </button>
                                        </div>
                                        {quickAddFilteredCustomers.map((c) => (
                                            <button
                                                key={c.id}
                                                type="button"
                                                onClick={() => handleSelectExistingCustomer(c)}
                                                className="w-full text-left cursor-pointer px-2.5 py-2 text-xs hover:bg-[#F0FDF4] flex items-center justify-between transition-colors"
                                            >
                                                <span className="font-bold text-[#0F172A] truncate">👤 {c.name}</span>
                                                <span className="text-[#16A34A] font-mono font-semibold shrink-0 ml-2">
                                                    {c.phoneNormalized ?? "—"}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                )}

                                <div className="flex justify-end gap-2 pt-1">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="primary"
                                        disabled={Boolean(exactQuickAddDuplicate)}
                                        isLoading={isCreatingCustomer}
                                        loadingText="Đang lưu…"
                                        onClick={handleQuickCreateCustomer}
                                    >
                                        Lưu khách hàng
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </Card>

            {/* 2. CHỌN Ô CÂU */}
            <Card className="space-y-3 bg-white border-[#E3E8E3] rounded-2xl shadow-xs">
                <div>
                    <div className="flex items-center justify-between">
                        <span className="section-title">2. Chọn ô câu <span className="text-rose-500">*</span></span>
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-[#246B38]">
                                {selectedHutIds.length > 0
                                    ? `Đã chọn ${selectedHutIds.length} ô`
                                    : `Còn ${availableHuts.length} ô trống`}
                            </span>
                            <button
                                type="button"
                                onClick={() => setIsHutSheetOpen(true)}
                                className="inline-flex items-center gap-1 rounded-xl bg-[#E8F3E5] px-2.5 py-1 text-xs font-bold text-[#246B38] border border-[#D1E5CE] hover:bg-[#DDF0D8] transition-colors cursor-pointer"
                            >
                                <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                                </svg>
                                <span>Thêm ô câu</span>
                            </button>
                        </div>
                    </div>
                    <p className="text-[11px] text-slate-500 font-serif mt-1">
                        👉 Ô màu trắng/xanh lá là ô trống sẵn sàng đón khách. Ô màu xám là đang có người câu.
                    </p>
                </div>

                {/* Dải Chips hiển thị các ô đã chọn kèm nút Thùng rác xóa nhanh */}
                {selectedHutIds.length > 0 && (
                    <div className="rounded-xl border border-[#D1E5CE] bg-[#F7FAF6] p-2.5 space-y-1.5">
                        <div className="text-[11px] font-semibold text-[#66716A] uppercase tracking-wide">
                            Ô đang chọn ({selectedHutIds.length}):
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {selectedHutIds.map((id) => {
                                const h = hutList.find((item) => item.id === id);
                                if (!h) return null;
                                return (
                                    <span
                                        key={id}
                                        className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-[#4F9D5A] pl-2.5 pr-1.5 py-1 text-xs font-bold text-[#17201A] shadow-2xs"
                                    >
                                        <span>{h.name}</span>
                                        <button
                                            type="button"
                                            title="Bỏ chọn ô này khỏi vé"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setSelectedHutIds((prev) => prev.filter((item) => item !== id));
                                            }}
                                            className="text-slate-400 hover:text-slate-700 p-0.5 rounded cursor-pointer transition-colors"
                                        >
                                            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                            </svg>
                                        </button>
                                    </span>
                                );
                            })}
                        </div>
                    </div>
                )}

                {hutList.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#CCD5CA] p-4 text-center space-y-2">
                        <p className="text-xs text-[#66716A]">Chưa có ô câu nào trong hồ.</p>
                        <button
                            type="button"
                            onClick={() => setIsHutSheetOpen(true)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#4F9D5A] px-3 py-1.5 text-xs font-bold text-white shadow-2xs cursor-pointer hover:bg-[#3E8047]"
                        >
                            + Thêm ô câu đầu tiên
                        </button>
                    </div>
                ) : (
                    <div className="space-y-3">
                        {Array.from(hutsByArea.entries()).map(
                            ([areaId, { areaName, huts: areaHuts }]) => (
                                <div key={areaId} className="space-y-1.5">
                                    <p className="text-[11px] font-semibold text-[#66716A] uppercase tracking-wide">
                                        {areaName}
                                    </p>
                                    <div className="grid grid-cols-3 xs:grid-cols-4 sm:grid-cols-5 md:grid-cols-6 gap-2 sm:gap-2.5">
                                        {areaHuts.map((h) => {
                                            const isOccupied =
                                                h.currentSessionId !== null;
                                            const isSelected =
                                                selectedHutIds.includes(h.id);

                                            return (
                                                <button
                                                    key={h.id}
                                                    type="button"
                                                    disabled={isOccupied}
                                                    onClick={() =>
                                                        toggleHut(h.id)
                                                    }
                                                    className={`min-h-14 h-14 sm:h-16 rounded-2xl text-xs sm:text-sm font-extrabold transition-all flex flex-col items-center justify-center cursor-pointer px-1.5 shadow-2xs select-none ${
                                                        isSelected
                                                            ? "bg-[#16A34A] text-white border-2 border-[#15803D] ring-2 ring-[#16A34A]/30 hut-selected-outdoor shadow-xs active:scale-95"
                                                            : isOccupied
                                                              ? "bg-slate-200 text-slate-500 border-2 border-slate-300 opacity-70 cursor-not-allowed hut-occupied-outdoor"
                                                              : "bg-white border-2 border-[#16A34A]/80 text-[#0F172A] hover:bg-[#F0FDF4] hover:border-[#16A34A] active:scale-95 hut-available-outdoor"
                                                    }`}
                                                    aria-label={`${h.name} - ${isOccupied ? "Đang có khách" : isSelected ? "Đang chọn" : "Còn trống"}`}
                                                >
                                                    <span className="truncate w-full text-center leading-tight font-black tracking-tight">{h.name}</span>
                                                    {isOccupied ? (
                                                        <span className="text-[9px] font-bold text-slate-600 leading-none mt-1">
                                                             CÓ KHÁCH
                                                        </span>
                                                    ) : isSelected ? (
                                                        <span className="text-[9px] font-bold text-emerald-100 leading-none mt-1">
                                                            ✓ ĐÃ CHỌN
                                                        </span>
                                                    ) : (
                                                        <span className="text-[9px] font-bold text-[#16A34A] leading-none mt-1">
                                                            TRỐNG
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            ),
                        )}
                    </div>
                )}

                {/* ── Khung Mở Vé Nhanh (1 Chạm) khi đã chọn ô câu ── */}
                {selectedHutIds.length > 0 && (
                    <div className="mt-3 rounded-2xl border-2 border-[#16A34A] bg-linear-to-r from-[#F0FDF4] via-white to-[#F0FDF4] p-3.5 sm:p-4 space-y-2.5 shadow-md">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#16A34A] text-white text-xs font-black">
                                    ⚡
                                </span>
                                <span className="text-xs font-black uppercase tracking-wide text-[#0F172A]">
                                    Mở vé nhanh 1 chạm (Tính giờ ngay)
                                </span>
                            </div>
                            <span className="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-[#DCFCE7] text-[#16A34A] border border-[#BBF7D0]">
                                {selectedHutIds.length} ô đang chọn
                            </span>
                        </div>

                        <div className="text-xs text-slate-700 space-y-1">
                            <p className="font-medium">
                                Ô số: <strong className="text-slate-900 font-extrabold">{hutList.filter((h) => selectedHutIds.includes(h.id)).map((h) => h.name).join(", ")}</strong>
                            </p>
                            <p className="text-slate-600">
                                Gói áp dụng: <strong className="text-[#16A34A] font-extrabold">{packageList.find((p) => p.id === selectedPackageId)?.name || packageList[0]?.name || "Chưa có gói"}</strong>
                                {" · "}
                                Thời lượng: <strong className="text-slate-800">{formatDuration(packageList.find((p) => p.id === selectedPackageId)?.durationMinutes || packageList[0]?.durationMinutes || 0)}</strong>
                                {" · "}
                                Tạm tính: <strong className="font-mono font-extrabold text-[#16A34A]">{formatPrice((packageList.find((p) => p.id === selectedPackageId)?.priceVnd || packageList[0]?.priceVnd || 0) * selectedHutIds.length)}</strong>
                            </p>
                        </div>

                        {/* Nút Mở Vé Nhanh: Chiều cao chuẩn 56px-64px cho ngón tay ướt/thính */}
                        <button
                            type="button"
                            disabled={isSubmitting || isQuickOpening || !isOnline}
                            onClick={handleQuickOpen}
                            className="w-full min-h-14.5 h-15 sm:h-16 rounded-2xl bg-[#16A34A] hover:bg-[#15803D] active:bg-[#166534] text-white font-extrabold text-sm sm:text-base flex items-center justify-between px-4 sm:px-5 shadow-lg shadow-emerald-700/25 active:scale-[0.98] transition-all cursor-pointer disabled:opacity-50 disabled:pointer-events-none border-2 border-[#15803D]"
                        >
                            <div className="flex items-center gap-2.5 min-w-0">
                                <span className="text-2xl shrink-0">⚡</span>
                                <div className="text-left min-w-0">
                                    <div className="font-black uppercase tracking-wide leading-tight truncate">
                                        {isQuickOpening ? "ĐANG MỞ VÉ & TÍNH GIỜ…" : "MỞ VÉ NHANH NGAY"}
                                    </div>
                                    <div className="text-[11px] font-semibold text-emerald-100 leading-tight truncate">
                                        Không cần điền tên · Thu sau · Tính giờ tức thì
                                    </div>
                                </div>
                            </div>
                            <span className="inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-xs sm:text-sm font-black text-[#16A34A] shrink-0 shadow-2xs">
                                <span>Bắt đầu</span>
                                <span>➔</span>
                            </span>
                        </button>
                    </div>
                )}
            </Card>

            {/* 3. CHỌN GÓI CÂU */}
            <Card className="space-y-3 bg-white border-[#E3E8E3] rounded-2xl shadow-xs">
                <div>
                    <div className="flex items-center justify-between">
                        <span className="section-title">3. Chọn gói câu <span className="text-rose-500">*</span></span>
                        <button
                            type="button"
                            onClick={() => setIsPackageSheetOpen(true)}
                            className="inline-flex items-center gap-1 rounded-xl bg-[#DCFCE7] px-2.5 py-1 text-xs font-bold text-[#16A34A] border border-[#BBF7D0] hover:bg-emerald-100 transition-colors cursor-pointer"
                        >
                            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                            </svg>
                            <span>Tạo nhanh gói</span>
                        </button>
                    </div>
                    <p className="text-[11px] text-slate-500 font-serif mt-1">
                        👉 Chạm vào gói câu khách chọn. Giờ câu và số tiền sẽ được tự động áp dụng.
                    </p>
                </div>

                {packageList.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#CCD5CA] p-4 text-center space-y-2">
                        <p className="text-xs text-[#66716A]">Chưa có gói câu nào được cấu hình.</p>
                        <button
                            type="button"
                            onClick={() => setIsPackageSheetOpen(true)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#16A34A] px-3.5 py-2 text-xs font-bold text-white shadow-2xs cursor-pointer hover:bg-[#15803D]"
                        >
                            + Tạo nhanh gói câu
                        </button>
                    </div>
                ) : (
                    <div className="space-y-2">
                        {packageList.map((p) => {
                            const isSelected = selectedPackageId === p.id;
                            return (
                                <div
                                    key={p.id}
                                    onClick={() => setSelectedPackageId(p.id)}
                                    className={`cursor-pointer min-h-14.5 sm:min-h-16 rounded-2xl border-2 p-3.5 sm:p-4 flex items-center justify-between transition-all select-none active:scale-[0.99] ${
                                        isSelected
                                            ? "border-[#16A34A] bg-[#F0FDF4] shadow-xs ring-2 ring-[#16A34A]/20"
                                            : "border-[#E3E8E3] bg-white hover:bg-[#F7F9F5] hover:border-slate-300"
                                    }`}
                                    role="radio"
                                    aria-checked={isSelected}
                                >
                                    <div className="flex items-center gap-3">
                                        <div
                                            className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                                                isSelected
                                                    ? "border-[#16A34A] bg-[#16A34A]"
                                                    : "border-slate-300 bg-white"
                                            }`}
                                        >
                                            {isSelected && (
                                                <div className="h-2 w-2 rounded-full bg-white" />
                                            )}
                                        </div>
                                        <div>
                                            <p className="text-xs sm:text-sm font-extrabold text-[#0F172A] leading-tight">
                                                {p.name}
                                            </p>
                                            <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                                                Thời lượng: <span className="font-bold text-[#0F172A]">{formatDuration(p.durationMinutes)}</span>
                                            </p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-xs sm:text-sm font-black font-mono text-[#16A34A] tabular-nums">
                                            {formatPrice(p.priceVnd)}
                                        </span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Card>

            {/* 4. GIỜ VÀO TÙY CHỌN & XEM TRƯỚC THỜI GIAN CA CÂU */}
            <CheckInTimeSection
                durationMinutes={selectedPackage?.durationMinutes || 0}
                packageName={selectedPackage?.name}
                overtimeHourlyVnd={
                    selectedPackage && "overtimeHourlyVnd" in selectedPackage
                        ? Number((selectedPackage as { overtimeHourlyVnd?: number }).overtimeHourlyVnd) || 50000
                        : 50000
                }
                hutCount={selectedHutIds.length || 1}
                onStateChange={setCheckInState}
            />

            {/* 5. SẢN PHẨM / DỊCH VỤ DÙNG KÈM */}
            <Card className="space-y-3 bg-white border-[#E3E8E3] rounded-2xl shadow-xs">
                <div className="flex items-center justify-between">
                    <span className="section-title">5. Sản phẩm / Dịch vụ bán kèm</span>
                    <button
                        type="button"
                        onClick={() => setIsProductSheetOpen(true)}
                        className="inline-flex items-center gap-1 rounded-xl bg-[#E8F3E5] px-2.5 py-1 text-xs font-bold text-[#246B38] border border-[#D1E5CE] hover:bg-[#DDF0D8] transition-colors cursor-pointer"
                    >
                        <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                        </svg>
                        <span>Thêm sản phẩm mới</span>
                    </button>
                </div>

                {productList.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#CCD5CA] p-4 text-center space-y-2.5 bg-[#FAFCF9]">
                        <p className="text-xs text-[#66716A]">Chưa có sản phẩm / dịch vụ nào trong kho.</p>
                        <button
                            type="button"
                            onClick={() => setIsProductSheetOpen(true)}
                            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#388E3C] px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#2E7D32] transition-colors cursor-pointer"
                        >
                            + Thêm sản phẩm đầu tiên (Nước suối, Mồi câu...)
                        </button>
                    </div>
                ) : (
                    <div className="space-y-2">
                        {/* Selected items list */}
                        {selectedItems.length > 0 && (
                            <div className="divide-y divide-[#E3E8E3] rounded-xl border border-[#D1E5CE] bg-[#F7FAF6] overflow-hidden">
                                {selectedItems.map((item) => (
                                    <div key={item.productId} className="flex items-center justify-between p-2.5 text-xs">
                                        <div>
                                            <p className="font-bold text-[#17201A]">{item.name}</p>
                                            <p className="text-[11px] text-[#66716A] font-mono">
                                                {formatPrice(item.priceVnd)} x {item.quantity} ={" "}
                                                <span className="font-bold text-[#246B38]">
                                                    {formatPrice(item.priceVnd * item.quantity)}
                                                </span>
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedItems((prev) =>
                                                        prev
                                                            .map((it) =>
                                                                it.productId === item.productId
                                                                    ? { ...it, quantity: it.quantity - 1 }
                                                                    : it,
                                                            )
                                                            .filter((it) => it.quantity > 0),
                                                    );
                                                }}
                                                className="h-7 w-7 rounded-lg bg-white border border-[#CCD5CA] flex items-center justify-center font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                                            >
                                                -
                                            </button>
                                            <span className="w-6 text-center font-bold font-mono">
                                                {item.quantity}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedItems((prev) =>
                                                        prev.map((it) =>
                                                            it.productId === item.productId
                                                                ? { ...it, quantity: it.quantity + 1 }
                                                                : it,
                                                        ),
                                                    );
                                                }}
                                                className="h-7 w-7 rounded-lg bg-white border border-[#CCD5CA] flex items-center justify-center font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                                            >
                                                +
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedItems((prev) =>
                                                        prev.filter((it) => it.productId !== item.productId),
                                                    );
                                                }}
                                                className="p-1 text-rose-600 hover:text-rose-800 ml-1 cursor-pointer"
                                                title="Xóa món"
                                            >
                                                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                                </svg>
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Quick pick chips */}
                        <div className="flex flex-wrap gap-1.5 pt-1">
                            {productList.slice(0, 8).map((prod) => {
                                const isAdded = selectedItems.some((it) => it.productId === prod.id);
                                return (
                                    <button
                                        key={prod.id}
                                        type="button"
                                        onClick={() => {
                                            setSelectedItems((prev) => {
                                                const found = prev.find((it) => it.productId === prod.id);
                                                if (found) {
                                                    return prev.map((it) =>
                                                        it.productId === prod.id
                                                            ? { ...it, quantity: it.quantity + 1 }
                                                            : it,
                                                    );
                                                }
                                                return [
                                                    ...prev,
                                                    {
                                                        productId: prod.id,
                                                        name: prod.name,
                                                        priceVnd: prod.priceVnd,
                                                        quantity: 1,
                                                    },
                                                ];
                                            });
                                        }}
                                        className={`rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-all border flex items-center gap-1.5 cursor-pointer ${
                                            isAdded
                                                ? "bg-[#E8F3E5] border-[#4F9D5A] text-[#246B38]"
                                                : "bg-white border-[#E3E8E3] text-[#17201A] hover:bg-[#F7F9F5]"
                                        }`}
                                    >
                                        <span>+ {prod.name}</span>
                                        <span className="font-mono text-[11px] opacity-75">
                                            {formatPrice(prod.priceVnd)}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}
            </Card>

            {/* 6. GHI CHÚ VÉ CÂU */}
            <Card className="space-y-2 bg-white border-[#E3E8E3] rounded-2xl shadow-xs">
                <label className="text-xs font-semibold uppercase tracking-wide text-[#66716A]">
                    6. Ghi chú vé câu (tùy chọn)
                </label>
                <Input
                    placeholder="Ví dụ: Khách quen, mượn cần câu số 2, cọc trước…"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                />
            </Card>

            {/* TỔNG DỰ KIẾN (Chỉ hiển thị khi đã chọn gói & ô) */}
            {selectedPackage && selectedHutIds.length > 0 && (
                <Card className="space-y-2 bg-white border-[#E3E8E3] rounded-2xl shadow-xs">
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                            <span className="text-[#66716A]">
                                Tiền gói ({selectedHutIds.length} ô x {formatPrice(selectedPackage.priceVnd)}):
                            </span>
                            <span className="font-semibold font-mono text-[#17201A] tabular-nums">
                                {formatPrice(selectedPackage.priceVnd * selectedHutIds.length)}
                            </span>
                        </div>

                        {selectedItems.length > 0 && (
                            <div className="flex items-center justify-between text-xs">
                                <span className="text-[#66716A]">
                                    Sản phẩm kèm theo ({selectedItems.reduce((s, it) => s + it.quantity, 0)} món):
                                </span>
                                <span className="font-semibold font-mono text-[#17201A] tabular-nums">
                                    {formatPrice(
                                        selectedItems.reduce((s, it) => s + it.priceVnd * it.quantity, 0),
                                    )}
                                </span>
                            </div>
                        )}

                        <div className="border-t border-dashed border-[#E3E8E3] pt-1.5 flex items-center justify-between">
                            <span className="text-xs font-bold text-[#17201A]">
                                Tổng tạm tính:
                            </span>
                            <span className="text-base font-extrabold font-mono text-[#246B38] tabular-nums">
                                {formatPrice(
                                    selectedPackage.priceVnd * selectedHutIds.length +
                                        selectedItems.reduce((s, it) => s + it.priceVnd * it.quantity, 0),
                                )}
                            </span>
                        </div>
                    </div>
                </Card>
            )}

            {/* Error Display */}
            {formError && (
                <InlineAlert type="error" message={formError} />
            )}

            {/* Offline Guard Alert */}
            {!isOnline && (
                <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 flex items-start gap-2 shadow-2xs">
                    <span className="text-base leading-none">⚠️</span>
                    <div>
                        <span className="font-bold">Đang mất kết nối mạng:</span> Thông tin vé vẫn được lưu nháp an toàn trên máy. Nút &quot;Tạo vé và mở ô&quot; tạm thời bị khóa để chống mở trùng ô và sai lệch tiền theo quy định PRD.
                    </div>
                </div>
            )}

            {/* SUBMIT BUTTON */}
            <Button
                type="submit"
                size="xl"
                variant="primary"
                isLoading={isSubmitting}
                loadingText="Đang tạo vé…"
                disabled={
                    isSubmitting ||
                    !isOnline ||
                    availableHuts.length === 0 ||
                    (checkInState ? !checkInState.isValid : false)
                }
                className="w-full min-h-14 h-14 sm:h-16 shadow-lg shadow-emerald-700/20 font-black text-sm sm:text-base tracking-wide uppercase border-2 border-[#15803D]"
            >
                {!isOnline
                    ? "Mất mạng — Không thể mở vé"
                    : checkInState && !checkInState.isValid
                    ? "Giờ vào không hợp lệ"
                    : "Tạo vé và mở ô"}
            </Button>
        </form>

            {/* ========================================================================= */}
            {/* BOTTOM SHEETS: TẠO TỨC THỜI DỮ LIỆU CHÉO (DYNAMIC FLOW)                   */}
            {/* ========================================================================= */}

            {/* 1. BOTTOM SHEET THÊM Ô CÂU */}
            <AddQuickHutSheet
                isOpen={isHutSheetOpen}
                onClose={() => setIsHutSheetOpen(false)}
                onCreated={(newHut) => {
                    const newHutItem: SelectHut = {
                        id: newHut.id,
                        name: newHut.name,
                        currentSessionId: null,
                        area: {
                            id: newHut.areaId || "default-area",
                            name: newHut.areaName || "Khu chính",
                        },
                    };
                    setHutList((prev) => {
                        if (prev.some((h) => h.id === newHut.id)) return prev;
                        return [...prev, newHutItem];
                    });
                    // Tự động chọn ô vừa tạo
                    setSelectedHutIds((prev) =>
                        prev.includes(newHut.id) ? prev : [...prev, newHut.id],
                    );
                    setFormError("");
                    setIsHutSheetOpen(false);
                }}
            />

            {/* 2. BOTTOM SHEET THÊM GÓI CÂU */}
            <AddQuickPackageSheet
                isOpen={isPackageSheetOpen}
                onClose={() => setIsPackageSheetOpen(false)}
                onCreated={(newPkg) => {
                    setPackageList((prev) => [...prev, newPkg]);
                    // Tự động chọn gói vừa tạo
                    setSelectedPackageId(newPkg.id);
                    setIsPackageSheetOpen(false);
                }}
            />

            {/* 3. BOTTOM SHEET THÊM SẢN PHẨM */}
            <AddQuickProductSheet
                isOpen={isProductSheetOpen}
                onClose={() => setIsProductSheetOpen(false)}
                onCreated={(newProd) => {
                    setProductList((prev) => [newProd, ...prev]);
                    // Tự động chọn sản phẩm này vào giỏ bán kèm với số lượng 1
                    setSelectedItems((prev) => [
                        ...prev,
                        {
                            productId: newProd.id,
                            name: newProd.name,
                            priceVnd: newProd.priceVnd,
                            quantity: 1,
                        },
                    ]);
                    setIsProductSheetOpen(false);
                }}
            />

            {/* 4. BOTTOM SHEET THÊM QUY ĐỊNH THU LẠI CÁ */}
            <AddQuickFishTypeSheet
                isOpen={isFishTypeSheetOpen}
                onClose={() => setIsFishTypeSheetOpen(false)}
                onCreated={(newFish) => {
                    setFishTypeList((prev) => [...prev, newFish]);
                    setSelectedFishTypeId(newFish.id);
                    setIsFishTypeSheetOpen(false);
                }}
            />

            {/* ========================================================================= */}
            {/* MODAL 1: MÀN HÌNH XÁC NHẬN VÉ CÂU & CHỌN THU TIỀN TRƯỚC / THU TIỀN SAU      */}
            {/* ========================================================================= */}
            {isConfirmModalOpen && (
                <ModalPortal>
                <div
                    className="fixed inset-0 z-100 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/60 backdrop-blur-xs modal-backdrop-animate"
                    onClick={onConfirmBackdropClick}
                >
                    <div className="relative my-auto w-full max-w-md rounded-[28px] bg-white border border-[#E3E8E3] shadow-2xl p-5 flex flex-col max-h-[90dvh] overflow-y-auto space-y-4 modal-content-animate">
                        {/* Top Back Bar */}
                        <div className="flex items-center justify-between -mt-1">
                            <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => setIsConfirmModalOpen(false)}
                                className="inline-flex items-center gap-1 rounded-full border border-[#E3E8E3] bg-[#F7F9F5] px-3 py-1.5 text-xs font-bold text-[#1B3B2B] hover:bg-[#E8F3E5] active:scale-95 transition-all cursor-pointer disabled:opacity-50"
                                aria-label="Quay lại chỉnh sửa"
                            >
                                <span aria-hidden="true">←</span>
                                <span>Quay lại</span>
                            </button>
                            <button
                                type="button"
                                disabled={isSubmitting}
                                onClick={() => setIsConfirmModalOpen(false)}
                                className="flex h-8 w-8 items-center justify-center rounded-full border border-[#E3E8E3] bg-white text-[#66716A] hover:bg-[#F7F9F5] hover:text-[#17201A] transition-colors cursor-pointer disabled:opacity-50"
                                aria-label="Đóng"
                            >
                                ✕
                            </button>
                        </div>

                        {/* Header */}
                        <div className="text-center space-y-1">
                            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E8F3E5] text-[#246B38] text-xs font-bold uppercase tracking-wider">
                                <span>🎫</span>
                                <span>Xác nhận vé câu</span>
                            </div>
                            <h2 className="text-base font-extrabold uppercase text-[#17201A] tracking-wide">
                                {lakeName || "HỒ CÂU KIM THÔNG"}
                            </h2>
                            <p className="text-xs text-[#66716A] font-mono">
                                Mã dự kiến: #{tempOrderCode}
                            </p>
                        </div>

                        <div className="border-b border-dashed border-[#E3E8E3]" />

                        {/* Chi tiết vé */}
                        <div className="rounded-2xl bg-[#F7F9F5] p-3.5 border border-[#E3E8E3] space-y-2 text-xs">
                            <div className="flex justify-between">
                                <span className="text-[#66716A]">Khách hàng:</span>
                                <div className="text-right">
                                    <span className="font-bold text-[#17201A]">
                                        {selectedCustomer?.name ||
                                            (guestName.trim().length >= 2 ? guestName.trim() : null) ||
                                            "Khách lẻ"}
                                    </span>
                                    {selectedCustomer?.phoneNormalized && (
                                        <p className="text-[11px] font-mono text-[#66716A]">
                                            {selectedCustomer.phoneNormalized}
                                        </p>
                                    )}
                                    {!selectedCustomer && guestName.trim().length >= 2 && guestPhone.trim() && (
                                        <p className="text-[11px] font-mono text-[#66716A]">
                                            {guestPhone.trim()}
                                        </p>
                                    )}
                                </div>
                            </div>

                            <div className="flex justify-between">
                                <span className="text-[#66716A]">Vị trí / Ô câu:</span>
                                <span className="font-bold text-[#17201A] text-right">
                                    {hutList
                                        .filter((h) => selectedHutIds.includes(h.id))
                                        .map((h) => (h.area ? `${h.name} (${h.area.name})` : h.name))
                                        .join(", ") || "Tự do"}
                                </span>
                            </div>

                            <div className="flex justify-between">
                                <span className="text-[#66716A]">Gói câu:</span>
                                <span className="font-semibold text-[#17201A] text-right">
                                    {selectedPackage?.name} ({formatDuration(selectedPackage?.durationMinutes || 0)})
                                </span>
                            </div>

                            {/* Giờ vào & Giờ ra dự kiến */}
                            <div className="flex justify-between">
                                <span className="text-[#66716A]">Giờ vào:</span>
                                <span className="font-semibold text-[#17201A] text-right">
                                    {checkInState?.startDate
                                        ? `${checkInState.startDate.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false })} · ${checkInState.startDate.toLocaleDateString("vi-VN")}`
                                        : "Tự động chốt khi tạo vé"}
                                    {checkInState?.isCustom && " (Tùy chỉnh)"}
                                </span>
                            </div>

                            <div className="flex justify-between">
                                <span className="text-[#66716A]">Giờ ra dự kiến:</span>
                                <span className="font-bold text-[#246B38] text-right">
                                    {checkInState?.plannedEndDate
                                        ? `${checkInState.plannedEndDate.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false })} · ${checkInState.plannedEndDate.toLocaleDateString("vi-VN")}`
                                        : "—"}
                                </span>
                            </div>

                            {/* Cảnh báo và xác nhận nếu vé đã quá giờ */}
                            {checkInState?.isOvertime && (
                                <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 space-y-2 text-rose-900">
                                    <div className="flex items-center gap-1.5 font-bold text-rose-800 text-xs">
                                        <span>⚠️</span>
                                        <span>Vé tạo ở trạng thái ĐÃ QUÁ GIỜ (+{checkInState.overtimeMinutes} phút)</span>
                                    </div>
                                    <p className="text-[11px] text-rose-800 leading-relaxed">
                                        Giờ ra dự kiến đã trôi qua. Khi tạo thành công, vé sẽ được ghi nhận đã quá giờ và tự động tính phụ thu khi chốt ca.
                                    </p>
                                    <label className="flex items-center gap-2 cursor-pointer pt-1 border-t border-rose-200 text-xs font-bold">
                                        <input
                                            type="checkbox"
                                            checked={acknowledgedOvertime}
                                            onChange={(e) => setAcknowledgedOvertime(e.target.checked)}
                                            className="h-4 w-4 rounded border-rose-300 text-rose-600 focus:ring-rose-500"
                                        />
                                        <span>Tôi xác nhận khách đã vào câu và đã quá giờ</span>
                                    </label>
                                </div>
                            )}

                            {selectedItems.length > 0 && (
                                <div className="border-t border-dashed border-[#E3E8E3] pt-1.5 space-y-1">
                                    <span className="text-[#66716A] font-semibold block">Sản phẩm kèm:</span>
                                    {selectedItems.map((it) => (
                                        <div key={it.productId} className="flex justify-between pl-2 text-[11px]">
                                            <span>• {it.name} (x{it.quantity})</span>
                                            <span className="font-mono">{formatPrice(it.priceVnd * it.quantity)}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="border-t border-dashed border-[#E3E8E3] pt-2 flex justify-between items-center">
                                <span className="text-xs font-bold text-[#17201A]">
                                    Tổng tiền tạm tính:
                                </span>
                                <span className="text-base font-extrabold font-mono text-[#246B38] tabular-nums">
                                    {formatPrice(grandTotalPrice)}
                                </span>
                            </div>
                        </div>

                        {/* 2 LỰA CHỌN NGHIỆP VỤ LỚN */}
                        <div className="space-y-2">
                            <label className="text-xs font-bold text-[#17201A] uppercase tracking-wider block">
                                Lựa chọn hình thức thu tiền:
                            </label>

                            <div className="grid grid-cols-1 gap-2.5">
                                {/* Option 1: Thu tiền trước */}
                                <div
                                    onClick={() => setSelectedPaymentTiming("PREPAID")}
                                    className={`p-3.5 rounded-2xl border-2 cursor-pointer transition-all ${
                                        selectedPaymentTiming === "PREPAID"
                                            ? "border-emerald-600 bg-emerald-50/90 shadow-sm"
                                            : "border-[#E3E8E3] bg-white hover:bg-slate-50"
                                    }`}
                                >
                                    <div className="flex items-center justify-between mb-1">
                                        <div className="flex items-center gap-2">
                                            <span className="text-xl">💳</span>
                                            <span className="text-sm font-bold text-[#17201A]">
                                                Thu tiền trước
                                            </span>
                                        </div>
                                        <div
                                            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                                                selectedPaymentTiming === "PREPAID"
                                                    ? "border-emerald-600 bg-emerald-600"
                                                    : "border-slate-300 bg-white"
                                            }`}
                                        >
                                            {selectedPaymentTiming === "PREPAID" && (
                                                <div className="w-2 h-2 rounded-full bg-white" />
                                            )}
                                        </div>
                                    </div>
                                    <p className="text-xs text-[#4E5A51] leading-relaxed pl-7">
                                        Thu tiền gói câu ngay, sau đó bắt đầu phiên.
                                    </p>
                                </div>

                                {/* Option 2: Thu tiền sau */}
                                <div
                                    onClick={() => setSelectedPaymentTiming("POSTPAID")}
                                    className={`p-3.5 rounded-2xl border-2 cursor-pointer transition-all ${
                                        selectedPaymentTiming === "POSTPAID"
                                            ? "border-emerald-600 bg-emerald-50/90 shadow-sm"
                                            : "border-[#E3E8E3] bg-white hover:bg-slate-50"
                                    }`}
                                >
                                    <div className="flex items-center justify-between mb-1">
                                        <div className="flex items-center gap-2">
                                            <span className="text-xl">🕒</span>
                                            <span className="text-sm font-bold text-[#17201A]">
                                                Thu tiền sau
                                            </span>
                                        </div>
                                        <div
                                            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                                                selectedPaymentTiming === "POSTPAID"
                                                    ? "border-emerald-600 bg-emerald-600"
                                                    : "border-slate-300 bg-white"
                                            }`}
                                        >
                                            {selectedPaymentTiming === "POSTPAID" && (
                                                <div className="w-2 h-2 rounded-full bg-white" />
                                            )}
                                        </div>
                                    </div>
                                    <p className="text-xs text-[#4E5A51] leading-relaxed pl-7">
                                        Bắt đầu phiên trước, thanh toán toàn bộ khi kết thúc.
                                    </p>
                                </div>
                            </div>
                        </div>

                        {/* NÚT CHÍNH PHÍA TRÊN THAY ĐỔI THEO LỰA CHỌN */}
                        <div className="space-y-2 pt-1">
                            {selectedPaymentTiming === "PREPAID" ? (
                                <Button
                                    type="button"
                                    size="lg"
                                    variant="primary"
                                    disabled={isSubmitting || (checkInState?.isOvertime && !acknowledgedOvertime)}
                                    onClick={() => {
                                        setIsConfirmModalOpen(false);
                                        setIsCheckoutModalOpen(true);
                                    }}
                                    className="w-full shadow-md font-bold text-sm bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-50"
                                >
                                    💳 Thanh toán &amp; Bắt đầu câu
                                </Button>
                            ) : (
                                <Button
                                    type="button"
                                    size="lg"
                                    variant="primary"
                                    isLoading={isSubmitting}
                                    loadingText="Đang mở ô &amp; bắt đầu…"
                                    disabled={isSubmitting || (checkInState?.isOvertime && !acknowledgedOvertime)}
                                    onClick={handleStartPostpaidSession}
                                    className="w-full shadow-md font-bold text-sm bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-50"
                                >
                                    🎣 Bắt đầu câu
                                </Button>
                            )}

                            {checkInState?.isOvertime && !acknowledgedOvertime && (
                                <p className="text-[11px] text-center text-rose-600 font-semibold">
                                    Vui lòng tích chọn xác nhận vé quá giờ ở trên để tiếp tục.
                                </p>
                            )}

                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setIsConfirmModalOpen(false)}
                                disabled={isSubmitting}
                                className="w-full text-xs text-slate-600 hover:bg-slate-100"
                            >
                                Quay lại chỉnh sửa
                            </Button>
                        </div>
                    </div>
                </div>
                </ModalPortal>
            )}

            {/* ========================================================================= */}
            {/* MODAL 2: MÀN HÌNH THANH TOÁN THU TRƯỚC (PREPAID CHECKOUT MODAL)          */}
            {/* ========================================================================= */}
            {isCheckoutModalOpen && (
                <ModalPortal>
                <div
                    className="fixed inset-0 z-100 flex items-center justify-center overflow-y-auto p-3 sm:p-4 bg-black/60 backdrop-blur-xs modal-backdrop-animate"
                    onClick={onCheckoutBackdropClick}
                >
                    <div className="relative my-auto w-full max-w-lg rounded-[28px] bg-white border border-[#E3E8E3] shadow-2xl p-5 flex flex-col max-h-[90dvh] overflow-y-auto space-y-4 modal-content-animate">
                        {/* Header */}
                        <div className="flex items-center justify-between border-b border-[#E3E8E3] pb-3">
                            <div className="flex items-center gap-2.5">
                                <div className="h-9 w-9 rounded-2xl bg-[#E8F3E5] flex items-center justify-center text-emerald-700 text-lg font-bold">
                                    💳
                                </div>
                                <div>
                                    <h3 className="text-base font-bold text-[#17201A]">
                                        Thanh toán vé câu (Thu trước)
                                    </h3>
                                    <p className="text-xs text-[#66716A]">
                                        Ô câu: {hutList.filter((h) => selectedHutIds.includes(h.id)).map((h) => h.name).join(", ")} · {selectedCustomer?.name || (guestName.trim().length >= 2 ? guestName.trim() : null) || "Khách lẻ"}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setIsCheckoutModalOpen(false);
                                    setIsConfirmModalOpen(true);
                                }}
                                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#E3E8E3] bg-[#F7F9F5] px-3 py-1.5 text-xs font-bold text-[#1B3B2B] hover:bg-[#E8F3E5] active:scale-95 transition-all cursor-pointer"
                                aria-label="Quay lại"
                            >
                                <span aria-hidden="true">←</span>
                                <span>Quay lại</span>
                            </button>
                        </div>

                        {/* Tổng quan đơn hàng */}
                        <div className="rounded-2xl bg-[#F7F9F5] p-3.5 border border-[#E3E8E3] space-y-1.5 text-xs">
                            <div className="flex justify-between">
                                <span className="text-[#66716A]">Tiền gói câu:</span>
                                <span className="font-semibold font-mono text-[#17201A]">
                                    {formatPrice(packagePriceTotal)}
                                </span>
                            </div>
                            {itemsPriceTotal > 0 && (
                                <div className="space-y-1 pt-1 border-t border-dashed border-[#E3E8E3]">
                                    <div className="flex justify-between text-[#66716A] font-semibold">
                                        <span>Sản phẩm ({selectedItems.length} món):</span>
                                        <span className="font-mono font-semibold text-[#17201A]">+{formatPrice(itemsPriceTotal)}</span>
                                    </div>
                                    <div className="space-y-0.5 pl-2">
                                        {selectedItems.map((it) => (
                                            <div key={it.productId} className="flex justify-between text-[11px] text-[#4E5A51]">
                                                <span>• {it.name} (x{it.quantity})</span>
                                                <span className="font-mono">{formatPrice(it.priceVnd * it.quantity)}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <div className="border-t border-dashed border-[#E3E8E3] pt-2 flex justify-between items-center">
                                <span className="text-xs font-bold text-[#17201A] uppercase tracking-wider">
                                    Số tiền cần thu:
                                </span>
                                <span className="text-lg font-extrabold font-mono text-[#246B38] tabular-nums">
                                    {formatPrice(grandTotalPrice)}
                                </span>
                            </div>
                        </div>

                        {/* 4 Phương thức thanh toán Tabs */}
                        <div>
                            <label className="text-xs font-bold text-[#17201A] uppercase tracking-wider block mb-2">
                                Phương thức thanh toán:
                            </label>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 mb-3">
                                <button
                                    type="button"
                                    onClick={() => setPaymentMethodChoice("CASH")}
                                    className={`py-2 px-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                                        paymentMethodChoice === "CASH"
                                            ? "border-emerald-600 bg-emerald-700 text-white shadow-xs"
                                            : "border-[#E3E8E3] bg-white text-[#17201A] hover:bg-slate-50"
                                    }`}
                                >
                                    <span>💵</span>
                                    <span>Tiền mặt</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPaymentMethodChoice("BANK_TRANSFER")}
                                    className={`py-2 px-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                                        paymentMethodChoice === "BANK_TRANSFER"
                                            ? "border-emerald-600 bg-emerald-700 text-white shadow-xs"
                                            : "border-[#E3E8E3] bg-white text-[#17201A] hover:bg-slate-50"
                                    }`}
                                >
                                    <span>🏦</span>
                                    <span>Chuyển khoản</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPaymentMethodChoice("VIETQR")}
                                    className={`py-2 px-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                                        paymentMethodChoice === "VIETQR"
                                            ? "border-emerald-600 bg-emerald-700 text-white shadow-xs"
                                            : "border-[#E3E8E3] bg-white text-[#17201A] hover:bg-slate-50"
                                    }`}
                                >
                                    <span>📱</span>
                                    <span>Quét mã QR</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setPaymentMethodChoice("SPLIT");
                                        if (!splitCashAmount && !splitBankAmount) {
                                            const half = Math.round(grandTotalPrice / 2);
                                            setSplitCashAmount(half);
                                            setSplitBankAmount(grandTotalPrice - half);
                                        }
                                    }}
                                    className={`py-2 px-1.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                                        paymentMethodChoice === "SPLIT"
                                            ? "border-emerald-600 bg-emerald-700 text-white shadow-xs"
                                            : "border-[#E3E8E3] bg-white text-[#17201A] hover:bg-slate-50"
                                    }`}
                                >
                                    <span>🔄</span>
                                    <span>Kết hợp</span>
                                </button>
                            </div>

                            {/* Chi tiết từng phương thức */}
                            {paymentMethodChoice === "CASH" && (
                                <div className="rounded-2xl border border-[#E3E8E3] bg-white p-3.5 space-y-3">
                                    <div>
                                        <label className="text-xs font-bold text-[#17201A] block mb-1">
                                            Số tiền khách đưa (VNĐ):
                                        </label>
                                        <Input
                                            type="number"
                                            min={0}
                                            step={1000}
                                            value={cashCustomerGives}
                                            onChange={(e) =>
                                                setCashCustomerGives(
                                                    e.target.value === "" ? "" : Number(e.target.value),
                                                )
                                            }
                                            placeholder="Nhập số tiền khách đưa"
                                            className="text-base font-bold font-mono"
                                        />
                                    </div>

                                    {/* Nút gợi ý nhanh */}
                                    <div className="flex flex-wrap gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => setCashCustomerGives(grandTotalPrice)}
                                            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors"
                                        >
                                            Đủ {formatPrice(grandTotalPrice)}
                                        </button>
                                        {grandTotalPrice <= 200000 && (
                                            <button
                                                type="button"
                                                onClick={() => setCashCustomerGives(200000)}
                                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors"
                                            >
                                                200.000đ
                                            </button>
                                        )}
                                        {grandTotalPrice <= 500000 && (
                                            <button
                                                type="button"
                                                onClick={() => setCashCustomerGives(500000)}
                                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors"
                                            >
                                                500.000đ
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setCashCustomerGives(
                                                    Math.ceil(grandTotalPrice / 100000) * 100000,
                                                )
                                            }
                                            className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors"
                                        >
                                            {formatPrice(Math.ceil(grandTotalPrice / 100000) * 100000)}
                                        </button>
                                    </div>

                                    {/* Hiển thị tiền thối */}
                                    <div className="rounded-xl bg-slate-50 p-3 border border-slate-200 space-y-1">
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-slate-700">
                                                Tiền thối lại cho khách:
                                            </span>
                                            <span
                                                className={`text-base font-extrabold font-mono tabular-nums ${
                                                    Number(cashCustomerGives || 0) >= grandTotalPrice
                                                        ? "text-emerald-700"
                                                        : "text-rose-600"
                                                }`}
                                            >
                                                {Number(cashCustomerGives || 0) >= grandTotalPrice
                                                    ? formatPrice(Number(cashCustomerGives || 0) - grandTotalPrice)
                                                    : `Khách đưa thiếu ${formatPrice(
                                                          grandTotalPrice - Number(cashCustomerGives || 0),
                                                      )}`}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {paymentMethodChoice === "BANK_TRANSFER" && (
                                <div className="rounded-2xl border border-[#E3E8E3] bg-white p-3.5 space-y-2.5 text-xs">
                                    <PondTransferQr amountVnd={grandTotalPrice} orderCode={tempOrderCode || "VECAU"} showQr={false} />

                                    <label className="flex items-start gap-2 pt-1 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={transferConfirmed}
                                            onChange={(e) => setTransferConfirmed(e.target.checked)}
                                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                        />
                                        <span className="text-[11px] text-slate-700 font-medium">
                                            Tôi xác nhận khách đã chuyển đủ{" "}
                                            <strong className="text-emerald-700">{formatPrice(grandTotalPrice)}</strong>{" "}
                                            vào tài khoản ngân hàng.
                                        </span>
                                    </label>
                                </div>
                            )}

                            {paymentMethodChoice === "VIETQR" && (
                                <div className="rounded-2xl border border-[#E3E8E3] bg-white p-3.5 space-y-3 text-center">
                                    <PondTransferQr amountVnd={grandTotalPrice} orderCode={tempOrderCode || "VECAU"} />
                                    <p className="text-xs text-[#66716A]">
                                        Quét mã bằng ứng dụng ngân hàng bất kỳ để chuyển khoản đúng số tiền và nội dung.
                                    </p>
                                    <label className="flex items-start justify-center gap-2 text-left cursor-pointer pt-1">
                                        <input
                                            type="checkbox"
                                            checked={transferConfirmed}
                                            onChange={(e) => setTransferConfirmed(e.target.checked)}
                                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                        />
                                        <span className="text-[11px] text-slate-700 font-medium">
                                            Khách đã quét QR &amp; Chuyển tiền thành công.
                                        </span>
                                    </label>
                                </div>
                            )}

                            {paymentMethodChoice === "SPLIT" && (
                                <div className="rounded-2xl border border-[#E3E8E3] bg-white p-3.5 space-y-3">
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="text-[11px] font-bold text-slate-700 block mb-1">
                                                Tiền mặt (VNĐ):
                                            </label>
                                            <Input
                                                type="number"
                                                min={0}
                                                value={splitCashAmount}
                                                onChange={(e) => {
                                                    const val = e.target.value === "" ? "" : Number(e.target.value);
                                                    setSplitCashAmount(val);
                                                    if (typeof val === "number" && val <= grandTotalPrice) {
                                                        setSplitBankAmount(grandTotalPrice - val);
                                                    }
                                                }}
                                                placeholder="Tiền mặt"
                                                className="text-xs font-mono font-bold"
                                            />
                                        </div>
                                        <div>
                                            <label className="text-[11px] font-bold text-slate-700 block mb-1">
                                                Chuyển khoản (VNĐ):
                                            </label>
                                            <Input
                                                type="number"
                                                min={0}
                                                value={splitBankAmount}
                                                onChange={(e) => {
                                                    const val = e.target.value === "" ? "" : Number(e.target.value);
                                                    setSplitBankAmount(val);
                                                    if (typeof val === "number" && val <= grandTotalPrice) {
                                                        setSplitCashAmount(grandTotalPrice - val);
                                                    }
                                                }}
                                                placeholder="Chuyển khoản"
                                                className="text-xs font-mono font-bold"
                                            />
                                        </div>
                                    </div>

                                    <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-200 text-xs flex justify-between items-center">
                                        <span className="text-slate-600">Tổng thanh toán:</span>
                                        <span
                                            className={`font-mono font-bold ${
                                                Number(splitCashAmount || 0) + Number(splitBankAmount || 0) === grandTotalPrice
                                                    ? "text-emerald-700"
                                                    : "text-rose-600"
                                            }`}
                                        >
                                            {formatPrice(Number(splitCashAmount || 0) + Number(splitBankAmount || 0))} / {formatPrice(grandTotalPrice)}
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Nút hành động */}
                        <div className="space-y-2 pt-2 border-t border-[#E3E8E3]">
                            <Button
                                type="button"
                                size="lg"
                                variant="primary"
                                isLoading={isSubmitting}
                                loadingText="Đang xác nhận thanh toán &amp; in bill…"
                                disabled={
                                    isSubmitting ||
                                    !isOnline ||
                                    (paymentMethodChoice === "CASH" &&
                                        Number(cashCustomerGives || 0) < grandTotalPrice) ||
                                    ((paymentMethodChoice === "BANK_TRANSFER" ||
                                        paymentMethodChoice === "VIETQR") &&
                                        !transferConfirmed) ||
                                    (paymentMethodChoice === "SPLIT" &&
                                        Number(splitCashAmount || 0) + Number(splitBankAmount || 0) !== grandTotalPrice)
                                }
                                onClick={handleConfirmPrepaidPayment}
                                className="w-full shadow-md font-bold text-sm bg-emerald-700 hover:bg-emerald-800 text-white"
                            >
                                ✅ Xác nhận đã thu {formatPrice(grandTotalPrice)} &amp; Bắt đầu câu
                            </Button>

                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isSubmitting}
                                onClick={() => {
                                    setIsCheckoutModalOpen(false);
                                    setIsConfirmModalOpen(true);
                                }}
                                className="w-full text-xs text-slate-600 hover:bg-slate-100"
                            >
                                Quay lại
                            </Button>
                        </div>
                    </div>
                </div>
                </ModalPortal>
            )}
        </>
    );
}

// -----------------------------------------------------------------------------
// 1. BOTTOM SHEET: THÊM Ô CÂU NHANH
// -----------------------------------------------------------------------------
interface AddQuickHutSheetProps {
    isOpen: boolean;
    onClose: () => void;
    onCreated: (hut: { id: string; name: string; areaId: string; areaName: string }) => void;
}

function AddQuickHutSheet({ isOpen, onClose, onCreated }: AddQuickHutSheetProps) {
    const router = useRouter();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [name, setName] = useState("");
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState("");

    async function handleSave(e: FormEvent) {
        e.preventDefault();
        e.stopPropagation();
        const trimmed = name.trim();
        if (!trimmed || trimmed.length < 2) {
            setError("Tên ô câu tối thiểu 2 ký tự (Ví dụ: Ô 12, Ô VIP 1).");
            return;
        }

        setIsSubmitting(true);
        setError("");

        try {
            const res = await addQuickHutAction({ name: trimmed });
            if (!res.ok || !res.data) {
                if (res.redirectTo) {
                    router.push(res.redirectTo);
                }
                const msg = res.error || "Không thể tạo ô câu mới.";
                setError(msg);
                toast.error(`Thất bại: ${msg}`);
                return;
            }

            toast.success(`Đã thêm nhanh ô câu "${res.data.name}" thành công!`);
            setName("");
            onCreated(res.data);
            onClose();
            queryClient.invalidateQueries({ queryKey: ["fishing-catalog", "spots"] });
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Thất bại: Có lỗi xảy ra!";
            setError(message);
            toast.error(`Thất bại: ${message}`);
        } finally {
            setIsSubmitting(false);
        }
    }

    return (
        <BottomSheet
            isOpen={isOpen}
            onClose={() => {
                setError("");
                setName("");
                onClose();
            }}
            title="Thêm nhanh ô câu mới"
            description="Tạo và liên kết ô câu tức thời vào vé đang tạo mà không mất dữ liệu."
        >
            <form onSubmit={handleSave} className="space-y-4">
                {error && <InlineAlert type="error" message={error} />}

                <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#17201A]">
                        Tên ô số / Vị trí <span className="text-rose-600">*</span>
                    </label>
                    <Input
                        autoFocus
                        placeholder="Ví dụ: Ô 01, Ô số 02, Ô VIP 1..."
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        disabled={isSubmitting}
                    />
                    <p className="text-[11px] text-[#66716A]">
                        * Vị trí mới sẽ tự động đưa vào danh sách ô trống và chọn vào vé này.
                    </p>
                </div>

                <div className="flex gap-2 pt-2">
                    <Button
                        type="submit"
                        size="md"
                        variant="primary"
                        isLoading={isSubmitting}
                        loadingText="Đang lưu…"
                        className="flex-1 font-bold shadow-xs"
                    >
                        Lưu nhanh
                    </Button>
                    <Button
                        type="button"
                        size="md"
                        variant="outline"
                        onClick={onClose}
                        disabled={isSubmitting}
                    >
                        Hủy
                    </Button>
                </div>
            </form>
        </BottomSheet>
    );
}

// -----------------------------------------------------------------------------
// 2. BOTTOM SHEET: TẠO NHANH GÓI CÂU
// -----------------------------------------------------------------------------
interface AddQuickPackageSheetProps {
    isOpen: boolean;
    onClose: () => void;
    onCreated: (pkg: { id: string; name: string; durationMinutes: number; priceVnd: number }) => void;
}

function AddQuickPackageSheet({ isOpen, onClose, onCreated }: AddQuickPackageSheetProps) {
    const router = useRouter();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [name, setName] = useState("");
    const [durationMinutes, setDurationMinutes] = useState<number | string>(240);
    const [priceVnd, setPriceVnd] = useState<number | string>(200000);
    const [overtimeHourlyVnd, setOvertimeHourlyVnd] = useState<number | string>(50000);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState("");

    const PRESET_DURATIONS = [60, 120, 180, 240, 300, 360, 480];

    async function handleSave(e: FormEvent) {
        e.preventDefault();
        e.stopPropagation();
        const trimmed = name.trim();
        const m = Number(durationMinutes);
        const p = Number(priceVnd);
        const ot = overtimeHourlyVnd !== "" ? Number(overtimeHourlyVnd) : undefined;

        if (!trimmed || trimmed.length < 2) {
            setError("Tên ca câu tối thiểu 2 ký tự (Ví dụ: Ca 4 tiếng, Ca sáng).");
            return;
        }
        if (isNaN(m) || m < 15 || m > 1440) {
            setError("Thời lượng ca câu từ 15 phút đến 1440 phút (24 giờ).");
            return;
        }
        if (isNaN(p) || p < 0) {
            setError("Giá gói câu không được âm.");
            return;
        }
        if (ot !== undefined && (isNaN(ot) || ot < 0)) {
            setError("Phí phụ thu quá giờ không được âm.");
            return;
        }

        setIsSubmitting(true);
        setError("");

        try {
            const res = await addQuickPackageAction({
                name: trimmed,
                durationMinutes: m,
                priceVnd: p,
                overtimeHourlyVnd: ot,
            });

            if (!res.ok || !res.data) {
                if (res.redirectTo) {
                    router.push(res.redirectTo);
                }
                const msg = res.error || "Không thể tạo gói câu mới.";
                setError(msg);
                toast.error(`Thất bại: ${msg}`);
                return;
            }

            toast.success(`Đã tạo nhanh gói câu "${res.data.name}" và áp dụng vào vé!`);
            setName("");
            setDurationMinutes(240);
            setPriceVnd(200000);
            setOvertimeHourlyVnd(50000);
            onCreated(res.data);
            onClose();
            queryClient.invalidateQueries({ queryKey: ["fishing-catalog", "packages"] });
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : "Thất bại: Có lỗi xảy ra!";
            setError(message);
            toast.error(`Thất bại: ${message}`);
        } finally {
            setIsSubmitting(false);
        }
    }

    function handleSelectPreset(preset: number) {
        setDurationMinutes(preset);
        if (!name || name.startsWith("Ca ")) {
            const hours = preset / 60;
            setName(hours >= 1 && preset % 60 === 0 ? `Ca ${hours} tiếng` : `Ca ${preset} phút`);
        }
    }

    return (
        <BottomSheet
            isOpen={isOpen}
            onClose={() => {
                setError("");
                setName("");
                setDurationMinutes(240);
                setPriceVnd(200000);
                setOvertimeHourlyVnd(50000);
                onClose();
            }}
            title="Tạo nhanh gói câu / ca câu"
            description="Đồng bộ trực tiếp với danh mục hồ câu theo đơn vị phút chuẩn."
        >
            <form onSubmit={handleSave} className="space-y-4">
                {error && <InlineAlert type="error" message={error} />}

                <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#17201A]">
                        Tên gói câu <span className="text-rose-600">*</span>
                    </label>
                    <Input
                        autoFocus
                        placeholder="Ví dụ: Ca 4 tiếng, Ca 6 tiếng, Ca sáng..."
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        disabled={isSubmitting}
                    />
                </div>

                {/* THỜI LƯỢNG (PHÚT) */}
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <label className="text-xs font-semibold text-[#17201A]">
                            Thời lượng (Phút) <span className="text-rose-600">*</span>
                        </label>
                        <span className="text-[11px] font-bold text-[#246B38] bg-[#E8F3E5] px-2 py-0.5 rounded-md">
                            {formatDuration(Number(durationMinutes) || 0)}
                        </span>
                    </div>

                    <Input
                        type="number"
                        step="15"
                        min="15"
                        max="1440"
                        placeholder="VD: 240 (tương đương 4 tiếng)"
                        value={durationMinutes}
                        onChange={(e) => setDurationMinutes(e.target.value)}
                        disabled={isSubmitting}
                    />

                    {/* Dải phím chọn nhanh thời lượng */}
                    <div className="space-y-1 pt-0.5">
                        <span className="text-[11px] text-[#66716A]">Chọn nhanh:</span>
                        <div className="flex flex-wrap gap-1.5">
                            {PRESET_DURATIONS.map((preset) => {
                                const isSelected = Number(durationMinutes) === preset;
                                return (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => handleSelectPreset(preset)}
                                        disabled={isSubmitting}
                                        className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                                            isSelected
                                                ? "bg-[#246B38] text-white border-[#246B38] shadow-xs"
                                                : "bg-[#F7F9F5] text-[#17201A] border-[#E3E8E3] hover:bg-[#EEF3EB]"
                                        }`}
                                    >
                                        {preset >= 60 && preset % 60 === 0
                                            ? `${preset / 60}h (${preset}p)`
                                            : `${preset} phút`}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* ĐƠN GIÁ & PHỤ THU QUÁ GIỜ */}
                <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#17201A]">
                            Giá vé (VNĐ) <span className="text-rose-600">*</span>
                        </label>
                        <Input
                            type="number"
                            step="10000"
                            min="0"
                            value={priceVnd}
                            onChange={(e) => setPriceVnd(e.target.value)}
                            disabled={isSubmitting}
                        />
                    </div>

                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#17201A]">
                            Phụ thu quá giờ (VNĐ/h)
                        </label>
                        <Input
                            type="number"
                            step="5000"
                            min="0"
                            placeholder="50,000"
                            value={overtimeHourlyVnd}
                            onChange={(e) => setOvertimeHourlyVnd(e.target.value)}
                            disabled={isSubmitting}
                        />
                    </div>
                </div>

                <div className="flex gap-2 pt-2">
                    <Button
                        type="submit"
                        size="md"
                        variant="primary"
                        isLoading={isSubmitting}
                        loadingText="Đang lưu…"
                        className="flex-1 font-bold shadow-xs"
                    >
                        Lưu nhanh & Áp dụng
                    </Button>
                    <Button
                        type="button"
                        size="md"
                        variant="outline"
                        onClick={onClose}
                        disabled={isSubmitting}
                    >
                        Hủy
                    </Button>
                </div>
            </form>
        </BottomSheet>
    );
}

// -----------------------------------------------------------------------------
// 3. BOTTOM SHEET: THÊM SẢN PHẨM MỚI
// -----------------------------------------------------------------------------
interface AddQuickProductSheetProps {
    isOpen: boolean;
    onClose: () => void;
    onCreated: (prod: RetailProduct) => void;
}

function AddQuickProductSheet({ isOpen, onClose, onCreated }: AddQuickProductSheetProps) {
    const router = useRouter();
    const toast = useToast();
    const [name, setName] = useState("");
    const [priceVnd, setPriceVnd] = useState<number | string>(15000);
    const [initialStock, setInitialStock] = useState<number | string>(20);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState("");

    async function handleSave(e: FormEvent) {
        e.preventDefault();
        e.stopPropagation();
        const trimmed = name.trim();
        const p = Number(priceVnd);
        const s = Number(initialStock);

        if (!trimmed) {
            setError("Tên sản phẩm không được để trống.");
            return;
        }
        if (isNaN(p) || p < 0) {
            setError("Đơn giá bán không hợp lệ.");
            return;
        }

        setIsSubmitting(true);
        setError("");

        try {
            const res = await addQuickProductAction({
                name: trimmed,
                priceVnd: p,
                initialStock: isNaN(s) ? 0 : s,
            });

            if (res.ok && res.data) {
                setName("");
                toast.success(`Đã thêm nhanh sản phẩm "${res.data.name}" vào giỏ hàng!`);
                onCreated({
                    id: res.data.id,
                    name: res.data.name,
                    sku: res.data.sku,
                    priceVnd: res.data.priceVnd,
                    stock: res.data.stock,
                });
                onClose();
            } else {
                if (res.redirectTo) {
                    toast.error(res.error || "Yêu cầu đăng nhập lại");
                    router.push(res.redirectTo);
                    return;
                }
                const msg = res.error || "Không thể tạo sản phẩm.";
                setError(msg);
                toast.error(msg);
            }
        } catch {
            const msg = "Lỗi kết nối khi lưu sản phẩm.";
            setError(msg);
            toast.error(msg);
        } finally {
            setIsSubmitting(false);
        }
    }

    return (
        <BottomSheet
            isOpen={isOpen}
            onClose={() => {
                setError("");
                setName("");
                onClose();
            }}
            title="Thêm nhanh sản phẩm / dịch vụ"
            description="Tạo mặt hàng mới và tự động thêm ngay 1 món vào vé mở hồ."
        >
            <form onSubmit={handleSave} className="space-y-4">
                {error && <InlineAlert type="error" message={error} />}

                <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#17201A]">
                        Tên mặt hàng <span className="text-rose-600">*</span>
                    </label>
                    <Input
                        autoFocus
                        placeholder="Ví dụ: Nước suối Aquafina, Mồi ốc, Bánh mì..."
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        disabled={isSubmitting}
                    />
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#17201A]">
                            Đơn giá bán (VNĐ) <span className="text-rose-600">*</span>
                        </label>
                        <Input
                            type="number"
                            step="1000"
                            min="0"
                            value={priceVnd}
                            onChange={(e) => setPriceVnd(e.target.value)}
                            disabled={isSubmitting}
                        />
                    </div>

                    <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-[#17201A]">
                            Nhập kho ban đầu
                        </label>
                        <Input
                            type="number"
                            min="0"
                            value={initialStock}
                            onChange={(e) => setInitialStock(e.target.value)}
                            disabled={isSubmitting}
                        />
                    </div>
                </div>

                <div className="flex gap-2 pt-2">
                    <Button
                        type="submit"
                        size="md"
                        variant="primary"
                        isLoading={isSubmitting}
                        loadingText="Đang lưu…"
                        className="flex-1 font-bold shadow-xs"
                    >
                        Lưu & Thêm vào vé
                    </Button>
                    <Button
                        type="button"
                        size="md"
                        variant="outline"
                        onClick={onClose}
                        disabled={isSubmitting}
                    >
                        Hủy
                    </Button>
                </div>
            </form>
        </BottomSheet>
    );
}

// -----------------------------------------------------------------------------
// 4. BOTTOM SHEET: THÊM QUY ĐỊNH THU LẠI CÁ
// -----------------------------------------------------------------------------
interface AddQuickFishTypeSheetProps {
    isOpen: boolean;
    onClose: () => void;
    onCreated: (fish: SelectFishType) => void;
}

function AddQuickFishTypeSheet({ isOpen, onClose, onCreated }: AddQuickFishTypeSheetProps) {
    const router = useRouter();
    const toast = useToast();
    const [name, setName] = useState("");
    const [pricePerKg, setPricePerKg] = useState<number | string>(35000);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState("");

    async function handleSave(e: FormEvent) {
        e.preventDefault();
        e.stopPropagation();
        const trimmed = name.trim();
        const p = Number(pricePerKg);

        if (!trimmed) {
            setError("Tên loại cá không được để trống.");
            return;
        }
        if (isNaN(p) || p <= 0) {
            setError("Đơn giá thu mua/kg phải lớn hơn 0đ.");
            return;
        }

        setIsSubmitting(true);
        setError("");

        try {
            const res = await addQuickFishTypeAction({
                name: trimmed,
                pricePerKg: p,
            });

            if (res.ok && res.data) {
                setName("");
                toast.success(`Đã thêm quy định thu lại cá "${res.data.name}"!`);
                onCreated(res.data);
                onClose();
            } else {
                if (res.redirectTo) {
                    toast.error(res.error || "Yêu cầu đăng nhập lại");
                    router.push(res.redirectTo);
                    return;
                }
                const msg = res.error || "Không thể tạo quy định thu lại cá.";
                setError(msg);
                toast.error(msg);
            }
        } catch {
            const msg = "Lỗi kết nối khi lưu quy định cá.";
            setError(msg);
            toast.error(msg);
        } finally {
            setIsSubmitting(false);
        }
    }

    return (
        <BottomSheet
            isOpen={isOpen}
            onClose={() => {
                setError("");
                setName("");
                onClose();
            }}
            title="Thêm quy định thu lại cá"
            description="Cấu hình loại cá và giá thu mua/kg theo chính sách hồ câu."
        >
            <form onSubmit={handleSave} className="space-y-4">
                {error && <InlineAlert type="error" message={error} />}

                <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#17201A]">
                        Tên loại cá <span className="text-rose-600">*</span>
                    </label>
                    <Input
                        autoFocus
                        placeholder="Ví dụ: Cá Trắm đen, Cá Chép giòn, Cá Rô phi..."
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        disabled={isSubmitting}
                    />
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[#17201A]">
                        Giá thu lại (VNĐ / kg) <span className="text-rose-600">*</span>
                    </label>
                    <Input
                        type="number"
                        step="1000"
                        min="1000"
                        value={pricePerKg}
                        onChange={(e) => setPricePerKg(e.target.value)}
                        disabled={isSubmitting}
                    />
                </div>

                <div className="flex gap-2 pt-2">
                    <Button
                        type="submit"
                        size="md"
                        variant="primary"
                        isLoading={isSubmitting}
                        loadingText="Đang lưu…"
                        className="flex-1 font-bold shadow-xs"
                    >
                        Lưu quy định
                    </Button>
                    <Button
                        type="button"
                        size="md"
                        variant="outline"
                        onClick={onClose}
                        disabled={isSubmitting}
                    >
                        Hủy
                    </Button>
                </div>
            </form>
        </BottomSheet>
    );
}
