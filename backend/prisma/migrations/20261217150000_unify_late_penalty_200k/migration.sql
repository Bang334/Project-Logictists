BEGIN;

ALTER TABLE "branches"
  ALTER COLUMN "lateDeliveryPenaltyMode" SET DEFAULT 'FIXED_PER_DAY',
  ALTER COLUMN "lateDeliveryPenaltyValue" SET DEFAULT 200000;

UPDATE "branches"
SET
  "lateDeliveryPenaltyMode" = 'FIXED_PER_DAY',
  "lateDeliveryPenaltyValue" = 200000,
  "updatedAt" = NOW()
WHERE
  "lateDeliveryPenaltyMode" <> 'FIXED_PER_DAY'
  OR "lateDeliveryPenaltyValue" <> 200000;

UPDATE "system_settings"
SET
  "lateDeliveryPenaltyMode" = 'FIXED_PER_DAY',
  "lateDeliveryPenaltyValue" = 200000,
  "version" = "version" + 1,
  "updatedAt" = NOW()
WHERE
  ("scopeType" = 'COMPANY' OR "overrideCostPenalty" = true)
  AND (
    "lateDeliveryPenaltyMode" IS DISTINCT FROM 'FIXED_PER_DAY'
    OR "lateDeliveryPenaltyValue" IS DISTINCT FROM 200000
  );

COMMIT;
