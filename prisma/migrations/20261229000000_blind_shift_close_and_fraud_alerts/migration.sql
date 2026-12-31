-- Additive migration for Blind Shift Close, Shift Petty Cash, Fraud Alerts & Pond Alert Settings
-- Safe for production: all new columns on ShiftClose are nullable or have safe defaults.

-- 1. Extend ShiftClose
ALTER TABLE "ShiftClose"
    ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'APPROVED',
    ADD COLUMN IF NOT EXISTS "submittedByUserId" TEXT,
    ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "reviewedByUserId" TEXT,
    ADD COLUMN IF NOT EXISTS "reviewedByName" TEXT,
    ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "reviewNote" TEXT,
    ADD COLUMN IF NOT EXISTS "openingFloatVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "actualCashVnd" INTEGER,
    ADD COLUMN IF NOT EXISTS "expectedCashVnd" INTEGER,
    ADD COLUMN IF NOT EXISTS "cashDifferenceVnd" INTEGER,
    ADD COLUMN IF NOT EXISTS "denominationsJson" TEXT,
    ADD COLUMN IF NOT EXISTS "handedOverSessionsJson" TEXT,
    ADD COLUMN IF NOT EXISTS "pettyCashTotalVnd" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "adjustmentOfId" TEXT;

CREATE INDEX IF NOT EXISTS "ShiftClose_shiftId_status_idx" ON "ShiftClose"("shiftId", "status");
CREATE INDEX IF NOT EXISTS "ShiftClose_status_createdAt_idx" ON "ShiftClose"("status", "createdAt");

-- 2. Create ShiftPettyCash (append-only petty cash slips)
CREATE TABLE IF NOT EXISTS "ShiftPettyCash" (
    "id" TEXT NOT NULL,
    "lakeId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "shiftCloseId" TEXT,
    "amountVnd" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "receiptImageUrl" TEXT,
    "hasReceiptImage" BOOLEAN NOT NULL DEFAULT false,
    "createdByUserId" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShiftPettyCash_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ShiftPettyCash_lakeId_shiftId_idx" ON "ShiftPettyCash"("lakeId", "shiftId");
CREATE INDEX IF NOT EXISTS "ShiftPettyCash_lakeId_createdAt_idx" ON "ShiftPettyCash"("lakeId", "createdAt");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ShiftPettyCash_lakeId_fkey') THEN
        ALTER TABLE "ShiftPettyCash" ADD CONSTRAINT "ShiftPettyCash_lakeId_fkey" FOREIGN KEY ("lakeId") REFERENCES "Lake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ShiftPettyCash_shiftCloseId_fkey') THEN
        ALTER TABLE "ShiftPettyCash" ADD CONSTRAINT "ShiftPettyCash_shiftCloseId_fkey" FOREIGN KEY ("shiftCloseId") REFERENCES "ShiftClose"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- 3. Create FraudAlert (append-only owner alerts)
CREATE TABLE IF NOT EXISTS "FraudAlert" (
    "id" TEXT NOT NULL,
    "lakeId" TEXT NOT NULL,
    "shiftId" TEXT,
    "ticketId" TEXT,
    "actorId" TEXT,
    "actorName" TEXT,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" TEXT,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "digestSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FraudAlert_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "FraudAlert_lakeId_severity_isRead_idx" ON "FraudAlert"("lakeId", "severity", "isRead");
CREATE INDEX IF NOT EXISTS "FraudAlert_lakeId_createdAt_idx" ON "FraudAlert"("lakeId", "createdAt");
CREATE INDEX IF NOT EXISTS "FraudAlert_lakeId_shiftId_idx" ON "FraudAlert"("lakeId", "shiftId");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FraudAlert_lakeId_fkey') THEN
        ALTER TABLE "FraudAlert" ADD CONSTRAINT "FraudAlert_lakeId_fkey" FOREIGN KEY ("lakeId") REFERENCES "Lake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- 4. Create PondAlertSettings (per-lake alert & blind-close thresholds)
CREATE TABLE IF NOT EXISTS "PondAlertSettings" (
    "id" TEXT NOT NULL,
    "lakeId" TEXT NOT NULL,
    "allowStaffViewExpectedCash" BOOLEAN NOT NULL DEFAULT false,
    "cashDiffThresholdVnd" INTEGER NOT NULL DEFAULT 10000,
    "itemRemoveMinutesThreshold" INTEGER NOT NULL DEFAULT 5,
    "itemRemoveAmountThresholdVnd" INTEGER NOT NULL DEFAULT 50000,
    "fishBuybackMaxKg" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    "zeroCloseMinutesThreshold" INTEGER NOT NULL DEFAULT 10,
    "operatingStartHour" INTEGER NOT NULL DEFAULT 5,
    "operatingEndHour" INTEGER NOT NULL DEFAULT 23,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PondAlertSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PondAlertSettings_lakeId_key" ON "PondAlertSettings"("lakeId");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PondAlertSettings_lakeId_fkey') THEN
        ALTER TABLE "PondAlertSettings" ADD CONSTRAINT "PondAlertSettings_lakeId_fkey" FOREIGN KEY ("lakeId") REFERENCES "Lake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
