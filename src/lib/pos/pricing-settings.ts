import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
    DEFAULT_POND_PRICING_CONFIG,
    type ExtensionMode,
    type PondPricingConfig,
    type SurchargeMode,
} from "@/lib/pos/surcharge-engine";

export * from "@/lib/pos/surcharge-engine";

type DbClient = Prisma.TransactionClient | typeof prisma;

export async function getPondPricingSettings(
    lakeId: string,
    db: DbClient = prisma,
): Promise<PondPricingConfig> {
    try {
        const row = await db.pondPricingSettings.findUnique({
            where: { lakeId },
        });
        if (!row) return { ...DEFAULT_POND_PRICING_CONFIG };
        return {
            baseTicketPriceVnd: row.baseTicketPriceVnd,
            maxFishSurchargeVnd: row.maxFishSurchargeVnd,
            surchargeMode: (row.surchargeMode as SurchargeMode) || "BREAK_EVEN",
            breakEvenThresholdVnd: row.breakEvenThresholdVnd,
            weightThresholdKg: row.weightThresholdKg,
            extensionMode: (row.extensionMode as ExtensionMode) || "NEW_TICKET",
            fishStockKg: row.fishStockKg,
            fishStockAvgCostPerKg: row.fishStockAvgCostPerKg,
            alertWebhookUrl: row.alertWebhookUrl,
        };
    } catch {
        return { ...DEFAULT_POND_PRICING_CONFIG };
    }
}
