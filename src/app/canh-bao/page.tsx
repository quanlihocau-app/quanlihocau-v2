import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Role } from "@/generated/prisma/client";
import { privateRouteMetadata } from "@/lib/metadata";
import { getPageSession } from "@/lib/server-session";
import { getTenantContext } from "@/lib/tenant";

import { FraudAlertsClient } from "./fraud-alerts-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    ...privateRouteMetadata,
    title: "Cảnh báo & Lịch sử",
};

export default async function FraudAlertsPage() {
    const session = await getPageSession();
    if (!session?.user?.email) {
        redirect("/login");
    }

    const tenant = await getTenantContext();
    if (!tenant) {
        redirect("/403");
    }

    if (tenant.role !== Role.OWNER && tenant.role !== Role.MANAGER) {
        redirect("/403");
    }

    return (
        <FraudAlertsClient
            lakeName={tenant.lakeName}
            canEditSettings={tenant.role === Role.OWNER}
        />
    );
}
