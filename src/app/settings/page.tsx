import type { Metadata } from "next";
import { getPageSession } from "@/lib/server-session";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Role } from "@/generated/prisma/client";
import { LakeProfileForm } from "./lake-profile-form";
import { PricingRulesForm } from "./pricing-rules-form";
import { prisma } from "@/lib/prisma";
import { getTenantContext } from "@/lib/tenant";
import { privateRouteMetadata } from "@/lib/metadata";

import { NegativeInventoryToggle } from "./negative-inventory-toggle";
import { SubscriptionBanner } from "./subscription-banner";
import { PwaInstallSettingRow } from "./pwa-install-button";
import { SessionAlarmSettingsRow } from "@/components/sessions/session-alarm-settings-row";
import { TourSettingsRow } from "@/components/tour/tour-settings-row";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { MobileAppHeader } from "@/components/layout/mobile-app-header";

export const metadata: Metadata = {
    ...privateRouteMetadata,
    title: "Cài đặt hồ & Dịch vụ",
};

// Arrow icon for menu rows
function ChevronRight({ className }: { className?: string }) {
    return (
        <svg
            className={className ?? "h-4 w-4 shrink-0 text-[#8A938D]"}
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2.5}
            stroke="currentColor"
        >
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
        </svg>
    );
}

