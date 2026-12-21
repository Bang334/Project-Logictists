ALTER TABLE "branches"
    DROP COLUMN IF EXISTS "cargoHoldingCostVndPerTonHour";

ALTER TABLE "system_settings"
    DROP COLUMN IF EXISTS "unassignedOrderPenaltyVnd",
    DROP COLUMN IF EXISTS "maxRoutesPerDay",
    DROP COLUMN IF EXISTS "demoAllowOverride",
    DROP COLUMN IF EXISTS "cargoHoldingCostVndPerTonHour";
