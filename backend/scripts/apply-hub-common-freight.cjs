const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');

// Run from backend/ or /app in the backend container. A run without --apply is read-only.
const fromBackend = createRequire(resolve('package.json'));
const { Prisma, PrismaClient } = fromBackend('@prisma/client');
const { Logger } = fromBackend('@nestjs/common');
const { calculateFreight, networkFreightLeg, networkFreightPolicyId, readFreightTariff } = fromBackend('./dist/src/hub/freight-tariff');
const { hubOrderWhere } = fromBackend('./dist/src/orders/hub-order-mode');
const { hasOptionalTopLoadProtection, TOP_LOAD_PROTECTION_CHARGE } = fromBackend('./dist/src/orders/top-load-protection');
const { OutboxService } = fromBackend('./dist/src/common/services/outbox.service');
Logger.overrideLogger(['error', 'warn']);
const db = new PrismaClient();
const outbox = new OutboxService(db);
const apply = process.argv.includes('--apply');
const file = process.argv.slice(2).find(argument => !argument.startsWith('--'));
const eligible = {
  ...hubOrderWhere, status: { in: ['DRAFT', 'CONFIRMED'] }, packageDataStatus: 'COMPLETE',
  hubEstimatedAmountVnd: null, hubFinalAmountVnd: null, hubPaidAt: null, hubCancelReason: null,
  hubTariffSnapshot: { equals: Prisma.AnyNull }, hubIntakeReview: { equals: Prisma.AnyNull }, totalAmount: 0,
  StopTask: { none: {} }, items: { none: { allocations: { some: {} } } },
};
const custody = locationId => ({ result: 'RECEIVED', condition: 'GOOD',
  receipt: { locationId, receiptType: 'FROM_SHIPPER', status: 'CONFIRMED' } });

async function loadPolicy(tx) {
  const now = new Date();
  const routes = await tx.warehouseServiceRoute.findMany({ where: { active: true, effectiveFrom: { lte: now },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }, include: { sourceLocation: true, destinationLocation: true } });
  const existing = await tx.hubFreightPolicy.findUnique({ where: { id: networkFreightPolicyId } });
  if (existing) return { policy: existing, routes };
  assert.ok(file, 'A Valhalla route distance export is required to initialize the policy.');
  const distances = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const dataById = new Map(distances.map(entry => [entry.id, entry]));
  assert.equal(dataById.size, routes.length, 'Distance export and active route catalog differ.');
  const distanceByRoute = Object.fromEntries(routes.map(route => {
    const row = dataById.get(route.id);
    const a = route.sourceLocation, b = route.destinationLocation;
    assert.ok(row && Number.isSafeInteger(row.meters) && row.meters > 0, `Missing Valhalla distance for ${a.code} → ${b.code}`);
    assert.deepEqual(row.points, [a.longitude, a.latitude, b.longitude, b.latitude].map(Number));
    return [route.id, row.meters];
  }));
  const referenceRoute = routes.find(route => route.sourceLocation.code === 'WH-DNI-01' && route.destinationLocation.code === 'WH-CTO-01');
  const reference = readFreightTariff(referenceRoute?.freightTariff ?? null);
  assert.ok(reference, 'The approved Amata → Cần Thơ costing reference is missing.');
  const policy = { id: networkFreightPolicyId, version: 1, rule: {
    referenceTripNumber: reference.referenceTripNumber, referenceRevision: reference.referenceRevision,
    referenceDistanceMeters: distanceByRoute[referenceRoute.id], operatingCostVnd: reference.operatingCostVnd,
    referenceLoadKg: reference.referenceLoadKg, volumetricKgPerM3: reference.volumetricKgPerM3,
    minimumVnd: reference.minimumVnd, marginPercent: 10, distanceProvider: 'VALHALLA', distanceByRoute,
  } };
  if (apply) {
    const oldTariffs = await tx.warehouseServiceRoute.findMany({ where: { freightTariff: { not: Prisma.AnyNull } }, select: { id: true, freightTariff: true } });
    await tx.hubFreightPolicy.create({ data: policy });
    await tx.warehouseServiceRoute.updateMany({ where: { freightTariff: { not: Prisma.AnyNull } }, data: { freightTariff: Prisma.DbNull } });
    await tx.auditLog.create({ data: { entityType: 'HubFreightPolicy', entityId: policy.id,
      action: 'HUB_COMMON_FREIGHT_ENABLED', performedBy: 'codex', changeSummary: { retiredRouteTariffs: oldTariffs, policyVersion: policy.version } } });
  }
  return { policy, routes };
}

