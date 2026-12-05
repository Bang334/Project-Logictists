-- Additive foundation only. No legacy warehouse identity or position is inferred.
-- PostgreSQL 14+. Stop API/workers; test against a restored copy before deployment.
BEGIN;

-- CreateEnum
CREATE TYPE "TransportMode" AS ENUM ('HUB_TO_HUB');

-- CreateEnum
CREATE TYPE "TransportReviewStatus" AS ENUM ('SUBMITTED', 'NEEDS_INFORMATION', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "WarehouseReceiptType" AS ENUM ('FROM_SHIPPER', 'FROM_TRIP');

-- CreateEnum
CREATE TYPE "WarehouseReceiptStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WarehouseReceiptResult" AS ENUM ('PENDING', 'RECEIVED', 'MISSING', 'REJECTED');

-- CreateEnum
CREATE TYPE "WarehousePackageCondition" AS ENUM ('GOOD', 'DAMAGED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PackageEventType" ADD VALUE 'WAREHOUSE_RECEIVED';
ALTER TYPE "PackageEventType" ADD VALUE 'WAREHOUSE_DISCREPANCY';

-- AlterTable
ALTER TABLE "branches" ADD COLUMN     "regionId" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "reviewStatus" "TransportReviewStatus",
ADD COLUMN     "reviewedAt" TIMESTAMPTZ(3),
ADD COLUMN     "reviewedByUserId" TEXT,
ADD COLUMN     "serviceConfirmedAt" TIMESTAMPTZ(3),
ADD COLUMN     "submittedAt" TIMESTAMPTZ(3),
ADD COLUMN     "transportMode" "TransportMode";

-- AlterTable
ALTER TABLE "order_stops" ADD COLUMN "contactEmail" TEXT;
-- A separately deployed receiving-profile migration may already own locationId.
-- Reuse only the same nullable text shape; never overwrite an existing value.
ALTER TABLE "order_stops" ADD COLUMN IF NOT EXISTS "locationId" TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
    WHERE attrelid = 'order_stops'::regclass AND attname = 'locationId'
      AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT attisdropped) THEN
    RAISE EXCEPTION 'HUB_ORDER_STOP_LOCATION_SCHEMA_MISMATCH';
  END IF;
END $$;

-- AlterTable
ALTER TABLE "trip_stops" ADD COLUMN     "locationId" TEXT;

-- AlterTable
ALTER TABLE "stop_tasks" ADD COLUMN     "operationSequence" INTEGER;

-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "currentLocationId" TEXT,
ADD COLUMN     "currentTripId" TEXT,
ADD COLUMN     "declaredHeightMm" INTEGER,
ADD COLUMN     "declaredLengthMm" INTEGER,
ADD COLUMN     "declaredWeightG" BIGINT,
ADD COLUMN     "declaredWidthMm" INTEGER,
ADD COLUMN     "positionObservedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "vehicle_types" ADD COLUMN     "rearDoorHeightMm" INTEGER,
ADD COLUMN     "rearDoorWidthMm" INTEGER;

-- AlterTable
ALTER TABLE "pod_files" ADD COLUMN     "warehouseReceiptId" TEXT;

-- AlterTable
ALTER TABLE "locations" ADD COLUMN IF NOT EXISTS "provinceCode" TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
    WHERE attrelid = 'locations'::regclass AND attname = 'provinceCode'
      AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT attisdropped) THEN
    RAISE EXCEPTION 'HUB_LOCATION_PROVINCE_SCHEMA_MISMATCH';
  END IF;
END $$;

-- AlterTable
ALTER TABLE "load_placements" ADD COLUMN     "supportPackageId" TEXT;

-- AlterTable
ALTER TABLE "load_plans" ADD COLUMN     "sourceTripVersion" INTEGER;

-- AlterTable
ALTER TABLE "package_events" ADD COLUMN     "tripId" TEXT,
ADD COLUMN     "warehouseReceiptItemId" TEXT;

