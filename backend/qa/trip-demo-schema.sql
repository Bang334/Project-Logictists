-- PostgreSQL 17 schema-only QA baseline from local fixtures, through 20261214100000.
-- Initialized only for an empty QA PostgreSQL volume. Contains no data or grants.

\restrict oCMqgTWmO9gIZGbStUIqF0uYLDaUURWZDWPLY5gBWBBgBjahJwO6PB3QozJ7q6q

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

CREATE TYPE public."ApprovalStatus" AS ENUM (
    'DRAFT',
    'PENDING',
    'APPROVED',
    'REJECTED',
    'CANCELLED'
);

CREATE TYPE public."CargoKind" AS ENUM (
    'UNCLASSIFIED',
    'STANDARD',
    'FRAGILE',
    'FROZEN'
);

CREATE TYPE public."CargoTemperature" AS ENUM (
    'DRY',
    'CHILLED',
    'FROZEN'
);

CREATE TYPE public."DriverStatus" AS ENUM (
    'AVAILABLE',
    'ON_DUTY',
    'ON_LEAVE',
    'RESTING'
);

CREATE TYPE public."EmploymentStatus" AS ENUM (
    'ACTIVE',
    'SUSPENDED',
    'TERMINATED'
);

CREATE TYPE public."FeasibilityStatus" AS ENUM (
    'FEASIBLE',
    'PARTIAL',
    'INFEASIBLE',
    'UNKNOWN'
);

CREATE TYPE public."InvoiceStatus" AS ENUM (
    'DRAFT',
    'ISSUED',
    'PARTIALLY_PAID',
    'PAID',
    'OVERDUE',
    'VOID'
);

CREATE TYPE public."LateDeliveryPenaltyMode" AS ENUM (
    'NONE',
    'FIXED_PER_DAY',
    'PERCENT_ORDER_VALUE_PER_DAY'
);

CREATE TYPE public."LoadValidationStatus" AS ENUM (
    'PENDING',
    'VALID',
    'INVALID'
);

CREATE TYPE public."LocationType" AS ENUM (
    'STORE',
    'CENTRAL_WAREHOUSE',
    'PICKUP_POINT'
);

CREATE TYPE public."OrderStatus" AS ENUM (
    'DRAFT',
    'CONFIRMED',
    'ASSIGNED',
    'IN_TRANSIT',
    'COMPLETED',
    'CANCELLED'
);

CREATE TYPE public."OrderType" AS ENUM (
    'RETAIL_PICKUP',
    'RETAIL_DELIVERY',
    'B2B_TRANSPORT'
);

CREATE TYPE public."PackageEventType" AS ENUM (
    'PACKED',
    'HANDED_OVER',
    'DEPARTED',
    'ARRIVED_PICKUP_POINT',
    'COLLECTED',
    'DELIVERY_ATTEMPTED',
    'RETURNED',
    'CANCELLED',
    'WAREHOUSE_RECEIVED',
    'WAREHOUSE_DISCREPANCY'
);

CREATE TYPE public."PackageStatus" AS ENUM (
    'DRAFT',
    'READY',
    'ALLOCATED',
    'LOADED',
    'DELIVERED',
    'DAMAGED',
    'CANCELLED',
    'RETURN_HELD'
);

CREATE TYPE public."PaymentDirection" AS ENUM (
    'INBOUND',
    'OUTBOUND'
);

CREATE TYPE public."PaymentStatus" AS ENUM (
    'PENDING',
    'COMPLETED',
    'FAILED',
    'CANCELLED',
    'REFUNDED'
);

CREATE TYPE public."PayrollRunStatus" AS ENUM (
    'DRAFT',
    'CALCULATED',
    'APPROVED',
    'PAID',
    'CANCELLED'
);

CREATE TYPE public."ReservationStatus" AS ENUM (
    'HELD',
    'ACTIVE',
    'COMMITTED',
    'RELEASED',
    'CANCELLED',
    'EXPIRED'
);

CREATE TYPE public."Role" AS ENUM (
    'ADMIN',
    'STAFF',
    'DISPATCHER',
    'DRIVER',
    'CUSTOMER'
);

CREATE TYPE public."ScopeType" AS ENUM (
    'COMPANY',
    'BRANCH',
    'LOCATION'
);

CREATE TYPE public."StackingOwnerMode" AS ENUM (
    'SAME_CUSTOMER',
    'ANY_CUSTOMER'
);

CREATE TYPE public."StopType" AS ENUM (
    'PICKUP',
    'DELIVERY',
    'DEPOT_START',
    'DEPOT_END'
);

CREATE TYPE public."TaskAction" AS ENUM (
    'LOAD',
    'UNLOAD'
);

CREATE TYPE public."TemperatureMode" AS ENUM (
    'DRY',
    'CHILLED',
    'FROZEN',
    'ISOTHERMAL'
);

CREATE TYPE public."TransferStatus" AS ENUM (
    'DRAFT',
    'APPROVED',
    'SHIPPED',
    'RECEIVED',
    'CANCELLED'
);

CREATE TYPE public."TransportReviewStatus" AS ENUM (
    'SUBMITTED',
    'NEEDS_INFORMATION',
    'APPROVED',
    'REJECTED'
);

CREATE TYPE public."TripStatus" AS ENUM (
    'DRAFT',
    'PLANNED',
    'DISPATCHED',
    'IN_PROGRESS',
    'COMPLETED',
    'CANCELLED'
);

CREATE TYPE public."UploadStatus" AS ENUM (
    'PENDING',
    'UPLOADING',
    'UPLOADED',
    'FAILED'
);

CREATE TYPE public."VehicleStatus" AS ENUM (
    'AVAILABLE',
    'MAINTENANCE',
    'ON_TRIP',
    'DECOMMISSIONED'
);

CREATE TYPE public."WarehousePackageCondition" AS ENUM (
    'GOOD',
    'DAMAGED'
);

CREATE TYPE public."WarehouseReceiptResult" AS ENUM (
    'PENDING',
    'RECEIVED',
    'MISSING',
    'REJECTED',
    'RETURNED_TO_WAREHOUSE'
);

CREATE TYPE public."WarehouseReceiptStatus" AS ENUM (
    'DRAFT',
    'CONFIRMED',
    'CANCELLED'
);

CREATE TYPE public."WarehouseReceiptType" AS ENUM (
    'FROM_SHIPPER',
    'FROM_TRIP'
);

CREATE TYPE public."WarehouseRole" AS ENUM (
    'HUB',
    'WAREHOUSE',
    'TRANSIT'
);

CREATE FUNCTION public.fleet_driver_window_ok(resource_id text, start_at timestamp with time zone, end_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    AS $$
 SELECT COALESCE((SELECT range_agg(tstzrange(s."startsAt",s."endsAt",'[)')) @> tstzrange(start_at,end_at,'[)') FROM driver_shifts s WHERE s."driverId"=resource_id AND s.status='ACTIVE'),false)
 AND NOT EXISTS (SELECT 1 FROM employee_leave l JOIN drivers d ON d."employeeId"=l."employeeId" WHERE d.id=resource_id AND l."approvalStatus"='APPROVED' AND tstzrange(l."startsAt",l."endsAt",'[)') && tstzrange(start_at,end_at,'[)'))
 AND EXISTS (SELECT 1 FROM drivers d JOIN employees e ON e.id=d."employeeId" WHERE d.id=resource_id AND e."employmentStatus"='ACTIVE' AND e."branchId"=d."homeBranchId" AND end_at <= ((d."licenseExpiry" + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'));
$$;

CREATE FUNCTION public.fleet_reservation_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW.status::text NOT IN ('HELD','ACTIVE') THEN RETURN NEW; END IF;
 IF NEW."vehicleId" IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(4101,hashtext(NEW."vehicleId"));
  IF EXISTS (SELECT 1 FROM vehicle_unavailability u WHERE u."vehicleId"=NEW."vehicleId" AND u.status='ACTIVE' AND tstzrange(u."startsAt",u."endsAt",'[)') && tstzrange(NEW."startsAt",NEW."endsAt",'[)')) THEN RAISE EXCEPTION 'FLEET_VEHICLE_UNAVAILABLE' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW."driverId" IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(4102,hashtext(NEW."driverId"));
  IF NOT fleet_driver_window_ok(NEW."driverId",NEW."startsAt",NEW."endsAt") THEN RAISE EXCEPTION 'FLEET_DRIVER_SCHEDULE_OR_LICENSE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.fleet_schedule_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE resource_id text;
BEGIN
 IF TG_TABLE_NAME='vehicle_unavailability' THEN
  IF NEW.status='ACTIVE' AND NEW.kind<>'BREAKDOWN' AND (
   EXISTS (SELECT 1 FROM resource_reservations r WHERE r."vehicleId"=NEW."vehicleId" AND r.status::text IN ('HELD','ACTIVE') AND tstzrange(r."startsAt",r."endsAt",'[)') && tstzrange(NEW."startsAt",NEW."endsAt",'[)')) OR
   EXISTS (SELECT 1 FROM trips t WHERE t."vehicleId"=NEW."vehicleId" AND t.status::text IN ('PLANNED','DISPATCHED','IN_PROGRESS') AND tstzrange(t."plannedStartTime",t."plannedEndTime",'[)') && tstzrange(NEW."startsAt",NEW."endsAt",'[)'))
  ) THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE='23514'; END IF;
 ELSE
  IF TG_TABLE_NAME='driver_shifts' THEN resource_id:=NEW."driverId";
  ELSE
   SELECT id INTO resource_id FROM drivers WHERE "employeeId"=NEW."employeeId";
   IF NEW."approvalStatus"<>'APPROVED' THEN RETURN NEW; END IF;
  END IF;
  -- Check only affected intervals, so unrelated historical unverified trips do not
  -- prevent recording future shifts. Removal also checks the previous interval.
  IF EXISTS (SELECT 1 FROM resource_reservations r WHERE r."driverId"=resource_id AND r.status::text IN ('HELD','ACTIVE')
   AND (tstzrange(r."startsAt",r."endsAt",'[)') && tstzrange(NEW."startsAt",NEW."endsAt",'[)') OR (TG_OP='UPDATE' AND tstzrange(r."startsAt",r."endsAt",'[)') && tstzrange(OLD."startsAt",OLD."endsAt",'[)')))
   AND NOT fleet_driver_window_ok(resource_id,r."startsAt",r."endsAt"))
   OR EXISTS (SELECT 1 FROM driver_assignments a JOIN trips t ON t.id=a."tripId" WHERE a."driverId"=resource_id AND t.status::text IN ('PLANNED','DISPATCHED','IN_PROGRESS')
   AND (tstzrange(a."startTime",a."endTime",'[)') && tstzrange(NEW."startsAt",NEW."endsAt",'[)') OR (TG_OP='UPDATE' AND tstzrange(a."startTime",a."endTime",'[)') && tstzrange(OLD."startsAt",OLD."endsAt",'[)')))
   AND NOT fleet_driver_window_ok(resource_id,a."startTime",a."endTime"))
  THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.fleet_schedule_lock() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE resource_id text;
BEGIN
 IF TG_TABLE_NAME='vehicle_unavailability' THEN
  IF TG_OP='UPDATE' AND NEW."vehicleId"<>OLD."vehicleId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE='23514'; END IF;
  resource_id:=NEW."vehicleId"; PERFORM pg_advisory_xact_lock(4101,hashtext(resource_id));
 ELSE
  IF TG_TABLE_NAME='driver_shifts' THEN
   IF TG_OP='UPDATE' AND NEW."driverId"<>OLD."driverId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE='23514'; END IF;
   resource_id:=NEW."driverId";
  ELSE
   IF TG_OP='UPDATE' AND NEW."employeeId"<>OLD."employeeId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE='23514'; END IF;
   SELECT id INTO resource_id FROM drivers WHERE "employeeId"=NEW."employeeId";
  END IF;
  IF resource_id IS NOT NULL THEN PERFORM pg_advisory_xact_lock(4102,hashtext(resource_id)); END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.hub_assert_receipt_package(receipt_type text, location_id text, stop_id text, package_id text) RETURNS void
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION public.hub_branch_geography_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE target record;
BEGIN
 SELECT code,active INTO target FROM regions WHERE id=NEW."regionId" FOR SHARE;
 IF EXISTS(SELECT 1 FROM locations l LEFT JOIN LATERAL public.hub_province_contract(l."provinceCode") c ON true
 WHERE l.type::text='CENTRAL_WAREHOUSE' AND l."managingBranchId"=NEW.id
 AND (NOT NEW.active OR NOT COALESCE(target.active,false) OR c.region_code IS NULL OR c.region_code IS DISTINCT FROM target.code OR c.branch_code IS DISTINCT FROM NEW.code))
 THEN RAISE EXCEPTION 'HUB_BRANCH_WAREHOUSE_REGION_CONFLICT' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.hub_location_link_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE location_id text; BEGIN IF TG_TABLE_NAME = 'warehouse_service_routes' THEN IF NOT NEW.active THEN RETURN NEW; END IF; PERFORM hub_require_warehouse(NEW."sourceLocationId"); PERFORM hub_require_warehouse(NEW."destinationLocationId"); ELSE location_id := to_jsonb(NEW)->>TG_ARGV[0]; IF location_id IS NOT NULL THEN PERFORM hub_require_warehouse(location_id); END IF; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_location_scope_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF NEW."scopeType"::text = 'LOCATION' AND NEW.active THEN PERFORM hub_require_warehouse(NEW."locationId"); IF NOT EXISTS (SELECT 1 FROM locations WHERE id = NEW."locationId" AND "managingBranchId" = NEW."branchId" FOR SHARE) THEN RAISE EXCEPTION 'HUB_SCOPE_BRANCH_LOCATION_MISMATCH' USING ERRCODE = '23514'; END IF; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_order_endpoints_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  order_id text;
  request public.orders%ROWTYPE;
  source_id text;
  destination_id text;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    order_id := COALESCE(NEW.id, OLD.id);
  ELSE
    order_id := COALESCE(NEW."orderId", OLD."orderId");
  END IF;

  SELECT * INTO request FROM public.orders WHERE id = order_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Match hubOrderWhere after the transportMode column was removed.
  IF request."reviewStatus" IS NULL AND request."orderNumber" NOT LIKE 'HUB-%' THEN
    RETURN NULL;
  END IF;
  IF request.status = 'DRAFT' AND request."reviewStatus" IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT "locationId" INTO source_id
  FROM public.order_stops WHERE "orderId" = order_id AND type = 'PICKUP';
  SELECT "locationId" INTO destination_id
  FROM public.order_stops WHERE "orderId" = order_id AND type = 'DELIVERY';

  IF (SELECT count(*) FROM public.order_stops WHERE "orderId" = order_id) <> 2
    OR source_id IS NULL OR destination_id IS NULL OR source_id = destination_id THEN
    RAISE EXCEPTION 'HUB_ORDER_TWO_DISTINCT_WAREHOUSES_REQUIRED' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;

CREATE FUNCTION public.hub_package_event_receipt_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF NEW."warehouseReceiptItemId" IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId" LEFT JOIN trip_stops s ON s.id = r."tripStopId" WHERE i.id = NEW."warehouseReceiptItemId" AND i."packageId" = NEW."packageId" AND (NEW."locationId" IS NULL OR NEW."locationId" = r."locationId") AND (NEW."tripId" IS NULL OR NEW."tripId" = s."tripId") ) THEN RAISE EXCEPTION 'HUB_PACKAGE_EVENT_RECEIPT_MISMATCH' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_package_ownership_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF TG_OP = 'UPDATE' AND (NEW."orderId" IS DISTINCT FROM OLD."orderId" OR NEW."orderItemId" IS DISTINCT FROM OLD."orderItemId") AND EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "packageId" = OLD.id) THEN RAISE EXCEPTION 'HUB_RECEIVED_PACKAGE_OWNERSHIP_IMMUTABLE' USING ERRCODE = '23514'; END IF; IF NEW."orderId" IS NOT NULL AND NEW."orderItemId" IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM order_items WHERE id = NEW."orderItemId" AND "orderId" = NEW."orderId" ) THEN RAISE EXCEPTION 'HUB_PACKAGE_ORDER_MISMATCH' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_package_position_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF OLD."positionObservedAt" IS NOT NULL AND ( NEW."positionObservedAt" IS NULL OR NEW."positionObservedAt" < OLD."positionObservedAt" ) THEN RAISE EXCEPTION 'HUB_PACKAGE_STALE_POSITION' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_province_contract(province text) RETURNS TABLE(region_code text, branch_code text)
    LANGUAGE sql IMMUTABLE
    AS $$
 SELECT region_code,branch_code FROM (VALUES
('HN','NORTH','BRANCH-HAN'),
('BG','NORTH','BRANCH-HAN'),
('BK','NORTH','BRANCH-HAN'),
('BN','NORTH','BRANCH-HAN'),
('CB','NORTH','BRANCH-HAN'),
('DB','NORTH','BRANCH-HAN'),
('HB','NORTH','BRANCH-HAN'),
('HD','NORTH','BRANCH-HAN'),
('HG','NORTH','BRANCH-HAN'),
('HM','NORTH','BRANCH-HAN'),
('HP','NORTH','BRANCH-HAN'),
('HY','NORTH','BRANCH-HAN'),
('LC','NORTH','BRANCH-HAN'),
('LI','NORTH','BRANCH-HAN'),
('LS','NORTH','BRANCH-HAN'),
('NB','NORTH','BRANCH-HAN'),
('ND','NORTH','BRANCH-HAN'),
('PT','NORTH','BRANCH-HAN'),
('QN','NORTH','BRANCH-HAN'),
('SL','NORTH','BRANCH-HAN'),
('TB','NORTH','BRANCH-HAN'),
('TN','NORTH','BRANCH-HAN'),
('TQ','NORTH','BRANCH-HAN'),
('VP','NORTH','BRANCH-HAN'),
('YB','NORTH','BRANCH-HAN'),
('TH','CENTRAL','BRANCH-DAD'),
('NA','CENTRAL','BRANCH-DAD'),
('HT','CENTRAL','BRANCH-DAD'),
('QB','CENTRAL','BRANCH-DAD'),
('QT','CENTRAL','BRANCH-DAD'),
('TT','CENTRAL','BRANCH-DAD'),
('DD','CENTRAL','BRANCH-DAD'),
('QM','CENTRAL','BRANCH-DAD'),
('QG','CENTRAL','BRANCH-DAD'),
('BI','CENTRAL','BRANCH-DAD'),
('PY','CENTRAL','BRANCH-DAD'),
('KH','CENTRAL','BRANCH-DAD'),
('NT','CENTRAL','BRANCH-DAD'),
('BT','CENTRAL','BRANCH-DAD'),
('KT','CENTRAL','BRANCH-DAD'),
('GL','CENTRAL','BRANCH-DAD'),
('DL','CENTRAL','BRANCH-DAD'),
('DO','CENTRAL','BRANCH-DAD'),
('LD','CENTRAL','BRANCH-DAD'),
('SG','SOUTH','BRANCH-SGN'),
('BD','SOUTH','BRANCH-SGN'),
('BP','SOUTH','BRANCH-SGN'),
('DN','SOUTH','BRANCH-SGN'),
('BV','SOUTH','BRANCH-SGN'),
('TY','SOUTH','BRANCH-SGN'),
('LA','SOUTH','BRANCH-SGN'),
('TG','SOUTH','BRANCH-SGN'),
('BR','SOUTH','BRANCH-SGN'),
('TV','SOUTH','BRANCH-SGN'),
('VL','SOUTH','BRANCH-SGN'),
('DT','SOUTH','BRANCH-SGN'),
('AG','SOUTH','BRANCH-SGN'),
('KG','SOUTH','BRANCH-SGN'),
('CT','SOUTH','BRANCH-SGN'),
('HG2','SOUTH','BRANCH-SGN'),
('ST','SOUTH','BRANCH-SGN'),
('BL','SOUTH','BRANCH-SGN'),
('CM','SOUTH','BRANCH-SGN')
 ) AS codes(province_code,region_code,branch_code) WHERE province_code=province;
$$;

CREATE FUNCTION public.hub_receipt_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE line record; BEGIN IF TG_OP <> 'INSERT' AND OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'HUB_RECEIPT_IMMUTABLE' USING ERRCODE = '23514'; END IF; IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; IF TG_OP = 'UPDATE' AND (NEW."locationId" <> OLD."locationId" OR NEW."receiptType" <> OLD."receiptType" OR NEW."tripStopId" IS DISTINCT FROM OLD."tripStopId") AND EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "receiptId" = NEW.id) THEN RAISE EXCEPTION 'HUB_RECEIPT_CONTEXT_IMMUTABLE' USING ERRCODE = '23514'; END IF; PERFORM hub_require_warehouse(NEW."locationId"); IF NEW."receiptType" = 'FROM_TRIP' AND NOT EXISTS ( SELECT 1 FROM trip_stops WHERE id = NEW."tripStopId" AND "locationId" = NEW."locationId" FOR SHARE ) THEN RAISE EXCEPTION 'HUB_RECEIPT_STOP_MISMATCH' USING ERRCODE = '23514'; END IF; IF NEW.status = 'CONFIRMED' THEN IF NOT EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "receiptId" = NEW.id) OR EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "receiptId" = NEW.id AND result = 'PENDING') THEN RAISE EXCEPTION 'HUB_RECEIPT_INCOMPLETE' USING ERRCODE = '23514'; END IF; FOR line IN SELECT "packageId", result FROM warehouse_receipt_items WHERE "receiptId" = NEW.id ORDER BY "packageId" LOOP UPDATE packages SET version = version WHERE id = line."packageId"; PERFORM hub_assert_receipt_package(NEW."receiptType"::text, NEW."locationId", NEW."tripStopId", line."packageId"); IF line.result = 'RECEIVED' AND EXISTS ( SELECT 1 FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId" WHERE i."packageId" = line."packageId" AND i.result = 'RECEIVED' AND r.status = 'CONFIRMED' AND r.id <> NEW.id AND r."receiptType" = NEW."receiptType" AND r."locationId" = NEW."locationId" AND r."tripStopId" IS NOT DISTINCT FROM NEW."tripStopId" ) THEN RAISE EXCEPTION 'HUB_PACKAGE_ALREADY_RECEIVED' USING ERRCODE = '23505'; END IF; END LOOP; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_receipt_item_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ DECLARE receipt warehouse_receipts%ROWTYPE; BEGIN IF TG_OP = 'UPDATE' AND (NEW."receiptId" <> OLD."receiptId" OR NEW."packageId" <> OLD."packageId") THEN RAISE EXCEPTION 'HUB_RECEIPT_ITEM_IDENTITY_IMMUTABLE' USING ERRCODE = '23514'; END IF; SELECT * INTO receipt FROM warehouse_receipts WHERE id = COALESCE(NEW."receiptId", OLD."receiptId") FOR UPDATE; IF receipt.status IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'HUB_RECEIPT_IMMUTABLE' USING ERRCODE = '23514'; END IF; IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; PERFORM hub_assert_receipt_package(receipt."receiptType"::text, receipt."locationId", receipt."tripStopId", NEW."packageId"); RETURN NEW; END $$;

CREATE FUNCTION public.hub_region_geography_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF (NOT NEW.active OR NEW.code<>OLD.code) AND EXISTS(SELECT 1 FROM branches b JOIN locations l ON l."managingBranchId"=b.id WHERE b."regionId"=NEW.id AND l.type::text='CENTRAL_WAREHOUSE')
 THEN RAISE EXCEPTION 'HUB_REGION_HAS_WAREHOUSES' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.hub_require_warehouse(location_id text) RETURNS void
    LANGUAGE plpgsql
    AS $$ BEGIN IF NOT EXISTS (SELECT 1 FROM locations WHERE id = location_id AND type = 'CENTRAL_WAREHOUSE' AND active FOR SHARE) THEN RAISE EXCEPTION 'HUB_ACTIVE_WAREHOUSE_REQUIRED' USING ERRCODE = '23514'; END IF; END $$;

CREATE FUNCTION public.hub_stop_context_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF TG_TABLE_NAME = 'order_stops' THEN IF TG_OP = 'UPDATE' AND NEW."orderId" <> OLD."orderId" THEN RAISE EXCEPTION 'HUB_STOP_ORDER_IMMUTABLE' USING ERRCODE = '23514'; END IF; IF TG_OP = 'DELETE' OR NEW."locationId" IS DISTINCT FROM OLD."locationId" OR NEW.type <> OLD.type THEN IF EXISTS (SELECT 1 FROM warehouse_receipt_items i JOIN packages p ON p.id = i."packageId" LEFT JOIN order_items oi ON oi.id = p."orderItemId" WHERE COALESCE(p."orderId", oi."orderId") = OLD."orderId") THEN RAISE EXCEPTION 'HUB_RECEIPT_STOP_CONTEXT_IMMUTABLE' USING ERRCODE = '23514'; END IF; END IF; ELSE IF TG_OP = 'DELETE' OR NEW."locationId" IS DISTINCT FROM OLD."locationId" OR NEW."tripId" <> OLD."tripId" THEN IF EXISTS (SELECT 1 FROM warehouse_receipts WHERE "tripStopId" = OLD.id) THEN RAISE EXCEPTION 'HUB_RECEIPT_STOP_CONTEXT_IMMUTABLE' USING ERRCODE = '23514'; END IF; END IF; END IF; IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_stop_task_links_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN IF NEW."allocationId" IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM allocations a JOIN trip_stops s ON s.id = NEW."tripStopId" JOIN order_items i ON i.id = a."orderItemId" WHERE a.id = NEW."allocationId" AND a."tripId" = s."tripId" AND (NEW."packageId" IS NULL OR NEW."packageId" = a."packageId") AND (NEW."orderId" IS NULL OR NEW."orderId" = i."orderId") ) THEN RAISE EXCEPTION 'HUB_TASK_ALLOCATION_MISMATCH' USING ERRCODE = '23514'; END IF; IF NEW."packageId" IS NOT NULL AND NEW."plannedQuantity" <> 1 THEN RAISE EXCEPTION 'HUB_TASK_PHYSICAL_QUANTITY' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$;

CREATE FUNCTION public.hub_warehouse_geography_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE expected record; actual record;
BEGIN
 IF NEW.type::text<>'CENTRAL_WAREHOUSE' THEN RETURN NEW; END IF;
 SELECT * INTO expected FROM public.hub_province_contract(NEW."provinceCode");
 IF expected.region_code IS NULL THEN RAISE EXCEPTION 'HUB_PROVINCE_UNKNOWN' USING ERRCODE='23514'; END IF;
 SELECT b.code,b.active AS branch_active,r.code AS region_code,r.active AS region_active INTO actual
 FROM branches b JOIN regions r ON r.id=b."regionId" WHERE b.id=NEW."managingBranchId" FOR SHARE OF b,r;
 IF actual.code IS NULL OR NOT actual.branch_active OR NOT actual.region_active OR actual.code<>expected.branch_code OR actual.region_code<>expected.region_code
 THEN RAISE EXCEPTION 'HUB_PROVINCE_BRANCH_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.protect_driver_pod_history() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD."deliveryAttemptId" IS NOT NULL THEN RAISE EXCEPTION 'Attached POD evidence cannot be deleted'; END IF;
  RETURN OLD;
 END IF;
 IF OLD."ownerUserId" IS NOT NULL AND NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId" THEN
  RAISE EXCEPTION 'Driver POD owner cannot be removed or reassigned';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.protect_execution_history() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION 'Execution history is immutable'; END $$;

CREATE FUNCTION public.tms_branch_activation_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE branch_id text;
BEGIN
  IF NOT NEW.active THEN RETURN NEW; END IF;
    FOR branch_id IN SELECT DISTINCT s."branchId" FROM user_role_scopes s WHERE s."userId" = NEW.id AND s.active AND s."branchId" IS NOT NULL ORDER BY s."branchId" LOOP
      PERFORM tms_require_active_branch(branch_id);
    END LOOP;
  RETURN NEW;
END $$;

CREATE FUNCTION public.tms_branch_deactivation_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.active OR NOT OLD.active THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM drivers WHERE "homeBranchId" = NEW.id)
    OR EXISTS (SELECT 1 FROM vehicles WHERE "homeBranchId" = NEW.id AND status <> 'DECOMMISSIONED')
    OR EXISTS (SELECT 1 FROM user_role_scopes s JOIN users u ON u.id=s."userId" WHERE s."branchId"=NEW.id AND s.active AND u.active)
    OR EXISTS (SELECT 1 FROM customer_branches b WHERE b."branchId"=NEW.id)
    OR EXISTS (SELECT 1 FROM trips WHERE "managingBranchId"=NEW.id AND status NOT IN ('COMPLETED','CANCELLED'))
    OR EXISTS (SELECT 1 FROM orders WHERE "branchId"=NEW.id AND status NOT IN ('COMPLETED','CANCELLED'))
    OR EXISTS (SELECT 1 FROM resource_reservations r JOIN trips t ON t.id=r."tripId"
      LEFT JOIN vehicles v ON v.id=r."vehicleId" LEFT JOIN drivers d ON d.id=r."driverId"
      WHERE r.status IN ('HELD','ACTIVE') AND (t."managingBranchId"=NEW.id OR v."homeBranchId"=NEW.id OR d."homeBranchId"=NEW.id))
  THEN RAISE EXCEPTION 'BRANCH_IN_USE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.tms_branch_link_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE branch_id text;
