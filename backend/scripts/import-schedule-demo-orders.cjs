const { readFileSync } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { PrismaClient } = require('@prisma/client');
const { migrationStatements } = require('./sql-migration-statements.cjs');
require('dotenv').config({ path: resolve(__dirname, '../.env'), quiet: true });

const sourcePath = resolve(__dirname, '../../optimizer/benchmarks/cases/deploy_500_orders.json');
const marker = '[DEMO] Bộ 500 đơn điều phối';
const migrationName = '20261210100000_schedule_demo_orders';
const migrationSql = readFileSync(resolve(__dirname, '../prisma/migrations', migrationName, 'migration.sql'), 'utf8');
const checksum = createHash('sha256').update(migrationSql).digest('hex');
const dataset = JSON.parse(readFileSync(sourcePath, 'utf8').replace(/^\uFEFF/, ''));
const orders = dataset.orders;
if (orders.length !== 500 || orders.reduce((sum, order) => sum + order.items.length, 0) !== 2542 ||
    new Set(orders.map(order => order.id)).size !== 500 ||
    new Set(orders.map(order => order.order_number)).size !== 500) {
  throw new Error('Bộ demo không khớp 500 đơn và 2.542 kiện.');
}

class RehearsalRollback extends Error {
  constructor(report) {
    super('Demo import rehearsal rolled back');
    this.report = report;
  }
}

