const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { migrationStatements } = require('./sql-migration-statements.cjs');

// Generates reviewable SQL only; does not connect to or change any database.
const root = path.resolve(__dirname, '..');
const name = '20261130150000_hub_to_hub_foundation';
const migration = fs.readFileSync(path.join(root, 'prisma/migrations', name, 'migration.sql'), 'utf8');
const checksum = createHash('sha256').update(migration).digest('hex');
const body = migrationStatements(migration).filter(statement => {
  const sql = statement.replace(/--[^\n]*/g, '').trim();
  return !/^(BEGIN|COMMIT)$/i.test(sql);
}).join(';\n') + ';\n';
const folder = path.join(root, 'node_modules/.cache/hub-migration');
fs.mkdirSync(folder, { recursive: true });

const schema = 'hub_validation_' + randomUUID().replaceAll('-', '');
const legacy = fs.readFileSync(path.join(root, 'test/fixtures/hub-legacy.sql'), 'utf8');
const compatibility = `ALTER TABLE order_stops ADD COLUMN "locationId" text REFERENCES locations(id) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE locations ADD COLUMN "provinceCode" text;`;
const fixtureRls = Array.from(legacy.matchAll(/CREATE TABLE (\w+) /g), match =>
  `ALTER TABLE "${match[1]}" ENABLE ROW LEVEL SECURITY;`).join('\n');
const checks = `
DO $verify$
DECLARE n integer;
BEGIN
  IF (SELECT "orderId" FROM packages WHERE id='legacy-package') <> 'legacy-order' THEN RAISE EXCEPTION 'BACKFILL_FAILED'; END IF;
  IF (SELECT count(*) FROM delivery_appointments) <> 1 THEN RAISE EXCEPTION 'LEGACY_HISTORY_LOST'; END IF;
  IF NOT EXISTS (SELECT 1 FROM package_events WHERE id='legacy-event' AND "locationId"='unresolved-legacy-location') THEN RAISE EXCEPTION 'LEGACY_EVENT_LOST'; END IF;
  IF (SELECT count(*) FROM regions) <> 3 THEN RAISE EXCEPTION 'REGION_SEED_FAILED'; END IF;
  INSERT INTO orders(id,status,"transportMode","reviewStatus","submittedAt","reviewedAt","reviewedByUserId")
    VALUES ('hub-order','CONFIRMED','HUB_TO_HUB','APPROVED',now(),now(),'receiver');
  INSERT INTO order_stops(id,"orderId",type,"locationId") VALUES
    ('hub-pickup','hub-order','PICKUP','source'),('hub-delivery','hub-order','DELIVERY','destination');
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO order_items VALUES ('hub-item','hub-order');
  INSERT INTO packages(id,"orderId","orderItemId") VALUES
    ('hub-package','hub-order','hub-item'),('hub-package-2','hub-order','hub-item');
  INSERT INTO trips VALUES ('trip-a'),('trip-b');
  BEGIN
    UPDATE packages SET "currentLocationId"='source',"currentTripId"='trip-a',"positionObservedAt"=now() WHERE id='hub-package';
    RAISE EXCEPTION 'DOUBLE_POSITION_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO allocations(id,"packageId","orderItemId","tripId") VALUES ('a1','hub-package','hub-item','trip-a');
  BEGIN
    INSERT INTO allocations(id,"packageId","orderItemId","tripId") VALUES ('a2','hub-package','hub-item','trip-b');
    RAISE EXCEPTION 'DUPLICATE_ALLOCATION_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  INSERT INTO warehouse_service_routes(id,"sourceLocationId","destinationLocationId","effectiveFrom","effectiveTo","updatedAt")
    VALUES ('r1','source','destination','2026-12-01','2026-12-03',now());
  BEGIN
    INSERT INTO warehouse_service_routes(id,"sourceLocationId","destinationLocationId","effectiveFrom","effectiveTo","updatedAt")
      VALUES ('r2','source','destination','2026-12-02','2026-12-04',now());
    RAISE EXCEPTION 'OVERLAPPING_ROUTE_ACCEPTED';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  INSERT INTO warehouse_receipts(id,"receiptNumber","locationId","receiptType","updatedAt")
    VALUES ('receipt','receipt','source','FROM_SHIPPER',now()),('receipt-2','receipt-2','source','FROM_SHIPPER',now());
  BEGIN
    UPDATE warehouse_receipts SET status='CONFIRMED',"receivedAt"=now(),"receivedByUserId"='receiver' WHERE id='receipt';
    RAISE EXCEPTION 'EMPTY_RECEIPT_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO warehouse_receipt_items(id,"receiptId","packageId",result,condition)
    VALUES ('receipt-item','receipt','hub-package','RECEIVED','GOOD'),('receipt-item-2','receipt-2','hub-package','RECEIVED','GOOD');
  UPDATE warehouse_receipts SET status='CONFIRMED',"receivedAt"=now(),"receivedByUserId"='receiver' WHERE id='receipt';
  BEGIN
    UPDATE warehouse_receipts SET status='CONFIRMED',"receivedAt"=now(),"receivedByUserId"='receiver' WHERE id='receipt-2';
    RAISE EXCEPTION 'DUPLICATE_RECEIPT_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE warehouse_receipt_items SET notes='must reject' WHERE id='receipt-item';
    RAISE EXCEPTION 'CONFIRMED_RECEIPT_MUTABLE';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO load_placements(id,"loadPlanStepId","packageId") VALUES ('floor','s1','hub-package');
  INSERT INTO load_placements(id,"loadPlanStepId","packageId","zMm","supportPackageId") VALUES ('upper','s1','hub-package-2',10,'hub-package');
  BEGIN
    INSERT INTO load_placements(id,"loadPlanStepId","packageId","zMm","supportPackageId") VALUES ('bad-support','s2','hub-package-2',10,'hub-package');
    RAISE EXCEPTION 'CROSS_STEP_SUPPORT_ACCEPTED';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  SET CONSTRAINTS ALL IMMEDIATE;
END $verify$;
`;
fs.writeFileSync(path.join(folder, 'hub-fixture-verification.sql'), `BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='25s';
CREATE SCHEMA "${schema}";
SET LOCAL search_path TO "${schema}", public;
${legacy}\n${compatibility}\n${fixtureRls}\n${body}\n${checks}
ROLLBACK;
SELECT 'fixture_checks_passed_and_rolled_back' AS result, to_regnamespace('${schema}') IS NULL AS temporary_schema_removed;\n`);

