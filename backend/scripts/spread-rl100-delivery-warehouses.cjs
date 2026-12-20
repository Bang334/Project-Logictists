// Spread the delivery warehouses of the pending RL100 demo orders so that fewer
// orders share one warehouse pair and fewer deliveries are very short hops.
// Pickup warehouses never change because the packages are already received there.
// Receipted stops are immutable (hub_stop_context_guard), so each changed order is
// revised the same way as the earlier 20-warehouse revision: the old order is renamed
// and cancelled, and a copy with new package IDs is created for the new destination.
// Dry run by default; pass --apply to commit.
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { Prisma, PrismaClient } = require('@prisma/client');
require('dotenv').config({ path: resolve(__dirname, '../.env'), quiet: true });

const REVISION = 3;
const REASON = 'DEMO_RL100_SPREAD_DELIVERY';
const HISTORY_PREFIX = `HIST${REVISION}0-`;
const ROUTE_EFFECTIVE_FROM = new Date('2026-12-01T00:00:00.000Z');

const LIMITS = {
  shortKm: 40,
  nearKm: 70,
  comfortableMaxKm: 250,
  hardMaxKm: 450,
  pairSoftCap: 2,
  reciprocalSoftCap: 3,
};

function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function orderCost(order, deliveryId, warehouses) {
  const pickup = warehouses.get(order.pickupId);
  const delivery = warehouses.get(deliveryId);
  const km = distanceKm(pickup, delivery);
  let cost = 0;
  if (km < LIMITS.shortKm) cost += 12;
  else if (km < LIMITS.nearKm) cost += 3;
  if (km > LIMITS.comfortableMaxKm) cost += 3 * (km - LIMITS.comfortableMaxKm) / 50;
  if (pickup.branchId !== delivery.branchId) cost += 2;
  if (deliveryId !== order.deliveryId) cost += 1.5;
  return cost;
}

function assignmentCost(orders, assignment, warehouses) {
  const pairCount = new Map();
  const undirectedCount = new Map();
  const balance = new Map();
  let cost = 0;
  orders.forEach((order, index) => {
    const deliveryId = assignment[index];
    cost += orderCost(order, deliveryId, warehouses);
    const pair = `${order.pickupId}>${deliveryId}`;
    const undirected = [order.pickupId, deliveryId].sort().join('|');
    pairCount.set(pair, (pairCount.get(pair) ?? 0) + 1);
    undirectedCount.set(undirected, (undirectedCount.get(undirected) ?? 0) + 1);
    balance.set(order.pickupId, (balance.get(order.pickupId) ?? 0) - 1);
    balance.set(deliveryId, (balance.get(deliveryId) ?? 0) + 1);
  });
  for (const n of pairCount.values()) {
    if (n > LIMITS.pairSoftCap) cost += 40 * (n - LIMITS.pairSoftCap) ** 2;
    else if (n === LIMITS.pairSoftCap) cost += 2;
  }
  for (const n of undirectedCount.values()) {
    if (n > LIMITS.reciprocalSoftCap) cost += 15 * (n - LIMITS.reciprocalSoftCap);
  }
  for (const delta of balance.values()) cost += 0.8 * delta ** 2;
  return cost;
}

// Deterministic best-improvement local search over delivery warehouses only.
function planDeliveries(orders, warehouses) {
  const candidates = orders.map(order => [...warehouses.keys()].filter(id => {
    if (id === order.pickupId) return false;
    if (id === order.deliveryId) return true;
    const km = distanceKm(warehouses.get(order.pickupId), warehouses.get(id));
    return km >= LIMITS.shortKm && km <= LIMITS.hardMaxKm;
  }).sort());
  const assignment = orders.map(order => order.deliveryId);
  let best = assignmentCost(orders, assignment, warehouses);
  for (let pass = 0; pass < 60; pass++) {
    let improved = false;
    for (let index = 0; index < orders.length; index++) {
      const current = assignment[index];
      let chosen = current;
      for (const candidate of candidates[index]) {
        if (candidate === current) continue;
        assignment[index] = candidate;
        const cost = assignmentCost(orders, assignment, warehouses);
        if (cost < best - 1e-9) {
          best = cost;
          chosen = candidate;
          improved = true;
        }
      }
      assignment[index] = chosen;
    }
    if (!improved) break;
  }
  return assignment;
}