-- CreateTable
CREATE TABLE "regions" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_service_routes" (
    "id" TEXT NOT NULL,
    "sourceLocationId" TEXT NOT NULL,
    "destinationLocationId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "effectiveFrom" TIMESTAMPTZ(3) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "warehouse_service_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_receipts" (
    "id" TEXT NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "receiptType" "WarehouseReceiptType" NOT NULL,
    "tripStopId" TEXT,
    "status" "WarehouseReceiptStatus" NOT NULL DEFAULT 'DRAFT',
    "handedOverByName" TEXT,
    "receivedByUserId" TEXT,
    "receivedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "warehouse_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_receipt_items" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "result" "WarehouseReceiptResult" NOT NULL DEFAULT 'PENDING',
    "condition" "WarehousePackageCondition",
    "measuredLengthMm" INTEGER,
    "measuredWidthMm" INTEGER,
    "measuredHeightMm" INTEGER,
    "measuredWeightG" BIGINT,
    "discrepancyReason" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warehouse_receipt_items_pkey" PRIMARY KEY ("id")
);

-- These tables are served by the authorized NestJS/Prisma backend, not by an
-- unrestricted Supabase Data API. No client policies are opened by this migration.
ALTER TABLE regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_service_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_receipt_items ENABLE ROW LEVEL SECURITY;

-- CreateIndex
CREATE UNIQUE INDEX "regions_code_key" ON "regions"("code");

