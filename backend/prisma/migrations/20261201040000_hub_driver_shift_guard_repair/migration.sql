-- Repair known legacy schedule functions after driver_shifts is restored.
-- Unknown custom definitions abort; existing vehicle/leave guards are retained.
BEGIN;
DO $required$ BEGIN IF to_regclass('public.driver_shifts') IS NULL THEN RAISE EXCEPTION 'HUB_DRIVER_SHIFTS_TABLE_REQUIRED'; END IF; END $required$;
DO $guard_repair$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid=to_regprocedure('public.fleet_driver_window_ok(text,timestamp with time zone,timestamp with time zone)');
 IF actual IS NULL OR (regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_legacy$SELECT EXISTS (SELECT 1 FROM "public"."drivers" d WHERE d.id = resource_id AND end_at <= ((d."licenseExpiry" + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
 AND NOT EXISTS (SELECT 1 FROM "public"."employee_leave" l JOIN "public"."drivers" d ON d."employeeId" = l."employeeId" WHERE d.id = resource_id AND l."approvalStatus" = 'APPROVED' AND tstzrange(l."startsAt", l."endsAt", '[)') && tstzrange(start_at, end_at, '[)'));$known_legacy$,'[[:space:]]','','g')
   AND regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_current$
 SELECT COALESCE((SELECT range_agg(tstzrange(s."startsAt",s."endsAt",'[)')) @> tstzrange(start_at,end_at,'[)') FROM driver_shifts s WHERE s."driverId"=resource_id AND s.status='ACTIVE'),false)
 AND NOT EXISTS (SELECT 1 FROM employee_leave l JOIN drivers d ON d."employeeId"=l."employeeId" WHERE d.id=resource_id AND l."approvalStatus"='APPROVED' AND tstzrange(l."startsAt",l."endsAt",'[)') && tstzrange(start_at,end_at,'[)'))
 AND EXISTS (SELECT 1 FROM drivers d JOIN employees e ON e.id=d."employeeId" WHERE d.id=resource_id AND e."employmentStatus"='ACTIVE' AND e."branchId"=d."homeBranchId" AND end_at <= ((d."licenseExpiry" + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'));
$known_current$,'[[:space:]]','','g'))
 THEN RAISE EXCEPTION 'HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED: fleet_driver_window_ok'; END IF;
 EXECUTE $new_definition$CREATE OR REPLACE FUNCTION public.fleet_driver_window_ok(resource_id text, start_at timestamptz, end_at timestamptz) RETURNS boolean LANGUAGE sql VOLATILE AS $$
 SELECT COALESCE((SELECT range_agg(tstzrange(s."startsAt",s."endsAt",'[)')) @> tstzrange(start_at,end_at,'[)') FROM driver_shifts s WHERE s."driverId"=resource_id AND s.status='ACTIVE'),false)
 AND NOT EXISTS (SELECT 1 FROM employee_leave l JOIN drivers d ON d."employeeId"=l."employeeId" WHERE d.id=resource_id AND l."approvalStatus"='APPROVED' AND tstzrange(l."startsAt",l."endsAt",'[)') && tstzrange(start_at,end_at,'[)'))
 AND EXISTS (SELECT 1 FROM drivers d JOIN employees e ON e.id=d."employeeId" WHERE d.id=resource_id AND e."employmentStatus"='ACTIVE' AND e."branchId"=d."homeBranchId" AND end_at <= ((d."licenseExpiry" + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'));
$$$new_definition$;
END $guard_repair$;
DO $guard_repair$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid=to_regprocedure('public.fleet_schedule_lock()');
 IF actual IS NULL OR (regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_legacy$DECLARE resource_id text; BEGIN
 IF TG_TABLE_NAME = 'vehicle_unavailability' THEN
  IF TG_OP = 'UPDATE' AND NEW."vehicleId" <> OLD."vehicleId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE = '23514'; END IF;
  resource_id := NEW."vehicleId"; PERFORM pg_advisory_xact_lock(4101, hashtext(resource_id));
 ELSE
  IF TG_OP = 'UPDATE' AND NEW."employeeId" <> OLD."employeeId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE = '23514'; END IF;
  SELECT id INTO resource_id FROM "public"."drivers" WHERE "employeeId" = NEW."employeeId";
  IF resource_id IS NOT NULL THEN PERFORM pg_advisory_xact_lock(4102, hashtext(resource_id)); END IF;
 END IF; RETURN NEW; END$known_legacy$,'[[:space:]]','','g')
   AND regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_current$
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
END $known_current$,'[[:space:]]','','g'))
 THEN RAISE EXCEPTION 'HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED: fleet_schedule_lock'; END IF;
 EXECUTE $new_definition$CREATE OR REPLACE FUNCTION public.fleet_schedule_lock() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$$new_definition$;
END $guard_repair$;
DO $guard_repair$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid=to_regprocedure('public.fleet_schedule_guard()');
 IF actual IS NULL OR (regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_legacy$DECLARE resource_id text; BEGIN
 IF TG_TABLE_NAME = 'vehicle_unavailability' THEN
  IF NEW.status = 'ACTIVE' AND NEW.kind <> 'BREAKDOWN' AND (
   EXISTS (SELECT 1 FROM "public"."resource_reservations" r WHERE r."vehicleId" = NEW."vehicleId" AND r.status::text IN ('HELD', 'ACTIVE') AND tstzrange(r."startsAt", r."endsAt", '[)') && tstzrange(NEW."startsAt", NEW."endsAt", '[)'))
   OR EXISTS (SELECT 1 FROM "public"."trips" t WHERE t."vehicleId" = NEW."vehicleId" AND t.status::text IN ('PLANNED', 'DISPATCHED', 'IN_PROGRESS') AND tstzrange(t."plannedStartTime", t."plannedEndTime", '[)') && tstzrange(NEW."startsAt", NEW."endsAt", '[)'))
  ) THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE = '23514'; END IF;
 ELSE
  SELECT id INTO resource_id FROM "public"."drivers" WHERE "employeeId" = NEW."employeeId";
  IF NEW."approvalStatus" <> 'APPROVED' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM "public"."resource_reservations" r WHERE r."driverId" = resource_id AND r.status::text IN ('HELD', 'ACTIVE') AND (
   tstzrange(r."startsAt", r."endsAt", '[)') && tstzrange(NEW."startsAt", NEW."endsAt", '[)')
   OR (TG_OP = 'UPDATE' AND tstzrange(r."startsAt", r."endsAt", '[)') && tstzrange(OLD."startsAt", OLD."endsAt", '[)')))
   AND NOT fleet_driver_window_ok(resource_id, r."startsAt", r."endsAt"))
  OR EXISTS (SELECT 1 FROM "public"."driver_assignments" a JOIN "public"."trips" t ON t.id = a."tripId" WHERE a."driverId" = resource_id AND t.status::text IN ('PLANNED', 'DISPATCHED', 'IN_PROGRESS') AND (
   tstzrange(a."startTime", a."endTime", '[)') && tstzrange(NEW."startsAt", NEW."endsAt", '[)')
   OR (TG_OP = 'UPDATE' AND tstzrange(a."startTime", a."endTime", '[)') && tstzrange(OLD."startsAt", OLD."endsAt", '[)')))
   AND NOT fleet_driver_window_ok(resource_id, a."startTime", a."endTime"))
  THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE = '23514'; END IF;
 END IF; RETURN NEW; END$known_legacy$,'[[:space:]]','','g')
   AND regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_current$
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
END $known_current$,'[[:space:]]','','g'))
 THEN RAISE EXCEPTION 'HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED: fleet_schedule_guard'; END IF;
 EXECUTE $new_definition$CREATE OR REPLACE FUNCTION public.fleet_schedule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$$new_definition$;
END $guard_repair$;
COMMIT;
