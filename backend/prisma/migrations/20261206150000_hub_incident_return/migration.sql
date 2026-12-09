BEGIN;
ALTER TYPE "PackageStatus" ADD VALUE 'RETURN_HELD';
ALTER TYPE "WarehouseReceiptResult" ADD VALUE 'RETURNED_TO_WAREHOUSE';
ALTER TABLE hub_incidents
  ADD COLUMN "returnRequested" boolean NOT NULL DEFAULT false,
  ADD COLUMN "returnApprovedPlanVersion" integer,
  DROP CONSTRAINT hub_incidents_kind_check,
  ADD CONSTRAINT hub_incidents_kind_check CHECK (kind IN ('MISSING', 'DAMAGED', 'REJECTED', 'BREAKDOWN')),
  ADD CONSTRAINT hub_incidents_return_workflow_check CHECK (
    (NOT "returnRequested" OR (status = 'PENDING_REVIEW' AND kind IN ('REJECTED', 'BREAKDOWN')))
    AND ("returnApprovedPlanVersion" IS NULL OR (status = 'IN_PROGRESS' AND NOT "returnRequested"))
  );
CREATE INDEX hub_incidents_status_due_idx ON hub_incidents (status, "dueAt");

ALTER TABLE warehouse_receipt_items
  ADD CONSTRAINT hub_receipt_return_condition_check CHECK (
    result::text <> 'RETURNED_TO_WAREHOUSE'
    OR (condition IS NOT NULL AND "measuredLengthMm" IS NULL AND "measuredWidthMm" IS NULL
      AND "measuredHeightMm" IS NULL AND "measuredWeightG" IS NULL)
  );
ALTER TABLE packages
  ADD CONSTRAINT hub_package_return_custody_check CHECK (
    status::text <> 'RETURN_HELD' OR ("currentTripId" IS NULL AND "currentLocationId" IS NOT NULL)
  );
COMMIT;