-- CreateIndex
CREATE INDEX "warehouse_service_routes_destinationLocationId_active_idx" ON "warehouse_service_routes"("destinationLocationId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_service_routes_sourceLocationId_destinationLocati_key" ON "warehouse_service_routes"("sourceLocationId", "destinationLocationId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_receipts_receiptNumber_key" ON "warehouse_receipts"("receiptNumber");

-- CreateIndex
CREATE INDEX "warehouse_receipts_locationId_status_createdAt_idx" ON "warehouse_receipts"("locationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "warehouse_receipts_tripStopId_idx" ON "warehouse_receipts"("tripStopId");

-- CreateIndex
CREATE INDEX "warehouse_receipt_items_packageId_result_idx" ON "warehouse_receipt_items"("packageId", "result");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_receipt_items_receiptId_packageId_key" ON "warehouse_receipt_items"("receiptId", "packageId");

-- CreateIndex
CREATE INDEX "branches_regionId_idx" ON "branches"("regionId");

-- CreateIndex
CREATE INDEX "orders_branchId_transportMode_reviewStatus_idx" ON "orders"("branchId", "transportMode", "reviewStatus");

-- CreateIndex
CREATE INDEX "order_stops_locationId_type_idx" ON "order_stops"("locationId", "type");

-- CreateIndex
CREATE INDEX "trip_stops_locationId_plannedArrivalTime_idx" ON "trip_stops"("locationId", "plannedArrivalTime");

-- CreateIndex
CREATE UNIQUE INDEX "stop_tasks_tripStopId_operationSequence_key" ON "stop_tasks"("tripStopId", "operationSequence");

-- CreateIndex
CREATE INDEX "packages_currentLocationId_status_idx" ON "packages"("currentLocationId", "status");

-- CreateIndex
CREATE INDEX "packages_currentTripId_idx" ON "packages"("currentTripId");

-- CreateIndex
CREATE INDEX "pod_files_warehouseReceiptId_uploadStatus_idx" ON "pod_files"("warehouseReceiptId", "uploadStatus");

-- CreateIndex
CREATE INDEX "locations_provinceCode_active_idx" ON "locations"("provinceCode", "active");

-- CreateIndex
CREATE INDEX "load_placements_loadPlanStepId_supportPackageId_idx" ON "load_placements"("loadPlanStepId", "supportPackageId");

-- CreateIndex
CREATE INDEX "package_events_locationId_occurredAt_idx" ON "package_events"("locationId", "occurredAt");

-- CreateIndex
CREATE INDEX "package_events_tripId_occurredAt_idx" ON "package_events"("tripId", "occurredAt");

-- CreateIndex
CREATE INDEX "package_events_warehouseReceiptItemId_idx" ON "package_events"("warehouseReceiptItemId");

-- AddForeignKey
ALTER TABLE "branches" ADD CONSTRAINT "branches_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
-- Existing deployments used SET NULL. Strengthen it atomically to preserve the
-- warehouse reference in transport history; no table, column or row is removed.
ALTER TABLE "order_stops" DROP CONSTRAINT IF EXISTS "order_stops_locationId_fkey";
ALTER TABLE "order_stops" ADD CONSTRAINT "order_stops_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_stops" ADD CONSTRAINT "trip_stops_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_currentLocationId_fkey" FOREIGN KEY ("currentLocationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_currentTripId_fkey" FOREIGN KEY ("currentTripId") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_files" ADD CONSTRAINT "pod_files_warehouseReceiptId_fkey" FOREIGN KEY ("warehouseReceiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "load_placements" ADD CONSTRAINT "load_placements_loadPlanStepId_supportPackageId_fkey" FOREIGN KEY ("loadPlanStepId", "supportPackageId") REFERENCES "load_placements"("loadPlanStepId", "packageId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
-- Historical locationId was unvalidated free text. Preserve orphaned legacy events
-- for reconciliation; enforce the FK on every new/changed reference.
ALTER TABLE "package_events" ADD CONSTRAINT "package_events_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- AddForeignKey
ALTER TABLE "package_events" ADD CONSTRAINT "package_events_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_events" ADD CONSTRAINT "package_events_warehouseReceiptItemId_fkey" FOREIGN KEY ("warehouseReceiptItemId") REFERENCES "warehouse_receipt_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_service_routes" ADD CONSTRAINT "warehouse_service_routes_sourceLocationId_fkey" FOREIGN KEY ("sourceLocationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_service_routes" ADD CONSTRAINT "warehouse_service_routes_destinationLocationId_fkey" FOREIGN KEY ("destinationLocationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_receipts" ADD CONSTRAINT "warehouse_receipts_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_receipts" ADD CONSTRAINT "warehouse_receipts_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES "trip_stops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_receipts" ADD CONSTRAINT "warehouse_receipts_receivedByUserId_fkey" FOREIGN KEY ("receivedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_receipt_items" ADD CONSTRAINT "warehouse_receipt_items_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_receipt_items" ADD CONSTRAINT "warehouse_receipt_items_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Safe backfill: the existing order-item FK proves ownership. Conflicting explicit
-- ownership is left untouched and makes the new guard reject future bad writes.
UPDATE packages p SET "orderId" = i."orderId"
FROM order_items i WHERE p."orderItemId" = i.id AND p."orderId" IS NULL;

ALTER TABLE packages ADD CONSTRAINT hub_package_position CHECK (
  NOT ("currentLocationId" IS NOT NULL AND "currentTripId" IS NOT NULL)
  AND (("currentLocationId" IS NULL AND "currentTripId" IS NULL) OR "positionObservedAt" IS NOT NULL)
);
ALTER TABLE packages ADD CONSTRAINT hub_package_declared_measurements CHECK (
  (("declaredLengthMm" IS NULL AND "declaredWidthMm" IS NULL AND "declaredHeightMm" IS NULL)
    OR ("declaredLengthMm" IS NOT NULL AND "declaredWidthMm" IS NOT NULL AND "declaredHeightMm" IS NOT NULL
      AND "declaredLengthMm" > 0 AND "declaredWidthMm" > 0 AND "declaredHeightMm" > 0))
  AND ("declaredWeightG" IS NULL OR "declaredWeightG" > 0)
);
ALTER TABLE vehicle_types ADD CONSTRAINT hub_vehicle_door_dimensions CHECK (
  ("rearDoorWidthMm" IS NULL AND "rearDoorHeightMm" IS NULL)
  OR ("rearDoorWidthMm" IS NOT NULL AND "rearDoorHeightMm" IS NOT NULL
    AND "rearDoorWidthMm" > 0 AND "rearDoorHeightMm" > 0)
);
ALTER TABLE stop_tasks ADD CONSTRAINT hub_task_sequence CHECK ("operationSequence" IS NULL OR "operationSequence" > 0);
ALTER TABLE allocations ADD CONSTRAINT hub_allocation_physical_quantity
  CHECK ("packageId" IS NULL OR "allocatedQuantity" = 1) NOT VALID;
-- Do not silently release or delete historical allocations to make an index pass.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM allocations WHERE "packageId" IS NOT NULL
    AND "releasedAt" IS NULL AND status IN ('ACTIVE', 'ALLOCATED') GROUP BY "packageId" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'HUB_RECONCILE_UNRELEASED_ALLOCATIONS_BEFORE_MIGRATION' USING ERRCODE = '23505';
  END IF;
END $$;
CREATE UNIQUE INDEX hub_allocations_unreleased_package_key ON allocations ("packageId")
  WHERE "packageId" IS NOT NULL AND "releasedAt" IS NULL AND status IN ('ACTIVE', 'ALLOCATED');
ALTER TABLE user_role_scopes ADD CONSTRAINT hub_location_scope_shape CHECK (
  "scopeType"::text <> 'LOCATION' OR ("locationId" IS NOT NULL AND "branchId" IS NOT NULL)
) NOT VALID;
CREATE INDEX "user_role_scopes_locationId_active_idx" ON user_role_scopes ("locationId", active);
ALTER TABLE orders ADD CONSTRAINT hub_order_review_metadata CHECK (
  ("reviewStatus" IS NULL OR ("transportMode" IS NOT NULL AND "submittedAt" IS NOT NULL))
  AND ("reviewStatus" IS NULL OR "reviewStatus" = 'SUBMITTED' OR ("reviewedAt" IS NOT NULL AND "reviewedByUserId" IS NOT NULL))
  AND ("serviceConfirmedAt" IS NULL OR ("reviewStatus" IS NOT NULL AND "reviewStatus" = 'APPROVED'))
);
ALTER TABLE load_plans ADD CONSTRAINT hub_load_source_version CHECK ("sourceTripVersion" IS NULL OR "sourceTripVersion" > 0);
ALTER TABLE load_placements ADD CONSTRAINT hub_load_support CHECK (
  "supportPackageId" IS NULL OR ("supportPackageId" <> "packageId" AND "zMm" > 0)
);
ALTER TABLE warehouse_service_routes ADD CONSTRAINT hub_route_endpoints CHECK ("sourceLocationId" <> "destinationLocationId"),
  ADD CONSTRAINT hub_route_interval CHECK ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom");
-- btree_gist is already used by the fleet-schedule migrations. This exclusion
-- handles concurrent inserts too, without serializing every route in application code.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE warehouse_service_routes ADD CONSTRAINT hub_route_no_overlap
  EXCLUDE USING gist ("sourceLocationId" WITH =, "destinationLocationId" WITH =,
    tstzrange("effectiveFrom", "effectiveTo", '[)') WITH &&) WHERE (active);
ALTER TABLE warehouse_receipts ADD CONSTRAINT hub_receipt_shape CHECK (
  (("receiptType" = 'FROM_SHIPPER' AND "tripStopId" IS NULL)
    OR ("receiptType" = 'FROM_TRIP' AND "tripStopId" IS NOT NULL))
  AND version > 0
  AND (status <> 'CONFIRMED' OR ("receivedByUserId" IS NOT NULL AND "receivedAt" IS NOT NULL))
);
ALTER TABLE warehouse_receipt_items ADD CONSTRAINT hub_receipt_item_measurements CHECK (
  (("measuredLengthMm" IS NULL AND "measuredWidthMm" IS NULL AND "measuredHeightMm" IS NULL)
    OR ("measuredLengthMm" IS NOT NULL AND "measuredWidthMm" IS NOT NULL AND "measuredHeightMm" IS NOT NULL
      AND "measuredLengthMm" > 0 AND "measuredWidthMm" > 0 AND "measuredHeightMm" > 0))
  AND ("measuredWeightG" IS NULL OR "measuredWeightG" > 0)
), ADD CONSTRAINT hub_receipt_item_outcome CHECK (
  (result <> 'RECEIVED' OR condition IS NOT NULL)
  AND (result NOT IN ('MISSING', 'REJECTED') OR NULLIF(btrim("discrepancyReason"), '') IS NOT NULL)
  AND (condition IS DISTINCT FROM 'DAMAGED' OR NULLIF(btrim("discrepancyReason"), '') IS NOT NULL)
  AND (result NOT IN ('MISSING', 'REJECTED') OR (condition IS NULL AND "measuredLengthMm" IS NULL
    AND "measuredWidthMm" IS NULL AND "measuredHeightMm" IS NULL AND "measuredWeightG" IS NULL))
);

CREATE FUNCTION hub_require_warehouse(location_id text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM locations WHERE id = location_id AND type = 'CENTRAL_WAREHOUSE' AND active FOR SHARE) THEN
    RAISE EXCEPTION 'HUB_ACTIVE_WAREHOUSE_REQUIRED' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION hub_location_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE location_id text;
BEGIN
  IF TG_TABLE_NAME = 'warehouse_service_routes' THEN
    IF NOT NEW.active THEN RETURN NEW; END IF;
    PERFORM hub_require_warehouse(NEW."sourceLocationId");
    PERFORM hub_require_warehouse(NEW."destinationLocationId");
  ELSE
    location_id := to_jsonb(NEW)->>TG_ARGV[0];
    IF location_id IS NOT NULL THEN PERFORM hub_require_warehouse(location_id); END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_route_locations BEFORE INSERT OR UPDATE ON warehouse_service_routes
  FOR EACH ROW EXECUTE FUNCTION hub_location_link_guard();
CREATE TRIGGER hub_order_stop_location BEFORE INSERT OR UPDATE OF "locationId" ON order_stops
  FOR EACH ROW EXECUTE FUNCTION hub_location_link_guard('locationId');
CREATE TRIGGER hub_trip_stop_location BEFORE INSERT OR UPDATE OF "locationId" ON trip_stops
  FOR EACH ROW EXECUTE FUNCTION hub_location_link_guard('locationId');
CREATE TRIGGER hub_package_location BEFORE INSERT OR UPDATE OF "currentLocationId" ON packages
  FOR EACH ROW EXECUTE FUNCTION hub_location_link_guard('currentLocationId');

CREATE FUNCTION hub_location_scope_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."scopeType"::text = 'LOCATION' AND NEW.active THEN
    PERFORM hub_require_warehouse(NEW."locationId");
    IF NOT EXISTS (SELECT 1 FROM locations WHERE id = NEW."locationId" AND "managingBranchId" = NEW."branchId" FOR SHARE) THEN
      RAISE EXCEPTION 'HUB_SCOPE_BRANCH_LOCATION_MISMATCH' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_location_scope BEFORE INSERT OR UPDATE ON user_role_scopes
  FOR EACH ROW EXECUTE FUNCTION hub_location_scope_guard();

CREATE FUNCTION hub_package_position_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."positionObservedAt" IS NOT NULL AND (
    NEW."positionObservedAt" IS NULL OR NEW."positionObservedAt" < OLD."positionObservedAt"
  ) THEN RAISE EXCEPTION 'HUB_PACKAGE_STALE_POSITION' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_package_position BEFORE UPDATE OF "currentLocationId", "currentTripId", "positionObservedAt" ON packages
  FOR EACH ROW EXECUTE FUNCTION hub_package_position_guard();

-- All endpoints must exist when a hub request is submitted, even if the order and
-- its two stops were inserted in different statements in the same transaction.
CREATE FUNCTION hub_order_endpoints_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE order_id text; request orders%ROWTYPE; source_id text; destination_id text;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN order_id := COALESCE(NEW.id, OLD.id);
  ELSE order_id := COALESCE(NEW."orderId", OLD."orderId"); END IF;
  SELECT * INTO request FROM orders WHERE id = order_id;
  IF NOT FOUND OR request."transportMode" IS NULL THEN RETURN NULL; END IF;
  IF request.status = 'DRAFT' AND request."reviewStatus" IS NULL THEN RETURN NULL; END IF;
  SELECT "locationId" INTO source_id FROM order_stops WHERE "orderId" = order_id AND type = 'PICKUP';
  SELECT "locationId" INTO destination_id FROM order_stops WHERE "orderId" = order_id AND type = 'DELIVERY';
  IF (SELECT count(*) FROM order_stops WHERE "orderId" = order_id) <> 2
    OR source_id IS NULL OR destination_id IS NULL OR source_id = destination_id THEN
    RAISE EXCEPTION 'HUB_ORDER_TWO_DISTINCT_WAREHOUSES_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER hub_order_endpoints AFTER INSERT OR UPDATE ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hub_order_endpoints_guard();
CREATE CONSTRAINT TRIGGER hub_order_stop_endpoints AFTER INSERT OR UPDATE OR DELETE ON order_stops
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hub_order_endpoints_guard();

CREATE FUNCTION hub_package_ownership_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."orderId" IS DISTINCT FROM OLD."orderId" OR NEW."orderItemId" IS DISTINCT FROM OLD."orderItemId")
    AND EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "packageId" = OLD.id) THEN
    RAISE EXCEPTION 'HUB_RECEIVED_PACKAGE_OWNERSHIP_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."orderId" IS NOT NULL AND NEW."orderItemId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM order_items WHERE id = NEW."orderItemId" AND "orderId" = NEW."orderId"
  ) THEN RAISE EXCEPTION 'HUB_PACKAGE_ORDER_MISMATCH' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_package_ownership BEFORE INSERT OR UPDATE OF "orderId", "orderItemId" ON packages
  FOR EACH ROW EXECUTE FUNCTION hub_package_ownership_guard();

CREATE FUNCTION hub_assert_receipt_package(receipt_type text, location_id text, stop_id text, package_id text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE package_order_id text; mode text;
BEGIN
  SELECT COALESCE(p."orderId", i."orderId") INTO package_order_id FROM packages p
    LEFT JOIN order_items i ON i.id = p."orderItemId" WHERE p.id = package_id;
  SELECT "transportMode"::text INTO mode FROM orders WHERE id = package_order_id FOR SHARE;
  IF mode IS DISTINCT FROM 'HUB_TO_HUB' THEN RAISE EXCEPTION 'HUB_RECEIPT_ORDER_REQUIRED' USING ERRCODE = '23514'; END IF;
  IF receipt_type = 'FROM_SHIPPER' AND NOT EXISTS (
    SELECT 1 FROM order_stops WHERE "orderId" = package_order_id AND type = 'PICKUP' AND "locationId" = location_id FOR SHARE
  ) THEN RAISE EXCEPTION 'HUB_RECEIPT_SOURCE_MISMATCH' USING ERRCODE = '23514'; END IF;
  IF receipt_type = 'FROM_TRIP' AND NOT EXISTS (
    SELECT 1 FROM stop_tasks t LEFT JOIN allocations a ON a.id = t."allocationId"
    WHERE t."tripStopId" = stop_id AND t.action = 'UNLOAD'
      AND COALESCE(t."packageId", a."packageId") = package_id FOR SHARE OF t
  ) THEN RAISE EXCEPTION 'HUB_RECEIPT_PACKAGE_NOT_EXPECTED' USING ERRCODE = '23514'; END IF;
END $$;

-- A receipt is evidence, not a command that silently moves stock or completes an
-- Order. The future service must update position/events in the same transaction.
CREATE FUNCTION hub_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE line record;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'HUB_RECEIPT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND (NEW."locationId" <> OLD."locationId" OR NEW."receiptType" <> OLD."receiptType"
    OR NEW."tripStopId" IS DISTINCT FROM OLD."tripStopId")
    AND EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "receiptId" = NEW.id) THEN
    RAISE EXCEPTION 'HUB_RECEIPT_CONTEXT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  PERFORM hub_require_warehouse(NEW."locationId");
  IF NEW."receiptType" = 'FROM_TRIP' AND NOT EXISTS (
    SELECT 1 FROM trip_stops WHERE id = NEW."tripStopId" AND "locationId" = NEW."locationId" FOR SHARE
  ) THEN RAISE EXCEPTION 'HUB_RECEIPT_STOP_MISMATCH' USING ERRCODE = '23514'; END IF;
  IF NEW.status = 'CONFIRMED' THEN
    IF NOT EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "receiptId" = NEW.id)
      OR EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "receiptId" = NEW.id AND result = 'PENDING') THEN
      RAISE EXCEPTION 'HUB_RECEIPT_INCOMPLETE' USING ERRCODE = '23514';
    END IF;
    -- Serialize confirmation across all receipts for the same physical packages.
    -- A real MVCC write (without changing the business version) also makes a
    -- competing Repeatable Read transaction abort rather than inspect a stale snapshot.
    FOR line IN SELECT "packageId", result FROM warehouse_receipt_items WHERE "receiptId" = NEW.id ORDER BY "packageId" LOOP
      UPDATE packages SET version = version WHERE id = line."packageId";
      PERFORM hub_assert_receipt_package(NEW."receiptType"::text, NEW."locationId", NEW."tripStopId", line."packageId");
      IF line.result = 'RECEIVED' AND EXISTS (
        SELECT 1 FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId"
        WHERE i."packageId" = line."packageId" AND i.result = 'RECEIVED' AND r.status = 'CONFIRMED'
          AND r.id <> NEW.id AND r."receiptType" = NEW."receiptType" AND r."locationId" = NEW."locationId"
          AND r."tripStopId" IS NOT DISTINCT FROM NEW."tripStopId"
      ) THEN RAISE EXCEPTION 'HUB_PACKAGE_ALREADY_RECEIVED' USING ERRCODE = '23505'; END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_receipt BEFORE INSERT OR UPDATE OR DELETE ON warehouse_receipts
  FOR EACH ROW EXECUTE FUNCTION hub_receipt_guard();

CREATE FUNCTION hub_receipt_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt warehouse_receipts%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."receiptId" <> OLD."receiptId" OR NEW."packageId" <> OLD."packageId") THEN
    RAISE EXCEPTION 'HUB_RECEIPT_ITEM_IDENTITY_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  -- This parent-row lock serializes item writes against confirmation.
  SELECT * INTO receipt FROM warehouse_receipts WHERE id = COALESCE(NEW."receiptId", OLD."receiptId") FOR UPDATE;
  IF receipt.status IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'HUB_RECEIPT_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  PERFORM hub_assert_receipt_package(receipt."receiptType"::text, receipt."locationId", receipt."tripStopId", NEW."packageId");
  RETURN NEW;