BEGIN
  branch_id := to_jsonb(NEW)->>TG_ARGV[0];
  IF TG_TABLE_NAME = 'vehicles' AND to_jsonb(NEW)->>'status' = 'DECOMMISSIONED'
    AND NOT EXISTS (SELECT 1 FROM resource_reservations WHERE "vehicleId"=to_jsonb(NEW)->>'id' AND status IN ('HELD','ACTIVE')) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'user_role_scopes' THEN
    IF to_jsonb(NEW)->>'active' = 'false' THEN RETURN NEW; END IF;
    PERFORM id FROM users WHERE id = to_jsonb(NEW)->>'userId' FOR SHARE;
  END IF;
  IF TG_TABLE_NAME = 'orders' AND to_jsonb(NEW)->>'status' IN ('COMPLETED','CANCELLED') THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'trips' AND to_jsonb(NEW)->>'status' IN ('COMPLETED','CANCELLED')
    AND NOT EXISTS (SELECT 1 FROM resource_reservations WHERE "tripId"=to_jsonb(NEW)->>'id' AND status IN ('HELD','ACTIVE')) THEN RETURN NEW; END IF;
  PERFORM tms_require_active_branch(branch_id);
  RETURN NEW;
END $$;

CREATE FUNCTION public.tms_require_active_branch(branch_id text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE available boolean;
BEGIN
  IF branch_id IS NULL THEN RETURN; END IF;
  SELECT active INTO available FROM branches WHERE id = branch_id FOR SHARE;
  IF available IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'BRANCH_INACTIVE' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION public.tms_reservation_branch_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE trip_branch text; vehicle_branch text; driver_branch text; branch_id text;
BEGIN
  IF NEW.status NOT IN ('HELD','ACTIVE') THEN RETURN NEW; END IF;
  SELECT "managingBranchId" INTO trip_branch FROM trips WHERE id=NEW."tripId" FOR SHARE;
  SELECT "homeBranchId" INTO vehicle_branch FROM vehicles WHERE id=NEW."vehicleId" FOR SHARE;
  SELECT "homeBranchId" INTO driver_branch FROM drivers WHERE id=NEW."driverId" FOR SHARE;
  FOR branch_id IN SELECT DISTINCT b FROM unnest(ARRAY[trip_branch, vehicle_branch, driver_branch]) AS b WHERE b IS NOT NULL ORDER BY b LOOP
    PERFORM tms_require_active_branch(branch_id);
  END LOOP;
  RETURN NEW;
END $$;

CREATE FUNCTION public.validate_assignment_completion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  IF OLD."completionEventId" IS NOT NULL THEN RAISE EXCEPTION 'Completed assignment history cannot be deleted'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP = 'UPDATE' AND OLD."completionEventId" IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Completed assignment history is immutable';
 END IF;
 IF NEW."completionEventId" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM execution_events e
  JOIN trips t ON t.id = e."tripId"
  JOIN drivers d ON d.id = NEW."driverId"
  JOIN processed_commands c ON c.id = e."commandId" AND c."actorUserId" = e."actorUserId"
  WHERE e.id = NEW."completionEventId" AND e."tripId" = NEW."tripId" AND e."eventType" = 'TRIP_COMPLETED'
   AND e."occurredAt" = NEW."actualEndTime" AND e.payload->>'assignmentId' = NEW.id
   AND t.status::text = 'COMPLETED' AND t."actualEndTime" = NEW."actualEndTime"
   AND t."actualStartTime" <= NEW."actualEndTime"
   AND CASE WHEN c."commandType" = 'HUB_DISPATCHER_FINISH' THEN NEW.role = 'PRIMARY' AND EXISTS (
    SELECT 1 FROM user_role_scopes scope
    JOIN roles r ON r.id = scope."roleId" AND r.active AND r.code = 'TRANSPORT_DISPATCHER'
    JOIN role_permissions rp ON rp."roleId" = r.id
    JOIN permissions p ON p.id = rp."permissionId" AND p.code = 'trips.publish'
    JOIN branches b ON b.id = scope."branchId" AND b.active
    JOIN users u ON u.id = scope."userId" AND u.active
    WHERE scope.active AND scope."userId" = e."actorUserId" AND scope."scopeType" = 'BRANCH'
     AND scope."branchId" = t."managingBranchId"
   ) ELSE e."actorUserId" = d."userId" AND (c."commandType" <> 'HUB_DRIVER_FINISH' OR NEW.role = 'PRIMARY') END
 ) THEN RAISE EXCEPTION 'HUB_COMPLETION_EVIDENCE_INVALID' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.validate_driver_delivery_result() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW."executionEventId" IS NULL THEN RETURN NEW; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM delivery_attempts d JOIN stop_tasks t ON t.id=NEW."stopTaskId"
  JOIN allocations a ON a.id=t."allocationId" JOIN trip_stops s ON s.id=t."tripStopId"
  JOIN execution_events e ON e.id=NEW."executionEventId"
  WHERE d.id=NEW."deliveryAttemptId" AND d."tripStopId"=s.id AND a."packageId"=NEW."packageId"
  AND t.action::text='UNLOAD' AND a."tripId"=s."tripId" AND e."stopTaskId"=t.id
  AND e."sourceSnapshotId"=d."sourceSnapshotId" AND d."commandId"=e."commandId"
  AND e."eventType"=CASE NEW.result WHEN 'DELIVERED' THEN 'PACKAGE_DELIVERED' WHEN 'FAILED' THEN 'PACKAGE_DELIVERY_FAILED' WHEN 'NOT_COLLECTED' THEN 'DELIVERY_NOT_COLLECTED' ELSE '' END
 ) THEN RAISE EXCEPTION 'Invalid delivery result linkage'; END IF;
 IF NEW.result IN ('FAILED','NOT_COLLECTED') AND (NEW.reason IS NULL OR length(btrim(NEW.reason)) NOT BETWEEN 1 AND 1000) THEN RAISE EXCEPTION 'Missing delivery reason'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.validate_driver_execution_session() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP = 'UPDATE' THEN
  IF ROW(NEW.id, NEW."authSessionId", NEW."assignmentId", NEW."tripId", NEW."tripVersion", NEW."startedAt")
     IS DISTINCT FROM ROW(OLD.id, OLD."authSessionId", OLD."assignmentId", OLD."tripId", OLD."tripVersion", OLD."startedAt")
     OR (OLD."revokedAt" IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
   RAISE EXCEPTION 'HUB_DRIVER_SESSION_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."revokedAt" IS NOT NULL THEN RETURN NEW; END IF;
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM driver_assignments a
  JOIN drivers d ON d.id = a."driverId"
  JOIN trips t ON t.id = a."tripId"
  JOIN auth_sessions s ON s.id = NEW."authSessionId" AND s."userId" = d."userId"
  JOIN users u ON u.id = s."userId" AND u.active
  WHERE a.id = NEW."assignmentId" AND t.id = NEW."tripId" AND a.role = 'PRIMARY'
   AND a.status = 'ACCEPTED' AND a."actualEndTime" IS NULL AND t.status::text IN ('DISPATCHED', 'IN_PROGRESS')
   AND s."revokedAt" IS NULL AND s."expiresAt" > clock_timestamp()
   AND NEW."expiresAt" <= s."expiresAt"
   AND (TG_OP = 'UPDATE' OR t.version = NEW."tripVersion")
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_SESSION_SCOPE' USING ERRCODE = '23514';
 END IF;
 IF NEW."revokedAt" IS NOT NULL OR NEW."expiresAt" <= clock_timestamp()
    OR (TG_OP = 'UPDATE' AND OLD."expiresAt" <= clock_timestamp()) THEN
  RAISE EXCEPTION 'HUB_DRIVER_SESSION_EXPIRED' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.validate_driver_gps_sample() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW."executionSessionId" IS NULL THEN RETURN NEW; END IF;
 -- Share the trip lock with Complete and lock the lease against revocation.
 PERFORM 1 FROM trips WHERE id = NEW."tripId" FOR SHARE;
 IF NOT EXISTS (
  SELECT 1 FROM driver_execution_sessions e
  JOIN driver_assignments a ON a.id = e."assignmentId"
  JOIN auth_sessions s ON s.id = e."authSessionId"
  JOIN users u ON u.id = s."userId" AND u.active
  JOIN trips t ON t.id = e."tripId"
  WHERE e.id = NEW."executionSessionId" AND e."tripId" = NEW."tripId"
   AND a.role = 'PRIMARY' AND a.status = 'ACCEPTED' AND a."actualEndTime" IS NULL
   AND a."driverId" = NEW."driverId" AND t."vehicleId" = NEW."vehicleId"
   AND t.status::text IN ('DISPATCHED', 'IN_PROGRESS')
   AND e."revokedAt" IS NULL AND e."expiresAt" > clock_timestamp()
   AND s."revokedAt" IS NULL AND s."expiresAt" > clock_timestamp()
   AND NEW.sequence >= 0 AND NEW."measuredAt" >= e."startedAt"
   AND NEW."measuredAt" <= NEW."receivedAt" + interval '5 seconds'
   AND NEW."measuredAt" >= NEW."receivedAt" - interval '24 hours'
  FOR SHARE OF e, s
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_GPS_SCOPE_OR_TIME' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.validate_driver_incident_evidence() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW."driverProofId" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM driver_package_proofs p
  JOIN driver_execution_sessions e ON e.id = p."executionSessionId"
  JOIN auth_sessions s ON s.id = e."authSessionId"
  JOIN stop_tasks task ON task.id = p."stopTaskId"
  JOIN hub_incidents i ON i.id = NEW."incidentId"
  WHERE p.id = NEW."driverProofId" AND p."uploadStatus" = 'UPLOADED'
   AND task."tripStopId" = i."stopId" AND p."packageId" = i."packageId"
   AND s."userId" = NEW."actorId" AND NEW."observedAt" IS NOT NULL
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_INCIDENT_EVIDENCE_SCOPE' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.validate_driver_package_proof() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  IF OLD."uploadStatus" = 'UPLOADED' THEN
   RAISE EXCEPTION 'HUB_DRIVER_PROOF_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
 END IF;
 IF TG_OP = 'UPDATE' THEN
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF OLD."uploadStatus" = 'UPLOADED' OR ROW(NEW.id, NEW."executionSessionId", NEW."stopTaskId", NEW."packageId",
    NEW."allocationId", NEW."storageKey", NEW.sha256, NEW."mediaType", NEW."sizeBytes", NEW."capturedAt", NEW."createdAt")
    IS DISTINCT FROM ROW(OLD.id, OLD."executionSessionId", OLD."stopTaskId", OLD."packageId",
    OLD."allocationId", OLD."storageKey", OLD.sha256, OLD."mediaType", OLD."sizeBytes", OLD."capturedAt", OLD."createdAt") THEN
   RAISE EXCEPTION 'HUB_DRIVER_PROOF_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM driver_execution_sessions e
  JOIN stop_tasks task ON task.id = NEW."stopTaskId"
  JOIN trip_stops stop ON stop.id = task."tripStopId" AND stop."tripId" = e."tripId"
  JOIN allocations a ON a.id = task."allocationId" AND a."tripId" = e."tripId"
  WHERE e.id = NEW."executionSessionId" AND a.id = NEW."allocationId"
   AND a."packageId" = NEW."packageId" AND coalesce(task."packageId", a."packageId") = NEW."packageId"
   AND task."cancelledAt" IS NULL AND a."releasedAt" IS NULL
 ) OR (NEW."supersedesId" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM driver_package_proofs prior WHERE prior.id = NEW."supersedesId"
   AND prior."stopTaskId" = NEW."stopTaskId" AND prior."packageId" = NEW."packageId"
   AND prior."allocationId" = NEW."allocationId" AND prior."uploadStatus" = 'UPLOADED'
 )) THEN
  RAISE EXCEPTION 'HUB_DRIVER_PROOF_SCOPE' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.validate_driver_pod_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."ownerUserId" IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (
    OLD."deliveryAttemptId" IS NOT NULL
    OR NEW."ownerUserId" IS DISTINCT FROM OLD."ownerUserId"
    OR NEW."assignmentId" IS DISTINCT FROM OLD."assignmentId"
    OR NEW."tripStopId" IS DISTINCT FROM OLD."tripStopId"
    OR NEW."sourceSnapshotId" IS DISTINCT FROM OLD."sourceSnapshotId"
    OR NEW."storageKey" <> OLD."storageKey"
    OR NEW."sizeBytes" <> OLD."sizeBytes"
    OR NEW."mediaType" <> OLD."mediaType"
  ) THEN
    RAISE EXCEPTION 'POD identity or attached evidence is immutable';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM "public"."driver_assignments" a
    JOIN "public"."drivers" d ON d.id = a."driverId"
    JOIN "public"."trip_stops" s ON s."tripId" = a."tripId"
    WHERE a.id = NEW."assignmentId"
      AND d."userId" = NEW."ownerUserId"
      AND s.id = NEW."tripStopId"
  ) THEN
    RAISE EXCEPTION 'POD scope mismatch';
  END IF;
  IF NEW."deliveryAttemptId" IS NOT NULL AND (
    NEW."uploadStatus"::text <> 'UPLOADED'
    OR NEW."discardedAt" IS NOT NULL
    OR NOT EXISTS (
      SELECT 1
      FROM "public"."delivery_attempts" d
      JOIN "public"."processed_commands" c ON c.id = d."commandId"
      WHERE d.id = NEW."deliveryAttemptId"
        AND d."tripStopId" = NEW."tripStopId"
        AND c."actorUserId" = NEW."ownerUserId"
    )
  ) THEN
    RAISE EXCEPTION 'POD cannot attach to this attempt';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.validate_trip_completion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF OLD.status::text = 'COMPLETED' AND NEW.status::text <> 'COMPLETED' AND EXISTS (
  SELECT 1 FROM execution_events WHERE "tripId" = NEW.id AND "eventType" = 'TRIP_COMPLETED'
 ) THEN RAISE EXCEPTION 'HUB_COMPLETION_IMMUTABLE' USING ERRCODE = '23514'; END IF;
 IF NEW.status::text = 'COMPLETED'
   AND (OLD.status::text <> 'COMPLETED' OR NEW."actualEndTime" IS DISTINCT FROM OLD."actualEndTime")
   AND NOT EXISTS (
    SELECT 1 FROM execution_events e JOIN driver_assignments a ON a."completionEventId" = e.id
    WHERE e."tripId" = NEW.id AND e."eventType" = 'TRIP_COMPLETED' AND a."tripId" = NEW.id
     AND NEW."actualEndTime" = e."occurredAt" AND a."actualEndTime" = NEW."actualEndTime"
   ) THEN RAISE EXCEPTION 'HUB_COMPLETION_EVIDENCE_REQUIRED' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END $$;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE public."_LoadPlanStepTasks" (
    "A" text NOT NULL,
    "B" text NOT NULL
);

