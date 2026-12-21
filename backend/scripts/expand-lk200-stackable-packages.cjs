// Run from repo root:
// Dry run: Get-Content -Raw -Encoding utf8 backend/scripts/expand-lk200-stackable-packages.cjs | docker exec -i project-logictists-backend-1 node -
// Apply:   Get-Content -Raw -Encoding utf8 backend/scripts/expand-lk200-stackable-packages.cjs | docker exec -i project-logictists-backend-1 node - --apply
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');

const EVENT_TYPE = 'DEMO_LK200_STACK_PACKAGES_ADDED';
const REHEARSAL = new Error('DryRunRollback');
const db = new PrismaClient();

function scaleHeightMm(heightMm) {
  if (heightMm <= 1350) return heightMm;
  const heightCm = Math.round(heightMm / 10);
  const newHeightCm = 105 + ((heightCm - 135) % 31);
  return newHeightCm * 10;
}

function roundToHalfKgGrams(kg) {
  const grams = Math.max(500, Math.round(kg * 2) * 500);
  return BigInt(grams);
}

function buildExtraSpecs(order, orderIdx) {
  const bases = order.packages
    .filter((p) => p.cargoKind === 'STANDARD' && !p.noTopLoadRequested)
    .sort((a, b) => a.packageCode.localeCompare(b.packageCode));

  const variant = orderIdx % 3;
  const specs = [];

  if (bases.length > 0) {
    const minCapKg = Math.min(
      ...bases.map((b) => {
        const pctCap = (Number(b.weightG) * 0.3) / 1000;
        const explicitCap = b.maxTopLoadG != null ? b.maxTopLoadG / 1000 : Infinity;
        return Math.min(pctCap, explicitCap);
      }),
    );
    const budgetKg = Math.min(45.0, Math.max(12.0, minCapKg * 0.85));

    const layouts = [
      // 4 cartons: two 2-tier pairs
      [
        { l: 550, w: 420, h: 340, frac: 0.38, upperOfPrev: false },
        { l: 420, w: 320, h: 240, frac: 0.10, upperOfPrev: true },
        { l: 500, w: 380, h: 300, frac: 0.32, upperOfPrev: false },
        { l: 380, w: 280, h: 220, frac: 0.08, upperOfPrev: true },
      ],
      // 5 cartons: two 2-tier pairs + 1 extra small carton
      [
        { l: 550, w: 420, h: 340, frac: 0.32, upperOfPrev: false },
        { l: 420, w: 320, h: 240, frac: 0.08, upperOfPrev: true },
        { l: 480, w: 360, h: 300, frac: 0.28, upperOfPrev: false },
        { l: 360, w: 280, h: 200, frac: 0.07, upperOfPrev: true },
        { l: 450, w: 340, h: 260, frac: 0.18, upperOfPrev: false },
      ],
      // 6 cartons: three 2-tier pairs
      [
        { l: 520, w: 400, h: 320, frac: 0.30, upperOfPrev: false },
        { l: 400, w: 300, h: 220, frac: 0.08, upperOfPrev: true },
        { l: 480, w: 360, h: 280, frac: 0.24, upperOfPrev: false },
        { l: 360, w: 280, h: 200, frac: 0.06, upperOfPrev: true },
        { l: 440, w: 340, h: 260, frac: 0.16, upperOfPrev: false },
        { l: 340, w: 260, h: 180, frac: 0.04, upperOfPrev: true },
      ],
    ];

    for (const entry of layouts[variant]) {
      let weightG = roundToHalfKgGrams(budgetKg * entry.frac);
      if (entry.upperOfPrev && specs.length > 0) {
        const prevMaxTopG = BigInt(Math.floor(Number(specs[specs.length - 1].weightG) * 0.28));
        const clampedG = BigInt(Math.max(500, Math.floor(Number(prevMaxTopG) / 500) * 500));
        if (weightG > clampedG) weightG = clampedG;
      }
      specs.push({
        lengthMm: entry.l,
        widthMm: entry.w,
        heightMm: entry.h,
        weightG,
      });
    }
  } else {
    // Orders without a stackable STANDARD base get 1 compact 46x36x40 base (50 kg, 15 kg max top load)
    // plus 3-4 tiny cartons totaling <= 14 kg so 3-tier self-stacking always fits cleanly.
    specs.push({ lengthMm: 460, widthMm: 360, heightMm: 400, weightG: 50000n });
    specs.push({ lengthMm: 440, widthMm: 340, heightMm: 280, weightG: 8000n });
    specs.push({ lengthMm: 360, widthMm: 280, heightMm: 200, weightG: 2000n });
    specs.push({ lengthMm: 400, widthMm: 300, heightMm: 240, weightG: 3000n });
    if (variant !== 0) {
      specs.push({ lengthMm: 340, widthMm: 260, heightMm: 180, weightG: 1000n });
    }
  }

  return specs;
}