END $$;
CREATE TRIGGER hub_receipt_item BEFORE INSERT OR UPDATE OR DELETE ON warehouse_receipt_items
  FOR EACH ROW EXECUTE FUNCTION hub_receipt_item_guard();

CREATE FUNCTION hub_stop_context_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'order_stops' THEN
    IF TG_OP = 'UPDATE' AND NEW."orderId" <> OLD."orderId" THEN
      RAISE EXCEPTION 'HUB_STOP_ORDER_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' OR NEW."locationId" IS DISTINCT FROM OLD."locationId" OR NEW.type <> OLD.type THEN
      IF EXISTS (SELECT 1 FROM warehouse_receipt_items i JOIN packages p ON p.id = i."packageId"
        LEFT JOIN order_items oi ON oi.id = p."orderItemId"
        WHERE COALESCE(p."orderId", oi."orderId") = OLD."orderId") THEN
        RAISE EXCEPTION 'HUB_RECEIPT_STOP_CONTEXT_IMMUTABLE' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    IF TG_OP = 'DELETE' OR NEW."locationId" IS DISTINCT FROM OLD."locationId" OR NEW."tripId" <> OLD."tripId" THEN
      IF EXISTS (SELECT 1 FROM warehouse_receipts WHERE "tripStopId" = OLD.id) THEN
        RAISE EXCEPTION 'HUB_RECEIPT_STOP_CONTEXT_IMMUTABLE' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_order_stop_context BEFORE UPDATE OR DELETE ON order_stops
  FOR EACH ROW EXECUTE FUNCTION hub_stop_context_guard();