CREATE TABLE public.allocations (
    id text NOT NULL,
    "orderItemId" text NOT NULL,
    "packageId" text,
    "tripId" text NOT NULL,
    "allocatedQuantity" integer NOT NULL,
    "legNumber" integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'ALLOCATED'::text NOT NULL,
    "releasedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.attendance_entries (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    "workDate" date NOT NULL,
    "clockInAt" timestamp(3) with time zone,
    "clockOutAt" timestamp(3) with time zone,
    "workedMinutes" integer,
    "overtimeMinutes" integer,
    source text NOT NULL,
    "approvalStatus" public."ApprovalStatus" DEFAULT 'PENDING'::public."ApprovalStatus" NOT NULL,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.audit_logs (
    id text NOT NULL,
    "entityType" text NOT NULL,
    "entityId" text NOT NULL,
    action text NOT NULL,
    "performedBy" text NOT NULL,
    details text,
    "actorUserId" text,
    "correlationId" text,
    "changeSummary" jsonb,
    "timestamp" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.auth_login_limits (
    key text NOT NULL,
    attempts integer NOT NULL,
    "expiresAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT auth_login_limits_attempts_check CHECK ((attempts > 0))
);

CREATE TABLE public.auth_sessions (
    id text NOT NULL,
    "userId" text NOT NULL,
    "expiresAt" timestamp(3) with time zone NOT NULL,
    "revokedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.branches (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    address text NOT NULL,
    latitude double precision NOT NULL,
    longitude double precision NOT NULL,
    phone text,
    timezone text DEFAULT 'Asia/Ho_Chi_Minh'::text NOT NULL,
    "workStartTime" text DEFAULT '08:00'::text NOT NULL,
    "workEndTime" text DEFAULT '17:00'::text NOT NULL,
    "fuelPricePerLiter" numeric(12,2) DEFAULT 23000 NOT NULL,
    "monthlyWorkingMinutes" integer DEFAULT 10560 NOT NULL,
    "cargoHoldingCostVndPerTonHour" numeric(14,2) DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "deliveryGraceDays" integer DEFAULT 2 NOT NULL,
    "lateDeliveryPenaltyMode" public."LateDeliveryPenaltyMode" DEFAULT 'NONE'::public."LateDeliveryPenaltyMode" NOT NULL,
    "lateDeliveryPenaltyValue" numeric(14,4) DEFAULT 0 NOT NULL,
    "regionId" text,
    CONSTRAINT "branches_deliveryGraceDays_check" CHECK (("deliveryGraceDays" >= 0)),
    CONSTRAINT "branches_lateDeliveryPenaltyPercent_check" CHECK ((("lateDeliveryPenaltyMode" <> 'PERCENT_ORDER_VALUE_PER_DAY'::public."LateDeliveryPenaltyMode") OR ("lateDeliveryPenaltyValue" <= (100)::numeric))),
    CONSTRAINT "branches_lateDeliveryPenaltyValue_check" CHECK (("lateDeliveryPenaltyValue" >= (0)::numeric))
);

CREATE TABLE public.cost_entries (
    id text NOT NULL,
    "tripId" text NOT NULL,
    category text NOT NULL,
    amount numeric(20,4) NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    basis text NOT NULL,
    "approvalStatus" public."ApprovalStatus" DEFAULT 'DRAFT'::public."ApprovalStatus" NOT NULL,
    "sourceReference" text,
    "receiptImageUrl" text,
    "occurredAt" timestamp(3) with time zone NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "reviewReason" text
);

CREATE TABLE public.customer_branches (
    "customerId" text NOT NULL,
    "branchId" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.customer_contacts (
    id text NOT NULL,
    "customerId" text NOT NULL,
    name text NOT NULL,
    phone text NOT NULL,
    email text,
    "contactRole" text,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.customer_users (
    id text NOT NULL,
    "customerId" text NOT NULL,
    "userId" text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.customers (
    id text NOT NULL,
    code text NOT NULL,
    "userId" text,
    name text NOT NULL,
    "taxCode" text,
    address text,
    "contactPerson" text,
    phone text NOT NULL,
    email text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "retailPhoneKey" text,
    CONSTRAINT customers_version_positive CHECK ((version > 0))
);

CREATE TABLE public.delivery_attempts (
    id text NOT NULL,
    "tripStopId" text NOT NULL,
    "attemptNumber" integer NOT NULL,
    "occurredAt" timestamp(3) with time zone NOT NULL,
    "recipientName" text,
    result text NOT NULL,
    "failureReason" text,
    "commandId" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "sourceSnapshotId" text,
    "failureCategory" text,
    "requestedRedeliveryAt" timestamp(3) with time zone
);

CREATE TABLE public.delivery_results (
    id text NOT NULL,
    "deliveryAttemptId" text NOT NULL,
    "stopTaskId" text NOT NULL,
    "packageId" text NOT NULL,
    result text NOT NULL,
    reason text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "executionEventId" text
);

CREATE TABLE public.driver_activity_events (
    id text NOT NULL,
    "driverId" text NOT NULL,
    "tripId" text,
    "activityType" text NOT NULL,
    "occurredAt" timestamp(3) with time zone NOT NULL,
    "receivedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    source text NOT NULL,
    "correctionOfId" text,
    payload jsonb
);

CREATE TABLE public.driver_assignments (
    id text NOT NULL,
    "tripId" text NOT NULL,
    "driverId" text NOT NULL,
    "startStopId" text,
    "endStopId" text,
    "startTime" timestamp(3) with time zone NOT NULL,
    "endTime" timestamp(3) with time zone NOT NULL,
    role text DEFAULT 'PRIMARY'::text NOT NULL,
    status text DEFAULT 'ASSIGNED'::text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    offered_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    responded_at timestamp(3) with time zone,
    rejection_reason text,
    version integer DEFAULT 1 NOT NULL,
    "actualEndTime" timestamp(3) with time zone,
    "completionEventId" text,
    CONSTRAINT driver_assignment_completion_pair CHECK (((("actualEndTime" IS NULL) AND ("completionEventId" IS NULL)) OR (("actualEndTime" IS NOT NULL) AND ("completionEventId" IS NOT NULL) AND (status = 'ACCEPTED'::text)))),
    CONSTRAINT driver_assignment_response CHECK ((((status = 'ASSIGNED'::text) AND (responded_at IS NULL) AND (rejection_reason IS NULL)) OR ((status = 'ACCEPTED'::text) AND (responded_at IS NOT NULL) AND (rejection_reason IS NULL)) OR ((status = 'REJECTED'::text) AND (responded_at IS NOT NULL) AND (rejection_reason IS NOT NULL) AND ((length(btrim(rejection_reason)) >= 1) AND (length(btrim(rejection_reason)) <= 1000))) OR ((status = 'CANCELLED'::text) AND (rejection_reason IS NULL)))),
    CONSTRAINT driver_assignment_status CHECK (((status = ANY (ARRAY['ASSIGNED'::text, 'ACCEPTED'::text, 'REJECTED'::text])) OR ((status = 'CANCELLED'::text) AND (rejection_reason IS NULL)))),
    CONSTRAINT driver_assignment_version CHECK ((version > 0))
);

CREATE TABLE public.driver_execution_sessions (
    id text NOT NULL,
    "authSessionId" text NOT NULL,
    "assignmentId" text NOT NULL,
    "tripId" text NOT NULL,
    "tripVersion" integer NOT NULL,
    "startedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "expiresAt" timestamp(3) with time zone NOT NULL,
    "revokedAt" timestamp(3) with time zone,
    CONSTRAINT driver_execution_sessions_check CHECK (("expiresAt" > "startedAt")),
    CONSTRAINT driver_execution_sessions_check1 CHECK (("revokedAt" >= "startedAt")),
    CONSTRAINT "driver_execution_sessions_tripVersion_check" CHECK (("tripVersion" > 0))
);

CREATE TABLE public.driver_licenses (
    id text NOT NULL,
    "driverId" text NOT NULL,
    "licenseNumber" text NOT NULL,
    category text NOT NULL,
    "validFrom" date NOT NULL,
    "validUntil" date NOT NULL,
    "verificationStatus" text DEFAULT 'PENDING'::text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.driver_package_proofs (
    id text NOT NULL,
    "executionSessionId" text NOT NULL,
    "stopTaskId" text NOT NULL,
    "packageId" text NOT NULL,
    "allocationId" text NOT NULL,
    "storageKey" text NOT NULL,
    sha256 text NOT NULL,
    "mediaType" text NOT NULL,
    "sizeBytes" integer NOT NULL,
    "uploadStatus" public."UploadStatus" DEFAULT 'PENDING'::public."UploadStatus" NOT NULL,
    "capturedAt" timestamp(3) with time zone NOT NULL,
    "uploadedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "supersedesId" text,
    CONSTRAINT driver_package_proofs_check CHECK ((("uploadStatus" = 'UPLOADED'::public."UploadStatus") = ("uploadedAt" IS NOT NULL))),
    CONSTRAINT driver_package_proofs_check1 CHECK ((("supersedesId" IS NULL) OR (("supersedesId" <> id) AND ("uploadStatus" = 'UPLOADED'::public."UploadStatus")))),
    CONSTRAINT "driver_package_proofs_mediaType_check" CHECK (("mediaType" ~~ 'image/%'::text)),
    CONSTRAINT driver_package_proofs_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT "driver_package_proofs_sizeBytes_check" CHECK (("sizeBytes" > 0))
);

CREATE TABLE public.driver_presence_confirmations (
    id text NOT NULL,
    "shiftId" text NOT NULL,
    "warehouseId" text NOT NULL,
    "confirmedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.driver_shifts (
    id text NOT NULL,
    "driverId" text NOT NULL,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    reason text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "recordedById" text NOT NULL,
    "readyAt" timestamp(3) with time zone,
    "readyAddress" text,
    "readyLatitude" double precision,
    "readyLongitude" double precision,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT driver_shift_ready_location CHECK (((("readyAt" IS NULL) AND ("readyAddress" IS NULL) AND ("readyLatitude" IS NULL) AND ("readyLongitude" IS NULL)) OR (("readyAt" IS NOT NULL) AND ("readyAddress" IS NOT NULL) AND (length(TRIM(BOTH FROM "readyAddress")) > 0) AND ("readyLatitude" IS NOT NULL) AND (("readyLatitude" >= ('-90'::integer)::double precision) AND ("readyLatitude" <= (90)::double precision)) AND ("readyLongitude" IS NOT NULL) AND (("readyLongitude" >= ('-180'::integer)::double precision) AND ("readyLongitude" <= (180)::double precision)) AND ("readyAt" >= "startsAt") AND ("readyAt" < "endsAt")))),
    CONSTRAINT driver_shifts_interval CHECK (("endsAt" > "startsAt")),
    CONSTRAINT driver_shifts_status CHECK ((status = ANY (ARRAY['ACTIVE'::text, 'CANCELLED'::text]))),
    CONSTRAINT driver_shifts_version CHECK ((version > 0))
);

CREATE TABLE public.drivers (
    "employeeId" text,
    id text NOT NULL,
    "userId" text,
    "fullName" text NOT NULL,
    "citizenId" text NOT NULL,
    phone text NOT NULL,
    "licenseNumber" text NOT NULL,
    "licenseClass" text NOT NULL,
    "licenseExpiry" date NOT NULL,
    "homeBranchId" text NOT NULL,
    status public."DriverStatus" DEFAULT 'AVAILABLE'::public."DriverStatus" NOT NULL,
    "fixedSalaryMonthly" numeric(14,2) DEFAULT 0 NOT NULL,
    "tripBasePay" numeric(14,2) DEFAULT 0 NOT NULL,
    "perKmPay" numeric(12,2) DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "homeLocationId" text,
    "homeProvinceCode" text,
    "strictHomeLocation" boolean DEFAULT false NOT NULL,
    "allowsOvernight" boolean DEFAULT false NOT NULL
);

CREATE TABLE public.employee_leave (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    "leaveType" text NOT NULL,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone NOT NULL,
    reason text,
    "approvalStatus" public."ApprovalStatus" DEFAULT 'PENDING'::public."ApprovalStatus" NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "recordedById" text
);

CREATE TABLE public.employees (
    id text NOT NULL,
    "employeeCode" text NOT NULL,
    "userId" text,
    "branchId" text NOT NULL,
    "departmentName" text,
    "positionName" text,
    "baseSalary" numeric(20,4) DEFAULT 0 NOT NULL,
    "fullName" text NOT NULL,
    phone text,
    email text,
    "citizenId" text,
    "joinedOn" date NOT NULL,
    "leftOn" date,
    "employmentStatus" public."EmploymentStatus" DEFAULT 'ACTIVE'::public."EmploymentStatus" NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.execution_events (
    id text NOT NULL,
    "tripId" text NOT NULL,
    "tripStopId" text,
    "stopTaskId" text,
    "eventType" text NOT NULL,
    "occurredAt" timestamp(3) with time zone NOT NULL,
    "receivedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "actorUserId" text NOT NULL,
    "commandId" text NOT NULL,
    payload jsonb,
    "sourceSnapshotId" text,
    "eventSequence" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "execution_events_eventSequence_check" CHECK (("eventSequence" >= 0)),
    CONSTRAINT execution_source_required CHECK ((("eventType" <> ALL (ARRAY['TRIP_STARTED'::text, 'STOP_ARRIVED'::text])) OR ("sourceSnapshotId" IS NOT NULL))),
    CONSTRAINT pickup_source_required CHECK ((("eventType" <> ALL (ARRAY['PACKAGE_LOADED'::text, 'PACKAGE_NOT_COLLECTED'::text, 'PICKUP_STOP_COMPLETED'::text])) OR ("sourceSnapshotId" IS NOT NULL)))
);

CREATE TABLE public.fuel_logs (
    id text NOT NULL,
    "vehicleId" text NOT NULL,
    "tripId" text,
    liters numeric(12,3) NOT NULL,
    "unitPrice" numeric(20,4) NOT NULL,
    "totalAmount" numeric(20,4) NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    "odometerKm" numeric(12,1),
    "filledAt" timestamp(3) with time zone NOT NULL,
    "sourceReference" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.gps_events (
    id text NOT NULL,
    "deviceCode" text NOT NULL,
    "deviceSessionId" text NOT NULL,
    sequence bigint NOT NULL,
    "driverId" text,
    "vehicleId" text,
    "tripId" text,
    "measuredAt" timestamp(3) with time zone NOT NULL,
    "receivedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    longitude numeric(10,7) NOT NULL,
    latitude numeric(9,7) NOT NULL,
    "accuracyM" numeric(8,2),
    "speedKph" numeric(8,2),
    "headingDegrees" numeric(6,2),
    "trackingDeviceId" text,
    "executionSessionId" text
);

CREATE TABLE public.hub_incident_events (
    id text NOT NULL,
    "incidentId" text NOT NULL,
    "receiptItemId" text,
    "actorId" text,
    action text NOT NULL,
    note text,
    "evidenceRef" text,
    "tripVersion" integer,
    "incidentVersion" integer,
    "occurredAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "observedAt" timestamp(3) with time zone,
    "driverProofId" text
);

CREATE TABLE public.hub_incidents (
    id text NOT NULL,
    "stopId" text NOT NULL,
    "packageId" text NOT NULL,
    kind text NOT NULL,
    status text DEFAULT 'OPEN'::text NOT NULL,
    "assigneeId" text,
    "dueAt" timestamp(3) with time zone,
    "proposalTripVersion" integer,
    version integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "returnRequested" boolean DEFAULT false NOT NULL,
    "returnApprovedPlanVersion" integer,
    CONSTRAINT hub_incidents_check CHECK (((status = 'PENDING_REVIEW'::text) = ("proposalTripVersion" IS NOT NULL))),
    CONSTRAINT hub_incidents_kind_check CHECK ((kind = ANY (ARRAY['MISSING'::text, 'DAMAGED'::text, 'REJECTED'::text, 'BREAKDOWN'::text]))),
    CONSTRAINT hub_incidents_return_workflow_check CHECK ((((NOT "returnRequested") OR ((status = 'PENDING_REVIEW'::text) AND (kind = ANY (ARRAY['REJECTED'::text, 'BREAKDOWN'::text])))) AND (("returnApprovedPlanVersion" IS NULL) OR ((status = 'IN_PROGRESS'::text) AND (NOT "returnRequested"))))),
    CONSTRAINT hub_incidents_status_check CHECK ((status = ANY (ARRAY['OPEN'::text, 'IN_PROGRESS'::text, 'PENDING_REVIEW'::text, 'RESOLVED'::text]))),
    CONSTRAINT hub_incidents_version_check CHECK ((version > 0))
);

CREATE TABLE public.hub_vehicle_use_approvals (
    id text NOT NULL,
    "vehicleId" text NOT NULL,
    "ownerBranchId" text NOT NULL,
    "recipientBranchId" text NOT NULL,
    "locationId" text NOT NULL,
    "warehousePresentSince" timestamp(3) with time zone NOT NULL,
    "approvedById" text NOT NULL,
    "approvedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "tripId" text,
    CONSTRAINT hub_vehicle_use_distinct_branches_check CHECK (("ownerBranchId" <> "recipientBranchId"))
);

CREATE TABLE public.incident_orders (
    "incidentId" text NOT NULL,
    "orderId" text NOT NULL
);

CREATE TABLE public.incidents (
    id text NOT NULL,
    "tripId" text NOT NULL,
    "vehicleId" text,
    "driverId" text,
    type text NOT NULL,
    severity text NOT NULL,
    status text DEFAULT 'OPEN'::text NOT NULL,
    "occurredAt" timestamp(3) with time zone NOT NULL,
    "reporterId" text NOT NULL,
    description text NOT NULL,
    resolution text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.invoice_items (
    id text NOT NULL,
    "invoiceId" text NOT NULL,
    "orderId" text,
    "orderChargeId" text,
    description text NOT NULL,
    quantity numeric(14,3) DEFAULT 1 NOT NULL,
    "unitPrice" numeric(20,4) NOT NULL,
    amount numeric(20,4) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.invoices (
    id text NOT NULL,
    "invoiceNumber" text NOT NULL,
    "branchId" text NOT NULL,
    "customerId" text NOT NULL,
    status public."InvoiceStatus" DEFAULT 'DRAFT'::public."InvoiceStatus" NOT NULL,
    "issuedOn" date,
    "dueOn" date,
    currency text DEFAULT 'VND'::text NOT NULL,
    subtotal numeric(20,4) DEFAULT 0 NOT NULL,
    "taxAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "totalAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "paidAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "createdById" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.load_placements (
    id text NOT NULL,
    "loadPlanStepId" text NOT NULL,
    "packageId" text NOT NULL,
    "xMm" integer NOT NULL,
    "yMm" integer NOT NULL,
    "zMm" integer DEFAULT 0 NOT NULL,
    orientation text NOT NULL,
    "effectiveLengthMm" integer NOT NULL,
    "effectiveWidthMm" integer NOT NULL,
    "effectiveHeightMm" integer NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "supportPackageId" text,
    CONSTRAINT hub_load_support CHECK ((("supportPackageId" IS NULL) OR (("supportPackageId" <> "packageId") AND ("zMm" > 0))))
);

CREATE TABLE public.load_plan_steps (
    id text NOT NULL,
    "loadPlanId" text NOT NULL,
    "stepNumber" integer NOT NULL,
    "stopTaskId" text,
    "operationType" text NOT NULL,
    "packageId" text,
    "handlingPath" jsonb,
    "validationResult" jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.load_plans (
    id text NOT NULL,
    "tripId" text NOT NULL,
    revision integer NOT NULL,
    "initialStateSnapshot" jsonb NOT NULL,
    "geometrySnapshot" jsonb NOT NULL,
    "validationStatus" public."LoadValidationStatus" DEFAULT 'PENDING'::public."LoadValidationStatus" NOT NULL,
    "validatorVersion" text NOT NULL,
    "inputHash" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "sourceTripVersion" integer,
    CONSTRAINT hub_load_source_version CHECK ((("sourceTripVersion" IS NULL) OR ("sourceTripVersion" > 0)))
);

CREATE TABLE public.load_restriction_zones (
    id text NOT NULL,
    "branchId" text NOT NULL,
    name text NOT NULL,
    description text,
    active boolean DEFAULT true NOT NULL,
    "maxPayloadKg" double precision NOT NULL,
    polygon jsonb NOT NULL,
    "curfewWindows" jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.locations (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    type public."LocationType" DEFAULT 'STORE'::public."LocationType" NOT NULL,
    "managingBranchId" text,
    address text NOT NULL,
    ward text,
    district text,
    city text,
    latitude double precision NOT NULL,
    longitude double precision NOT NULL,
    timezone text DEFAULT 'Asia/Ho_Chi_Minh'::text NOT NULL,
    "workStartTime" text DEFAULT '08:00'::text NOT NULL,
    "workEndTime" text DEFAULT '17:00'::text NOT NULL,
    capabilities jsonb,
    "totalHoldingSlots" integer DEFAULT 0 NOT NULL,
    "availableHoldingSlots" integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "maxDeliveryDistanceKm" integer DEFAULT 100,
    "provinceCode" text,
    "provinceName" text,
    "warehouseRole" public."WarehouseRole",
    "dockingTimeSec" integer DEFAULT 0 NOT NULL,
    "maxVehiclePayloadKg" double precision,
    "maxVehicleLengthCm" double precision,
    "hasForklift" boolean,
    "operatingWindows" jsonb,
    "handlingSecPerTon" integer DEFAULT 0 NOT NULL,
    "handlingSecPerPackage" integer DEFAULT 0 NOT NULL,
    "transferReceivingProfile" jsonb,
    CONSTRAINT locations_interprovincial_checks CHECK ((("dockingTimeSec" >= 0) AND ("handlingSecPerTon" >= 0) AND ("handlingSecPerPackage" >= 0) AND (("maxVehiclePayloadKg" IS NULL) OR ("maxVehiclePayloadKg" > (0)::double precision)) AND (("maxVehicleLengthCm" IS NULL) OR ("maxVehicleLengthCm" > (0)::double precision))))
);

CREATE TABLE public.maintenance_records (
    id text NOT NULL,
    "vehicleId" text NOT NULL,
    "servicedAt" timestamp(3) with time zone NOT NULL,
    "odometerKm" integer,
    "serviceSummary" text NOT NULL,
    "partsSummary" jsonb,
    findings jsonb,
    "costAmount" numeric(14,2) DEFAULT 0 NOT NULL,
    "warrantyUntil" date,
    "nextRecommendationAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.manual_driver_shift_requests (
    id text NOT NULL,
    "branchId" text NOT NULL,
    "warehouseId" text NOT NULL,
    "driverId" text NOT NULL,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone NOT NULL,
    reason text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "requestedById" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "decidedById" text,
    "decidedAt" timestamp(3) with time zone,
    "shiftId" text,
    CONSTRAINT manual_driver_shift_decision CHECK ((((status = 'PENDING'::text) AND ("decidedById" IS NULL) AND ("decidedAt" IS NULL) AND ("shiftId" IS NULL)) OR ((status = 'APPROVED'::text) AND ("decidedById" IS NOT NULL) AND ("decidedAt" IS NOT NULL) AND ("shiftId" IS NOT NULL)) OR ((status = 'REJECTED'::text) AND ("decidedById" IS NOT NULL) AND ("decidedAt" IS NOT NULL) AND ("shiftId" IS NULL)))),
    CONSTRAINT manual_driver_shift_window CHECK (("startsAt" < "endsAt"))
);

CREATE TABLE public.notifications (
    id text NOT NULL,
    "userId" text NOT NULL,
    "tripId" text,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    "readAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.optimization_jobs (
    id text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "branchId" text NOT NULL,
    "createdById" text NOT NULL,
    "requestHash" text NOT NULL,
    "requestSnapshot" jsonb NOT NULL,
    "schemaVersion" text DEFAULT '1'::text NOT NULL,
    "policyVersion" text,
    "solverVersion" text,
    parameters jsonb,
    result jsonb,
    "errorCode" text,
    "errorMessage" text,
    "attemptCount" integer DEFAULT 0 NOT NULL,
    "leaseUntil" timestamp(3) with time zone,
    "cancelledAt" timestamp(3) with time zone,
    "startedAt" timestamp(3) with time zone,
    "completedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "idempotencyKey" text NOT NULL,
    "leaseOwner" text
);

CREATE TABLE public.optimization_results (
    id text NOT NULL,
    "optimizationJobId" text NOT NULL,
    "candidateNumber" integer NOT NULL,
    "resultSnapshot" jsonb NOT NULL,
    "feasibilityStatus" public."FeasibilityStatus" NOT NULL,
    "objectiveBreakdown" jsonb NOT NULL,
    diagnostics jsonb,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.order_charges (
    id text NOT NULL,
    "orderId" text NOT NULL,
    "chargeType" text NOT NULL,
    amount numeric(20,4) NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    "sourceReference" text,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.order_items (
    id text NOT NULL,
    "orderId" text NOT NULL,
    "skuId" text,
    sku text,
    description text NOT NULL,
    "packageType" text DEFAULT 'CARTON'::text NOT NULL,
    quantity integer NOT NULL,
    "unitPrice" numeric(20,4) DEFAULT 0 NOT NULL,
    "lineTotal" numeric(20,4) DEFAULT 0 NOT NULL,
    "weightKg" double precision NOT NULL,
    "lengthCm" double precision,
    "widthCm" double precision,
    "heightCm" double precision,
    "volumeM3" double precision NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.order_status_events (
    id text NOT NULL,
    "orderId" text NOT NULL,
    "eventType" text NOT NULL,
    "fromStatus" text,
    "toStatus" text,
    "actorUserId" text,
    "commandId" text,
    payload jsonb,
    "occurredAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.order_stops (
    id text NOT NULL,
    "orderId" text NOT NULL,
    type public."StopType" NOT NULL,
    sequence integer NOT NULL,
    address text NOT NULL,
    latitude double precision NOT NULL,
    longitude double precision NOT NULL,
    "contactName" text NOT NULL,
    "contactPhone" text NOT NULL,
    "serviceDurationMinutes" integer DEFAULT 15 NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "windowBasis" text,
    "windowEnd" timestamp(3) with time zone,
    "windowStart" timestamp(3) with time zone,
    "locationId" text,
    "contactEmail" text,
    CONSTRAINT order_window_basis CHECK ((("windowBasis" IS NULL) OR ("windowBasis" = 'SERVICE_START'::text))),
    CONSTRAINT order_window_range CHECK ((("windowBasis" IS NULL) OR ((("windowStart" IS NULL) = ("windowEnd" IS NULL)) AND (("windowStart" IS NULL) OR ("windowEnd" >= "windowStart")))))
);

CREATE TABLE public.orders (
    id text NOT NULL,
    "orderNumber" text NOT NULL,
    "orderType" public."OrderType" DEFAULT 'B2B_TRANSPORT'::public."OrderType" NOT NULL,
    "customerId" text NOT NULL,
    "branchId" text NOT NULL,
    "selectedPickupPointId" text,
    "allocatedSourceId" text,
    status public."OrderStatus" DEFAULT 'CONFIRMED'::public."OrderStatus" NOT NULL,
    "paymentStatus" public."PaymentStatus" DEFAULT 'PENDING'::public."PaymentStatus" NOT NULL,
    "paymentMethod" text DEFAULT 'MANUAL_PENDING'::text NOT NULL,
    subtotal numeric(20,4) DEFAULT 0 NOT NULL,
    "discountAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "shippingFee" numeric(20,4) DEFAULT 0 NOT NULL,
    "totalAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    "totalWeightKg" double precision DEFAULT 0 NOT NULL,
    "totalVolumeM3" double precision DEFAULT 0 NOT NULL,
    "totalPackages" integer DEFAULT 0 NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "orderedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "packageDataStatus" text DEFAULT 'LEGACY_REVIEW'::text NOT NULL,
    "maxSourcesAllowed" integer DEFAULT 2 NOT NULL,
    "maxDistanceBetweenSourcesKm" double precision DEFAULT 40.0 NOT NULL,
    "serviceZoneSnapshotId" text,
    "reviewNote" text,
    "reviewStatus" public."TransportReviewStatus",
    "reviewedAt" timestamp(3) with time zone,
    "reviewedByUserId" text,
    "serviceConfirmedAt" timestamp(3) with time zone,
    "submittedAt" timestamp(3) with time zone,
    "hubCancelReason" text,
    "hubCancelUnload" jsonb,
    "hubRelayLocationId" text,
    CONSTRAINT hub_order_review_metadata CHECK (((("reviewStatus" IS NULL) OR ("submittedAt" IS NOT NULL)) AND (("reviewStatus" IS NULL) OR ("reviewStatus" = 'SUBMITTED'::public."TransportReviewStatus") OR (("reviewedAt" IS NOT NULL) AND ("reviewedByUserId" IS NOT NULL))) AND (("serviceConfirmedAt" IS NULL) OR (("reviewStatus" IS NOT NULL) AND ("reviewStatus" = 'APPROVED'::public."TransportReviewStatus"))))),
    CONSTRAINT orders_hub_cancel_pending_pair CHECK ((("hubCancelReason" IS NULL) = ("hubCancelUnload" IS NULL))),
    CONSTRAINT orders_package_data_status CHECK (("packageDataStatus" = ANY (ARRAY['LEGACY_REVIEW'::text, 'COMPLETE'::text])))
);

CREATE TABLE public.outbox_events (
    id text NOT NULL,
    "eventId" text NOT NULL,
    "aggregateType" text NOT NULL,
    "aggregateId" text NOT NULL,
    "aggregateVersion" integer NOT NULL,
    "eventType" text NOT NULL,
    payload jsonb NOT NULL,
    "publishedAt" timestamp(3) with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    "lastError" text,
    "lockedAt" timestamp(3) with time zone,
    "lockedBy" text,
    "nextAttemptAt" timestamp(3) with time zone,
    "deadLetteredAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.package_events (
    id text NOT NULL,
    "packageId" text NOT NULL,
    "eventType" public."PackageEventType" NOT NULL,
    "locationId" text,
    "actorUserId" text,
    notes text,
    metadata jsonb,
    "occurredAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "tripId" text,
    "warehouseReceiptItemId" text
);

CREATE TABLE public.package_items (
    id text NOT NULL,
    "packageId" text NOT NULL,
    "orderItemId" text NOT NULL,
    quantity integer NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.packages (
    id text NOT NULL,
    "orderId" text,
    "packageCode" text NOT NULL,
    "lengthMm" integer NOT NULL,
    "widthMm" integer NOT NULL,
    "heightMm" integer NOT NULL,
    "weightG" bigint NOT NULL,
    "allowedOrientations" jsonb,
    "measurementSource" text NOT NULL,
    "measuredAt" timestamp(3) with time zone,
    status public."PackageStatus" DEFAULT 'DRAFT'::public."PackageStatus" NOT NULL,
    "holdingSlot" text,
    "arrivedAtPickupPointAt" timestamp(3) with time zone,
    "releasedAt" timestamp(3) with time zone,
    version integer DEFAULT 1 NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "orderItemId" text,
    "fulfillmentGroupId" text,
    "measuredByUserId" text,
    "cargoKind" public."CargoKind" DEFAULT 'UNCLASSIFIED'::public."CargoKind" NOT NULL,
    "allowUpperTier" boolean DEFAULT false NOT NULL,
    "noTopLoadRequested" boolean DEFAULT false NOT NULL,
    "maxTopLoadG" integer,
    "custodyLocationId" text,
    "returnedToHubAt" timestamp(3) with time zone,
    "deliveryAttemptCount" integer DEFAULT 0 NOT NULL,
    "requiredTemperature" public."CargoTemperature",
    "cargoGroup" text,
    "incompatibleCargoGroups" text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "requiresLiftEquipment" boolean DEFAULT false NOT NULL,
    "currentLocationId" text,
    "currentTripId" text,
    "declaredHeightMm" integer,
    "declaredLengthMm" integer,
    "declaredWeightG" bigint,
    "declaredWidthMm" integer,
    "positionObservedAt" timestamp(3) with time zone,
    CONSTRAINT hub_package_declared_measurements CHECK ((((("declaredLengthMm" IS NULL) AND ("declaredWidthMm" IS NULL) AND ("declaredHeightMm" IS NULL)) OR (("declaredLengthMm" IS NOT NULL) AND ("declaredWidthMm" IS NOT NULL) AND ("declaredHeightMm" IS NOT NULL) AND ("declaredLengthMm" > 0) AND ("declaredWidthMm" > 0) AND ("declaredHeightMm" > 0))) AND (("declaredWeightG" IS NULL) OR ("declaredWeightG" > 0)))),
    CONSTRAINT hub_package_position CHECK (((NOT (("currentLocationId" IS NOT NULL) AND ("currentTripId" IS NOT NULL))) AND ((("currentLocationId" IS NULL) AND ("currentTripId" IS NULL)) OR ("positionObservedAt" IS NOT NULL)))),
    CONSTRAINT hub_package_return_custody_check CHECK ((((status)::text <> 'RETURN_HELD'::text) OR (("currentTripId" IS NULL) AND ("currentLocationId" IS NOT NULL)))),
    CONSTRAINT packages_handling_policy_check CHECK ((((NOT "allowUpperTier") OR ("cargoKind" = 'STANDARD'::public."CargoKind")) AND ((NOT "noTopLoadRequested") OR ("cargoKind" = 'STANDARD'::public."CargoKind")) AND (("maxTopLoadG" IS NULL) OR (("maxTopLoadG" > 0) AND ("cargoKind" = 'STANDARD'::public."CargoKind")))))
);

CREATE TABLE public.payment_allocations (
    id text NOT NULL,
    "paymentId" text NOT NULL,
    "invoiceId" text NOT NULL,
    amount numeric(20,4) NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.payments (
    id text NOT NULL,
    "paymentNumber" text NOT NULL,
    direction public."PaymentDirection" NOT NULL,
    "customerId" text,
    "counterpartyName" text,
    amount numeric(20,4) NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    method text NOT NULL,
    status public."PaymentStatus" DEFAULT 'PENDING'::public."PaymentStatus" NOT NULL,
    "transactionRef" text,
    "paidAt" timestamp(3) with time zone,
    "recordedById" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.payroll_items (
    id text NOT NULL,
    "payrollRunId" text NOT NULL,
    "employeeId" text NOT NULL,
    "driverId" text,
    "compensationPolicyId" text,
    "baseAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "tripAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "allowanceAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "overtimeAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "deductionAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "netAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    "calculationSnapshot" jsonb NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.payroll_periods (
    id text NOT NULL,
    "branchId" text NOT NULL,
    code text NOT NULL,
    "startsOn" date NOT NULL,
    "endsOn" date NOT NULL,
    "payDate" date,
    status text DEFAULT 'OPEN'::text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.payroll_runs (
    id text NOT NULL,
    "payrollPeriodId" text NOT NULL,
    "runNumber" integer NOT NULL,
    status public."PayrollRunStatus" DEFAULT 'DRAFT'::public."PayrollRunStatus" NOT NULL,
    currency text DEFAULT 'VND'::text NOT NULL,
    "grossAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "deductionAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "netAmount" numeric(20,4) DEFAULT 0 NOT NULL,
    "createdById" text NOT NULL,
    "approvedById" text,
    "approvedAt" timestamp(3) with time zone,
    "paidAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.permissions (
    id text NOT NULL,
    code text NOT NULL,
    description text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.pod_files (
    id text NOT NULL,
    "deliveryAttemptId" text,
    "storageKey" text NOT NULL,
    checksum text NOT NULL,
    "mediaType" text NOT NULL,
    "uploadStatus" public."UploadStatus" DEFAULT 'PENDING'::public."UploadStatus" NOT NULL,
    "capturedAt" timestamp(3) with time zone,
    "uploadedAt" timestamp(3) with time zone,
    "supersedesId" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "ownerUserId" text,
    "assignmentId" text,
    "tripStopId" text,
    "sourceSnapshotId" text,
    "sizeBytes" integer,
    "expiresAt" timestamp(3) with time zone,
    "discardedAt" timestamp(3) with time zone,
    "warehouseReceiptId" text,
    CONSTRAINT driver_pod_scope_complete CHECK ((("ownerUserId" IS NULL) OR (("assignmentId" IS NOT NULL) AND ("tripStopId" IS NOT NULL) AND ("sourceSnapshotId" IS NOT NULL) AND ("sizeBytes" > 0) AND ("expiresAt" IS NOT NULL))))
);

CREATE TABLE public.processed_commands (
    id text NOT NULL,
    "actorUserId" text NOT NULL,
    "commandType" text NOT NULL,
    "idempotencyKey" text NOT NULL,
    "requestHash" text NOT NULL,
    status text NOT NULL,
    result jsonb,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.regions (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.resource_reservations (
    id text NOT NULL,
    "tripId" text NOT NULL,
    "vehicleId" text,
    "driverId" text,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone NOT NULL,
    status public."ReservationStatus" DEFAULT 'HELD'::public."ReservationStatus" NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.role_permissions (
    "roleId" text NOT NULL,
    "permissionId" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.roles (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    description text,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.schedule_demo_orders (
    "orderId" text NOT NULL,
    "position" integer NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT schedule_demo_orders_check CHECK (((jsonb_typeof(payload) = 'object'::text) AND (NOT ((payload ->> 'id'::text) IS DISTINCT FROM "orderId")))),
    CONSTRAINT schedule_demo_orders_position_check CHECK ((("position" >= 1) AND ("position" <= 500)))
);

CREATE TABLE public.stop_tasks (
    id text NOT NULL,
    "tripStopId" text NOT NULL,
    "orderId" text,
    "packageId" text,
    "orderStopId" text,
    action public."TaskAction" NOT NULL,
    "plannedQuantity" integer NOT NULL,
    "actualQuantity" integer,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "allocationId" text,
    "operationSequence" integer,
    "cancelledAt" timestamp(3) with time zone,
    CONSTRAINT hub_task_sequence CHECK ((("operationSequence" IS NULL) OR ("operationSequence" > 0)))
);

CREATE TABLE public.system_settings (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    "scopeType" public."ScopeType" NOT NULL,
    "branchId" text,
    version integer DEFAULT 1 NOT NULL,
    "overrideStacking" boolean DEFAULT false NOT NULL,
    "stackingEnabled" boolean,
    "stackingOwnerMode" public."StackingOwnerMode",
    "stackingMaxTiers" integer,
    "stackingLiftClearanceMm" integer,
    "overrideOptimization" boolean DEFAULT false NOT NULL,
    "defaultSearchBudgetSeconds" integer,
    "maxOptimizationTimeSeconds" integer,
    "unassignedOrderPenaltyVnd" bigint,
    "maxRoutesPerDay" integer,
    "demoAllowOverride" boolean,
    "overrideCostPenalty" boolean DEFAULT false NOT NULL,
    "fuelPricePerLiter" numeric(12,2),
    "monthlyWorkingMinutes" integer,
    "cargoHoldingCostVndPerTonHour" numeric(14,2),
    "workStartTime" text,
    "workEndTime" text,
    "deliveryGraceDays" integer,
    "lateDeliveryPenaltyMode" public."LateDeliveryPenaltyMode",
    "lateDeliveryPenaltyValue" numeric(14,4),
    "updatedById" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "hybridSeedCount" integer,
    "earlyStopPatience" integer,
    "dispatchPreparationMinutes" integer,
    "postAuditPolishSeconds" integer,
    "stackingMaxTopLoadPercent" integer,
    "enforceWeightBalance" boolean,
    "weightBalancePenaltyVndPerPercent" integer,
    "maxLateralImbalancePercent" double precision,
    "maxLongitudinalImbalancePercent" double precision,
    "planningMode" text,
    CONSTRAINT system_settings_dispatch_preparation_check CHECK ((("dispatchPreparationMinutes" >= 0) AND ("dispatchPreparationMinutes" <= 240))),
    CONSTRAINT system_settings_dispatch_preparation_minutes_check CHECK ((("dispatchPreparationMinutes" >= 0) AND ("dispatchPreparationMinutes" <= 240))),
    CONSTRAINT system_settings_early_stop_patience_check CHECK ((("earlyStopPatience" >= 0) AND ("earlyStopPatience" <= 1000))),
    CONSTRAINT system_settings_hybrid_seed_count_check CHECK ((("hybridSeedCount" >= 0) AND ("hybridSeedCount" <= 20))),
    CONSTRAINT system_settings_post_audit_polish_check CHECK ((("postAuditPolishSeconds" >= 0) AND ("postAuditPolishSeconds" <= 30))),
    CONSTRAINT system_settings_scope_check CHECK (((("scopeType" = 'COMPANY'::public."ScopeType") AND ("branchId" IS NULL) AND (NOT "overrideStacking") AND (NOT "overrideOptimization") AND (NOT "overrideCostPenalty")) OR (("scopeType" = 'BRANCH'::public."ScopeType") AND ("branchId" IS NOT NULL)))),
    CONSTRAINT "system_settings_stackingMaxTopLoadPercent_check" CHECK ((("stackingMaxTopLoadPercent" IS NULL) OR (("stackingMaxTopLoadPercent" >= 1) AND ("stackingMaxTopLoadPercent" <= 100)))),
    CONSTRAINT system_settings_values_check CHECK (((("stackingMaxTiers" IS NULL) OR (("stackingMaxTiers" >= 2) AND ("stackingMaxTiers" <= 20))) AND (("stackingLiftClearanceMm" IS NULL) OR (("stackingLiftClearanceMm" > 0) AND ("stackingLiftClearanceMm" <= 5000))) AND (("defaultSearchBudgetSeconds" IS NULL) OR (("defaultSearchBudgetSeconds" >= 1) AND ("defaultSearchBudgetSeconds" <= 3600))) AND (("maxOptimizationTimeSeconds" IS NULL) OR (("maxOptimizationTimeSeconds" >= 5) AND ("maxOptimizationTimeSeconds" <= 3600))) AND (("defaultSearchBudgetSeconds" IS NULL) OR ("maxOptimizationTimeSeconds" IS NULL) OR ("defaultSearchBudgetSeconds" <= "maxOptimizationTimeSeconds")) AND (("unassignedOrderPenaltyVnd" IS NULL) OR ("unassignedOrderPenaltyVnd" > 0)) AND (("maxRoutesPerDay" IS NULL) OR (("maxRoutesPerDay" >= 1) AND ("maxRoutesPerDay" <= 500))) AND (("fuelPricePerLiter" IS NULL) OR ("fuelPricePerLiter" > (0)::numeric)) AND (("monthlyWorkingMinutes" IS NULL) OR (("monthlyWorkingMinutes" >= 60) AND ("monthlyWorkingMinutes" <= 44640))) AND (("cargoHoldingCostVndPerTonHour" IS NULL) OR ("cargoHoldingCostVndPerTonHour" >= (0)::numeric)) AND (("deliveryGraceDays" IS NULL) OR (("deliveryGraceDays" >= 0) AND ("deliveryGraceDays" <= 365))) AND (("lateDeliveryPenaltyValue" IS NULL) OR ("lateDeliveryPenaltyValue" >= (0)::numeric)) AND (("lateDeliveryPenaltyMode" IS DISTINCT FROM 'PERCENT_ORDER_VALUE_PER_DAY'::public."LateDeliveryPenaltyMode") OR ("lateDeliveryPenaltyValue" IS NULL) OR ("lateDeliveryPenaltyValue" <= (100)::numeric))))
);

CREATE TABLE public.toll_corridors (
    id text NOT NULL,
    "fromProvinceCode" text NOT NULL,
    "toProvinceCode" text NOT NULL,
    "highwayName" text,
    "baseTollVnd" integer DEFAULT 0 NOT NULL,
    "distanceHintKm" double precision,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT toll_corridors_nonnegative_check CHECK ((("baseTollVnd" >= 0) AND (("distanceHintKm" IS NULL) OR ("distanceHintKm" >= (0)::double precision))))
);

CREATE TABLE public.tracking_devices (
    id text NOT NULL,
    "installationKey" text NOT NULL,
    "userId" text,
    "assignedVehicleId" text,
    "sourceType" text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.transfer_shipments (
    id text NOT NULL,
    "shipmentNumber" text NOT NULL,
    "packageId" text NOT NULL,
    "sourceLocationId" text NOT NULL,
    "destinationPickupPointId" text NOT NULL,
    status text DEFAULT 'CREATED'::text NOT NULL,
    "transferFee" numeric(14,2) DEFAULT 0 NOT NULL,
    "promisedCollectionWindowStart" timestamp(3) with time zone,
    "promisedCollectionWindowEnd" timestamp(3) with time zone,
    "shippedAt" timestamp(3) with time zone,
    "receivedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.trip_cost_estimates (
    "tripId" text NOT NULL,
    "planVersion" integer NOT NULL,
    revision text NOT NULL,
    "amountVnd" numeric(20,4) NOT NULL,
    source text NOT NULL,
    "sourceReference" text,
    breakdown jsonb,
    "approvedAt" timestamp(3) with time zone,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT "trip_cost_estimates_amountVnd_check" CHECK (("amountVnd" >= (0)::numeric)),
    CONSTRAINT "trip_cost_estimates_planVersion_check" CHECK (("planVersion" > 0)),
    CONSTRAINT trip_cost_estimates_source_check CHECK ((source = ANY (ARRAY['OPTIMIZER'::text, 'MANUAL'::text])))
);

CREATE TABLE public.trip_stops (
    id text NOT NULL,
    "tripId" text NOT NULL,
    sequence integer NOT NULL,
    "stopType" public."StopType" NOT NULL,
    address text NOT NULL,
    latitude double precision NOT NULL,
    longitude double precision NOT NULL,
    "contactName" text,
    "contactPhone" text,
    "plannedArrivalTime" timestamp(3) with time zone,
    "plannedDepartureTime" timestamp(3) with time zone,
    "actualArrivalTime" timestamp(3) with time zone,
    "actualDepartureTime" timestamp(3) with time zone,
    status text DEFAULT 'PENDING'::text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "hubLocationId" text,
    "skipReason" text,
    "locationId" text
);

CREATE TABLE public.trip_transfer_shipments (
    id text NOT NULL,
    "tripId" text NOT NULL,
    "transferShipmentId" text NOT NULL,
    "pickupStopId" text,
    "deliveryStopId" text,
    status text DEFAULT 'ASSIGNED'::text NOT NULL,
    "assignedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "releasedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.trips (
    id text NOT NULL,
    "tripNumber" text NOT NULL,
    "vehicleId" text NOT NULL,
    "managingBranchId" text,
    status public."TripStatus" DEFAULT 'DRAFT'::public."TripStatus" NOT NULL,
    "plannedStartTime" timestamp(3) with time zone NOT NULL,
    "plannedEndTime" timestamp(3) with time zone NOT NULL,
    "actualStartTime" timestamp(3) with time zone,
    "actualEndTime" timestamp(3) with time zone,
    "totalDistanceKm" double precision DEFAULT 0 NOT NULL,
    "totalDurationMinutes" double precision DEFAULT 0 NOT NULL,
    "routeGeometry" text,
    version integer DEFAULT 1 NOT NULL,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "planningSnapshot" jsonb,
    "approvedPlanVersion" integer,
    "approvedPlanById" text,
    "approvedPlanAt" timestamp(3) with time zone,
    "hubRelayLeg" text,
    CONSTRAINT "trips_hubRelayLeg_check" CHECK (("hubRelayLeg" = ANY (ARRAY['INBOUND'::text, 'OUTBOUND'::text])))
);

CREATE TABLE public.user_location_scopes (
    id text NOT NULL,
    "userId" text NOT NULL,
    role public."Role" NOT NULL,
    "scopeType" public."ScopeType" NOT NULL,
    "branchId" text,
    "locationId" text,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.user_role_scopes (
    id text NOT NULL,
    "userId" text NOT NULL,
    "roleId" text NOT NULL,
    "scopeType" public."ScopeType" NOT NULL,
    "branchId" text,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "locationId" text,
    CONSTRAINT user_role_scopes_shape_check CHECK (((("scopeType" = 'COMPANY'::public."ScopeType") AND ("branchId" IS NULL)) OR (("scopeType" = 'BRANCH'::public."ScopeType") AND ("branchId" IS NOT NULL)) OR (("scopeType" = 'LOCATION'::public."ScopeType") AND ("branchId" IS NOT NULL) AND ("locationId" IS NOT NULL))))
);

CREATE TABLE public.users (
    id text NOT NULL,
    username text NOT NULL,
    password text NOT NULL,
    "fullName" text NOT NULL,
    role public."Role" DEFAULT 'STAFF'::public."Role" NOT NULL,
    phone text,
    email text,
    active boolean DEFAULT true NOT NULL,
    "branchId" text,
    "locationId" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);

CREATE TABLE public.vehicle_types (
    id text NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    "payloadCapacityKg" double precision NOT NULL,
    "volumeCapacityM3" double precision NOT NULL,
    "lengthCm" double precision NOT NULL,
    "widthCm" double precision NOT NULL,
    "heightCm" double precision NOT NULL,
    "fuelConsumptionLitersPer100Km" numeric(8,3) DEFAULT 12 NOT NULL,
    "loadFuelSurchargePercentAtFullPayload" numeric(6,3) DEFAULT 0 NOT NULL,
    "fixedOperatingCostPerTrip" numeric(14,2) DEFAULT 0 NOT NULL,
    "requiredLicenseCategory" text,
    "handlingCapabilities" jsonb,
    active boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "temperatureMode" public."TemperatureMode" DEFAULT 'DRY'::public."TemperatureMode" NOT NULL,
    "hasTailLift" boolean DEFAULT false NOT NULL,
    "tollFactor" double precision DEFAULT 1.0 NOT NULL,
    "rearDoorHeightMm" integer,
    "rearDoorWidthMm" integer,
    CONSTRAINT hub_vehicle_door_dimensions CHECK (((("rearDoorWidthMm" IS NULL) AND ("rearDoorHeightMm" IS NULL)) OR (("rearDoorWidthMm" IS NOT NULL) AND ("rearDoorHeightMm" IS NOT NULL) AND ("rearDoorWidthMm" > 0) AND ("rearDoorHeightMm" > 0)))),
    CONSTRAINT vehicle_types_positive_capacities CHECK ((("payloadCapacityKg" > (0)::double precision) AND ("volumeCapacityM3" > (0)::double precision) AND ("lengthCm" > (0)::double precision) AND ("widthCm" > (0)::double precision) AND ("heightCm" > (0)::double precision) AND ("fuelConsumptionLitersPer100Km" >= (0)::numeric) AND ("loadFuelSurchargePercentAtFullPayload" >= (0)::numeric) AND ("fixedOperatingCostPerTrip" >= (0)::numeric))),
    CONSTRAINT vehicle_types_toll_factor_positive CHECK (("tollFactor" > (0)::double precision))
);

CREATE TABLE public.vehicle_unavailability (
    id text NOT NULL,
    "vehicleId" text NOT NULL,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone,
    reason text NOT NULL,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    kind text DEFAULT 'LEGACY'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    "recordedById" text
);

CREATE TABLE public.vehicles (
    id text NOT NULL,
    "plateNumber" text NOT NULL,
    model text NOT NULL,
    "homeBranchId" text NOT NULL,
    status public."VehicleStatus" DEFAULT 'AVAILABLE'::public."VehicleStatus" NOT NULL,
    "currentLatitude" double precision,
    "currentLongitude" double precision,
    "lastLocationAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "homeDepotLocationId" text,
    "vehicleTypeId" text NOT NULL,
    "returnToDepot" boolean DEFAULT true NOT NULL,
    "endDepotLocationId" text,
    "warehousePresenceLocationId" text,
    "warehousePresentSince" timestamp(3) with time zone,
    CONSTRAINT vehicles_warehouse_presence_pair_check CHECK ((("warehousePresenceLocationId" IS NULL) = ("warehousePresentSince" IS NULL)))
);

CREATE TABLE public.warehouse_receipt_items (
    id text NOT NULL,
    "receiptId" text NOT NULL,
    "packageId" text NOT NULL,
    result public."WarehouseReceiptResult" DEFAULT 'PENDING'::public."WarehouseReceiptResult" NOT NULL,
    condition public."WarehousePackageCondition",
    "measuredLengthMm" integer,
    "measuredWidthMm" integer,
    "measuredHeightMm" integer,
    "measuredWeightG" bigint,
    "discrepancyReason" text,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT hub_receipt_item_measurements CHECK ((((("measuredLengthMm" IS NULL) AND ("measuredWidthMm" IS NULL) AND ("measuredHeightMm" IS NULL)) OR (("measuredLengthMm" IS NOT NULL) AND ("measuredWidthMm" IS NOT NULL) AND ("measuredHeightMm" IS NOT NULL) AND ("measuredLengthMm" > 0) AND ("measuredWidthMm" > 0) AND ("measuredHeightMm" > 0))) AND (("measuredWeightG" IS NULL) OR ("measuredWeightG" > 0)))),
    CONSTRAINT hub_receipt_item_outcome CHECK ((((result <> 'RECEIVED'::public."WarehouseReceiptResult") OR (condition IS NOT NULL)) AND ((result <> ALL (ARRAY['MISSING'::public."WarehouseReceiptResult", 'REJECTED'::public."WarehouseReceiptResult"])) OR (NULLIF(btrim("discrepancyReason"), ''::text) IS NOT NULL)) AND ((condition IS DISTINCT FROM 'DAMAGED'::public."WarehousePackageCondition") OR (NULLIF(btrim("discrepancyReason"), ''::text) IS NOT NULL)) AND ((result <> ALL (ARRAY['MISSING'::public."WarehouseReceiptResult", 'REJECTED'::public."WarehouseReceiptResult"])) OR ((condition IS NULL) AND ("measuredLengthMm" IS NULL) AND ("measuredWidthMm" IS NULL) AND ("measuredHeightMm" IS NULL) AND ("measuredWeightG" IS NULL))))),
    CONSTRAINT hub_receipt_return_condition_check CHECK ((((result)::text <> 'RETURNED_TO_WAREHOUSE'::text) OR ((condition IS NOT NULL) AND ("measuredLengthMm" IS NULL) AND ("measuredWidthMm" IS NULL) AND ("measuredHeightMm" IS NULL) AND ("measuredWeightG" IS NULL))))
);

CREATE TABLE public.warehouse_receipts (
    id text NOT NULL,
    "receiptNumber" text NOT NULL,
    "locationId" text NOT NULL,
    "receiptType" public."WarehouseReceiptType" NOT NULL,
    "tripStopId" text,
    status public."WarehouseReceiptStatus" DEFAULT 'DRAFT'::public."WarehouseReceiptStatus" NOT NULL,
    "handedOverByName" text,
    "receivedByUserId" text,
    "receivedAt" timestamp(3) with time zone,
    version integer DEFAULT 1 NOT NULL,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT hub_receipt_shape CHECK ((((("receiptType" = 'FROM_SHIPPER'::public."WarehouseReceiptType") AND ("tripStopId" IS NULL)) OR (("receiptType" = 'FROM_TRIP'::public."WarehouseReceiptType") AND ("tripStopId" IS NOT NULL))) AND (version > 0) AND ((status <> 'CONFIRMED'::public."WarehouseReceiptStatus") OR (("receivedByUserId" IS NOT NULL) AND ("receivedAt" IS NOT NULL)))))
);

CREATE TABLE public.warehouse_service_routes (
    id text NOT NULL,
    "sourceLocationId" text NOT NULL,
    "destinationLocationId" text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    "effectiveFrom" timestamp(3) with time zone NOT NULL,
    "effectiveTo" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT hub_route_endpoints CHECK (("sourceLocationId" <> "destinationLocationId")),
    CONSTRAINT hub_route_interval CHECK ((("effectiveTo" IS NULL) OR ("effectiveTo" > "effectiveFrom")))
);

CREATE TABLE public.work_policies (
    id text NOT NULL,
    code text NOT NULL,
    revision integer NOT NULL,
    "effectiveFrom" date NOT NULL,
    "effectiveTo" date,
    jurisdiction text NOT NULL,
    limits jsonb NOT NULL,
    "approvalReference" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE public.allocations
    ADD CONSTRAINT allocation_one_package CHECK ((("packageId" IS NULL) OR ("allocatedQuantity" = 1))) NOT VALID;

ALTER TABLE ONLY public.allocations
    ADD CONSTRAINT allocations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.attendance_entries
    ADD CONSTRAINT attendance_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.auth_login_limits
    ADD CONSTRAINT auth_login_limits_pkey PRIMARY KEY (key);

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.branches
    ADD CONSTRAINT branches_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.cost_entries
    ADD CONSTRAINT cost_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.customer_branches
    ADD CONSTRAINT customer_branches_pkey PRIMARY KEY ("customerId", "branchId");

ALTER TABLE ONLY public.customer_contacts
    ADD CONSTRAINT customer_contacts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.customer_users
    ADD CONSTRAINT customer_users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.delivery_attempts
    ADD CONSTRAINT delivery_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.delivery_results
    ADD CONSTRAINT delivery_results_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_activity_events
    ADD CONSTRAINT driver_activity_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT "driver_assignments_completionEventId_key" UNIQUE ("completionEventId");

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT driver_assignments_no_overlap EXCLUDE USING gist ("driverId" WITH =, tstzrange("startTime", "endTime", '[)'::text) WITH &&) WHERE (((status = ANY (ARRAY['ASSIGNED'::text, 'ACCEPTED'::text, 'ACTIVE'::text])) AND ("actualEndTime" IS NULL)));

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT driver_assignments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_execution_sessions
    ADD CONSTRAINT driver_execution_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_licenses
    ADD CONSTRAINT driver_licenses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT driver_package_proofs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_storageKey_key" UNIQUE ("storageKey");

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_supersedesId_key" UNIQUE ("supersedesId");

ALTER TABLE public.pod_files
    ADD CONSTRAINT driver_pod_size_required CHECK ((("ownerUserId" IS NULL) OR ("sizeBytes" IS NOT NULL))) NOT VALID;

ALTER TABLE ONLY public.driver_presence_confirmations
    ADD CONSTRAINT driver_presence_confirmations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.driver_shifts
    ADD CONSTRAINT driver_shifts_overlap EXCLUDE USING gist ("driverId" WITH =, tstzrange("startsAt", "endsAt", '[)'::text) WITH &&) WHERE ((status = 'ACTIVE'::text));

ALTER TABLE ONLY public.driver_shifts
    ADD CONSTRAINT driver_shifts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.drivers
    ADD CONSTRAINT drivers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.employee_leave
    ADD CONSTRAINT employee_leave_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT employees_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT execution_events_pkey PRIMARY KEY (id);

ALTER TABLE public.employee_leave
    ADD CONSTRAINT fleet_leave_interval CHECK (("endsAt" > "startsAt")) NOT VALID;

ALTER TABLE ONLY public.employee_leave
    ADD CONSTRAINT fleet_leave_overlap EXCLUDE USING gist ("employeeId" WITH =, "leaveType" WITH =, tstzrange("startsAt", "endsAt", '[)'::text) WITH &&) WHERE (("approvalStatus" = 'APPROVED'::public."ApprovalStatus"));

ALTER TABLE public.vehicle_unavailability
    ADD CONSTRAINT fleet_vehicle_interval CHECK ((("endsAt" IS NULL) OR ("endsAt" > "startsAt"))) NOT VALID;

ALTER TABLE ONLY public.vehicle_unavailability
    ADD CONSTRAINT fleet_vehicle_overlap EXCLUDE USING gist ("vehicleId" WITH =, kind WITH =, tstzrange("startsAt", "endsAt", '[)'::text) WITH &&) WHERE ((status = 'ACTIVE'::text));

ALTER TABLE ONLY public.fuel_logs
    ADD CONSTRAINT fuel_logs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.gps_events
    ADD CONSTRAINT gps_events_pkey PRIMARY KEY (id);

ALTER TABLE public.allocations
    ADD CONSTRAINT hub_allocation_physical_quantity CHECK ((("packageId" IS NULL) OR ("allocatedQuantity" = 1))) NOT VALID;

ALTER TABLE ONLY public.hub_incident_events
    ADD CONSTRAINT hub_incident_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.hub_incident_events
    ADD CONSTRAINT "hub_incident_events_receiptItemId_key" UNIQUE ("receiptItemId");

ALTER TABLE ONLY public.hub_incidents
    ADD CONSTRAINT hub_incidents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.hub_incidents
    ADD CONSTRAINT "hub_incidents_stopId_packageId_key" UNIQUE ("stopId", "packageId");

ALTER TABLE public.user_role_scopes
    ADD CONSTRAINT hub_location_scope_shape CHECK (((("scopeType")::text <> 'LOCATION'::text) OR (("locationId" IS NOT NULL) AND ("branchId" IS NOT NULL)))) NOT VALID;

ALTER TABLE ONLY public.warehouse_service_routes
    ADD CONSTRAINT hub_route_no_overlap EXCLUDE USING gist ("sourceLocationId" WITH =, "destinationLocationId" WITH =, tstzrange("effectiveFrom", "effectiveTo", '[)'::text) WITH &&) WHERE (active);

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT hub_vehicle_use_approvals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.incident_orders
    ADD CONSTRAINT incident_orders_pkey PRIMARY KEY ("incidentId", "orderId");

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT invoice_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.load_placements
    ADD CONSTRAINT load_placements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.load_plan_steps
    ADD CONSTRAINT load_plan_steps_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.load_plans
    ADD CONSTRAINT load_plans_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.load_restriction_zones
    ADD CONSTRAINT load_restriction_zones_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.maintenance_records
    ADD CONSTRAINT maintenance_records_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT manual_driver_shift_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_shiftId_key" UNIQUE ("shiftId");

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.optimization_jobs
    ADD CONSTRAINT optimization_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.optimization_results
    ADD CONSTRAINT optimization_results_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.order_charges
    ADD CONSTRAINT order_charges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.order_status_events
    ADD CONSTRAINT order_status_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.order_stops
    ADD CONSTRAINT order_stops_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT outbox_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.package_events
    ADD CONSTRAINT package_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.package_items
    ADD CONSTRAINT package_items_pkey PRIMARY KEY (id);

ALTER TABLE public.packages
    ADD CONSTRAINT package_positive_measurements CHECK ((("lengthMm" > 0) AND ("widthMm" > 0) AND ("heightMm" > 0) AND ("weightG" > 0))) NOT VALID;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT packages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT payment_allocations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payroll_items
    ADD CONSTRAINT payroll_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payroll_periods
    ADD CONSTRAINT payroll_periods_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.payroll_runs
    ADD CONSTRAINT payroll_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.permissions
    ADD CONSTRAINT permissions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT pod_files_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.processed_commands
    ADD CONSTRAINT processed_commands_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.regions
    ADD CONSTRAINT regions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.resource_reservations
    ADD CONSTRAINT resource_reservations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT role_permissions_pkey PRIMARY KEY ("roleId", "permissionId");

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.schedule_demo_orders
    ADD CONSTRAINT schedule_demo_orders_pkey PRIMARY KEY ("orderId");

ALTER TABLE ONLY public.schedule_demo_orders
    ADD CONSTRAINT schedule_demo_orders_position_key UNIQUE ("position");

ALTER TABLE ONLY public.stop_tasks
    ADD CONSTRAINT stop_tasks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.system_settings
    ADD CONSTRAINT system_settings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.toll_corridors
    ADD CONSTRAINT toll_corridors_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.tracking_devices
    ADD CONSTRAINT tracking_devices_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.transfer_shipments
    ADD CONSTRAINT transfer_shipments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_cost_estimates
    ADD CONSTRAINT trip_cost_estimates_pkey PRIMARY KEY ("tripId", "planVersion");

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stop_id_trip_unique UNIQUE (id, "tripId");

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT trip_stops_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_transfer_shipments
    ADD CONSTRAINT trip_transfer_shipments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT trips_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_location_scopes
    ADD CONSTRAINT user_location_scopes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_role_scopes
    ADD CONSTRAINT user_role_scopes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.vehicle_types
    ADD CONSTRAINT vehicle_types_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.vehicle_unavailability
    ADD CONSTRAINT vehicle_unavailability_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT vehicles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.warehouse_receipt_items
    ADD CONSTRAINT warehouse_receipt_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.warehouse_receipts
    ADD CONSTRAINT warehouse_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.warehouse_service_routes
    ADD CONSTRAINT warehouse_service_routes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.work_policies
    ADD CONSTRAINT work_policies_pkey PRIMARY KEY (id);

CREATE UNIQUE INDEX "_LoadPlanStepTasks_AB_unique" ON public."_LoadPlanStepTasks" USING btree ("A", "B");

CREATE INDEX "_LoadPlanStepTasks_B_index" ON public."_LoadPlanStepTasks" USING btree ("B");

CREATE UNIQUE INDEX allocations_active_package ON public.allocations USING btree ("packageId") WHERE (("packageId" IS NOT NULL) AND (status = ANY (ARRAY['ACTIVE'::text, 'ALLOCATED'::text])));

CREATE UNIQUE INDEX allocations_active_package_unique ON public.allocations USING btree ("packageId") WHERE (("packageId" IS NOT NULL) AND ("releasedAt" IS NULL));

CREATE INDEX "allocations_orderItemId_idx" ON public.allocations USING btree ("orderItemId");

CREATE INDEX "allocations_packageId_status_idx" ON public.allocations USING btree ("packageId", status);

CREATE INDEX "allocations_tripId_status_idx" ON public.allocations USING btree ("tripId", status);

CREATE UNIQUE INDEX "attendance_entries_employeeId_workDate_key" ON public.attendance_entries USING btree ("employeeId", "workDate");

CREATE INDEX "attendance_entries_workDate_approvalStatus_idx" ON public.attendance_entries USING btree ("workDate", "approvalStatus");

CREATE INDEX "audit_logs_actorUserId_timestamp_idx" ON public.audit_logs USING btree ("actorUserId", "timestamp");

CREATE INDEX "audit_logs_entityType_entityId_timestamp_idx" ON public.audit_logs USING btree ("entityType", "entityId", "timestamp");

CREATE INDEX audit_logs_time_id_idx ON public.audit_logs USING btree ("timestamp", id);

CREATE INDEX "auth_login_limits_expiresAt_idx" ON public.auth_login_limits USING btree ("expiresAt");

CREATE INDEX "auth_sessions_userId_expiresAt_idx" ON public.auth_sessions USING btree ("userId", "expiresAt");

CREATE UNIQUE INDEX branches_code_key ON public.branches USING btree (code);

CREATE UNIQUE INDEX branches_normalized_code_unique ON public.branches USING btree (upper(btrim(code)));

CREATE INDEX "branches_regionId_idx" ON public.branches USING btree ("regionId");

CREATE INDEX "cost_entries_approvalStatus_occurredAt_idx" ON public.cost_entries USING btree ("approvalStatus", "occurredAt");

CREATE INDEX "cost_entries_tripId_occurredAt_idx" ON public.cost_entries USING btree ("tripId", "occurredAt");

CREATE INDEX "customer_branches_branchId_customerId_idx" ON public.customer_branches USING btree ("branchId", "customerId");

CREATE INDEX "customer_contacts_customerId_active_idx" ON public.customer_contacts USING btree ("customerId", active);

CREATE UNIQUE INDEX "customer_users_customerId_userId_key" ON public.customer_users USING btree ("customerId", "userId");

CREATE UNIQUE INDEX "customer_users_userId_key" ON public.customer_users USING btree ("userId");

CREATE UNIQUE INDEX customers_code_key ON public.customers USING btree (code);

CREATE UNIQUE INDEX "customers_retailPhoneKey_key" ON public.customers USING btree ("retailPhoneKey");

CREATE UNIQUE INDEX "customers_userId_key" ON public.customers USING btree ("userId");

CREATE UNIQUE INDEX "delivery_attempts_commandId_key" ON public.delivery_attempts USING btree ("commandId");

CREATE INDEX "delivery_attempts_occurredAt_idx" ON public.delivery_attempts USING btree ("occurredAt");

CREATE UNIQUE INDEX "delivery_attempts_tripStopId_attemptNumber_key" ON public.delivery_attempts USING btree ("tripStopId", "attemptNumber");

CREATE UNIQUE INDEX delivery_package_delivered_once ON public.delivery_results USING btree ("packageId") WHERE (("executionEventId" IS NOT NULL) AND (result = 'DELIVERED'::text));

CREATE UNIQUE INDEX "delivery_results_deliveryAttemptId_packageId_key" ON public.delivery_results USING btree ("deliveryAttemptId", "packageId");

CREATE INDEX "delivery_results_stopTaskId_idx" ON public.delivery_results USING btree ("stopTaskId");

CREATE UNIQUE INDEX delivery_stop_completed_once ON public.execution_events USING btree ("tripStopId") WHERE ("eventType" = 'DELIVERY_STOP_COMPLETED'::text);

CREATE UNIQUE INDEX delivery_task_executed_once ON public.delivery_results USING btree ("stopTaskId") WHERE ("executionEventId" IS NOT NULL);

CREATE INDEX "driver_activity_events_driverId_occurredAt_idx" ON public.driver_activity_events USING btree ("driverId", "occurredAt");

CREATE INDEX "driver_activity_events_tripId_occurredAt_idx" ON public.driver_activity_events USING btree ("tripId", "occurredAt");

CREATE INDEX driver_assignment_mobile_list ON public.driver_assignments USING btree ("driverId", status, "startTime", id);

CREATE UNIQUE INDEX driver_assignment_one_current_primary ON public.driver_assignments USING btree ("tripId") WHERE ((role = 'PRIMARY'::text) AND (status = ANY (ARRAY['ASSIGNED'::text, 'ACCEPTED'::text])) AND ("actualEndTime" IS NULL));

CREATE INDEX "driver_assignments_driverId_startTime_endTime_idx" ON public.driver_assignments USING btree ("driverId", "startTime", "endTime");

CREATE INDEX "driver_assignments_tripId_status_idx" ON public.driver_assignments USING btree ("tripId", status);

CREATE UNIQUE INDEX driver_execution_one_unrevoked_trip ON public.driver_execution_sessions USING btree ("tripId") WHERE ("revokedAt" IS NULL);

CREATE INDEX "driver_execution_sessions_assignmentId_idx" ON public.driver_execution_sessions USING btree ("assignmentId");

CREATE INDEX "driver_execution_sessions_authSessionId_revokedAt_idx" ON public.driver_execution_sessions USING btree ("authSessionId", "revokedAt");

CREATE INDEX "driver_execution_sessions_tripId_idx" ON public.driver_execution_sessions USING btree ("tripId");

CREATE INDEX driver_gps_retention_idx ON public.gps_events USING btree ("receivedAt") WHERE ("executionSessionId" IS NOT NULL);

CREATE UNIQUE INDEX "driver_licenses_driverId_licenseNumber_category_key" ON public.driver_licenses USING btree ("driverId", "licenseNumber", category);

CREATE INDEX "driver_licenses_driverId_validUntil_idx" ON public.driver_licenses USING btree ("driverId", "validUntil");

CREATE INDEX "driver_package_proofs_allocationId_idx" ON public.driver_package_proofs USING btree ("allocationId");

CREATE INDEX "driver_package_proofs_executionSessionId_uploadStatus_idx" ON public.driver_package_proofs USING btree ("executionSessionId", "uploadStatus");

CREATE INDEX "driver_package_proofs_stopTaskId_packageId_idx" ON public.driver_package_proofs USING btree ("stopTaskId", "packageId");

CREATE INDEX driver_pod_pending_cleanup ON public.pod_files USING btree ("expiresAt") WHERE (("ownerUserId" IS NOT NULL) AND ("deliveryAttemptId" IS NULL));

CREATE INDEX "driver_presence_confirmations_shiftId_confirmedAt_id_idx" ON public.driver_presence_confirmations USING btree ("shiftId", "confirmedAt" DESC, id);

CREATE INDEX "driver_presence_confirmations_warehouseId_idx" ON public.driver_presence_confirmations USING btree ("warehouseId");

CREATE INDEX driver_shifts_resource_time ON public.driver_shifts USING btree ("driverId", "startsAt", "endsAt");

CREATE UNIQUE INDEX "drivers_citizenId_key" ON public.drivers USING btree ("citizenId");

CREATE UNIQUE INDEX "drivers_employeeId_key" ON public.drivers USING btree ("employeeId");

CREATE INDEX "drivers_homeLocationId_idx" ON public.drivers USING btree ("homeLocationId");

CREATE UNIQUE INDEX "drivers_licenseNumber_key" ON public.drivers USING btree ("licenseNumber");

CREATE UNIQUE INDEX "drivers_userId_key" ON public.drivers USING btree ("userId");

CREATE INDEX "employee_leave_employeeId_startsAt_endsAt_idx" ON public.employee_leave USING btree ("employeeId", "startsAt", "endsAt");

CREATE INDEX "employees_branchId_employmentStatus_idx" ON public.employees USING btree ("branchId", "employmentStatus");

CREATE UNIQUE INDEX "employees_citizenId_key" ON public.employees USING btree ("citizenId");

CREATE UNIQUE INDEX "employees_employeeCode_key" ON public.employees USING btree ("employeeCode");

CREATE UNIQUE INDEX "employees_userId_key" ON public.employees USING btree ("userId");

CREATE UNIQUE INDEX execution_arrival_once ON public.execution_events USING btree ("tripStopId") WHERE ("eventType" = 'STOP_ARRIVED'::text);

CREATE UNIQUE INDEX "execution_events_commandId_eventSequence_key" ON public.execution_events USING btree ("commandId", "eventSequence");

CREATE INDEX "execution_events_tripId_occurredAt_idx" ON public.execution_events USING btree ("tripId", "occurredAt");

CREATE INDEX "execution_events_tripStopId_occurredAt_idx" ON public.execution_events USING btree ("tripStopId", "occurredAt");

CREATE UNIQUE INDEX execution_start_once ON public.execution_events USING btree ("tripId") WHERE ("eventType" = 'TRIP_STARTED'::text);

CREATE INDEX "fuel_logs_tripId_idx" ON public.fuel_logs USING btree ("tripId");

CREATE INDEX "fuel_logs_vehicleId_filledAt_idx" ON public.fuel_logs USING btree ("vehicleId", "filledAt");

CREATE UNIQUE INDEX "gps_events_deviceCode_deviceSessionId_sequence_key" ON public.gps_events USING btree ("deviceCode", "deviceSessionId", sequence);

CREATE INDEX "gps_events_driverId_measuredAt_idx" ON public.gps_events USING btree ("driverId", "measuredAt");

CREATE UNIQUE INDEX "gps_events_executionSessionId_sequence_key" ON public.gps_events USING btree ("executionSessionId", sequence);

CREATE UNIQUE INDEX "gps_events_trackingDeviceId_deviceSessionId_sequence_key" ON public.gps_events USING btree ("trackingDeviceId", "deviceSessionId", sequence);

CREATE INDEX "gps_events_tripId_measuredAt_idx" ON public.gps_events USING btree ("tripId", "measuredAt");

CREATE INDEX "gps_events_vehicleId_measuredAt_idx" ON public.gps_events USING btree ("vehicleId", "measuredAt");

CREATE UNIQUE INDEX hub_active_region_branch_key ON public.branches USING btree ("regionId") WHERE (active AND ("regionId" IS NOT NULL));

CREATE UNIQUE INDEX hub_allocations_unreleased_package_key ON public.allocations USING btree ("packageId") WHERE (("packageId" IS NOT NULL) AND ("releasedAt" IS NULL) AND (status = ANY (ARRAY['ACTIVE'::text, 'ALLOCATED'::text])));

CREATE INDEX "hub_incident_events_driverProofId_idx" ON public.hub_incident_events USING btree ("driverProofId");

CREATE INDEX hub_incident_events_incident_time_idx ON public.hub_incident_events USING btree ("incidentId", "occurredAt", id);

CREATE INDEX hub_incidents_status_due_idx ON public.hub_incidents USING btree (status, "dueAt");

CREATE INDEX hub_incidents_stop_status_idx ON public.hub_incidents USING btree ("stopId", status);

CREATE UNIQUE INDEX "hub_vehicle_use_approvals_tripId_key" ON public.hub_vehicle_use_approvals USING btree ("tripId");

CREATE UNIQUE INDEX hub_vehicle_use_one_available_per_presence ON public.hub_vehicle_use_approvals USING btree ("vehicleId", "locationId", "warehousePresentSince") WHERE ("tripId" IS NULL);

CREATE INDEX hub_vehicle_use_vehicle_location_since_idx ON public.hub_vehicle_use_approvals USING btree ("vehicleId", "locationId", "warehousePresentSince");

CREATE INDEX incidents_status_severity_idx ON public.incidents USING btree (status, severity);

CREATE INDEX "incidents_tripId_occurredAt_idx" ON public.incidents USING btree ("tripId", "occurredAt");

CREATE INDEX "invoice_items_invoiceId_idx" ON public.invoice_items USING btree ("invoiceId");

CREATE INDEX "invoice_items_orderId_idx" ON public.invoice_items USING btree ("orderId");

CREATE INDEX "invoices_branchId_issuedOn_idx" ON public.invoices USING btree ("branchId", "issuedOn");

CREATE INDEX "invoices_customerId_status_dueOn_idx" ON public.invoices USING btree ("customerId", status, "dueOn");

CREATE UNIQUE INDEX "invoices_invoiceNumber_key" ON public.invoices USING btree ("invoiceNumber");

CREATE UNIQUE INDEX "load_placements_loadPlanStepId_packageId_key" ON public.load_placements USING btree ("loadPlanStepId", "packageId");

CREATE INDEX "load_placements_loadPlanStepId_supportPackageId_idx" ON public.load_placements USING btree ("loadPlanStepId", "supportPackageId");

CREATE INDEX "load_placements_packageId_idx" ON public.load_placements USING btree ("packageId");

CREATE UNIQUE INDEX "load_plan_steps_loadPlanId_stepNumber_key" ON public.load_plan_steps USING btree ("loadPlanId", "stepNumber");

CREATE INDEX "load_plan_steps_stopTaskId_idx" ON public.load_plan_steps USING btree ("stopTaskId");

CREATE UNIQUE INDEX "load_plans_tripId_revision_key" ON public.load_plans USING btree ("tripId", revision);

CREATE INDEX "load_plans_validationStatus_createdAt_idx" ON public.load_plans USING btree ("validationStatus", "createdAt");

CREATE INDEX "load_restriction_zones_branchId_active_idx" ON public.load_restriction_zones USING btree ("branchId", active);

CREATE UNIQUE INDEX locations_code_key ON public.locations USING btree (code);

CREATE INDEX "locations_managingBranchId_idx" ON public.locations USING btree ("managingBranchId");

CREATE INDEX "locations_provinceCode_active_idx" ON public.locations USING btree ("provinceCode", active);

CREATE INDEX "locations_provinceCode_idx" ON public.locations USING btree ("provinceCode");

CREATE INDEX locations_type_active_idx ON public.locations USING btree (type, active);

CREATE INDEX "maintenance_records_vehicleId_servicedAt_idx" ON public.maintenance_records USING btree ("vehicleId", "servicedAt");

CREATE UNIQUE INDEX manual_driver_shift_request_pending_key ON public.manual_driver_shift_requests USING btree ("driverId", "warehouseId", "startsAt", "endsAt") WHERE (status = 'PENDING'::text);

CREATE INDEX manual_driver_shift_requests_branchid_status_createdat_idx ON public.manual_driver_shift_requests USING btree ("branchId", status, "createdAt");

CREATE INDEX "notifications_userId_readAt_createdAt_idx" ON public.notifications USING btree ("userId", "readAt", "createdAt");

CREATE INDEX "optimization_jobs_branchId_createdAt_idx" ON public.optimization_jobs USING btree ("branchId", "createdAt");

CREATE UNIQUE INDEX "optimization_jobs_createdById_idempotencyKey_key" ON public.optimization_jobs USING btree ("createdById", "idempotencyKey");

CREATE INDEX "optimization_jobs_status_createdAt_idx" ON public.optimization_jobs USING btree (status, "createdAt");

CREATE INDEX "optimization_results_feasibilityStatus_createdAt_idx" ON public.optimization_results USING btree ("feasibilityStatus", "createdAt");

CREATE UNIQUE INDEX "optimization_results_optimizationJobId_candidateNumber_key" ON public.optimization_results USING btree ("optimizationJobId", "candidateNumber");

CREATE INDEX "order_charges_orderId_status_idx" ON public.order_charges USING btree ("orderId", status);

CREATE UNIQUE INDEX order_charges_top_load_protection_key ON public.order_charges USING btree ("orderId") WHERE ("chargeType" = 'TOP_LOAD_PROTECTION'::text);

CREATE INDEX order_events_time_id_idx ON public.order_status_events USING btree ("occurredAt", id);

CREATE INDEX "order_items_orderId_idx" ON public.order_items USING btree ("orderId");

CREATE INDEX "order_items_skuId_idx" ON public.order_items USING btree ("skuId");

CREATE UNIQUE INDEX order_service_stop_type ON public.order_stops USING btree ("orderId", type) WHERE ("windowBasis" = 'SERVICE_START'::text);

CREATE UNIQUE INDEX "order_status_events_commandId_orderId_key" ON public.order_status_events USING btree ("commandId", "orderId");

CREATE INDEX "order_status_events_orderId_occurredAt_idx" ON public.order_status_events USING btree ("orderId", "occurredAt");

CREATE INDEX "order_stops_locationId_idx" ON public.order_stops USING btree ("locationId");

CREATE INDEX "order_stops_locationId_type_idx" ON public.order_stops USING btree ("locationId", type);

CREATE UNIQUE INDEX "order_stops_orderId_sequence_key" ON public.order_stops USING btree ("orderId", sequence);

CREATE INDEX "order_stops_orderId_type_idx" ON public.order_stops USING btree ("orderId", type);

CREATE INDEX "orders_branchId_orderedAt_idx" ON public.orders USING btree ("branchId", "orderedAt");

CREATE INDEX "orders_branchId_reviewStatus_idx" ON public.orders USING btree ("branchId", "reviewStatus");

CREATE INDEX "orders_branchId_status_idx" ON public.orders USING btree ("branchId", status);

CREATE INDEX "orders_hubRelayLocationId_idx" ON public.orders USING btree ("hubRelayLocationId");

CREATE UNIQUE INDEX "orders_orderNumber_key" ON public.orders USING btree ("orderNumber");

CREATE INDEX "orders_selectedPickupPointId_status_idx" ON public.orders USING btree ("selectedPickupPointId", status);

CREATE INDEX "outbox_events_aggregateType_aggregateId_aggregateVersion_idx" ON public.outbox_events USING btree ("aggregateType", "aggregateId", "aggregateVersion");

CREATE UNIQUE INDEX "outbox_events_eventId_key" ON public.outbox_events USING btree ("eventId");

CREATE INDEX "outbox_events_lockedAt_idx" ON public.outbox_events USING btree ("lockedAt");

CREATE INDEX "outbox_events_publishedAt_createdAt_idx" ON public.outbox_events USING btree ("publishedAt", "createdAt");

CREATE INDEX "outbox_events_publishedAt_deadLetteredAt_nextAttemptAt_createdA" ON public.outbox_events USING btree ("publishedAt", "deadLetteredAt", "nextAttemptAt", "createdAt");

CREATE INDEX "package_events_locationId_occurredAt_idx" ON public.package_events USING btree ("locationId", "occurredAt");

CREATE INDEX "package_events_packageId_occurredAt_idx" ON public.package_events USING btree ("packageId", "occurredAt");

CREATE INDEX "package_events_tripId_occurredAt_idx" ON public.package_events USING btree ("tripId", "occurredAt");

CREATE INDEX "package_events_warehouseReceiptItemId_idx" ON public.package_events USING btree ("warehouseReceiptItemId");

CREATE INDEX "package_items_orderItemId_idx" ON public.package_items USING btree ("orderItemId");

CREATE UNIQUE INDEX "package_items_packageId_orderItemId_key" ON public.package_items USING btree ("packageId", "orderItemId");

CREATE INDEX "packages_currentLocationId_status_idx" ON public.packages USING btree ("currentLocationId", status);

CREATE INDEX "packages_currentTripId_idx" ON public.packages USING btree ("currentTripId");

CREATE INDEX "packages_custodyLocationId_status_idx" ON public.packages USING btree ("custodyLocationId", status);

CREATE INDEX "packages_fulfillmentGroupId_status_idx" ON public.packages USING btree ("fulfillmentGroupId", status);

CREATE UNIQUE INDEX "packages_id_orderItemId_key" ON public.packages USING btree (id, "orderItemId");

CREATE INDEX "packages_orderId_status_idx" ON public.packages USING btree ("orderId", status);

CREATE INDEX "packages_orderItemId_status_idx" ON public.packages USING btree ("orderItemId", status);

CREATE UNIQUE INDEX "packages_packageCode_key" ON public.packages USING btree ("packageCode");

CREATE INDEX "payment_allocations_invoiceId_idx" ON public.payment_allocations USING btree ("invoiceId");

CREATE UNIQUE INDEX "payment_allocations_paymentId_invoiceId_key" ON public.payment_allocations USING btree ("paymentId", "invoiceId");

CREATE INDEX "payments_customerId_status_paidAt_idx" ON public.payments USING btree ("customerId", status, "paidAt");

CREATE UNIQUE INDEX "payments_paymentNumber_key" ON public.payments USING btree ("paymentNumber");

CREATE INDEX "payments_transactionRef_idx" ON public.payments USING btree ("transactionRef");

CREATE INDEX "payroll_items_driverId_idx" ON public.payroll_items USING btree ("driverId");

CREATE UNIQUE INDEX "payroll_items_payrollRunId_employeeId_key" ON public.payroll_items USING btree ("payrollRunId", "employeeId");

CREATE UNIQUE INDEX "payroll_periods_branchId_code_key" ON public.payroll_periods USING btree ("branchId", code);

CREATE UNIQUE INDEX "payroll_periods_branchId_startsOn_endsOn_key" ON public.payroll_periods USING btree ("branchId", "startsOn", "endsOn");

CREATE UNIQUE INDEX "payroll_runs_payrollPeriodId_runNumber_key" ON public.payroll_runs USING btree ("payrollPeriodId", "runNumber");

CREATE INDEX "payroll_runs_status_createdAt_idx" ON public.payroll_runs USING btree (status, "createdAt");

CREATE UNIQUE INDEX permissions_code_key ON public.permissions USING btree (code);

CREATE UNIQUE INDEX pickup_stop_completed_once ON public.execution_events USING btree ("tripStopId") WHERE ("eventType" = 'PICKUP_STOP_COMPLETED'::text);

CREATE INDEX "pod_files_deliveryAttemptId_uploadStatus_idx" ON public.pod_files USING btree ("deliveryAttemptId", "uploadStatus");

CREATE UNIQUE INDEX "pod_files_storageKey_key" ON public.pod_files USING btree ("storageKey");

CREATE INDEX "pod_files_warehouseReceiptId_uploadStatus_idx" ON public.pod_files USING btree ("warehouseReceiptId", "uploadStatus");

CREATE UNIQUE INDEX "processed_commands_actorUserId_commandType_idempotencyKey_key" ON public.processed_commands USING btree ("actorUserId", "commandType", "idempotencyKey");

CREATE INDEX "processed_commands_status_createdAt_idx" ON public.processed_commands USING btree (status, "createdAt");

CREATE UNIQUE INDEX regions_code_key ON public.regions USING btree (code);

CREATE INDEX "resource_reservations_driverId_startsAt_endsAt_idx" ON public.resource_reservations USING btree ("driverId", "startsAt", "endsAt");

CREATE INDEX "resource_reservations_tripId_status_idx" ON public.resource_reservations USING btree ("tripId", status);

CREATE INDEX "resource_reservations_vehicleId_startsAt_endsAt_idx" ON public.resource_reservations USING btree ("vehicleId", "startsAt", "endsAt");

CREATE UNIQUE INDEX roles_code_key ON public.roles USING btree (code);

CREATE INDEX "stop_tasks_allocationId_idx" ON public.stop_tasks USING btree ("allocationId");

CREATE INDEX "stop_tasks_orderId_idx" ON public.stop_tasks USING btree ("orderId");

CREATE INDEX "stop_tasks_packageId_idx" ON public.stop_tasks USING btree ("packageId");

CREATE INDEX "stop_tasks_tripStopId_action_idx" ON public.stop_tasks USING btree ("tripStopId", action);

CREATE UNIQUE INDEX "stop_tasks_tripStopId_operationSequence_key" ON public.stop_tasks USING btree ("tripStopId", "operationSequence");

CREATE UNIQUE INDEX "system_settings_branchId_key" ON public.system_settings USING btree ("branchId");

CREATE UNIQUE INDEX system_settings_company_key ON public.system_settings USING btree ("scopeType") WHERE ("scopeType" = 'COMPANY'::public."ScopeType");

CREATE INDEX toll_corridors_active_idx ON public.toll_corridors USING btree (active);

CREATE UNIQUE INDEX "toll_corridors_fromProvinceCode_toProvinceCode_key" ON public.toll_corridors USING btree ("fromProvinceCode", "toProvinceCode");

CREATE INDEX "tracking_devices_assignedVehicleId_active_idx" ON public.tracking_devices USING btree ("assignedVehicleId", active);

CREATE UNIQUE INDEX "tracking_devices_installationKey_key" ON public.tracking_devices USING btree ("installationKey");

CREATE INDEX "transfer_shipments_destinationPickupPointId_status_idx" ON public.transfer_shipments USING btree ("destinationPickupPointId", status);

CREATE UNIQUE INDEX "transfer_shipments_packageId_key" ON public.transfer_shipments USING btree ("packageId");

CREATE UNIQUE INDEX "transfer_shipments_shipmentNumber_key" ON public.transfer_shipments USING btree ("shipmentNumber");

CREATE INDEX "transfer_shipments_sourceLocationId_idx" ON public.transfer_shipments USING btree ("sourceLocationId");

CREATE UNIQUE INDEX trip_completed_event_once ON public.execution_events USING btree ("tripId") WHERE ("eventType" = 'TRIP_COMPLETED'::text);

CREATE INDEX "trip_stops_hubLocationId_idx" ON public.trip_stops USING btree ("hubLocationId");

CREATE INDEX "trip_stops_locationId_plannedArrivalTime_idx" ON public.trip_stops USING btree ("locationId", "plannedArrivalTime");

CREATE UNIQUE INDEX "trip_stops_tripId_sequence_key" ON public.trip_stops USING btree ("tripId", sequence);

CREATE INDEX "trip_stops_tripId_status_idx" ON public.trip_stops USING btree ("tripId", status);

CREATE INDEX "trip_transfer_shipments_transferShipmentId_status_idx" ON public.trip_transfer_shipments USING btree ("transferShipmentId", status);

CREATE INDEX "trip_transfer_shipments_tripId_status_idx" ON public.trip_transfer_shipments USING btree ("tripId", status);

CREATE INDEX "trips_managingBranchId_status_plannedStartTime_idx" ON public.trips USING btree ("managingBranchId", status, "plannedStartTime");

CREATE UNIQUE INDEX "trips_tripNumber_key" ON public.trips USING btree ("tripNumber");

CREATE INDEX "trips_vehicleId_plannedStartTime_plannedEndTime_idx" ON public.trips USING btree ("vehicleId", "plannedStartTime", "plannedEndTime");

CREATE INDEX "user_location_scopes_branchId_active_idx" ON public.user_location_scopes USING btree ("branchId", active);

CREATE INDEX "user_location_scopes_locationId_active_idx" ON public.user_location_scopes USING btree ("locationId", active);

CREATE INDEX "user_role_scopes_branchId_active_idx" ON public.user_role_scopes USING btree ("branchId", active);

CREATE UNIQUE INDEX user_role_scopes_branch_unique ON public.user_role_scopes USING btree ("userId", "roleId", "branchId") WHERE ("scopeType" = 'BRANCH'::public."ScopeType");

CREATE UNIQUE INDEX user_role_scopes_company_unique ON public.user_role_scopes USING btree ("userId", "roleId") WHERE ("scopeType" = 'COMPANY'::public."ScopeType");

CREATE UNIQUE INDEX user_role_scopes_identity_key ON public.user_location_scopes USING btree ("userId", role, "scopeType", "branchId", "locationId");

CREATE INDEX "user_role_scopes_locationId_active_idx" ON public.user_role_scopes USING btree ("locationId", active);

CREATE UNIQUE INDEX "user_role_scopes_userId_roleId_scopeType_branchId_key" ON public.user_role_scopes USING btree ("userId", "roleId", "scopeType", "branchId");

CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email);

CREATE UNIQUE INDEX users_username_key ON public.users USING btree (username);

CREATE UNIQUE INDEX vehicle_types_code_key ON public.vehicle_types USING btree (code);

CREATE INDEX "vehicle_unavailability_vehicleId_startsAt_endsAt_idx" ON public.vehicle_unavailability USING btree ("vehicleId", "startsAt", "endsAt");

CREATE INDEX "vehicles_endDepotLocationId_idx" ON public.vehicles USING btree ("endDepotLocationId");

CREATE INDEX "vehicles_homeDepotLocationId_idx" ON public.vehicles USING btree ("homeDepotLocationId");

CREATE UNIQUE INDEX vehicles_normalized_plate_key ON public.vehicles USING btree (regexp_replace(upper("plateNumber"), '[[:space:].-]'::text, ''::text, 'g'::text));

CREATE UNIQUE INDEX "vehicles_plateNumber_key" ON public.vehicles USING btree ("plateNumber");

CREATE INDEX "vehicles_vehicleTypeId_idx" ON public.vehicles USING btree ("vehicleTypeId");

CREATE INDEX "vehicles_warehousePresenceLocationId_warehousePresentSince_idx" ON public.vehicles USING btree ("warehousePresenceLocationId", "warehousePresentSince");

CREATE INDEX "warehouse_receipt_items_packageId_result_idx" ON public.warehouse_receipt_items USING btree ("packageId", result);

CREATE UNIQUE INDEX "warehouse_receipt_items_receiptId_packageId_key" ON public.warehouse_receipt_items USING btree ("receiptId", "packageId");

CREATE INDEX "warehouse_receipts_locationId_status_createdAt_idx" ON public.warehouse_receipts USING btree ("locationId", status, "createdAt");

CREATE UNIQUE INDEX "warehouse_receipts_receiptNumber_key" ON public.warehouse_receipts USING btree ("receiptNumber");

CREATE INDEX "warehouse_receipts_tripStopId_idx" ON public.warehouse_receipts USING btree ("tripStopId");

CREATE INDEX "warehouse_service_routes_destinationLocationId_active_idx" ON public.warehouse_service_routes USING btree ("destinationLocationId", active);

CREATE UNIQUE INDEX "warehouse_service_routes_sourceLocationId_destinationLocati_key" ON public.warehouse_service_routes USING btree ("sourceLocationId", "destinationLocationId", "effectiveFrom");

CREATE UNIQUE INDEX work_policies_code_revision_key ON public.work_policies USING btree (code, revision);

CREATE TRIGGER branch_customer_link BEFORE INSERT OR UPDATE OF "branchId" ON public.customer_branches FOR EACH ROW EXECUTE FUNCTION public.tms_branch_link_guard('branchId');

CREATE TRIGGER branch_deactivation BEFORE UPDATE OF active ON public.branches FOR EACH ROW EXECUTE FUNCTION public.tms_branch_deactivation_guard();

CREATE TRIGGER branch_driver_link BEFORE INSERT OR UPDATE OF "homeBranchId" ON public.drivers FOR EACH ROW EXECUTE FUNCTION public.tms_branch_link_guard('homeBranchId');

CREATE TRIGGER branch_order_link BEFORE INSERT OR UPDATE OF "branchId", status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.tms_branch_link_guard('branchId');

CREATE TRIGGER branch_reservation BEFORE INSERT OR UPDATE OF status, "tripId", "vehicleId", "driverId" ON public.resource_reservations FOR EACH ROW EXECUTE FUNCTION public.tms_reservation_branch_guard();

CREATE TRIGGER branch_scope_link BEFORE INSERT OR UPDATE OF "branchId", active ON public.user_role_scopes FOR EACH ROW EXECUTE FUNCTION public.tms_branch_link_guard('branchId');

CREATE TRIGGER branch_trip_link BEFORE INSERT OR UPDATE OF "managingBranchId", status ON public.trips FOR EACH ROW EXECUTE FUNCTION public.tms_branch_link_guard('managingBranchId');

CREATE TRIGGER branch_user_activation BEFORE UPDATE OF active ON public.users FOR EACH ROW EXECUTE FUNCTION public.tms_branch_activation_guard();

CREATE TRIGGER branch_vehicle_link BEFORE INSERT OR UPDATE OF "homeBranchId", status ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.tms_branch_link_guard('homeBranchId');

CREATE TRIGGER driver_assignment_completion_guard BEFORE INSERT OR DELETE OR UPDATE ON public.driver_assignments FOR EACH ROW EXECUTE FUNCTION public.validate_assignment_completion();

CREATE TRIGGER driver_delivery_result_consistency BEFORE INSERT ON public.delivery_results FOR EACH ROW EXECUTE FUNCTION public.validate_driver_delivery_result();

CREATE TRIGGER driver_execution_session_guard BEFORE INSERT OR UPDATE ON public.driver_execution_sessions FOR EACH ROW EXECUTE FUNCTION public.validate_driver_execution_session();

CREATE TRIGGER driver_gps_sample_guard BEFORE INSERT ON public.gps_events FOR EACH ROW EXECUTE FUNCTION public.validate_driver_gps_sample();

CREATE TRIGGER driver_incident_evidence_guard BEFORE INSERT OR UPDATE ON public.hub_incident_events FOR EACH ROW EXECUTE FUNCTION public.validate_driver_incident_evidence();

CREATE TRIGGER driver_package_proof_guard BEFORE INSERT OR DELETE OR UPDATE ON public.driver_package_proofs FOR EACH ROW EXECUTE FUNCTION public.validate_driver_package_proof();

CREATE TRIGGER driver_pod_history_guard BEFORE DELETE OR UPDATE ON public.pod_files FOR EACH ROW EXECUTE FUNCTION public.protect_driver_pod_history();

CREATE TRIGGER driver_pod_scope BEFORE INSERT OR UPDATE ON public.pod_files FOR EACH ROW EXECUTE FUNCTION public.validate_driver_pod_scope();

CREATE TRIGGER fleet_leave_guard AFTER INSERT OR UPDATE ON public.employee_leave FOR EACH ROW EXECUTE FUNCTION public.fleet_schedule_guard();

CREATE TRIGGER fleet_leave_lock BEFORE INSERT OR UPDATE ON public.employee_leave FOR EACH ROW EXECUTE FUNCTION public.fleet_schedule_lock();

CREATE TRIGGER fleet_reservation_guard BEFORE INSERT OR UPDATE OF status, "startsAt", "endsAt", "driverId", "vehicleId" ON public.resource_reservations FOR EACH ROW EXECUTE FUNCTION public.fleet_reservation_guard();

CREATE TRIGGER fleet_shift_guard AFTER INSERT OR UPDATE ON public.driver_shifts FOR EACH ROW EXECUTE FUNCTION public.fleet_schedule_guard();

CREATE TRIGGER fleet_shift_lock BEFORE INSERT OR UPDATE ON public.driver_shifts FOR EACH ROW EXECUTE FUNCTION public.fleet_schedule_lock();

CREATE TRIGGER fleet_vehicle_guard AFTER INSERT OR UPDATE ON public.vehicle_unavailability FOR EACH ROW EXECUTE FUNCTION public.fleet_schedule_guard();

CREATE TRIGGER fleet_vehicle_lock BEFORE INSERT OR UPDATE ON public.vehicle_unavailability FOR EACH ROW EXECUTE FUNCTION public.fleet_schedule_lock();

CREATE TRIGGER hub_branch_geography BEFORE UPDATE OF code, "regionId", active ON public.branches FOR EACH ROW EXECUTE FUNCTION public.hub_branch_geography_guard();

CREATE TRIGGER hub_location_scope BEFORE INSERT OR UPDATE ON public.user_role_scopes FOR EACH ROW EXECUTE FUNCTION public.hub_location_scope_guard();

CREATE CONSTRAINT TRIGGER hub_order_endpoints AFTER INSERT OR UPDATE ON public.orders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hub_order_endpoints_guard();

CREATE TRIGGER hub_order_stop_context BEFORE DELETE OR UPDATE ON public.order_stops FOR EACH ROW EXECUTE FUNCTION public.hub_stop_context_guard();

CREATE CONSTRAINT TRIGGER hub_order_stop_endpoints AFTER INSERT OR DELETE OR UPDATE ON public.order_stops DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hub_order_endpoints_guard();

CREATE TRIGGER hub_order_stop_location BEFORE INSERT OR UPDATE OF "locationId" ON public.order_stops FOR EACH ROW EXECUTE FUNCTION public.hub_location_link_guard('locationId');

CREATE TRIGGER hub_package_event_receipt BEFORE INSERT OR UPDATE ON public.package_events FOR EACH ROW EXECUTE FUNCTION public.hub_package_event_receipt_guard();

CREATE TRIGGER hub_package_location BEFORE INSERT OR UPDATE OF "currentLocationId" ON public.packages FOR EACH ROW EXECUTE FUNCTION public.hub_location_link_guard('currentLocationId');

CREATE TRIGGER hub_package_ownership BEFORE INSERT OR UPDATE OF "orderId", "orderItemId" ON public.packages FOR EACH ROW EXECUTE FUNCTION public.hub_package_ownership_guard();

CREATE TRIGGER hub_package_position BEFORE UPDATE OF "currentLocationId", "currentTripId", "positionObservedAt" ON public.packages FOR EACH ROW EXECUTE FUNCTION public.hub_package_position_guard();

CREATE TRIGGER hub_receipt BEFORE INSERT OR DELETE OR UPDATE ON public.warehouse_receipts FOR EACH ROW EXECUTE FUNCTION public.hub_receipt_guard();

CREATE TRIGGER hub_receipt_item BEFORE INSERT OR DELETE OR UPDATE ON public.warehouse_receipt_items FOR EACH ROW EXECUTE FUNCTION public.hub_receipt_item_guard();

CREATE TRIGGER hub_region_geography BEFORE UPDATE OF code, active ON public.regions FOR EACH ROW EXECUTE FUNCTION public.hub_region_geography_guard();

CREATE TRIGGER hub_route_locations BEFORE INSERT OR UPDATE ON public.warehouse_service_routes FOR EACH ROW EXECUTE FUNCTION public.hub_location_link_guard();

CREATE TRIGGER hub_task_links BEFORE INSERT OR UPDATE OF "allocationId", "packageId", "orderId", "tripStopId", "plannedQuantity" ON public.stop_tasks FOR EACH ROW EXECUTE FUNCTION public.hub_stop_task_links_guard();

CREATE TRIGGER hub_trip_stop_context BEFORE DELETE OR UPDATE ON public.trip_stops FOR EACH ROW EXECUTE FUNCTION public.hub_stop_context_guard();

CREATE TRIGGER hub_trip_stop_location BEFORE INSERT OR UPDATE OF "locationId" ON public.trip_stops FOR EACH ROW EXECUTE FUNCTION public.hub_location_link_guard('locationId');

CREATE TRIGGER hub_warehouse_geography BEFORE INSERT OR UPDATE OF type, "provinceCode", "managingBranchId", active ON public.locations FOR EACH ROW EXECUTE FUNCTION public.hub_warehouse_geography_guard();

CREATE TRIGGER immutable_delivery_attempt BEFORE DELETE OR UPDATE ON public.delivery_attempts FOR EACH ROW EXECUTE FUNCTION public.protect_execution_history();

CREATE TRIGGER immutable_delivery_result BEFORE DELETE OR UPDATE ON public.delivery_results FOR EACH ROW EXECUTE FUNCTION public.protect_execution_history();

CREATE TRIGGER immutable_driver_execution BEFORE DELETE OR UPDATE ON public.execution_events FOR EACH ROW WHEN ((old."sourceSnapshotId" IS NOT NULL)) EXECUTE FUNCTION public.protect_execution_history();

CREATE TRIGGER immutable_trip_completion_evidence BEFORE DELETE OR UPDATE ON public.execution_events FOR EACH ROW WHEN ((old."eventType" = 'TRIP_COMPLETED'::text)) EXECUTE FUNCTION public.protect_execution_history();

CREATE CONSTRAINT TRIGGER trip_completion_evidence AFTER UPDATE ON public.trips DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_trip_completion();

ALTER TABLE ONLY public."_LoadPlanStepTasks"
    ADD CONSTRAINT "_LoadPlanStepTasks_A_fkey" FOREIGN KEY ("A") REFERENCES public.load_plan_steps(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."_LoadPlanStepTasks"
    ADD CONSTRAINT "_LoadPlanStepTasks_B_fkey" FOREIGN KEY ("B") REFERENCES public.stop_tasks(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.allocations
    ADD CONSTRAINT allocation_package_item_fk FOREIGN KEY ("packageId", "orderItemId") REFERENCES public.packages(id, "orderItemId") ON DELETE RESTRICT NOT VALID;

ALTER TABLE ONLY public.allocations
    ADD CONSTRAINT "allocations_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES public.order_items(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.allocations
    ADD CONSTRAINT "allocations_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.allocations
    ADD CONSTRAINT "allocations_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.attendance_entries
    ADD CONSTRAINT "attendance_entries_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES public.employees(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT "audit_logs_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT "auth_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.branches
    ADD CONSTRAINT "branches_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES public.regions(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.cost_entries
    ADD CONSTRAINT "cost_entries_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.customer_branches
    ADD CONSTRAINT "customer_branches_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.customer_branches
    ADD CONSTRAINT "customer_branches_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.customer_contacts
    ADD CONSTRAINT "customer_contacts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.customer_users
    ADD CONSTRAINT "customer_users_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.customer_users
    ADD CONSTRAINT "customer_users_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT "customers_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.delivery_attempts
    ADD CONSTRAINT delivery_attempt_command_fk FOREIGN KEY ("commandId") REFERENCES public.processed_commands(id) ON DELETE RESTRICT NOT VALID;

ALTER TABLE ONLY public.delivery_attempts
    ADD CONSTRAINT "delivery_attempts_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.delivery_results
    ADD CONSTRAINT "delivery_results_deliveryAttemptId_fkey" FOREIGN KEY ("deliveryAttemptId") REFERENCES public.delivery_attempts(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.delivery_results
    ADD CONSTRAINT "delivery_results_executionEventId_fkey" FOREIGN KEY ("executionEventId") REFERENCES public.execution_events(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.delivery_results
    ADD CONSTRAINT "delivery_results_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.delivery_results
    ADD CONSTRAINT "delivery_results_stopTaskId_fkey" FOREIGN KEY ("stopTaskId") REFERENCES public.stop_tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_activity_events
    ADD CONSTRAINT "driver_activity_events_correctionOfId_fkey" FOREIGN KEY ("correctionOfId") REFERENCES public.driver_activity_events(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_activity_events
    ADD CONSTRAINT "driver_activity_events_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_activity_events
    ADD CONSTRAINT "driver_activity_events_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT "driver_assignments_completionEventId_fkey" FOREIGN KEY ("completionEventId") REFERENCES public.execution_events(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT "driver_assignments_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT "driver_assignments_endStopId_fkey" FOREIGN KEY ("endStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT "driver_assignments_startStopId_fkey" FOREIGN KEY ("startStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_assignments
    ADD CONSTRAINT "driver_assignments_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.driver_execution_sessions
    ADD CONSTRAINT "driver_execution_sessions_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES public.driver_assignments(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_execution_sessions
    ADD CONSTRAINT "driver_execution_sessions_authSessionId_fkey" FOREIGN KEY ("authSessionId") REFERENCES public.auth_sessions(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_execution_sessions
    ADD CONSTRAINT "driver_execution_sessions_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_licenses
    ADD CONSTRAINT "driver_licenses_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES public.allocations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_executionSessionId_fkey" FOREIGN KEY ("executionSessionId") REFERENCES public.driver_execution_sessions(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_stopTaskId_fkey" FOREIGN KEY ("stopTaskId") REFERENCES public.stop_tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_package_proofs
    ADD CONSTRAINT "driver_package_proofs_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES public.driver_package_proofs(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_presence_confirmations
    ADD CONSTRAINT "driver_presence_confirmations_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES public.driver_shifts(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_presence_confirmations
    ADD CONSTRAINT "driver_presence_confirmations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_shifts
    ADD CONSTRAINT "driver_shifts_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.driver_shifts
    ADD CONSTRAINT "driver_shifts_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.drivers
    ADD CONSTRAINT "drivers_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES public.employees(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.drivers
    ADD CONSTRAINT "drivers_homeBranchId_fkey" FOREIGN KEY ("homeBranchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.drivers
    ADD CONSTRAINT "drivers_homeLocationId_fkey" FOREIGN KEY ("homeLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.drivers
    ADD CONSTRAINT "drivers_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.employee_leave
    ADD CONSTRAINT "employee_leave_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES public.employees(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.employee_leave
    ADD CONSTRAINT "employee_leave_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT "employees_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT "employees_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT execution_command_fk FOREIGN KEY ("commandId") REFERENCES public.processed_commands(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT "execution_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT "execution_events_stopTaskId_fkey" FOREIGN KEY ("stopTaskId") REFERENCES public.stop_tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT "execution_events_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT "execution_events_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.execution_events
    ADD CONSTRAINT execution_stop_trip_fk FOREIGN KEY ("tripStopId", "tripId") REFERENCES public.trip_stops(id, "tripId") ON DELETE RESTRICT;

ALTER TABLE ONLY public.fuel_logs
    ADD CONSTRAINT "fuel_logs_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.fuel_logs
    ADD CONSTRAINT "fuel_logs_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.gps_events
    ADD CONSTRAINT "gps_events_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.gps_events
    ADD CONSTRAINT "gps_events_executionSessionId_fkey" FOREIGN KEY ("executionSessionId") REFERENCES public.driver_execution_sessions(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.gps_events
    ADD CONSTRAINT "gps_events_trackingDeviceId_fkey" FOREIGN KEY ("trackingDeviceId") REFERENCES public.tracking_devices(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.gps_events
    ADD CONSTRAINT "gps_events_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.gps_events
    ADD CONSTRAINT "gps_events_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incident_events
    ADD CONSTRAINT "hub_incident_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incident_events
    ADD CONSTRAINT "hub_incident_events_driverProofId_fkey" FOREIGN KEY ("driverProofId") REFERENCES public.driver_package_proofs(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incident_events
    ADD CONSTRAINT "hub_incident_events_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES public.hub_incidents(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incident_events
    ADD CONSTRAINT "hub_incident_events_receiptItemId_fkey" FOREIGN KEY ("receiptItemId") REFERENCES public.warehouse_receipt_items(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incidents
    ADD CONSTRAINT "hub_incidents_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incidents
    ADD CONSTRAINT "hub_incidents_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_incidents
    ADD CONSTRAINT "hub_incidents_stopId_fkey" FOREIGN KEY ("stopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT "hub_vehicle_use_approvals_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT "hub_vehicle_use_approvals_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT "hub_vehicle_use_approvals_ownerBranchId_fkey" FOREIGN KEY ("ownerBranchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT "hub_vehicle_use_approvals_recipientBranchId_fkey" FOREIGN KEY ("recipientBranchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT "hub_vehicle_use_approvals_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.hub_vehicle_use_approvals
    ADD CONSTRAINT "hub_vehicle_use_approvals_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.incident_orders
    ADD CONSTRAINT "incident_orders_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES public.incidents(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.incident_orders
    ADD CONSTRAINT "incident_orders_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT "incidents_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT "incidents_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT "incidents_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT "incidents_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT "invoice_items_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES public.invoices(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT "invoice_items_orderChargeId_fkey" FOREIGN KEY ("orderChargeId") REFERENCES public.order_charges(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT "invoice_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT "invoices_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT "invoices_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT "invoices_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.load_placements
    ADD CONSTRAINT "load_placements_loadPlanStepId_fkey" FOREIGN KEY ("loadPlanStepId") REFERENCES public.load_plan_steps(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.load_placements
    ADD CONSTRAINT "load_placements_loadPlanStepId_supportPackageId_fkey" FOREIGN KEY ("loadPlanStepId", "supportPackageId") REFERENCES public.load_placements("loadPlanStepId", "packageId") ON DELETE RESTRICT;

ALTER TABLE ONLY public.load_placements
    ADD CONSTRAINT "load_placements_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.load_plan_steps
    ADD CONSTRAINT "load_plan_steps_loadPlanId_fkey" FOREIGN KEY ("loadPlanId") REFERENCES public.load_plans(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.load_plan_steps
    ADD CONSTRAINT "load_plan_steps_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.load_plan_steps
    ADD CONSTRAINT "load_plan_steps_stopTaskId_fkey" FOREIGN KEY ("stopTaskId") REFERENCES public.stop_tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.load_plans
    ADD CONSTRAINT "load_plans_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.load_restriction_zones
    ADD CONSTRAINT "load_restriction_zones_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT "locations_managingBranchId_fkey" FOREIGN KEY ("managingBranchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.maintenance_records
    ADD CONSTRAINT "maintenance_records_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES public.driver_shifts(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.manual_driver_shift_requests
    ADD CONSTRAINT "manual_driver_shift_requests_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "notifications_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.optimization_jobs
    ADD CONSTRAINT "optimization_jobs_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.optimization_jobs
    ADD CONSTRAINT "optimization_jobs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.optimization_results
    ADD CONSTRAINT "optimization_results_optimizationJobId_fkey" FOREIGN KEY ("optimizationJobId") REFERENCES public.optimization_jobs(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.order_charges
    ADD CONSTRAINT "order_charges_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.order_status_events
    ADD CONSTRAINT "order_status_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.order_status_events
    ADD CONSTRAINT "order_status_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.order_stops
    ADD CONSTRAINT "order_stops_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.order_stops
    ADD CONSTRAINT "order_stops_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "orders_allocatedSourceId_fkey" FOREIGN KEY ("allocatedSourceId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "orders_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "orders_hubRelayLocationId_fkey" FOREIGN KEY ("hubRelayLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "orders_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT "orders_selectedPickupPointId_fkey" FOREIGN KEY ("selectedPickupPointId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.package_events
    ADD CONSTRAINT "package_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.package_events
    ADD CONSTRAINT "package_events_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;

ALTER TABLE ONLY public.package_events
    ADD CONSTRAINT "package_events_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.package_events
    ADD CONSTRAINT "package_events_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.package_events
    ADD CONSTRAINT "package_events_warehouseReceiptItemId_fkey" FOREIGN KEY ("warehouseReceiptItemId") REFERENCES public.warehouse_receipt_items(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.package_items
    ADD CONSTRAINT "package_items_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES public.order_items(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.package_items
    ADD CONSTRAINT "package_items_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT "packages_currentLocationId_fkey" FOREIGN KEY ("currentLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT "packages_currentTripId_fkey" FOREIGN KEY ("currentTripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT "packages_custodyLocationId_fkey" FOREIGN KEY ("custodyLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT "packages_measuredByUserId_fkey" FOREIGN KEY ("measuredByUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT "packages_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.packages
    ADD CONSTRAINT "packages_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES public.order_items(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT "payment_allocations_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES public.invoices(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payment_allocations
    ADD CONSTRAINT "payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES public.payments(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT "payments_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payments
    ADD CONSTRAINT "payments_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_items
    ADD CONSTRAINT "payroll_items_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_items
    ADD CONSTRAINT "payroll_items_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES public.employees(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_items
    ADD CONSTRAINT "payroll_items_payrollRunId_fkey" FOREIGN KEY ("payrollRunId") REFERENCES public.payroll_runs(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_periods
    ADD CONSTRAINT "payroll_periods_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_runs
    ADD CONSTRAINT "payroll_runs_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_runs
    ADD CONSTRAINT "payroll_runs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.payroll_runs
    ADD CONSTRAINT "payroll_runs_payrollPeriodId_fkey" FOREIGN KEY ("payrollPeriodId") REFERENCES public.payroll_periods(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT "pod_files_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES public.driver_assignments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT "pod_files_deliveryAttemptId_fkey" FOREIGN KEY ("deliveryAttemptId") REFERENCES public.delivery_attempts(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT "pod_files_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT "pod_files_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES public.pod_files(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT "pod_files_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES public.trip_stops(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.pod_files
    ADD CONSTRAINT "pod_files_warehouseReceiptId_fkey" FOREIGN KEY ("warehouseReceiptId") REFERENCES public.warehouse_receipts(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.processed_commands
    ADD CONSTRAINT "processed_commands_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.resource_reservations
    ADD CONSTRAINT "resource_reservations_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES public.drivers(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.resource_reservations
    ADD CONSTRAINT "resource_reservations_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.resource_reservations
    ADD CONSTRAINT "resource_reservations_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT "role_permissions_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES public.permissions(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.role_permissions
    ADD CONSTRAINT "role_permissions_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES public.roles(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.schedule_demo_orders
    ADD CONSTRAINT "schedule_demo_orders_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.stop_tasks
    ADD CONSTRAINT "stop_tasks_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES public.allocations(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.stop_tasks
    ADD CONSTRAINT "stop_tasks_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES public.orders(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.stop_tasks
    ADD CONSTRAINT "stop_tasks_orderStopId_fkey" FOREIGN KEY ("orderStopId") REFERENCES public.order_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.stop_tasks
    ADD CONSTRAINT "stop_tasks_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.stop_tasks
    ADD CONSTRAINT "stop_tasks_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.system_settings
    ADD CONSTRAINT "system_settings_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.system_settings
    ADD CONSTRAINT "system_settings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.tracking_devices
    ADD CONSTRAINT "tracking_devices_assignedVehicleId_fkey" FOREIGN KEY ("assignedVehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.tracking_devices
    ADD CONSTRAINT "tracking_devices_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.transfer_shipments
    ADD CONSTRAINT "transfer_shipments_destinationPickupPointId_fkey" FOREIGN KEY ("destinationPickupPointId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.transfer_shipments
    ADD CONSTRAINT "transfer_shipments_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.transfer_shipments
    ADD CONSTRAINT "transfer_shipments_sourceLocationId_fkey" FOREIGN KEY ("sourceLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_cost_estimates
    ADD CONSTRAINT "trip_cost_estimates_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT "trip_stops_hubLocationId_fkey" FOREIGN KEY ("hubLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT "trip_stops_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_stops
    ADD CONSTRAINT "trip_stops_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.trip_transfer_shipments
    ADD CONSTRAINT "trip_transfer_shipments_deliveryStopId_fkey" FOREIGN KEY ("deliveryStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_transfer_shipments
    ADD CONSTRAINT "trip_transfer_shipments_pickupStopId_fkey" FOREIGN KEY ("pickupStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_transfer_shipments
    ADD CONSTRAINT "trip_transfer_shipments_transferShipmentId_fkey" FOREIGN KEY ("transferShipmentId") REFERENCES public.transfer_shipments(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trip_transfer_shipments
    ADD CONSTRAINT "trip_transfer_shipments_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES public.trips(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT "trips_managingBranchId_fkey" FOREIGN KEY ("managingBranchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT "trips_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_location_scopes
    ADD CONSTRAINT "user_location_scopes_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_location_scopes
    ADD CONSTRAINT "user_location_scopes_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_location_scopes
    ADD CONSTRAINT "user_location_scopes_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.user_role_scopes
    ADD CONSTRAINT "user_role_scopes_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_role_scopes
    ADD CONSTRAINT "user_role_scopes_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_role_scopes
    ADD CONSTRAINT "user_role_scopes_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES public.roles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_role_scopes
    ADD CONSTRAINT "user_role_scopes_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.users
    ADD CONSTRAINT "users_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.users
    ADD CONSTRAINT "users_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.vehicle_unavailability
    ADD CONSTRAINT "vehicle_unavailability_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.vehicle_unavailability
    ADD CONSTRAINT "vehicle_unavailability_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES public.vehicles(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT "vehicles_endDepotLocationId_fkey" FOREIGN KEY ("endDepotLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT "vehicles_homeBranchId_fkey" FOREIGN KEY ("homeBranchId") REFERENCES public.branches(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT "vehicles_homeDepotLocationId_fkey" FOREIGN KEY ("homeDepotLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT "vehicles_vehicleTypeId_fkey" FOREIGN KEY ("vehicleTypeId") REFERENCES public.vehicle_types(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.vehicles
    ADD CONSTRAINT "vehicles_warehousePresenceLocationId_fkey" FOREIGN KEY ("warehousePresenceLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_receipt_items
    ADD CONSTRAINT "warehouse_receipt_items_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES public.packages(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_receipt_items
    ADD CONSTRAINT "warehouse_receipt_items_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES public.warehouse_receipts(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_receipts
    ADD CONSTRAINT "warehouse_receipts_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_receipts
    ADD CONSTRAINT "warehouse_receipts_receivedByUserId_fkey" FOREIGN KEY ("receivedByUserId") REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_receipts
    ADD CONSTRAINT "warehouse_receipts_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES public.trip_stops(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_service_routes
    ADD CONSTRAINT "warehouse_service_routes_destinationLocationId_fkey" FOREIGN KEY ("destinationLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public.warehouse_service_routes
    ADD CONSTRAINT "warehouse_service_routes_sourceLocationId_fkey" FOREIGN KEY ("sourceLocationId") REFERENCES public.locations(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE public.allocations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.customer_branches ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.driver_shifts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.load_placements ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.load_plans ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.manual_driver_shift_requests ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.order_stops ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.package_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.packages ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.pod_files ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.regions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.schedule_demo_orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.stop_tasks ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.transfer_shipments ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trip_stops ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trip_transfer_shipments ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.trips ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_location_scopes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_role_scopes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.vehicle_types ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.warehouse_receipt_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.warehouse_receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.warehouse_service_routes ENABLE ROW LEVEL SECURITY;

\unrestrict oCMqgTWmO9gIZGbStUIqF0uYLDaUURWZDWPLY5gBWBBgBjahJwO6PB3QozJ7q6q