function summarize(orders, assignment, warehouses) {
  const pairCount = new Map();
  const inbound = new Map([...warehouses.keys()].map(id => [id, 0]));
  const buckets = { '<40': 0, '40-70': 0, '70-150': 0, '150-300': 0, '300-450': 0, '>450': 0 };
  orders.forEach((order, index) => {
    const deliveryId = assignment[index];
    const pair = `${warehouses.get(order.pickupId).code}>${warehouses.get(deliveryId).code}`;
    pairCount.set(pair, (pairCount.get(pair) ?? 0) + 1);
    inbound.set(deliveryId, inbound.get(deliveryId) + 1);
    const km = distanceKm(warehouses.get(order.pickupId), warehouses.get(deliveryId));
    const key = km < 40 ? '<40' : km < 70 ? '40-70' : km < 150 ? '70-150' : km < 300 ? '150-300' : km <= 450 ? '300-450' : '>450';
    buckets[key]++;
  });
  const counts = [...pairCount.values()];
  return {
    orders: orders.length,
    distinctPairs: pairCount.size,
    maxOrdersPerPair: Math.max(...counts),
    pairsWith3Plus: counts.filter(n => n >= 3).length,
    ordersSharingPair: counts.filter(n => n >= 2).reduce((sum, n) => sum + n, 0),
    straightLineKm: buckets,
    inboundMin: Math.min(...inbound.values()),
    inboundMax: Math.max(...inbound.values()),
    topPairs: [...pairCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
  };
}

const jsonFieldsByModel = new Map(Prisma.dmmf.datamodel.models.map(model =>
  [model.name, new Set(model.fields.filter(field => field.type === 'Json').map(field => field.name))]));

function copyScalars(modelName, row, omit) {
  const jsonFields = jsonFieldsByModel.get(modelName);
  const copy = {};
  for (const [key, value] of Object.entries(row)) {
    if (omit.includes(key)) continue;
    copy[key] = value === null && jsonFields.has(key) ? Prisma.DbNull : value;
  }
  return copy;
}

function revisedCode(code) {
  return `${code.replace(/-R\d+$/, '')}-R${REVISION}`;
}

function deliveryPayload(location) {
  return {
    id: location.id,
    name: location.name,
    latitude: location.latitude,
    longitude: location.longitude,
    has_forklift: location.hasForklift,
    province_code: location.provinceCode,
    province_name: location.provinceName,
    warehouse_role: location.warehouseRole,
    docking_time_sec: location.dockingTimeSec,
    operating_windows: location.operatingWindows,
    source_location_id: location.id,
    handling_sec_per_ton: location.handlingSecPerTon,
    max_vehicle_length_cm: location.maxVehicleLengthCm,
    warehouse_location_id: location.id,
    max_vehicle_payload_kg: location.maxVehiclePayloadKg,
    handling_sec_per_package: location.handlingSecPerPackage,
  };
}

async function loadPendingOrders(tx) {
  const orders = await tx.order.findMany({
    where: { orderNumber: { startsWith: 'RL100-' }, status: 'CONFIRMED' },
    orderBy: { orderNumber: 'asc' },
    include: {
      stops: true,
      items: true,
      packages: {
        include: {
          _count: { select: { allocations: true } },
          warehouseReceiptItems: { include: { receipt: true } },
        },
      },
      scheduleDemoOrder: true,
    },
  });
  for (const order of orders) {
    const pickup = order.stops.find(stop => stop.type === 'PICKUP');
    const delivery = order.stops.find(stop => stop.type === 'DELIVERY');
    if (order.stops.length !== 2 || !pickup?.locationId || !delivery?.locationId || order.hubRelayLocationId) {
      throw new Error(`Unexpected stops on ${order.orderNumber}`);
    }
    if (order.packages.length !== order.totalPackages || order.packages.some(pkg =>
      pkg.status !== 'READY' || pkg.currentTripId || pkg._count.allocations ||
      pkg.currentLocationId !== pickup.locationId || pkg.warehouseReceiptItems.length !== 1)) {
      throw new Error(`Packages of ${order.orderNumber} are no longer waiting at the pickup warehouse`);
    }
    order.pickupId = pickup.locationId;
    order.deliveryId = delivery.locationId;
  }
  return orders;
}

async function spreadDeliveries(tx) {
  await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(41240, 120)`;
  const activeJobs = await tx.optimizationJob.count({
    where: { status: { in: ['PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING'] } },
  });
  if (activeJobs) throw new Error(`Wait for ${activeJobs} active optimization job(s)`);

  const orders = await loadPendingOrders(tx);
  if (orders.length !== 120) throw new Error(`Expected 120 pending RL100 orders, found ${orders.length}`);
  const locationIds = [...new Set(orders.flatMap(order => [order.pickupId, order.deliveryId]))];
  const locations = await tx.location.findMany({
    where: { id: { in: locationIds }, active: true, type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true } },
  });
  if (locations.length !== locationIds.length) throw new Error('Some demo warehouses are inactive');
  const warehouses = new Map(locations.map(location =>
    [location.id, { ...location, branchId: location.managingBranchId }]));

  const before = summarize(orders, orders.map(order => order.deliveryId), warehouses);
  const assignment = planDeliveries(orders, warehouses);
  const after = summarize(orders, assignment, warehouses);
  const changes = orders
    .map((order, index) => ({ order, deliveryId: assignment[index] }))
    .filter(change => change.deliveryId !== change.order.deliveryId);
  if (!changes.length) return { before, after, changedOrders: 0 };

  const now = new Date();
  const newOrders = [], stops = [], items = [], packages = [], receipts = [], receiptItems = [], events = [];
  const confirmations = [], scheduleUpdates = [];
  for (const { order, deliveryId } of changes) {
    const destination = warehouses.get(deliveryId);
    const newOrderId = randomUUID();
    const itemMapping = new Map(order.items.map(item => [item.id, randomUUID()]));
    const packageMapping = {};

    newOrders.push({
      ...copyScalars('Order', order, [
        'id', 'createdAt', 'updatedAt', 'version', 'status', 'reviewStatus', 'submittedAt', 'reviewedAt',
        'reviewedByUserId', 'reviewNote', 'serviceConfirmedAt', 'stops', 'items', 'packages',
        'scheduleDemoOrder', 'pickupId', 'deliveryId',
      ]),
      id: newOrderId,
      status: 'DRAFT',
      createdAt: now,
    });
    confirmations.push({ id: newOrderId, source: order });
    for (const stop of order.stops) {
      const base = copyScalars('OrderStop', stop, ['id', 'orderId', 'createdAt']);
      stops.push(stop.type === 'DELIVERY'
        ? { ...base, orderId: newOrderId, locationId: destination.id, address: destination.address,
          latitude: destination.latitude, longitude: destination.longitude }
        : { ...base, orderId: newOrderId });
    }
    for (const item of order.items) {
      items.push({ ...copyScalars('OrderItem', item, ['id', 'orderId', 'createdAt']), id: itemMapping.get(item.id), orderId: newOrderId });
    }
    const receiptId = randomUUID();
    const sourceReceipt = order.packages[0].warehouseReceiptItems[0].receipt;
    receipts.push({
      id: receiptId,
      receiptNumber: `WR-${REVISION}0-${order.orderNumber}`,
      locationId: order.pickupId,
      receiptType: sourceReceipt.receiptType,
      status: 'DRAFT',
      handedOverByName: sourceReceipt.handedOverByName,
      receivedByUserId: sourceReceipt.receivedByUserId,
      receivedAt: sourceReceipt.receivedAt,
      notes: '[DEMO] RL100 - phân tán kho giao',
    });
    for (const pkg of order.packages) {
      const newPackageId = randomUUID();
      packageMapping[pkg.id] = newPackageId;
      if (!itemMapping.has(pkg.orderItemId)) throw new Error(`Package ${pkg.packageCode} has no order item`);
      packages.push({
        ...copyScalars('Package', pkg, ['id', 'orderId', 'orderItemId', 'packageCode', 'createdAt', 'updatedAt',
          'version', '_count', 'warehouseReceiptItems']),
        id: newPackageId,
        orderId: newOrderId,
        orderItemId: itemMapping.get(pkg.orderItemId),
        packageCode: revisedCode(pkg.packageCode),
      });
      const receiptItem = pkg.warehouseReceiptItems[0];
      receiptItems.push({
        ...copyScalars('WarehouseReceiptItem', receiptItem, ['id', 'receiptId', 'packageId', 'createdAt', 'receipt']),
        receiptId,
        packageId: newPackageId,
      });
    }
    events.push({
      orderId: newOrderId,
      eventType: 'DEMO_ORDER_REVISED',
      fromStatus: 'DRAFT',
      toStatus: 'CONFIRMED',
      payload: {
        reason: REASON,
        number: order.orderNumber,
        oldId: order.id,
        newId: newOrderId,
        previousPickup: warehouses.get(order.pickupId).code,
        previousDelivery: warehouses.get(order.deliveryId).code,
        newPickup: warehouses.get(order.pickupId).code,
        newDelivery: destination.code,
        packageMapping,
      },
    });
    if (order.scheduleDemoOrder) {
      const payload = order.scheduleDemoOrder.payload;
      const payloadItems = payload.items.map(item => {
        if (!packageMapping[item.id] || !itemMapping.has(item.order_item_id)) {
          throw new Error(`Schedule snapshot of ${order.orderNumber} differs from its packages`);
        }
        return { ...item, id: packageMapping[item.id], order_id: newOrderId, order_item_id: itemMapping.get(item.order_item_id) };
      });
      scheduleUpdates.push({
        oldOrderId: order.id,
        orderId: newOrderId,
        payload: { ...payload, id: newOrderId, items: payloadItems, delivery_location: deliveryPayload(destination) },
      });
    }
  }

  const oldIds = changes.map(change => change.order.id);
  for (const { order } of changes) {
    await tx.order.update({
      where: { id: order.id, version: order.version },
      data: { orderNumber: `${HISTORY_PREFIX}${order.orderNumber}`, status: 'CANCELLED', version: { increment: 1 } },
    });
  }
  await tx.package.updateMany({ where: { orderId: { in: oldIds }, status: 'READY' }, data: { status: 'CANCELLED' } });
  await tx.order.createMany({ data: newOrders });
  await tx.orderStop.createMany({ data: stops });
  await tx.orderItem.createMany({ data: items });
  await tx.package.createMany({ data: packages });
  await tx.warehouseReceipt.createMany({ data: receipts });
  await tx.warehouseReceiptItem.createMany({ data: receiptItems });
  await tx.warehouseReceipt.updateMany({ where: { id: { in: receipts.map(receipt => receipt.id) } }, data: { status: 'CONFIRMED' } });
  for (const { id, source } of confirmations) {
    await tx.order.update({
      where: { id },
      data: {
        status: 'CONFIRMED', reviewStatus: source.reviewStatus, submittedAt: source.submittedAt,
        reviewedAt: source.reviewedAt, reviewedByUserId: source.reviewedByUserId,
        reviewNote: source.reviewNote, serviceConfirmedAt: source.serviceConfirmedAt,
      },
    });
  }
  await tx.orderEvent.createMany({ data: events });
  for (const update of scheduleUpdates) {
    await tx.scheduleDemoOrder.update({
      where: { orderId: update.oldOrderId },
      data: { orderId: update.orderId, payload: update.payload },
    });
  }

  const addedRoutes = await ensureServiceRoutes(tx, changes.map(change => [change.order.pickupId, change.deliveryId]));
  await verify(tx, orders, assignment, warehouses);
  return { before, after, changedOrders: changes.length, addedRoutes };
}

function routeIsActive(at) {
  return {
    active: true,
    effectiveFrom: { lte: at },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
  };
}

async function ensureServiceRoutes(tx, pairs) {
  const now = new Date();
  const routes = await tx.warehouseServiceRoute.findMany({
    where: routeIsActive(now),
    select: { sourceLocationId: true, destinationLocationId: true },
  });
  const existing = new Set(routes.map(route => `${route.sourceLocationId}>${route.destinationLocationId}`));
  const missing = [...new Set(pairs.map(([source, destination]) => `${source}>${destination}`))]
    .filter(key => !existing.has(key))
    .map(key => {
      const [sourceLocationId, destinationLocationId] = key.split('>');
      return { sourceLocationId, destinationLocationId, active: true, effectiveFrom: ROUTE_EFFECTIVE_FROM, effectiveTo: null };
    });
  if (missing.length) await tx.warehouseServiceRoute.createMany({ data: missing });
  return missing.length;
}

async function verify(tx, plannedOrders, assignment, warehouses) {
  const expected = new Map(plannedOrders.map((order, index) => [order.orderNumber, {
    pickupId: order.pickupId, deliveryId: assignment[index], packages: order.packages.length,
  }]));
  const current = await loadPendingOrders(tx);
  if (current.length !== expected.size) throw new Error('Pending order count changed during the revision');
  const now = new Date();
  const routes = await tx.warehouseServiceRoute.findMany({ where: routeIsActive(now), select: { sourceLocationId: true, destinationLocationId: true } });
  const routeKeys = new Set(routes.map(route => `${route.sourceLocationId}>${route.destinationLocationId}`));
  for (const order of current) {
    const plan = expected.get(order.orderNumber);
    if (!plan || plan.pickupId !== order.pickupId || plan.deliveryId !== order.deliveryId || plan.packages !== order.packages.length) {
      throw new Error(`Verification failed for ${order.orderNumber}`);
    }
    if (!routeKeys.has(`${order.pickupId}>${order.deliveryId}`)) throw new Error(`Missing service route for ${order.orderNumber}`);
    if (order.packages.some(pkg => pkg.warehouseReceiptItems[0].receipt.status !== 'CONFIRMED')) {
      throw new Error(`Unconfirmed receipt on ${order.orderNumber}`);
    }
    if (!warehouses.has(order.deliveryId)) throw new Error(`Unknown destination on ${order.orderNumber}`);
  }
  const snapshotRows = await tx.scheduleDemoOrder.findMany({ select: { orderId: true, payload: true, order: { select: { status: true } } } });
  if (snapshotRows.some(row => row.payload.id !== row.orderId || row.order.status !== 'CONFIRMED')) {
    throw new Error('schedule_demo_orders points to a cancelled or mismatched order');
  }
}

class RehearsalRollback extends Error {
  constructor(report) {
    super('Rehearsal rolled back');
    this.report = report;
  }
}

if (require.main === module) {
  const db = new PrismaClient();
  const apply = process.argv.includes('--apply');
  db.$transaction(async tx => {
    const report = await spreadDeliveries(tx);
    if (!apply) throw new RehearsalRollback(report);
    return report;
  }, { timeout: 300_000, maxWait: 15_000, isolationLevel: 'Serializable' })
    .then(report => console.log(JSON.stringify({ applied: true, ...report }, null, 2)))
    .catch(error => {
      if (error instanceof RehearsalRollback) {
        console.log(JSON.stringify({ applied: false, rolledBack: true, ...error.report }, null, 2));
        return;
      }
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
}

module.exports = { planDeliveries, summarize, distanceKm, LIMITS };