export default async function SettingsPage() {
    const session = await getPageSession();

    if (!session?.user?.email) {
        redirect("/login");
    }

    const tenantContext = await getTenantContext();

    if (!tenantContext) {
        return (
            <main className="mx-auto flex min-h-screen max-w-lg items-center px-6 py-12">
                <div className="w-full rounded-2xl border border-[#D9534F]/30 bg-[#FCEEED] p-8 text-center">
                    <h1 className="text-xl font-bold text-[#D9534F]">
                        Chưa có quyền truy cập
                    </h1>
                    <p className="mt-2 text-xs text-[#D9534F]">
                        Tài khoản ({session.user.email}) hiện chưa được gán quyền
                        hoặc hồ câu đã bị xóa. Vui lòng liên hệ quản trị viên.
                    </p>
                </div>
            </main>
        );
    }

    const [lake, spotsCount, staffCount, currentUser] = await Promise.all([
        prisma.lake.findUnique({
            where: { id: tenantContext.lakeId },
            select: {
                id: true,
                name: true,
                contactPhone: true,
                bankCode: true,
                bankAccountNumber: true,
                bankAccountName: true,
                allowNegativeInventory: true,
                subscriptionPlan: true,
                subscriptionStatus: true,
                subscriptionExpiresAt: true,
            },
        }),
        prisma.hut.count({
            where: { lakeId: tenantContext.lakeId, deletedAt: null },
        }),
        prisma.membership.count({
            where: {
                lakeId: tenantContext.lakeId,
                deletedAt: null,
                role: { in: [Role.STAFF, Role.MANAGER] },
            },
        }),
        prisma.user.findUnique({
            where: { id: tenantContext.userId },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                phoneVerified: true,
                systemRole: true,
            },
        }),
    ]);

    const isOwner = tenantContext.role === Role.OWNER;
    const isManager = tenantContext.role === Role.MANAGER;
    const roleBadge = isOwner ? "Chủ hồ" : isManager ? "Quản lý" : "Nhân viên";

    return (
        <div className="mobile-pos-shell font-serif">
            <div className="mobile-pos-frame pb-tab-safe">
            {/* ── App Header ─────────────────────────────────────────── */}
            <MobileAppHeader
                lakeName={tenantContext.lakeName}
                isSupportMode={tenantContext.isSupportMode}
            />

            <main className="flex-1 overflow-y-auto px-4 pt-4 pb-4 sm:px-5">

            {/* ── Standardized Green Gradient Banner (Đồng bộ trang Đang câu) ── */}
            <div className="w-full mb-4 rounded-2xl border border-emerald-200/90 bg-linear-to-r from-[#F0FDF4] via-white to-[#F0FDF4] px-4 py-3.5 shadow-2xs font-serif">
                <div className="flex items-center justify-between gap-3 w-full">
                    <div className="flex items-center gap-2">
                        <div className="h-4.5 w-1.5 rounded-full bg-[#16A34A] shrink-0" />
                        <h1 className="text-xs sm:text-[13px] font-bold uppercase tracking-normal text-[#0F172A] font-serif leading-none whitespace-nowrap">
                            CÀI ĐẶT HỆ THỐNG
                        </h1>
                    </div>
                    <span className="inline-flex items-center rounded-full bg-[#DCFCE7] px-2.5 py-1 text-[11px] font-bold text-[#166534] border border-[#BBF7D0] shadow-2xs font-serif shrink-0 whitespace-nowrap">
                        {roleBadge}
                    </span>
                </div>
            </div>

            {/* ── Account Information Card ────────────── */}
            {currentUser && (
                <div className="mb-4 rounded-2xl border border-[#E3E8E3] bg-white p-4 shadow-xs">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#E8F3E5] text-[#246B38] font-bold text-sm">
                                {currentUser.name.charAt(0).toUpperCase()}
                            </div>
                            <div>
                                <h2 className="text-sm font-bold text-[#17201A] leading-tight">{currentUser.name}</h2>
                                <p className="text-[11px] text-[#66716A]">{currentUser.email}</p>
                            </div>
                        </div>

                    </div>

                    {currentUser.phone && (
                        <div className="mt-3 flex items-center justify-between border-t border-[#E3E8E3] pt-2.5 text-xs">
                            <span className="text-[#66716A]">Số điện thoại liên hệ:</span>
                            <span className="font-mono font-bold text-[#17201A]">{currentUser.phone}</span>
                        </div>
                    )}
                </div>
            )}

            {lake && (
                <>
                    <LakeProfileForm
                        initialName={lake.name}
                        initialPhone={lake.contactPhone}
                        initialBankCode={lake.bankCode}
                        initialAccountNumber={lake.bankAccountNumber}
                        initialAccountName={lake.bankAccountName}
                        canEdit={isOwner}
                    />
                    <PricingRulesForm canEdit={isOwner} />
                </>
            )}

            {/* ── SaaS Subscription Status Card ──────────────────────── */}
            {lake && (
                <div className="mb-4">
                    <SubscriptionBanner
                        plan={lake.subscriptionPlan}
                        status={lake.subscriptionStatus}
                        expiresAt={lake.subscriptionExpiresAt ? lake.subscriptionExpiresAt.toISOString() : null}
                        spotsCount={spotsCount}
                        staffCount={staffCount}
                        canManage={isOwner}
                    />
                </div>
            )}

            {/* ── Menu list ─────────────────────────────────────────── */}
            <div className="space-y-2.5 md:space-y-0 md:grid md:grid-cols-2 lg:grid-cols-3 md:gap-3">
                {/* Quản trị hệ thống SaaS (Chỉ dành cho SUPER_ADMIN) */}
                {currentUser?.systemRole === "SUPER_ADMIN" && (
                    <Link
                        href="/admin/lakes"
                        className="menu-row bg-slate-900 text-white border-slate-700 hover:bg-slate-800 transition-colors shadow-sm md:col-span-2 lg:col-span-3"
                    >
                        <div className="flex items-center gap-3">
                            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500 text-slate-950 font-bold text-base shadow-xs shrink-0">
                                👑
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <p className="text-[14px] font-bold text-amber-400">
                                        Quản trị nền tảng SaaS
                                    </p>
                                    <span className="rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 border border-amber-500/30">
                                        ADMIN TAB
                                    </span>
                                </div>
                                <p className="text-[12px] text-slate-300 mt-0.5">
                                    Quản lý toàn bộ hồ câu, doanh thu, đơn hàng &amp; SMS OTP
                                </p>
                            </div>
                        </div>
                        <ChevronRight className="text-slate-400" />
                    </Link>
                )}

                {/* Tour hướng dẫn từng bước */}
                <TourSettingsRow />

                <Link href="/cashbook" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Thu chi riêng</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">Bán gà, bán máy · Điện, nước, internet, tiền hàng shipper</p>
                    </div>
                    <ChevronRight />
                </Link>

                {/* Khách hàng */}
                <Link href="/customers" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Khách hàng</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            Tên, số điện thoại và lịch sử tự động
                        </p>
                    </div>
                    <ChevronRight />
                </Link>

                {/* Hồ và ô câu */}
                <Link href="/facilities" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Hồ và ô câu</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            Khu A, khu B và các ô
                        </p>
                    </div>
                    <ChevronRight />
                </Link>

                {/* Ca và bảng giá */}
                <Link href="/pricing" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Ca và bảng giá</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            5 giờ, 10 giờ, phụ thu theo giờ
                        </p>
                    </div>
                    <ChevronRight />
                </Link>

                {/* Loại cá & giá thu mua */}
                <Link href="/fish-types" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Loại cá &amp; giá thu mua</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            Quản lý loại cá và đơn giá thu mua theo kg
                        </p>
                    </div>
                    <ChevronRight />
                </Link>

                {/* Sản phẩm và kho */}
                <Link href="/products" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Sản phẩm và kho</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            Cho bán âm có cảnh báo
                        </p>
                    </div>
                    <ChevronRight />
                </Link>

                {/* Nhân viên và quyền */}
                {(isOwner || isManager) && (
                    <Link href="/settings/members" className="menu-row">
                        <div>
                            <p className="text-[14px] font-semibold text-[#17201A]">Nhân viên và phân quyền</p>
                            <p className="text-[12px] text-[#66716A] mt-0.5">
                                Bản quyền sử dụng app, bảng tích chức năng &amp; đặt tên phân quyền
                            </p>
                        </div>
                        <ChevronRight />
                    </Link>
                )}

                <Link href="/chot-ca" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Chốt ca &amp; So khớp tiền</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            Đếm tiền thực tế, ghi chi vặt, in phiếu giao ca 58mm &amp; duyệt ca
                        </p>
                    </div>
                    <ChevronRight />
                </Link>

                {isOwner && (
                    <Link href="/reports/pnl" className="menu-row">
                        <div>
                            <p className="text-[14px] font-semibold text-[#17201A]">Báo cáo Lời / Lỗ Tháng (P&amp;L)</p>
                            <p className="text-[12px] text-[#66716A] mt-0.5">
                                3 chỉ số tổng quan, lợi nhuận ròng, giá trị cá tồn &amp; ứng lương NV
                            </p>
                        </div>
                        <ChevronRight />
                    </Link>
                )}

                {(isOwner || isManager) && (
                    <Link href="/canh-bao" className="menu-row">
                        <div>
                            <p className="text-[14px] font-semibold text-[#17201A]">Cảnh báo &amp; Lịch sử</p>
                            <p className="text-[12px] text-[#66716A] mt-0.5">
                                8 cảnh báo gian lận (Đỏ/Vàng) &amp; cài đặt ngưỡng chốt ca mù
                            </p>
                        </div>
                        <ChevronRight />
                    </Link>
                )}

                {(isOwner || isManager) && (
                    <Link href="/settings/nhat-ky" className="menu-row">
                        <div>
                            <p className="text-[14px] font-semibold text-[#17201A]">Lịch sử sửa/hủy vé</p>
                            <p className="text-[12px] text-[#66716A] mt-0.5">
                                Ai mở vé, sửa bill, hủy vé, đăng nhập — chỉ chủ hồ và quản lý xem
                            </p>
                        </div>
                        <ChevronRight />
                    </Link>
                )}

                {/* Máy in & Mẫu vé */}
                <Link href="/settings/printer" className="menu-row">
                    <div>
                        <p className="text-[14px] font-semibold text-[#17201A]">Máy in &amp; Mẫu vé</p>
                        <p className="text-[12px] text-[#66716A] mt-0.5">
                            Hóa đơn 58 mm, kết nối Bluetooth, USB-OTG, Wi-Fi
                        </p>
                    </div>
                    <ChevronRight />
                </Link>




                {/* Cảnh báo chuông & rung khi hết giờ */}
                <SessionAlarmSettingsRow />

                {/* Cài đặt App ra Màn hình chính (PWA) */}
                <PwaInstallSettingRow />

                {/* Cho phép bán âm kho */}
                {lake && (
                    <NegativeInventoryToggle
                        initialAllowNegative={lake.allowNegativeInventory ?? false}
                        canEdit={isOwner}
                    />
                )}
            </div>

            {/* ── Return to Sessions button ─────────────────────────── */}
            <div className="mt-6">
                <Link
                    href="/sessions"
                    className="flex w-full items-center justify-center rounded-full bg-[#4F9D5A] py-3.5 text-sm font-semibold text-white hover:bg-[#246B38] active:scale-[0.99] transition-all shadow-xs min-h-12"
                >
                    Về màn hình Đang câu
                </Link>
            </div>

            </main>

            <MobileBottomNav isSuperAdmin={currentUser?.systemRole === "SUPER_ADMIN"} />
            </div>
        </div>
    );
}
