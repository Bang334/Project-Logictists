ALTER TABLE "system_settings"
    DROP COLUMN IF EXISTS "enforceWeightBalance",
    DROP COLUMN IF EXISTS "weightBalancePenaltyVndPerPercent",
    DROP COLUMN IF EXISTS "maxLateralImbalancePercent",
    DROP COLUMN IF EXISTS "maxLongitudinalImbalancePercent";
