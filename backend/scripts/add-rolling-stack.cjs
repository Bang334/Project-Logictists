// Run from the repo root with Get-Content -Raw -Encoding utf8 backend/scripts/add-rolling-stack.cjs
// piped to docker compose exec -T backend node - (append --apply to persist).
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');

const eventType = 'DEMO_STACK_PACKAGES_ADDED';
const markers = [100, 120].map(n => `[DEMO] Bộ ${n} đơn · 10 kho · 8 xe/tài xế (rolling_100)`);
const db = new PrismaClient();
const rehearsal = new Error('Rehearsal');

function layers(packages) {
  const bases = packages.filter(p =>
    p.cargoKind === 'STANDARD' && !p.noTopLoadRequested && p.heightMm <= 1550 &&
    p.weightG >= 14000n && !p.requiresLiftEquipment && !p.requiredTemperature &&
    !p.cargoGroup && !p.incompatibleCargoGroups.length
  ).sort((a, b) => Number(b.weightG - a.weightG));
  const additions = [];
  for (const base of bases.slice(0, 2)) {
    // Keep the same footprint. Reserve part of the base limit for a third tier.
    const capacity = Math.min(Number(base.weightG) * 0.3, base.maxTopLoadG ?? Infinity);
    const middleKg = Math.min(24, Math.floor(capacity * 0.8 / 1000));
    if (middleKg < 3) continue;
    additions.push({ base, kg: middleKg, heightMm: 240 });
    if (additions.length === 1 && middleKg >= 8 && base.heightMm <= 1350) {
      additions.push({ base, kg: Math.floor(middleKg / 4), heightMm: 160 });
    }
  }
  return additions;
}

async function run(tx) {
  const orders = await tx.order.findMany({
    where: { orderNumber: { startsWith: 'RL100-' }, notes: { in: markers } },
    orderBy: { orderNumber: 'asc' },
    include: {
      packages: { orderBy: { packageCode: 'asc' }, include: { _count: { select: { allocations: true } } } },
      events: { where: { eventType }, select: { id: true } },
    },
  });
  if (orders.length !== 120) throw new Error('Expected 120 RL100 demo orders');
  const targets = orders.filter(o => !o.events.length && o.totalWeightKg <= 500);
  if (!targets.length) return { added: 0 };
  if (targets.length !== 74 || orders.reduce((n, o) => n + o.packages.length, 0) !== 410) {
    throw new Error('Expected the original RL100 demo with 410 packages and 74 light orders');
  }
  if (await tx.optimizationJob.count({ where: { status: { in: ['RUNNING', 'PENDING', 'QUEUED'] } } })) {
    throw new Error('Wait for active optimization jobs');
  }
  const now = new Date();
  const receipts = new Map();
  const lines = [], boxes = [], received = [], events = [];
  for (const o of targets) {
    const locationId = o.packages[0]?.currentLocationId;
    if (!locationId || o.status !== 'CONFIRMED' || o.totalPackages !== o.packages.length ||
        o.packages.some(p => p.measurementSource !== 'DEMO' || p.status !== 'READY' ||
          p.currentTripId || p._count.allocations || p.currentLocationId !== locationId ||
          p.packageCode.includes('-STACK-'))) throw new Error('Unexpected state ' + o.orderNumber);
    const added = layers(o.packages);
    if (!added.length) throw new Error('No suitable support on ' + o.orderNumber);
    if (!receipts.has(locationId)) {
      receipts.set(locationId, {
        id: randomUUID(), receiptNumber: 'WR-RL100-STACK-' + (receipts.size + 1),
        locationId, receiptType: 'FROM_SHIPPER', status: 'DRAFT', receivedAt: now,
        receivedByUserId: o.packages[0].measuredByUserId, notes: '[DEMO] Kiện nhẹ bổ sung RL100',
      });
    }
    const receipt = receipts.get(locationId);
    const codes = [];
    let weight = 0, volume = 0;
    for (const { base, kg, heightMm } of added) {
      const { lengthMm, widthMm } = base;
      const orderItemId = randomUUID(), id = randomUUID();
      const packageCode = o.orderNumber + '-STACK-' + (codes.length + 1);
      const weightG = BigInt(kg * 1000);
      const volumeM3 = lengthMm * widthMm * heightMm / 1e9;
      codes.push(packageCode);
      weight += kg;
      volume += volumeM3;
      lines.push({ id: orderItemId, orderId: o.id, description: '[DEMO] Kiện phụ kiện nhẹ',
        quantity: 1, weightKg: kg, lengthCm: lengthMm / 10, widthCm: widthMm / 10,
        heightCm: heightMm / 10, volumeM3 });
      boxes.push({ id, orderId: o.id, orderItemId, packageCode, lengthMm, widthMm, heightMm, weightG,
        cargoKind: 'STANDARD', allowUpperTier: true, maxTopLoadG: kg * 300,
        allowedOrientations: base.allowedOrientations ?? undefined, measurementSource: 'DEMO',
        measuredAt: now, measuredByUserId: receipt.receivedByUserId, status: 'READY',
        currentLocationId: locationId, positionObservedAt: now, arrivedAtPickupPointAt: now });
      received.push({ receiptId: receipt.id, packageId: id, result: 'RECEIVED', condition: 'GOOD',
        measuredLengthMm: lengthMm, measuredWidthMm: widthMm, measuredHeightMm: heightMm,
        measuredWeightG: weightG });
    }
    await tx.order.update({ where: { id: o.id, version: o.version }, data: {
      totalWeightKg: { increment: weight }, totalVolumeM3: { increment: volume },
      totalPackages: { increment: codes.length }, version: { increment: 1 },
    } });
    events.push({ orderId: o.id, eventType, payload: { codes, addedKg: weight, addedM3: volume } });
  }
  await tx.orderItem.createMany({ data: lines });
  await tx.package.createMany({ data: boxes });
  await tx.warehouseReceipt.createMany({ data: [...receipts.values()] });
  await tx.warehouseReceiptItem.createMany({ data: received });
  await tx.warehouseReceipt.updateMany({ where: { id: { in: [...receipts.values()].map(r => r.id) } },
    data: { status: 'CONFIRMED' } });
  await tx.orderEvent.createMany({ data: events });
  return { changed: events.length, added: boxes.length, receipts: receipts.size };
}

const apply = process.argv.includes('--apply');
db.$transaction(async tx => {
  const report = await run(tx);
  if (!apply) {
    console.log('Dry run', report);
    throw rehearsal;
  }
  return report;
}, { isolationLevel: 'Serializable', timeout: 90000 })
  .then(report => console.log('Committed', report))
  .catch(error => {
    if (error === rehearsal) return console.log('Rolled back');
    console.error(error.code, error.message.split('\n').slice(-3).join('\n'));
    process.exitCode = 1;
  }).finally(() => db.$disconnect());