async function importOrders(tx) {
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(41240, 500)`;
  const [migration] = await tx.$queryRaw`SELECT checksum, finished_at, rolled_back_at FROM "_prisma_migrations"
    WHERE migration_name = ${migrationName} ORDER BY started_at DESC LIMIT 1`;
  if (migration && (migration.checksum !== checksum || !migration.finished_at || migration.rolled_back_at)) {
    throw new Error('Cần đối soát mục migration trong lịch sử Prisma.');
  }
  if (!migration) {
    for (const statement of migrationStatements(migrationSql)) await tx.$executeRawUnsafe(statement);
    await tx.$executeRaw`INSERT INTO "_prisma_migrations"
      (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
      VALUES (${randomUUID()}, ${checksum}, ${migrationName}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1)`;
  }
  const existing = await tx.order.findMany({
    where: { OR: [{ id: { in: orders.map(order => order.id) } }, { orderNumber: { in: orders.map(order => order.order_number) } }] },
    select: { id: true, orderNumber: true },
  });
  const byId = new Map(existing.map(order => [order.id, order]));
  const byNumber = new Map(existing.map(order => [order.orderNumber, order]));
  for (const order of orders) {
    const row = byId.get(order.id);
    if ((row && row.orderNumber !== order.order_number) ||
        (byNumber.has(order.order_number) && byNumber.get(order.order_number).id !== order.id)) {
      throw new Error(`Trùng mã hoặc ID đơn: ${order.order_number}`);
    }
  }
  const missing = orders.filter(order => !byId.has(order.id));
  if (missing.some(order => !/^DEMO-(300|400|500)-/.test(order.order_number))) {
    throw new Error('Thiếu đơn gốc. Cần đối chiếu database đích trước khi bổ sung.');
  }
  const endpoints = [...new Set(orders.flatMap(order =>
    [order.pickup_location.warehouse_location_id, order.delivery_location.warehouse_location_id]))];
  const locations = await tx.location.findMany({
    where: { id: { in: endpoints }, active: true, type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true } },
    select: { id: true, managingBranchId: true, address: true, latitude: true, longitude: true },
  });
  const locationById = new Map(locations.map(location => [location.id, location]));
  if (locations.length !== endpoints.length) throw new Error('Có kho trong bộ demo chưa hoạt động.');
  const report = { existing: existing.length, insert: missing.length, datasetOrders: orders.length, datasetPackages: 2542 };
  if (missing.length) {
    const customer = await tx.customer.upsert({
      where: { code: 'DEMO-SCHEDULE-500' },
      update: {},
      create: { code: 'DEMO-SCHEDULE-500', name: marker, phone: 'DEMO-NO-CONTACT' },
      select: { id: true, name: true },
    });
    if (customer.name !== marker) throw new Error('Mã khách hàng demo đã được dùng.');

    const newOrders = [];
    const stops = [];
    const items = [];
    const packages = [];
    for (const order of missing) {
      const pickup = locationById.get(order.pickup_location.warehouse_location_id);
      const delivery = locationById.get(order.delivery_location.warehouse_location_id);
      if (pickup.id === delivery.id) throw new Error(`Hai điểm của đơn trùng kho: ${order.order_number}`);
      const totalWeightKg = order.items.reduce((sum, item) => sum + item.weight_kg, 0);
      const totalVolumeM3 = order.items.reduce((sum, item) => sum + item.length_cm * item.width_cm * item.height_cm / 1e6, 0);
      newOrders.push({
        id: order.id, orderNumber: order.order_number, customerId: customer.id, branchId: pickup.managingBranchId,
        orderType: 'B2B_TRANSPORT', status: 'DRAFT', packageDataStatus: 'COMPLETE', notes: marker,
        totalPackages: order.items.length, totalWeightKg, totalVolumeM3, totalAmount: order.order_value_vnd,
      });
      for (const [index, location] of [pickup, delivery].entries()) {
        stops.push({
          orderId: order.id, locationId: location.id, type: index === 0 ? 'PICKUP' : 'DELIVERY',
          sequence: index + 1, address: location.address, latitude: location.latitude, longitude: location.longitude,
          contactName: marker, contactPhone: 'DEMO-NO-CONTACT',
          serviceDurationMinutes: Math.ceil((index === 0 ? order.pickup_service_time_sec : order.delivery_service_time_sec) / 60),
        });
      }
      for (const [index, item] of order.items.entries()) {
        const orderItemId = item.id;
        items.push({
          id: orderItemId, orderId: order.id, description: item.description || marker, quantity: 1, weightKg: item.weight_kg,
          lengthCm: item.length_cm, widthCm: item.width_cm, heightCm: item.height_cm,
          volumeM3: item.length_cm * item.width_cm * item.height_cm / 1e6,
        });
        packages.push({
          id: item.id, orderId: order.id, orderItemId, packageCode: `${order.order_number}-P${index + 1}`,
          lengthMm: Math.round(item.length_cm * 10), widthMm: Math.round(item.width_cm * 10),
          heightMm: Math.round(item.height_cm * 10), weightG: BigInt(Math.round(item.weight_kg * 1000)),
          cargoKind: item.cargo_kind, allowUpperTier: item.allow_upper_tier,
          noTopLoadRequested: item.no_top_load_requested, maxTopLoadG: item.max_top_load_g,
          ...(item.allowed_orientations ? { allowedOrientations: item.allowed_orientations } : {}),
          measurementSource: 'DEMO', status: 'DRAFT',
        });
      }
    }
    await tx.order.createMany({ data: newOrders });
    await tx.orderStop.createMany({ data: stops });
    await tx.orderItem.createMany({ data: items });
    await tx.package.createMany({ data: packages });
  }
  const snapshot = orders.map((order, index) => ({ orderId: order.id, position: index + 1, payload: order }));
  await tx.scheduleDemoOrder.createMany({ data: snapshot, skipDuplicates: true });
  const saved = await tx.scheduleDemoOrder.findMany({ orderBy: { position: 'asc' } });
  if (!isDeepStrictEqual(saved, snapshot)) throw new Error('Snapshot trên database khác tệp demo. Giao dịch đã hủy.');
  return report;
}

if (require.main === module) {
  const db = new PrismaClient();
  const apply = process.argv.includes('--apply');
  db.$transaction(async tx => {
    const report = await importOrders(tx);
    if (!apply) throw new RehearsalRollback(report);
    return report;
  }, { timeout: 120_000 })
    .then(report => console.log(JSON.stringify({ applied: apply, ...report })))
    .catch(error => {
      if (error instanceof RehearsalRollback) {
        console.log(JSON.stringify({ applied: false, rolledBack: true, ...error.report }));
        return;
      }
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
}

module.exports = { importOrders };
