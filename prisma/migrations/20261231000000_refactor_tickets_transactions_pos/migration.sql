-- Safe Additive Migration: Tickets & ShiftTransaction Ledger, PondPricingSettings, MonthlyOperatingCost
-- Zero destructive changes: all new columns have safe defaults or are nullable.

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ShiftTransactionType') THEN
        CREATE TYPE "ShiftTransactionType" AS ENUM (
            'THU_VE',
            'THU_NOI_CA',
            'THU_PHAT_SINH',
            'CHI_TRA_CA',
            'CHI_VAT',
            'HOAN_HUY_VE'
        );
    END IF;
END $$;

-- 1. Extend FishingSession
ALTER TABLE "FishingSession"
    ADD COLUMN IF NOT EXISTS "openedShiftId" TEXT,
    ADD COLUMN IF NOT EXISTS "baseTicketPaidVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "extensionPaidVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "extensionCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "surchargeActualVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "surchargeExplain" TEXT,
    ADD COLUMN IF NOT EXISTS "prizeBonusVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "reprintCount" INTEGER NOT NULL DEFAULT 0;

-- 2. Extend FishBuyback
ALTER TABLE "FishBuyback"
    ADD COLUMN IF NOT EXISTS "sessionId" TEXT,
    ADD COLUMN IF NOT EXISTS "disposition" TEXT NOT NULL DEFAULT 'SELL_BACK',
    ADD COLUMN IF NOT EXISTS "photoUrl" TEXT;

-- 3. Extend ShiftClose
ALTER TABLE "ShiftClose"
    ADD COLUMN IF NOT EXISTS "ownerRemittanceVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "differenceReason" TEXT;

-- 4. Extend ShiftPettyCash
ALTER TABLE "ShiftPettyCash"
    ADD COLUMN IF NOT EXISTS "paymentMethod" TEXT NOT NULL DEFAULT 'CASH',
    ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'OTHER',
    ADD COLUMN IF NOT EXISTS "staffUserId" TEXT,
    ADD COLUMN IF NOT EXISTS "staffName" TEXT;

-- 5. Create ShiftTransaction (Append-Only Ledger tied to shiftId)
CREATE TABLE IF NOT EXISTS "ShiftTransaction" (
    "id" TEXT NOT NULL,
    "lakeId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "type" "ShiftTransactionType" NOT NULL,
    "direction" "PaymentDirection" NOT NULL,
    "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'CASH',
    "amountVnd" INTEGER NOT NULL,
    "sessionId" TEXT,
    "invoiceId" TEXT,
    "pettyCashId" TEXT,
    "category" TEXT,
    "staffUserId" TEXT,
    "note" TEXT,
    "receiptImageUrl" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShiftTransaction_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ShiftTransaction_lakeId_shiftId_type_idx" ON "ShiftTransaction"("lakeId", "shiftId", "type");
CREATE INDEX IF NOT EXISTS "ShiftTransaction_lakeId_createdAt_idx" ON "ShiftTransaction"("lakeId", "createdAt");
CREATE INDEX IF NOT EXISTS "ShiftTransaction_lakeId_sessionId_idx" ON "ShiftTransaction"("lakeId", "sessionId");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ShiftTransaction_lakeId_fkey') THEN
        ALTER TABLE "ShiftTransaction" ADD CONSTRAINT "ShiftTransaction_lakeId_fkey" FOREIGN KEY ("lakeId") REFERENCES "Lake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ShiftTransaction_shiftId_fkey') THEN
        ALTER TABLE "ShiftTransaction" ADD CONSTRAINT "ShiftTransaction_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- 6. Create PondPricingSettings
CREATE TABLE IF NOT EXISTS "PondPricingSettings" (
    "id" TEXT NOT NULL,
    "lakeId" TEXT NOT NULL,
    "baseTicketPriceVnd" INTEGER NOT NULL DEFAULT 320000,
    "maxFishSurchargeVnd" INTEGER NOT NULL DEFAULT 200000,
    "surchargeMode" TEXT NOT NULL DEFAULT 'BREAK_EVEN',
    "breakEvenThresholdVnd" INTEGER NOT NULL DEFAULT 300000,
    "weightThresholdKg" DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    "extensionMode" TEXT NOT NULL DEFAULT 'NEW_TICKET',
    "fishStockKg" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "fishStockAvgCostPerKg" INTEGER NOT NULL DEFAULT 50000,
    "alertWebhookUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PondPricingSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PondPricingSettings_lakeId_key" ON "PondPricingSettings"("lakeId");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PondPricingSettings_lakeId_fkey') THEN
        ALTER TABLE "PondPricingSettings" ADD CONSTRAINT "PondPricingSettings_lakeId_fkey" FOREIGN KEY ("lakeId") REFERENCES "Lake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- 7. Create MonthlyOperatingCost
CREATE TABLE IF NOT EXISTS "MonthlyOperatingCost" (
    "id" TEXT NOT NULL,
    "lakeId" TEXT NOT NULL,
    "monthKey" TEXT NOT NULL,
    "fishRestockVnd" INTEGER NOT NULL DEFAULT 0,
    "drinksBaitRestockVnd" INTEGER NOT NULL DEFAULT 0,
    "staffSalaryTotalVnd" INTEGER NOT NULL DEFAULT 0,
    "fixedOverheadVnd" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonthlyOperatingCost_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MonthlyOperatingCost_lakeId_monthKey_key" ON "MonthlyOperatingCost"("lakeId", "monthKey");
CREATE INDEX IF NOT EXISTS "MonthlyOperatingCost_lakeId_monthKey_idx" ON "MonthlyOperatingCost"("lakeId", "monthKey");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MonthlyOperatingCost_lakeId_fkey') THEN
        ALTER TABLE "MonthlyOperatingCost" ADD CONSTRAINT "MonthlyOperatingCost_lakeId_fkey" FOREIGN KEY ("lakeId") REFERENCES "Lake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
