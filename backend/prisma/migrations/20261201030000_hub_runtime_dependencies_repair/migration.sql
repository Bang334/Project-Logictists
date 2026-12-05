-- Additive repair for schema drift observed on Supabase. Does not rerun old migrations.
-- Restores only missing scheduling helpers/triggers from the reviewed fleet migration.
-- Existing helper bodies, customers, shifts, employees and resource history are not overwritten.
BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist;
DO $repair$
BEGIN
 IF to_regclass('public.customer_branches') IS NULL THEN
  CREATE TABLE customer_branches (
   "customerId" text NOT NULL REFERENCES customers(id) ON DELETE RESTRICT ON UPDATE CASCADE,
   "branchId" text NOT NULL REFERENCES branches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
   "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
   CONSTRAINT customer_branches_pkey PRIMARY KEY("customerId","branchId")
  );
  CREATE INDEX "customer_branches_branchId_customerId_idx" ON customer_branches("branchId","customerId");
  -- Only when the table was missing: recover service scope from transport order history.
  INSERT INTO customer_branches("customerId","branchId") SELECT DISTINCT "customerId","branchId" FROM orders WHERE "orderType"='B2B_TRANSPORT';
 END IF;
 IF to_regclass('public.driver_shifts') IS NULL THEN
  CREATE TABLE driver_shifts (
   id text PRIMARY KEY, "driverId" text NOT NULL REFERENCES drivers(id) ON DELETE RESTRICT,
   "startsAt" timestamptz(3) NOT NULL,"endsAt" timestamptz(3) NOT NULL,
   status text NOT NULL DEFAULT 'ACTIVE',reason text NOT NULL,version integer NOT NULL DEFAULT 1,
   "recordedById" text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
   "readyAt" timestamptz(3),"readyAddress" text,"readyLatitude" double precision,"readyLongitude" double precision,
   "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" timestamptz(3) NOT NULL,
   CONSTRAINT driver_shifts_interval CHECK("endsAt">"startsAt"),
   CONSTRAINT driver_shifts_status CHECK(status IN ('ACTIVE','CANCELLED')),
   CONSTRAINT driver_shifts_version CHECK(version>0),
   CONSTRAINT driver_shifts_overlap EXCLUDE USING gist("driverId" WITH =,tstzrange("startsAt","endsAt",'[)') WITH &&) WHERE(status='ACTIVE'),
   CONSTRAINT driver_shift_ready_location CHECK(
    ("readyAt" IS NULL AND "readyAddress" IS NULL AND "readyLatitude" IS NULL AND "readyLongitude" IS NULL)
    OR ("readyAt" IS NOT NULL AND "readyAddress" IS NOT NULL AND length(trim("readyAddress"))>0
      AND "readyLatitude" IS NOT NULL AND "readyLatitude" BETWEEN -90 AND 90 AND "readyLongitude" IS NOT NULL AND "readyLongitude" BETWEEN -180 AND 180
      AND "readyAt">="startsAt" AND "readyAt"<"endsAt")
   )
  );
  CREATE INDEX driver_shifts_resource_time ON driver_shifts("driverId","startsAt","endsAt");
 END IF;
END $repair$;
ALTER TABLE customer_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_shifts ENABLE ROW LEVEL SECURITY;
DO $repair$ BEGIN IF to_regprocedure('fleet_driver_window_ok(text,timestamp with time zone,timestamp with time zone)') IS NULL THEN EXECUTE $definition$-- These functions guard the shared reservation boundary. They do not implement routing,
-- geometry, driving/rest policy, or silently modify any Trip.
CREATE FUNCTION fleet_driver_window_ok(resource_id text, start_at timestamptz, end_at timestamptz) RETURNS boolean LANGUAGE sql VOLATILE AS $$
 SELECT COALESCE((SELECT range_agg(tstzrange(s."startsAt",s."endsAt",'[)')) @> tstzrange(start_at,end_at,'[)') FROM driver_shifts s WHERE s."driverId"=resource_id AND s.status='ACTIVE'),false)
 AND NOT EXISTS (SELECT 1 FROM employee_leave l JOIN drivers d ON d."employeeId"=l."employeeId" WHERE d.id=resource_id AND l."approvalStatus"='APPROVED' AND tstzrange(l."startsAt",l."endsAt",'[)') && tstzrange(start_at,end_at,'[)'))
 AND EXISTS (SELECT 1 FROM drivers d JOIN employees e ON e.id=d."employeeId" WHERE d.id=resource_id AND e."employmentStatus"='ACTIVE' AND e."branchId"=d."homeBranchId" AND end_at <= ((d."licenseExpiry" + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'));
$$$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF to_regprocedure('fleet_reservation_guard()') IS NULL THEN EXECUTE $definition$CREATE FUNCTION fleet_reservation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='resource_reservations'::regclass AND tgname='fleet_reservation_guard' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_reservation_guard BEFORE INSERT OR UPDATE OF status,"startsAt","endsAt","driverId","vehicleId" ON resource_reservations FOR EACH ROW EXECUTE FUNCTION fleet_reservation_guard()$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF to_regprocedure('fleet_schedule_lock()') IS NULL THEN EXECUTE $definition$CREATE FUNCTION fleet_schedule_lock() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='driver_shifts'::regclass AND tgname='fleet_shift_lock' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_shift_lock BEFORE INSERT OR UPDATE ON driver_shifts FOR EACH ROW EXECUTE FUNCTION fleet_schedule_lock()$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='employee_leave'::regclass AND tgname='fleet_leave_lock' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_leave_lock BEFORE INSERT OR UPDATE ON employee_leave FOR EACH ROW EXECUTE FUNCTION fleet_schedule_lock()$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='vehicle_unavailability'::regclass AND tgname='fleet_vehicle_lock' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_vehicle_lock BEFORE INSERT OR UPDATE ON vehicle_unavailability FOR EACH ROW EXECUTE FUNCTION fleet_schedule_lock()$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF to_regprocedure('fleet_schedule_guard()') IS NULL THEN EXECUTE $definition$CREATE FUNCTION fleet_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='driver_shifts'::regclass AND tgname='fleet_shift_guard' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_shift_guard AFTER INSERT OR UPDATE ON driver_shifts FOR EACH ROW EXECUTE FUNCTION fleet_schedule_guard()$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='employee_leave'::regclass AND tgname='fleet_leave_guard' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_leave_guard AFTER INSERT OR UPDATE ON employee_leave FOR EACH ROW EXECUTE FUNCTION fleet_schedule_guard()$definition$; END IF; END $repair$;
DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='vehicle_unavailability'::regclass AND tgname='fleet_vehicle_guard' AND NOT tgisinternal) THEN EXECUTE $definition$CREATE TRIGGER fleet_vehicle_guard AFTER INSERT OR UPDATE ON vehicle_unavailability FOR EACH ROW EXECUTE FUNCTION fleet_schedule_guard()$definition$; END IF; END $repair$;
COMMIT;
