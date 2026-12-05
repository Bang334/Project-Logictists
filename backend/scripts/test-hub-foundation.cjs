const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { migrationStatements } = require('./sql-migration-statements.cjs');

// No .env loading or fallback to DATABASE_URL: this runner must never select the
// live application database implicitly. Every table is created in our own schema.
async function main() {
  if (!process.env.HUB_TEST_DATABASE_URL) throw new Error('HUB_TEST_DATABASE_URL is required: use a disposable localhost database whose name ends in _test.');
  const target = new URL(process.env.HUB_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || !target.pathname.endsWith('_test')) {
    throw new Error('Only a disposable localhost *_test database is allowed.');
  }
  if (process.env.HUB_TEST_DATABASE_URL === process.env.DATABASE_URL) throw new Error('Test database must differ from DATABASE_URL.');
  const schema = 'hub_test_' + randomUUID().replaceAll('-', '');
  const failedSchema = schema + '_rollback';
  target.searchParams.set('connect_timeout', '3');
  const db = new PrismaClient({ datasources: { db: { url: target.href } } });
  const root = path.resolve(__dirname, '..');
  const legacy = fs.readFileSync(path.join(root, 'test/fixtures/hub-legacy.sql'), 'utf8');
  const migration = fs.readFileSync(path.join(root, 'prisma/migrations/20261130150000_hub_to_hub_foundation/migration.sql'), 'utf8');
  const statements = sql => migrationStatements(sql).map(s => s.replace(/--[^\n]*/g, '').trim()).filter(s => s && !/^(BEGIN|COMMIT)$/i.test(s));
  const inSchema = (fn, name = schema, isolationLevel = 'ReadCommitted') => db.$transaction(async tx => {
    // Names are generated above, never accepted from user input or the connection URL.
    assert.match(name, /^hub_test_[a-f0-9]{32}(_rollback)?$/);
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${name}", public`);
    return fn(tx);
  }, { timeout: 20000, maxWait: 10000, isolationLevel });
  const sql = (statement, isolationLevel = 'ReadCommitted') => inSchema(tx => tx.$executeRawUnsafe(statement), schema, isolationLevel);
  const query = statement => inSchema(tx => tx.$queryRawUnsafe(statement));
  const rejects = (statement, message) => assert.rejects(() => sql(statement), error => String(error.message).includes(message));
  const createdSchemas = [];
  const setup = async name => {
    await db.$executeRawUnsafe(`CREATE SCHEMA "${name}"`);
    createdSchemas.push(name);
    await inSchema(async tx => { for (const s of statements(legacy)) await tx.$executeRawUnsafe(s); }, name);
  };
  const apply = name => inSchema(async tx => { for (const s of statements(migration)) await tx.$executeRawUnsafe(s); }, name);
  try {
    await db.$connect();
    await setup(schema);
    await apply(schema);

    await test('migration preserves old rows, unresolved event locations, and retired candidates', async () => {
      const [p] = await query(`SELECT "orderId", "currentLocationId", "currentTripId", "declaredWeightG" FROM packages WHERE id='legacy-package'`);
      assert.deepEqual(p, { orderId: 'legacy-order', currentLocationId: null, currentTripId: null, declaredWeightG: null });
      assert.equal((await query(`SELECT "locationId" FROM package_events WHERE id='legacy-event'`))[0].locationId, 'unresolved-legacy-location');
      assert.equal((await query(`SELECT id FROM delivery_appointments`))[0].id, 'retained-history');
      assert.equal((await query(`SELECT count(*)::int AS n FROM regions`))[0].n, 3);
      assert.equal((await query(`SELECT "transportMode" FROM orders WHERE id='legacy-order'`))[0].transportMode, null);
      await rejects(`INSERT INTO package_events(id,"packageId","locationId") VALUES ('bad-event','legacy-package','does-not-exist')`, 'package_events_locationId_fkey');
    });

    await test('hub endpoints are enforced at commit and can be created atomically', async () => {
      await rejects(`INSERT INTO orders(id,status,"transportMode") VALUES ('incomplete','CONFIRMED','HUB_TO_HUB')`, 'HUB_ORDER_TWO_DISTINCT_WAREHOUSES_REQUIRED');
      await inSchema(async tx => {
        await tx.$executeRawUnsafe(`INSERT INTO orders(id,status,"transportMode","reviewStatus","submittedAt","reviewedAt","reviewedByUserId") VALUES ('hub-order','CONFIRMED','HUB_TO_HUB','APPROVED',now(),now(),'receiver')`);
        await tx.$executeRawUnsafe(`INSERT INTO order_stops(id,"orderId",type,"locationId") VALUES ('hub-pickup','hub-order','PICKUP','source'),('hub-delivery','hub-order','DELIVERY','destination')`);
      });
      await rejects(`UPDATE order_stops SET "locationId"='source' WHERE id='hub-delivery'`, 'HUB_ORDER_TWO_DISTINCT_WAREHOUSES_REQUIRED');
      await rejects(`UPDATE order_stops SET "locationId"='store' WHERE id='hub-delivery'`, 'HUB_ACTIVE_WAREHOUSE_REQUIRED');
      await sql(`INSERT INTO order_items VALUES ('hub-item','hub-order');`);
      await sql(`INSERT INTO packages(id,"orderId","orderItemId") VALUES ('hub-package','hub-order','hub-item'),('hub-package-2','hub-order','hub-item')`);
    });

    await test('positions and package ownership cannot contradict each other', async () => {
      await sql(`INSERT INTO trips VALUES ('trip-1'),('trip-2')`);
      await rejects(`UPDATE packages SET "currentLocationId"='source', "currentTripId"='trip-1', "positionObservedAt"=now() WHERE id='hub-package'`, 'hub_package_position');
      await rejects(`UPDATE packages SET "currentLocationId"='source' WHERE id='hub-package'`, 'hub_package_position');
      await rejects(`UPDATE packages SET "orderId"='legacy-order' WHERE id='hub-package'`, 'HUB_PACKAGE_ORDER_MISMATCH');
      await rejects(`UPDATE packages SET "declaredLengthMm"=10 WHERE id='hub-package'`, 'hub_package_declared_measurements');
      await sql(`UPDATE packages SET "currentLocationId"='source', "positionObservedAt"=now() WHERE id='hub-package'`);
      await rejects(`UPDATE packages SET "positionObservedAt"='2020-01-01' WHERE id='hub-package'`, 'HUB_PACKAGE_STALE_POSITION');
    });

    await test('warehouse grants require the matching managing branch', async () => {
      await sql(`INSERT INTO user_role_scopes(id,"scopeType","locationId","branchId") VALUES ('valid-scope','LOCATION','source','legacy-branch')`);
      await rejects(`INSERT INTO user_role_scopes(id,"scopeType","locationId","branchId") VALUES ('wrong-scope','LOCATION','source','other-branch')`, 'HUB_SCOPE_BRANCH_LOCATION_MISMATCH');
      await rejects(`INSERT INTO user_role_scopes(id,"scopeType","branchId") VALUES ('missing-scope','LOCATION','legacy-branch')`, 'HUB_ACTIVE_WAREHOUSE_REQUIRED');
    });

    await test('route intervals are directional and reject overlapping bookings concurrently', async () => {
      const route = id => `INSERT INTO warehouse_service_routes(id,"sourceLocationId","destinationLocationId","effectiveFrom","effectiveTo","updatedAt") VALUES ('${id}','source','destination','2026-12-01','2026-12-03',now())`;
      const outcomes = await Promise.allSettled([sql(route('route-a')), sql(route('route-b'))]);
      assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
      assert.ok(outcomes.some(r => r.status === 'rejected' && String(r.reason.message).includes('hub_route_no_overlap')));
      await sql(`INSERT INTO warehouse_service_routes(id,"sourceLocationId","destinationLocationId","effectiveFrom","updatedAt") VALUES ('route-return','destination','source','2026-12-01',now())`);
      await rejects(`INSERT INTO warehouse_service_routes(id,"sourceLocationId","destinationLocationId","effectiveFrom","updatedAt") VALUES ('bad-route','source','source',now(),now())`, 'hub_route_endpoints');
    });

    await test('a physical package cannot have two unreleased allocations', async () => {
      const allocation = (id, trip) => `INSERT INTO allocations(id,"packageId","orderItemId","tripId") VALUES ('${id}','hub-package','hub-item','${trip}')`;
      const results = await Promise.allSettled([sql(allocation('allocation-a', 'trip-1')), sql(allocation('allocation-b', 'trip-2'))]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      assert.ok(results.some(r => r.status === 'rejected' && String(r.reason.message).includes('hub_allocations_unreleased_package_key')));
      await sql(`UPDATE allocations SET "releasedAt"=now() WHERE "packageId"='hub-package'`);
      await sql(allocation('allocation-replacement', 'trip-1'));
    });

    const receipt = (id, location = 'source', type = 'FROM_SHIPPER', stop = 'NULL') => `INSERT INTO warehouse_receipts(id,"receiptNumber","locationId","receiptType","tripStopId","updatedAt") VALUES ('${id}','${id}','${location}','${type}',${stop},now())`;
    const item = (id, receiptId, packageId = 'hub-package') => `INSERT INTO warehouse_receipt_items(id,"receiptId","packageId",result,condition) VALUES ('${id}','${receiptId}','${packageId}','RECEIVED','GOOD')`;
    const confirm = id => `UPDATE warehouse_receipts SET status='CONFIRMED',"receivedByUserId"='receiver',"receivedAt"=now(),version=version+1 WHERE id='${id}'`;
    await test('receipt confirmation requires actual outcomes and freezes evidence', async () => {
      await sql(receipt('receipt-a'));
      await rejects(confirm('receipt-a'), 'HUB_RECEIPT_INCOMPLETE');
      await sql(item('receipt-a-item', 'receipt-a'));
      await rejects(`UPDATE warehouse_receipts SET "locationId"='destination' WHERE id='receipt-a'`, 'HUB_RECEIPT_CONTEXT_IMMUTABLE');
      await sql(confirm('receipt-a'));
      await rejects(`UPDATE warehouse_receipt_items SET condition='DAMAGED',"discrepancyReason"='damage' WHERE id='receipt-a-item'`, 'HUB_RECEIPT_IMMUTABLE');
      await rejects(`DELETE FROM warehouse_receipts WHERE id='receipt-a'`, 'HUB_RECEIPT_IMMUTABLE');
      await sql(receipt('receipt-duplicate'));
      await sql(item('duplicate-item', 'receipt-duplicate'));
      await rejects(confirm('receipt-duplicate'), 'HUB_PACKAGE_ALREADY_RECEIVED');
    });

    await test('missing/damaged outcomes need reasons and warehouse receipt is independent of driver report', async () => {
      await sql(`INSERT INTO trip_stops(id,"tripId","locationId") VALUES ('destination-stop','trip-1','destination')`);
      await sql(`INSERT INTO stop_tasks(id,"tripStopId","packageId",action) VALUES ('unload','destination-stop','hub-package','UNLOAD')`);
      await sql(receipt('destination-receipt', 'destination', 'FROM_TRIP', "'destination-stop'"));
      await rejects(`INSERT INTO warehouse_receipt_items(id,"receiptId","packageId",result) VALUES ('missing','destination-receipt','hub-package','MISSING')`, 'hub_receipt_item_outcome');
      await sql(`INSERT INTO warehouse_receipt_items(id,"receiptId","packageId",result,"discrepancyReason") VALUES ('missing','destination-receipt','hub-package','MISSING','Not physically received')`);
      await sql(confirm('destination-receipt'));
      await sql(receipt('wrong-source', 'destination'));
      await rejects(item('wrong-source-item', 'wrong-source'), 'HUB_RECEIPT_SOURCE_MISMATCH');
      await rejects(`INSERT INTO package_events(id,"packageId","warehouseReceiptItemId") VALUES ('wrong-link','hub-package-2','receipt-a-item')`, 'HUB_PACKAGE_EVENT_RECEIPT_MISMATCH');
    });

    await test('same package is received only once under concurrent confirmation', async () => {
      await sql(receipt('concurrent-a')); await sql(receipt('concurrent-b'));
      await sql(item('concurrent-item-a', 'concurrent-a', 'hub-package-2'));
      await sql(item('concurrent-item-b', 'concurrent-b', 'hub-package-2'));
      const outcomes = await Promise.allSettled([sql(confirm('concurrent-a'), 'RepeatableRead'), sql(confirm('concurrent-b'), 'RepeatableRead')]);
      assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal((await query(`SELECT count(*)::int AS n FROM warehouse_receipts WHERE id IN ('concurrent-a','concurrent-b') AND status='CONFIRMED'`))[0].n, 1);
    });

    await test('support must reference a different package in the same packing step', async () => {
      await sql(`INSERT INTO load_placements(id,"loadPlanStepId","packageId") VALUES ('floor','step-a','hub-package')`);
      await sql(`INSERT INTO load_placements(id,"loadPlanStepId","packageId","zMm","supportPackageId") VALUES ('upper','step-a','hub-package-2',10,'hub-package')`);
      await rejects(`INSERT INTO load_placements(id,"loadPlanStepId","packageId","zMm","supportPackageId") VALUES ('bad-support','step-b','hub-package-2',10,'hub-package')`, 'load_placements_loadPlanStepId_supportPackageId_fkey');
      await rejects(`UPDATE load_placements SET "supportPackageId"='hub-package-2' WHERE id='upper'`, 'hub_load_support');
    });

    await test('conflicting legacy assignments abort and roll back the entire migration', async () => {
      await setup(failedSchema);
      await inSchema(tx => tx.$executeRawUnsafe(`INSERT INTO allocations(id,"packageId","orderItemId") VALUES ('duplicate-1','legacy-package','legacy-item'),('duplicate-2','legacy-package','legacy-item')`), failedSchema);
      await assert.rejects(() => apply(failedSchema), error => String(error.message).includes('HUB_RECONCILE_UNRELEASED_ALLOCATIONS_BEFORE_MIGRATION'));
      const [state] = await inSchema(tx => tx.$queryRawUnsafe(`SELECT to_regclass('warehouse_receipts')::text AS receipt, (SELECT "orderId" FROM packages WHERE id='legacy-package') AS "orderId"`), failedSchema);
      assert.deepEqual(state, { receipt: null, orderId: null });
    });
  } finally {
    try {
      for (const name of createdSchemas.reverse()) {
        assert.match(name, /^hub_test_[a-f0-9]{32}(_rollback)?$/);
        await db.$executeRawUnsafe(`DROP SCHEMA "${name}" CASCADE`);
      }
    } finally { await db.$disconnect(); }
  }
}

main().catch(() => {
  // Connection errors can contain credentials. Do not print a raw database URL.
  console.error('Hub PostgreSQL verification failed. Set HUB_TEST_DATABASE_URL to an accessible disposable localhost *_test database; see docs/HUB_DATABASE_FOUNDATION.md.');
  process.exitCode = 1;
});
