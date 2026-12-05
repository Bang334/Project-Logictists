const fs = require('node:fs');
const path = require('node:path');

// User-approved pilot pair. Stable warehouse ids are checked against codes before any write.
const body = `-- Target project: oojcsdufmnmlnkwdbweg. Stop API/workers while applying configuration.
-- Pilot only: WH-SGN-01 <-> WH-LDG-01 (Duc Trong). No warehouse is renamed or moved.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '45s';
SELECT pg_advisory_xact_lock(4270, hashtext('hub-pilot-routes-20261201'));
LOCK TABLE warehouse_service_routes IN SHARE ROW EXCLUSIVE MODE;
SELECT id FROM locations WHERE code IN ('WH-SGN-01','WH-LDG-01') ORDER BY id FOR SHARE;
SELECT set_config('hub.pilot_domain_before', jsonb_build_object(
 'orders',(SELECT count(*) FROM orders), 'packages',(SELECT count(*) FROM packages),
 'trips',(SELECT count(*) FROM trips), 'receipts',(SELECT count(*) FROM warehouse_receipts)
)::text,true);
DO $pilot$
DECLARE src text; dst text; pair record; new_id text;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name='20261201010000_hub_operational_permissions' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
 THEN RAISE EXCEPTION 'HUB_PERMISSION_MIGRATION_REQUIRED'; END IF;
 SELECT l.id INTO src FROM locations l JOIN branches b ON b.id=l."managingBranchId"
 WHERE l.id='b8a04362-af71-4c60-b981-e73e121aa603' AND l.code='WH-SGN-01' AND l.type='CENTRAL_WAREHOUSE' AND l.active AND b.active;
 SELECT l.id INTO dst FROM locations l JOIN branches b ON b.id=l."managingBranchId"
 WHERE l.id='e0e1f026-a436-4732-b637-11ec6d396583' AND l.code='WH-LDG-01' AND l.type='CENTRAL_WAREHOUSE' AND l.active AND b.active;
 IF src IS NULL OR dst IS NULL THEN RAISE EXCEPTION 'HUB_PILOT_WAREHOUSE_ID_OR_STATUS_MISMATCH'; END IF;
 FOR pair IN SELECT * FROM (VALUES (src,dst),(dst,src)) AS v(source_id,destination_id)
 LOOP
  IF NOT EXISTS (SELECT 1 FROM warehouse_service_routes WHERE "sourceLocationId"=pair.source_id AND "destinationLocationId"=pair.destination_id AND active AND "effectiveFrom"<=CURRENT_TIMESTAMP AND ("effectiveTo" IS NULL OR "effectiveTo">CURRENT_TIMESTAMP)) THEN
   new_id := gen_random_uuid()::text;
   INSERT INTO warehouse_service_routes (id,"sourceLocationId","destinationLocationId",active,"effectiveFrom","updatedAt")
   VALUES (new_id,pair.source_id,pair.destination_id,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
   INSERT INTO audit_logs (id,"entityType","entityId",action,"performedBy","changeSummary")
   VALUES (gen_random_uuid()::text,'WarehouseServiceRoute',new_id,'HUB_PILOT_ROUTE_CONFIGURED','configuration:hub-pilot-20261201',jsonb_build_object('sourceLocationId',pair.source_id,'destinationLocationId',pair.destination_id,'effectiveFrom',CURRENT_TIMESTAMP));
  END IF;
 END LOOP;
 IF (SELECT count(*) FROM warehouse_service_routes WHERE active AND "effectiveFrom"<=CURRENT_TIMESTAMP AND ("effectiveTo" IS NULL OR "effectiveTo">CURRENT_TIMESTAMP) AND (("sourceLocationId"=src AND "destinationLocationId"=dst) OR ("sourceLocationId"=dst AND "destinationLocationId"=src))) <> 2
 THEN RAISE EXCEPTION 'HUB_PILOT_ROUTE_PAIR_NOT_READY'; END IF;
 IF current_setting('hub.pilot_domain_before')::jsonb <> jsonb_build_object('orders',(SELECT count(*) FROM orders),'packages',(SELECT count(*) FROM packages),'trips',(SELECT count(*) FROM trips),'receipts',(SELECT count(*) FROM warehouse_receipts))
 THEN RAISE EXCEPTION 'HUB_PILOT_UNEXPECTED_DOMAIN_CHANGE'; END IF;
END $pilot$;
SELECT s.code AS source_code,d.code AS destination_code,sr."effectiveFrom",sr."effectiveTo"
FROM warehouse_service_routes sr JOIN locations s ON s.id=sr."sourceLocationId" JOIN locations d ON d.id=sr."destinationLocationId"
WHERE (s.code,d.code) IN (('WH-SGN-01','WH-LDG-01'),('WH-LDG-01','WH-SGN-01')) AND sr.active AND sr."effectiveFrom"<=CURRENT_TIMESTAMP AND (sr."effectiveTo" IS NULL OR sr."effectiveTo">CURRENT_TIMESTAMP)
ORDER BY s.code;
`;
const folder = path.resolve(__dirname, '../../docs/sql');
fs.mkdirSync(folder, { recursive: true });
for (const [name, ending] of [['verify', 'ROLLBACK;'], ['apply', 'COMMIT;']]) {
  fs.writeFileSync(path.join(folder, `hub-pilot-routes-${name}.sql`), body + ending + '\n', 'utf8');
}
console.log('Prepared pilot route verify/apply SQL; no database connection or write performed.');
