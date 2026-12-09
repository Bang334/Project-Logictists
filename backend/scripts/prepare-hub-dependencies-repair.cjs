const fs = require('node:fs');
const path = require('node:path');
const { migrationStatements } = require('./sql-migration-statements.cjs');
const root = path.resolve(__dirname, '..');
const folder = path.join(root, 'prisma/migrations/20261201030000_hub_runtime_dependencies_repair');
const fleet = migrationStatements(fs.readFileSync(path.join(root, 'prisma/migrations/20261017120000_fleet_schedules/migration.sql'), 'utf8'));
const signatures = {
  fleet_driver_window_ok: 'fleet_driver_window_ok(text,timestamp with time zone,timestamp with time zone)',
  fleet_reservation_guard: 'fleet_reservation_guard()', fleet_schedule_lock: 'fleet_schedule_lock()', fleet_schedule_guard: 'fleet_schedule_guard()',
};
const helpers = fleet.flatMap(statement => {
  const match = statement.match(/CREATE FUNCTION (fleet_\w+)\(/);
  if (match && signatures[match[1]]) return [`DO $repair$ BEGIN IF to_regprocedure('${signatures[match[1]]}') IS NULL THEN EXECUTE $definition$${statement}$definition$; END IF; END $repair$;`];
  const trigger = statement.match(/^CREATE TRIGGER (fleet_\w+)[\s\S]*? ON (\w+) /);
  if (trigger) return [`DO $repair$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='${trigger[2]}'::regclass AND tgname='${trigger[1]}' AND NOT tgisinternal) THEN EXECUTE $definition$${statement}$definition$; END IF; END $repair$;`];
  return [];
});
const sql = `-- Additive repair for schema drift observed on Supabase. Does not rerun old migrations.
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
${helpers.join('\n')}
COMMIT;
`;
if (fs.existsSync(path.join(folder, 'migration.sql'))) throw new Error('Repair migration already exists; do not regenerate a potentially applied migration.');
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, 'migration.sql'), sql, 'utf8');
console.log('Prepared additive dependency repair migration; no database accessed.');
