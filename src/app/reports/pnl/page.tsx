import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Role } from "@/generated/prisma/client";
import { privateRouteMetadata } from "@/lib/metadata";
import { getPageSession } from "@/lib/server-session";
import { getTenantContext } from "@/lib/tenant";

import { PnlReportClient } from "./pnl-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    ...privateRouteMetadata,
    title: "Báo cáo Lời/Lỗ Tháng (P&L)",
};

export default async function MonthlyPnlPage() {
    const session = await getPageSession();
    if (!session?.user?.email) redirect("/login");

    const tenant = await getTenantContext();
    if (!tenant || tenant.role !== Role.OWNER) {
        redirect("/403");
    }

    return <PnlReportClient lakeName={tenant.lakeName} />;
}
