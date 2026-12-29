-- AlterTable: InventoryBatch
ALTER TABLE "InventoryBatch"
ADD COLUMN IF NOT EXISTS "isTestExcluded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: InventoryMovement
ALTER TABLE "InventoryMovement"
ADD COLUMN IF NOT EXISTS "isTestExcluded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: ItemSerial
ALTER TABLE "ItemSerial"
ADD COLUMN IF NOT EXISTS "isTestExcluded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: Quotation
ALTER TABLE "Quotation"
ADD COLUMN IF NOT EXISTS "isTestExcluded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "testExcludedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "testExcludedReason" TEXT,
ADD COLUMN IF NOT EXISTS "testExcludedById" TEXT;

-- AlterTable: Sale
ALTER TABLE "Sale"
ADD COLUMN IF NOT EXISTS "isTestExcluded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "testExcludedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "testExcludedReason" TEXT,
ADD COLUMN IF NOT EXISTS "testExcludedById" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "InventoryBatch_isTestExcluded_idx" ON "InventoryBatch"("isTestExcluded");
CREATE INDEX IF NOT EXISTS "InventoryMovement_isTestExcluded_idx" ON "InventoryMovement"("isTestExcluded");
CREATE INDEX IF NOT EXISTS "ItemSerial_isTestExcluded_idx" ON "ItemSerial"("isTestExcluded");
CREATE INDEX IF NOT EXISTS "Quotation_isTestExcluded_idx" ON "Quotation"("isTestExcluded");
CREATE INDEX IF NOT EXISTS "Sale_isTestExcluded_idx" ON "Sale"("isTestExcluded");
