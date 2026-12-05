const fs=require('node:fs');const path=require('node:path');
const {migrationStatements}=require('./sql-migration-statements.cjs');
const root=path.resolve(__dirname,'..');
// Exact legacy bodies supplied by the user's read-only catalog report (whitespace ignored).
// Unknown custom policies are rejected rather than overwritten.
const legacy={
 fleet_driver_window_ok:`SELECT EXISTS (SELECT 1 FROM "public"."drivers" d WHERE d.id = resource_id AND end_at <= ((d."licenseExpiry" + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
 AND NOT EXISTS (SELECT 1 FROM "public"."employee_leave" l JOIN "public"."drivers" d ON d."employeeId" = l."employeeId" WHERE d.id = resource_id AND l."approvalStatus" = 'APPROVED' AND tstzrange(l."startsAt", l."endsAt", '[)') && tstzrange(start_at, end_at, '[)'));`,
 fleet_schedule_lock:`DECLARE resource_id text; BEGIN
 IF TG_TABLE_NAME = 'vehicle_unavailability' THEN
  IF TG_OP = 'UPDATE' AND NEW."vehicleId" <> OLD."vehicleId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE = '23514'; END IF;
  resource_id := NEW."vehicleId"; PERFORM pg_advisory_xact_lock(4101, hashtext(resource_id));
 ELSE
  IF TG_OP = 'UPDATE' AND NEW."employeeId" <> OLD."employeeId" THEN RAISE EXCEPTION 'FLEET_SCHEDULE_CONFLICT' USING ERRCODE = '23514'; END IF;
  SELECT id INTO resource_id FROM "public"."drivers" WHERE "employeeId" = NEW."employeeId";
  IF resource_id IS NOT NULL THEN PERFORM pg_advisory_xact_lock(4102, hashtext(resource_id)); END IF;
 END IF; RETURN NEW; END`,
 fleet_schedule_guard:`DECLARE resource_id text; BEGIN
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
 END IF; RETURN NEW; END`,
};
const signatures={fleet_driver_window_ok:'fleet_driver_window_ok(text,timestamp with time zone,timestamp with time zone)',fleet_schedule_lock:'fleet_schedule_lock()',fleet_schedule_guard:'fleet_schedule_guard()'};
const fleet=migrationStatements(fs.readFileSync(path.join(root,'prisma/migrations/20261017120000_fleet_schedules/migration.sql'),'utf8'));
const blocks=[];
for(const name of Object.keys(legacy)){
 const canonical=fleet.find(s=>s.includes('CREATE FUNCTION '+name+'('));if(!canonical)throw new Error('Canonical guard missing');
 const match=canonical.match(/AS\s+(\$[A-Za-z0-9_]*\$)([\s\S]*?)\1/);if(!match)throw new Error('Canonical body missing');
 const definition=canonical.slice(canonical.indexOf('CREATE FUNCTION')).replace('CREATE FUNCTION '+name+'(','CREATE OR REPLACE FUNCTION public.'+name+'(');
 blocks.push(`DO $guard_repair$
DECLARE actual text;
BEGIN
 SELECT prosrc INTO actual FROM pg_proc WHERE oid=to_regprocedure('public.${signatures[name]}');
 IF actual IS NULL OR (regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_legacy$${legacy[name]}$known_legacy$,'[[:space:]]','','g')
   AND regexp_replace(actual,'[[:space:]]','','g')<>regexp_replace($known_current$${match[2]}$known_current$,'[[:space:]]','','g'))
 THEN RAISE EXCEPTION 'HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED: ${name}'; END IF;
 EXECUTE $new_definition$${definition}$new_definition$;
END $guard_repair$;`);
}
const folder=path.join(root,'prisma/migrations/20261201040000_hub_driver_shift_guard_repair');
if(fs.existsSync(path.join(folder,'migration.sql')))throw new Error('Migration already exists; do not regenerate a potentially applied migration.');
fs.mkdirSync(folder,{recursive:true});
fs.writeFileSync(path.join(folder,'migration.sql'),'-- Repair known legacy schedule functions after driver_shifts is restored.\n-- Unknown custom definitions abort; existing vehicle/leave guards are retained.\nBEGIN;\nDO $required$ BEGIN IF to_regclass(\'public.driver_shifts\') IS NULL THEN RAISE EXCEPTION \'HUB_DRIVER_SHIFTS_TABLE_REQUIRED\'; END IF; END $required$;\n'+blocks.join('\n')+'\nCOMMIT;\n','utf8');
console.log('Prepared guarded schedule function repair; no database accessed.');
