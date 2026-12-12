-- Drop transportMode column/enum and update hub constraints/triggers to apply uniformly without transportMode.
BEGIN;

ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "hub_order_review_metadata";
ALTER TABLE "orders" ADD CONSTRAINT "hub_order_review_metadata" CHECK (
  ("reviewStatus" IS NULL OR "submittedAt" IS NOT NULL)
  AND ("reviewStatus" IS NULL OR "reviewStatus" = 'SUBMITTED' OR ("reviewedAt" IS NOT NULL AND "reviewedByUserId" IS NOT NULL))
  AND ("serviceConfirmedAt" IS NULL OR ("reviewStatus" IS NOT NULL AND "reviewStatus" = 'APPROVED'))
);

CREATE OR REPLACE FUNCTION hub_order_endpoints_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE order_id text; request orders%ROWTYPE; source_id text; destination_id text;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN order_id := COALESCE(NEW.id, OLD.id);
  ELSE order_id := COALESCE(NEW."orderId", OLD."orderId"); END IF;
  SELECT * INTO request FROM orders WHERE id = order_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF request.status = 'DRAFT' AND request."reviewStatus" IS NULL THEN RETURN NULL; END IF;
  SELECT "locationId" INTO source_id FROM order_stops WHERE "orderId" = order_id AND type = 'PICKUP';
  SELECT "locationId" INTO destination_id FROM order_stops WHERE "orderId" = order_id AND type = 'DELIVERY';
  IF (SELECT count(*) FROM order_stops WHERE "orderId" = order_id) <> 2
    OR source_id IS NULL OR destination_id IS NULL OR source_id = destination_id THEN
    RAISE EXCEPTION 'HUB_ORDER_TWO_DISTINCT_WAREHOUSES_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION hub_assert_receipt_package(receipt_type text, location_id text, stop_id text, package_id text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE package_order_id text;
BEGIN
  SELECT COALESCE(p."orderId", i."orderId") INTO package_order_id FROM packages p
    LEFT JOIN order_items i ON i.id = p."orderItemId" WHERE p.id = package_id;
  IF package_order_id IS NULL OR NOT EXISTS (SELECT 1 FROM orders WHERE id = package_order_id FOR SHARE) THEN
    RAISE EXCEPTION 'HUB_RECEIPT_ORDER_REQUIRED' USING ERRCODE = '23514';
  END IF;
  IF receipt_type = 'FROM_SHIPPER' AND NOT EXISTS (
    SELECT 1 FROM order_stops WHERE "orderId" = package_order_id AND type = 'PICKUP' AND "locationId" = location_id FOR SHARE
  ) THEN RAISE EXCEPTION 'HUB_RECEIPT_SOURCE_MISMATCH' USING ERRCODE = '23514'; END IF;
  IF receipt_type = 'FROM_TRIP' AND NOT EXISTS (
    SELECT 1 FROM stop_tasks t LEFT JOIN allocations a ON a.id = t."allocationId"
    WHERE t."tripStopId" = stop_id AND t.action = 'UNLOAD'
      AND COALESCE(t."packageId", a."packageId") = package_id FOR SHARE OF t
  ) THEN RAISE EXCEPTION 'HUB_RECEIPT_PACKAGE_NOT_EXPECTED' USING ERRCODE = '23514'; END IF;
END $$;

DROP INDEX IF EXISTS "orders_branchId_transportMode_reviewStatus_idx";
CREATE INDEX "orders_branchId_reviewStatus_idx" ON "orders"("branchId", "reviewStatus");

ALTER TABLE "orders" DROP COLUMN IF EXISTS "transportMode";
DROP TYPE IF EXISTS "TransportMode";

COMMIT;