// This exact projection checks unchanged business data while allowing only the
// deterministic orderId backfill specified by the migration.
const packagesProjection = `to_jsonb(p) - ARRAY['orderId','currentLocationId','currentTripId','declaredHeightMm','declaredLengthMm','declaredWeightG','declaredWidthMm','positionObservedAt']`;
const projection = `(SELECT count(*) FROM orders) AS orders, (SELECT count(*) FROM packages) AS packages,
  (SELECT count(*) FROM trips) AS trips, (SELECT count(*) FROM allocations) AS allocations,
  (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM locations) AS locations,
  (SELECT md5(string_agg((${packagesProjection})::text, '' ORDER BY p.id)) FROM packages p) AS package_content_hash`;
const before = `SET LOCAL search_path TO public, extensions;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(hashtext('tms-hub-foundation-deploy'));
LOCK TABLE orders, packages, trips, allocations, users, locations IN SHARE ROW EXCLUSIVE MODE;
DO $guard$ BEGIN
  PERFORM set_config('tms.hub_before',(SELECT row_to_json(v)::text FROM (SELECT ${projection}) v),true);
  IF EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name='${name}' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) THEN RAISE EXCEPTION 'HUB_MIGRATION_ALREADY_APPLIED'; END IF;
  IF EXISTS (SELECT 1 FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) THEN RAISE EXCEPTION 'RESOLVE_UNFINISHED_MIGRATION_FIRST'; END IF;
END $guard$;`;
const after = `DO $verify$ BEGIN
  IF current_setting('tms.hub_before')::jsonb IS DISTINCT FROM (SELECT to_jsonb(v) FROM (SELECT ${projection}) v)
  THEN RAISE EXCEPTION 'HUB_EXISTING_DATA_CHANGED'; END IF;
END $verify$;`;
fs.writeFileSync(path.join(folder, 'hub-live-rehearsal.sql'), `BEGIN;\n${before}\n${body}\n${after}\nROLLBACK;\nSELECT 'live_rehearsal_passed_and_rolled_back' AS result, to_regclass('public.warehouse_receipts') IS NULL AS changes_rolled_back;\n`);
const ledger = `INSERT INTO public._prisma_migrations(id,checksum,finished_at,migration_name,logs,rolled_back_at,started_at,applied_steps_count)
VALUES ('${randomUUID()}','${checksum}',CURRENT_TIMESTAMP,'${name}',NULL,NULL,CURRENT_TIMESTAMP,1);`;
fs.writeFileSync(path.join(folder, 'hub-apply-supabase.sql'), `BEGIN;\n${before}\n${body}\n${after}\n${ledger}\nCOMMIT;
SELECT 'hub_migration_applied' AS result, migration_name, checksum FROM public._prisma_migrations WHERE migration_name='${name}' AND finished_at IS NOT NULL AND rolled_back_at IS NULL;\n`);
console.log(JSON.stringify({ folder, checksum, files: ['hub-fixture-verification.sql','hub-live-rehearsal.sql','hub-apply-supabase.sql'] }));