async function priceOrder(tx, id, policy, routes) {
  if (apply) await tx.$queryRaw`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
  const order = await tx.order.findFirst({ where: { id, ...eligible }, include: {
    stops: true, charges: { where: { chargeType: TOP_LOAD_PROTECTION_CHARGE, status: { in: ['DRAFT', 'CONFIRMED'] } } },
  } });
  if (!order) return { skipped: 'changed' };
  const source = order.stops.find(stop => stop.type === 'PICKUP')?.locationId;
  const destination = order.stops.find(stop => stop.type === 'DELIVERY')?.locationId;
  const points = order.hubRelayLocationId ? [source, order.hubRelayLocationId, destination] : [source, destination];
  const legs = points.slice(1).map((end, index) => {
    const matching = routes.filter(route => route.sourceLocationId === points[index] && route.destinationLocationId === end);
    return matching.length === 1 ? networkFreightLeg(policy, matching[0].id) : null;
  });
  if (legs.some(leg => !leg)) return { skipped: 'route' };
  const packages = await tx.package.findMany({ where: { orderId: id, status: { not: 'CANCELLED' } },
    include: { warehouseReceiptItems: { where: custody(source), take: 1 } } });
  const declared = packages.map(pkg => ({ lengthMm: pkg.declaredLengthMm, widthMm: pkg.declaredWidthMm,
    heightMm: pkg.declaredHeightMm, weightG: pkg.declaredWeightG }));
  if (!packages.length || declared.some(p => !p.lengthMm || !p.widthMm || !p.heightMm || !p.weightG)) return { skipped: 'declared' };
  const estimate = calculateFreight(legs, declared, Number(order.charges[0]?.amount ?? 0));
  const received = order.status === 'CONFIRMED' && order.reviewStatus === 'APPROVED' && order.serviceConfirmedAt &&
    packages.every(pkg => pkg.status === 'READY' && pkg.measurementSource === 'WAREHOUSE_MEASURED' && pkg.cargoKind !== 'FROZEN' &&
      pkg.currentLocationId === source && !pkg.currentTripId && pkg.warehouseReceiptItems.length > 0);
  const finalCharge = hasOptionalTopLoadProtection([{ packages }]) ? order.charges.find(charge => charge.status === 'CONFIRMED') : null;
  const final = received ? calculateFreight(legs, packages, Number(finalCharge?.amount ?? 0)) : null;
  if (apply) {
    const orderWithQuote = await tx.order.update({ where: { id }, data: { hubEstimatedAmountVnd: estimate,
      ...(order.reviewStatus === 'APPROVED' ? { hubTariffSnapshot: legs } : {}),
      ...(final == null ? {} : { hubFinalAmountVnd: final, totalAmount: final }), version: { increment: 1 } } });
    await tx.orderEvent.create({ data: { orderId: id, eventType: 'HUB_COMMON_FREIGHT_APPLIED', toStatus: order.status,
      payload: { policyVersion: policy.version, estimatedAmountVnd: estimate, finalAmountVnd: final, auditBranchIds: [order.branchId] } } });
    await outbox.enqueue({ aggregateType: 'Order', aggregateId: id, aggregateVersion: orderWithQuote.version,
      eventType: 'HUB_ORDER_UPDATED', payload: { orderId: id, customerId: order.customerId, locationIds: points } }, tx);
  }
  return { code: order.orderNumber, estimate, final };
}

async function run() {
  const { policy, routes } = await db.$transaction(loadPolicy, { isolationLevel: 'Serializable', timeout: 15000 });
  const orders = await db.order.findMany({ where: eligible, select: { id: true } });
  let estimated = 0, final = 0;
  const skipped = {};
  let index = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (index < orders.length) {
      const order = orders[index++];
      const result = await db.$transaction(tx => priceOrder(tx, order.id, policy, routes), { timeout: 10000 });
      if (result.skipped) { skipped[result.skipped] = (skipped[result.skipped] ?? 0) + 1; continue; }
      estimated++;
      if (result.final != null) final++;
      if (result.code === process.env.TMS_FREIGHT_VERIFY_ORDER_NUMBER) console.log(JSON.stringify(result));
    }
  }));
  console.log(JSON.stringify({ apply, policyVersion: policy.version, routes: routes.length, estimated, final, skipped }));
}

run().catch(error => { console.error(error.code ?? error.message); process.exitCode = 1; }).finally(() => db.$disconnect());
