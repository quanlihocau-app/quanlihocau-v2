import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { privateRouteMetadata } from "@/lib/metadata";
import { getPageSession } from "@/lib/server-session";
import { getTenantContext } from "@/lib/tenant";

import { BlindCloseClient } from "./blind-close-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    ...privateRouteMetadata,
    title: "Chốt ca & So khớp tiền",
};

export default async function BlindClosePage() {
    const session = await getPageSession();
    if (!session?.user?.email) {
        redirect("/login");
    }

    const tenant = await getTenantContext();
    if (!tenant) {
        redirect("/403");
    }

    return <BlindCloseClient />;
}