async function run(tx) {
  const activeJobs = await tx.optimizationJob.count({
    where: { status: { in: ['PENDING', 'RUNNING', 'RETRYING', 'CANCEL_REQUESTED'] } },
  });
  if (activeJobs > 0) {
    throw new Error(`Wait for ${activeJobs} active optimization job(s) to finish first.`);
  }

  const orders = await tx.order.findMany({
    where: { orderNumber: { startsWith: 'LK200-' } },
    orderBy: { orderNumber: 'asc' },
    include: {
      stops: { orderBy: { sequence: 'asc' } },
      items: true,
      packages: {
        orderBy: { packageCode: 'asc' },
        include: {
          warehouseReceiptItems: {
            include: { receipt: { select: { id: true, status: true, receiptType: true } } },
          },
          _count: { select: { allocations: true, StopTask: true, loadPlacements: true } },
        },
      },
      events: { where: { eventType: EVENT_TYPE }, select: { id: true } },
    },
  });

  if (orders.length === 0) {
    throw new Error('No LK200-* orders found in database.');
  }

  const targets = orders.filter((o) => o.events.length === 0);
  if (targets.length === 0) {
    return { skipped: orders.length, updatedOrders: 0, addedPackages: 0 };
  }

  const now = new Date();
  const receipts = new Map();
  const pkgUpdates = [];
  const itemUpdates = [];
  const orderUpdates = [];
  const newOrderItems = [];
  const newPackages = [];
  const newReceiptItems = [];
  const newEvents = [];

  for (let idx = 0; idx < targets.length; idx++) {
    const order = targets[idx];
    if (order.status !== 'CONFIRMED' || order.packageDataStatus !== 'COMPLETE') {
      throw new Error(`Order ${order.orderNumber} is not CONFIRMED/COMPLETE.`);
    }

    const pickupStop = order.stops.find((s) => s.type === 'PICKUP');
    if (!pickupStop?.locationId) {
      throw new Error(`Order ${order.orderNumber} missing pickup locationId.`);
    }

    const confirmedReceiptItem = order.packages
      .flatMap((p) => p.warehouseReceiptItems)
      .find((ri) => ri.receipt?.status === 'CONFIRMED' && ri.receipt?.receiptType === 'FROM_SHIPPER');
    if (!confirmedReceiptItem) {
      throw new Error(`Order ${order.orderNumber} missing confirmed FROM_SHIPPER warehouse receipt.`);
    }

    const measuredByUserId = order.packages[0]?.measuredByUserId ?? order.reviewedByUserId ?? null;
    if (!measuredByUserId) {
      throw new Error(`Order ${order.orderNumber} missing measuredByUserId for receipt.`);
    }

    if (!receipts.has(pickupStop.locationId)) {
      receipts.set(pickupStop.locationId, {
        id: randomUUID(),
        receiptNumber: `WR-LK200-STACK-${receipts.size + 1}-${Date.now()}`,
        locationId: pickupStop.locationId,
        receiptType: 'FROM_SHIPPER',
        status: 'DRAFT',
        receivedAt: now,
        receivedByUserId: measuredByUserId,
        notes: '[DEMO] Bổ sung kiện nhỏ xếp chồng 3D cho LK200',
      });
    }
    const receiptId = receipts.get(pickupStop.locationId).id;

    let totalWeightG = 0n;
    let totalVolumeMm3 = 0n;
    let totalPackages = 0;

    for (const pkg of order.packages) {
      if (pkg.status !== 'READY' || pkg._count.allocations || pkg._count.StopTask || pkg._count.loadPlacements) {
        throw new Error(`Package ${pkg.packageCode} is not clean READY/unallocated.`);
      }
      const nextHeightMm = scaleHeightMm(pkg.heightMm);
      if (nextHeightMm !== pkg.heightMm) {
        const nextVolumeM3 = (pkg.lengthMm * pkg.widthMm * nextHeightMm) / 1e9;
        pkgUpdates.push({ id: pkg.id, heightMm: nextHeightMm });
        if (pkg.orderItemId) {
          itemUpdates.push({
            id: pkg.orderItemId,
            heightCm: nextHeightMm / 10,
            volumeM3: nextVolumeM3,
          });
        }
      }
      totalWeightG += pkg.weightG;
      totalVolumeMm3 += BigInt(pkg.lengthMm) * BigInt(pkg.widthMm) * BigInt(nextHeightMm);
      totalPackages += 1;
    }

    const orderSuffix = order.orderNumber.replace('LK200-', '');
    const specs = buildExtraSpecs(order, idx);
    const addedCodes = [];

    for (let sIdx = 0; sIdx < specs.length; sIdx++) {
      const spec = specs[sIdx];
      const itemId = randomUUID();
      const pkgId = randomUUID();
      const code = `${order.orderNumber}-S${String(sIdx + 1).padStart(2, '0')}`;
      const lengthCm = spec.lengthMm / 10;
      const widthCm = spec.widthMm / 10;
      const heightCm = spec.heightMm / 10;
      const weightKg = Number(spec.weightG) / 1000;
      const volumeM3 = (spec.lengthMm * spec.widthMm * spec.heightMm) / 1e9;
      const maxTopLoadG = Math.floor(Number(spec.weightG) * 0.3);

      newOrderItems.push({
        id: itemId,
        orderId: order.id,
        description: `Kiện nhỏ ${orderSuffix}-S${sIdx + 1} (${lengthCm} × ${widthCm} × ${heightCm} cm)`,
        packageType: 'CARTON',
        quantity: 1,
        weightKg,
        lengthCm,
        widthCm,
        heightCm,
        volumeM3,
      });

      newPackages.push({
        id: pkgId,
        orderId: order.id,
        orderItemId: itemId,
        packageCode: code,
        declaredLengthMm: spec.lengthMm,
        declaredWidthMm: spec.widthMm,
        declaredHeightMm: spec.heightMm,
        declaredWeightG: spec.weightG,
        lengthMm: spec.lengthMm,
        widthMm: spec.widthMm,
        heightMm: spec.heightMm,
        weightG: spec.weightG,
        cargoKind: 'STANDARD',
        allowUpperTier: true,
        noTopLoadRequested: false,
        maxTopLoadG,
        measurementSource: 'DEMO',
        measuredAt: now,
        measuredByUserId,
        status: 'READY',
        currentLocationId: pickupStop.locationId,
        positionObservedAt: now,
      });

      newReceiptItems.push({
        id: randomUUID(),
        receiptId,
        packageId: pkgId,
        result: 'RECEIVED',
        condition: 'GOOD',
        measuredLengthMm: spec.lengthMm,
        measuredWidthMm: spec.widthMm,
        measuredHeightMm: spec.heightMm,
        measuredWeightG: spec.weightG,
      });

      addedCodes.push(code);
      totalWeightG += spec.weightG;
      totalVolumeMm3 += BigInt(spec.lengthMm) * BigInt(spec.widthMm) * BigInt(spec.heightMm);
      totalPackages += 1;
    }

    orderUpdates.push({
      id: order.id,
      expectedVersion: order.version,
      totalPackages,
      totalWeightKg: Number(totalWeightG) / 1000,
      totalVolumeM3: Number(totalVolumeMm3) / 1e9,
    });

    newEvents.push({
      orderId: order.id,
      eventType: EVENT_TYPE,
      fromStatus: order.status,
      toStatus: order.status,
      actorUserId: measuredByUserId,
      payload: {
        addedPackageCodes: addedCodes,
        totalPackages,
        totalWeightKg: Number(totalWeightG) / 1000,
      },
    });
  }

  if (pkgUpdates.length > 0) {
    await tx.$executeRaw`
      UPDATE packages AS p
      SET "heightMm" = u."heightMm", "declaredHeightMm" = u."heightMm", "updatedAt" = now()
      FROM jsonb_to_recordset(${JSON.stringify(pkgUpdates)}::jsonb) AS u(id text, "heightMm" int)
      WHERE p.id = u.id
    `;
  }
  if (itemUpdates.length > 0) {
    await tx.$executeRaw`
      UPDATE order_items AS oi
      SET "heightCm" = u."heightCm", "volumeM3" = u."volumeM3"
      FROM jsonb_to_recordset(${JSON.stringify(itemUpdates)}::jsonb) AS u(id text, "heightCm" double precision, "volumeM3" double precision)
      WHERE oi.id = u.id
    `;
  }
  if (orderUpdates.length > 0) {
    const updatedOrderCount = await tx.$executeRaw`
      UPDATE orders AS o
      SET "totalPackages" = u."totalPackages",
          "totalWeightKg" = u."totalWeightKg",
          "totalVolumeM3" = u."totalVolumeM3",
          version = o.version + 1,
          "updatedAt" = now()
      FROM jsonb_to_recordset(${JSON.stringify(orderUpdates)}::jsonb) AS u(
        id text, "expectedVersion" int, "totalPackages" int,
        "totalWeightKg" double precision, "totalVolumeM3" double precision
      )
      WHERE o.id = u.id AND o.version = u."expectedVersion"
    `;
    if (updatedOrderCount !== orderUpdates.length) {
      throw new Error(`Optimistic lock mismatch: updated ${updatedOrderCount} of ${orderUpdates.length} orders.`);
    }
  }

  await tx.orderItem.createMany({ data: newOrderItems });
  await tx.package.createMany({ data: newPackages });
  await tx.warehouseReceipt.createMany({ data: [...receipts.values()] });
  await tx.warehouseReceiptItem.createMany({ data: newReceiptItems });
  await tx.warehouseReceipt.updateMany({
    where: { id: { in: [...receipts.values()].map((r) => r.id) } },
    data: { status: 'CONFIRMED' },
  });
  await tx.orderEvent.createMany({ data: newEvents });

  return {
    updatedOrders: targets.length,
    heightAdjustedExistingPackages: pkgUpdates.length,
    addedPackages: newPackages.length,
    createdReceipts: receipts.size,
    totalLk200PackagesAfter:
      targets.reduce((sum, o) => sum + o.packages.length, 0) + newPackages.length,
  };
}

const apply = process.argv.includes('--apply');
db.$transaction(
  async (tx) => {
    const report = await run(tx);
    if (!apply) {
      console.log('Dry run summary:', report);
      throw REHEARSAL;
    }
    return report;
  },
  { isolationLevel: 'Serializable', timeout: 120000 },
)
  .then((report) => console.log('Committed:', report))
  .catch((err) => {
    if (err === REHEARSAL) {
      console.log('Dry run rolled back cleanly.');
      return;
    }
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