CREATE TRIGGER hub_trip_stop_context BEFORE UPDATE OR DELETE ON trip_stops
  FOR EACH ROW EXECUTE FUNCTION hub_stop_context_guard();

CREATE FUNCTION hub_stop_task_links_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."allocationId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM allocations a JOIN trip_stops s ON s.id = NEW."tripStopId"
      JOIN order_items i ON i.id = a."orderItemId"
    WHERE a.id = NEW."allocationId" AND a."tripId" = s."tripId"
      AND (NEW."packageId" IS NULL OR NEW."packageId" = a."packageId")
      AND (NEW."orderId" IS NULL OR NEW."orderId" = i."orderId")
  ) THEN RAISE EXCEPTION 'HUB_TASK_ALLOCATION_MISMATCH' USING ERRCODE = '23514'; END IF;
  IF NEW."packageId" IS NOT NULL AND NEW."plannedQuantity" <> 1 THEN
    RAISE EXCEPTION 'HUB_TASK_PHYSICAL_QUANTITY' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_task_links BEFORE INSERT OR UPDATE OF "allocationId", "packageId", "orderId", "tripStopId", "plannedQuantity"
  ON stop_tasks FOR EACH ROW EXECUTE FUNCTION hub_stop_task_links_guard();

CREATE FUNCTION hub_package_event_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."warehouseReceiptItemId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId"
    LEFT JOIN trip_stops s ON s.id = r."tripStopId"
    WHERE i.id = NEW."warehouseReceiptItemId" AND i."packageId" = NEW."packageId"
      AND (NEW."locationId" IS NULL OR NEW."locationId" = r."locationId")
      AND (NEW."tripId" IS NULL OR NEW."tripId" = s."tripId")
  ) THEN RAISE EXCEPTION 'HUB_PACKAGE_EVENT_RECEIPT_MISMATCH' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hub_package_event_receipt BEFORE INSERT OR UPDATE ON package_events
  FOR EACH ROW EXECUTE FUNCTION hub_package_event_receipt_guard();

-- No grant is assigned to a user; existing role policies and sessions are unchanged.
INSERT INTO regions (id, code, name, "updatedAt") VALUES
  ('hub-region-north', 'NORTH', 'Miền Bắc', CURRENT_TIMESTAMP),
  ('hub-region-central', 'CENTRAL', 'Miền Trung', CURRENT_TIMESTAMP),
  ('hub-region-south', 'SOUTH', 'Miền Nam', CURRENT_TIMESTAMP);
INSERT INTO roles (id, code, name, "updatedAt") VALUES
  ('hub-warehouse-operator', 'WAREHOUSE_OPERATOR', 'Nhân viên kho', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO permissions (id, code, description) VALUES
  ('hub-permission-read', 'warehouses.read', 'Xem kho và kiện trong phạm vi được cấp'),
  ('hub-permission-receive', 'warehouses.receive', 'Tiếp nhận và kiểm đếm kiện'),
  ('hub-permission-release', 'warehouses.release', 'Xác nhận xuất kiện lên xe')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'WAREHOUSE_OPERATOR' AND p.code IN ('warehouses.read', 'warehouses.receive', 'warehouses.release')
ON CONFLICT DO NOTHING;

COMMIT;
