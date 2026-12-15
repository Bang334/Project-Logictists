const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { PrismaClient } = require('@prisma/client');
require('dotenv').config({ path: resolve(__dirname, '../.env'), quiet: true });

const SOURCE_PATH = resolve(
  __dirname,
  '../../optimizer/benchmarks/cases/rolling_500_orders_20_warehouses_30_crews.json',
);
const MARKER = '[DEMO] Bộ 500 đơn · 20 kho · 30 xe/tài xế (rolling_500)';
const SHIFT_REASON = '[ROLLING-500] Ca làm việc bộ dữ liệu 500 đơn · 20 kho · 30 xe/tài xế';
const EMP_DEPARTMENT = 'ROLL500-CREW';

const SHIFT_START = new Date('2026-12-15T00:00:00+07:00');
const SHIFT_END = new Date('2026-12-31T23:59:59+07:00');
const ROUTE_EFFECTIVE_FROM = new Date('2026-12-01T00:00:00.000Z');
const ORDERED_AT_ANCHOR_MS = new Date('2026-12-15T23:55:00+07:00').getTime();

class RehearsalRollback extends Error {
  constructor(report) {
    super('Rolling 500 DB replacement rehearsal rolled back');
    this.report = report;
  }
}

function loadAndValidateDataset() {
  const dataset = JSON.parse(readFileSync(SOURCE_PATH, 'utf8').replace(/^\uFEFF/, ''));
  const orders = dataset.orders;
  const vehicles = dataset.vehicles;
  const drivers = dataset.drivers;

  if (!Array.isArray(orders) || orders.length !== 500) {
    throw new Error(`Expected 500 orders, got ${orders?.length}`);
  }
  const allItems = orders.flatMap((order) => order.items || []);
  if (allItems.length !== 2542) {
    throw new Error(`Expected 2542 packages, got ${allItems.length}`);
  }
  if (new Set(orders.map((o) => o.id)).size !== 500) {
    throw new Error('Duplicate order.id in dataset');
  }
  if (new Set(orders.map((o) => o.order_number)).size !== 500) {
    throw new Error('Duplicate order_number in dataset');
  }
  if (new Set(allItems.map((i) => i.id)).size !== 2542) {
    throw new Error('Duplicate item.id in dataset');
  }

  const uniqueVehicles = new Map();
  for (const v of vehicles) {
    if (!uniqueVehicles.has(v.source_vehicle_id)) uniqueVehicles.set(v.source_vehicle_id, v);
  }
  const uniqueDrivers = new Map();
  for (const d of drivers) {
    if (!uniqueDrivers.has(d.source_driver_id)) uniqueDrivers.set(d.source_driver_id, d);
  }
  if (uniqueVehicles.size !== 30 || uniqueDrivers.size !== 30) {
    throw new Error(
      `Expected 30 vehicles & 30 drivers, got ${uniqueVehicles.size} / ${uniqueDrivers.size}`,
    );
  }

  const warehouseIds = new Set();
  const odPairs = new Map();
  for (const o of orders) {
    const pId = o.pickup_location?.warehouse_location_id;
    const dId = o.delivery_location?.warehouse_location_id;
    if (!pId || !dId || pId === dId) {
      throw new Error(`Invalid pickup/delivery warehouse on order ${o.order_number}`);
    }
    warehouseIds.add(pId);
    warehouseIds.add(dId);
    odPairs.set(`${pId}->${dId}`, { sourceLocationId: pId, destinationLocationId: dId });
  }
  for (const v of uniqueVehicles.values()) {
    if (!v.depot?.warehouse_location_id) {
      throw new Error(`Vehicle ${v.plate_number} missing depot.warehouse_location_id`);
    }
    warehouseIds.add(v.depot.warehouse_location_id);
  }

  return {
    orders,
    uniqueVehicles: [...uniqueVehicles.values()],
    uniqueDrivers: [...uniqueDrivers.values()],
    warehouseIds: [...warehouseIds],
    odPairs: [...odPairs.values()],
  };
}

async function replaceWithRolling500(tx) {
  await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(41240, 501)`;

  const { orders, uniqueVehicles, uniqueDrivers, warehouseIds, odPairs } =
    loadAndValidateDataset();

  const adminUser = await tx.user.findFirst({
    where: {
      active: true,
      roleScopes: { some: { active: true, role: { code: 'ADMIN', active: true } } },
    },
    select: { id: true, username: true },
  });
  if (!adminUser) throw new Error('No active ADMIN user found');

  const locations = await tx.location.findMany({
    where: {
      id: { in: warehouseIds },
      active: true,
      type: 'CENTRAL_WAREHOUSE',
      managingBranch: { active: true },
    },
    select: {
      id: true,
      code: true,
      name: true,
      address: true,
      latitude: true,
      longitude: true,
      managingBranchId: true,
    },
  });
  const locationById = new Map(locations.map((loc) => [loc.id, loc]));
  if (locations.length !== warehouseIds.length) {
    const missing = warehouseIds.filter((id) => !locationById.has(id));
    throw new Error(`Missing or inactive warehouses: ${missing.join(', ')}`);
  }

  const vehicleIds = uniqueVehicles.map((v) => v.source_vehicle_id);
  const driverIds = uniqueDrivers.map((d) => d.source_driver_id);

  const dbVehicles = await tx.vehicle.findMany({
    where: { id: { in: vehicleIds } },
    select: { id: true, plateNumber: true, homeBranchId: true, homeDepotLocationId: true },
  });
  if (dbVehicles.length !== 30) {
    throw new Error(`Expected 30 matching DB vehicles, found ${dbVehicles.length}`);
  }

  const dbDrivers = await tx.driver.findMany({
    where: { id: { in: driverIds } },
    include: {
      homeLocation: {
        select: { id: true, address: true, latitude: true, longitude: true },
      },
      user: { select: { id: true, active: true, role: true } },
    },
  });
  if (dbDrivers.length !== 30) {
    throw new Error(`Expected 30 matching DB drivers, found ${dbDrivers.length}`);
  }
  const dbDriverById = new Map(dbDrivers.map((d) => [d.id, d]));

  // Verify none of the 30 target vehicles/drivers are locked by active reservations/trips
  const lockedRes = await tx.resourceReservation.count({
    where: {
      status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] },
      OR: [{ vehicleId: { in: vehicleIds } }, { driverId: { in: driverIds } }],
    },
  });
  if (lockedRes > 0) {
    throw new Error(`Found ${lockedRes} active reservations locking rolling_500 crews`);
  }

  // 1. Respect immutable DB triggers (receipts, driver_package_proofs, execution_events):
  //    cancel all prior pending/confirmed orders so only the new 500 rolling orders are eligible,
  //    replace schedule_demo_orders, and clear stale optimization jobs/results & unreserved shifts.
  const priorPendingOrders = await tx.order.findMany({
    where: {
      id: { notIn: orders.map((o) => o.id) },
      status: { in: ['DRAFT', 'CONFIRMED', 'ASSIGNED'] },
    },
    select: { id: true },
  });
  const priorPendingOrderIds = priorPendingOrders.map((o) => o.id);
  let cancelledPriorOrdersCount = 0;
  let cancelledPriorPackagesCount = 0;
  if (priorPendingOrderIds.length > 0) {
    const updOrders = await tx.order.updateMany({
      where: { id: { in: priorPendingOrderIds } },
      data: { status: 'CANCELLED' },
    });
    cancelledPriorOrdersCount = updOrders.count;

    const updPkgs = await tx.package.updateMany({
      where: {
        orderId: { in: priorPendingOrderIds },
        status: { in: ['DRAFT', 'READY', 'ALLOCATED'] },
      },
      data: { status: 'CANCELLED' },
    });
    cancelledPriorPackagesCount = updPkgs.count;
  }

  // If re-running idempotently for the same 500 rolling IDs (without confirmed receipts yet), guard cleanly:
  const alreadyPresentOrders = await tx.order.count({
    where: { id: { in: orders.map((o) => o.id) } },
  });
  if (alreadyPresentOrders > 0) {
    throw new Error(
      `Found ${alreadyPresentOrders} rolling_500 orders already in DB; aborting to stay non-destructive.`,
    );
  }

  await tx.scheduleDemoOrder.deleteMany({});
  await tx.optimizationJob.updateMany({
    where: {
      status: { in: ['PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING', 'SUCCEEDED', 'PARTIAL'] },
    },
    data: { status: 'CANCELLED', completedAt: new Date() },
  });

  // Clear old shifts only for drivers NOT currently bound by an ACTIVE/HELD reservation
  const reservedDriverRows = await tx.resourceReservation.findMany({
    where: {
      driverId: { not: null },
      status: { in: ['HELD', 'ACTIVE'] },
    },
    select: { driverId: true },
  });
  const reservedDriverIds = [
    ...new Set(reservedDriverRows.map((r) => r.driverId).filter(Boolean)),
  ];
  await tx.driverPresenceConfirmation.deleteMany({
    where: reservedDriverIds.length ? { shift: { driverId: { notIn: reservedDriverIds } } } : {},
  });
  await tx.driverShift.deleteMany({
    where: reservedDriverIds.length ? { driverId: { notIn: reservedDriverIds } } : {},
  });

  // 2. Sync 30 rolling vehicles (exact warehouse presence coordinates) and clear presence on non-rolling vehicles.
  await tx.vehicle.updateMany({
    where: { id: { notIn: vehicleIds } },
    data: {
      warehousePresenceLocationId: null,
      warehousePresentSince: null,
    },
  });

  for (const jv of uniqueVehicles) {
    const depotId = jv.depot.warehouse_location_id;
    const depot = locationById.get(depotId);
    if (!depot) throw new Error(`Missing depot ${depotId}`);
    await tx.vehicle.update({
      where: { id: jv.source_vehicle_id },
      data: {
        status: 'AVAILABLE',
        homeBranchId: jv.crew_branch_id,
        homeDepotLocationId: depot.id,
        warehousePresenceLocationId: depot.id,
        warehousePresentSince: SHIFT_START,
        currentLatitude: depot.latitude,
        currentLongitude: depot.longitude,
        lastLocationAt: SHIFT_START,
      },
    });
  }

  // 3. Ensure 30 rolling drivers have matching Employee records, allowsOvernight, and ACTIVE DriverShift covering 15/12..31/12/2026.
  await tx.driver.updateMany({
    where: { id: { in: driverIds } },
    data: { employeeId: null },
  });
  await tx.employee.deleteMany({
    where: { departmentName: EMP_DEPARTMENT },
  });

  const shiftRows = [];
  for (let idx = 0; idx < uniqueDrivers.length; idx++) {
    const jd = uniqueDrivers[idx];
    const dd = dbDriverById.get(jd.source_driver_id);
    if (!dd) throw new Error(`Missing driver ${jd.source_driver_id}`);
    const homeLoc = locationById.get(jd.home_location_id);
    if (!homeLoc) throw new Error(`Missing home location ${jd.home_location_id}`);

    const employee = await tx.employee.create({
      data: {
        employeeCode: `ROLL500-EMP-${String(idx + 1).padStart(2, '0')}`,
        userId: dd.userId,
        branchId: jd.crew_branch_id,
        departmentName: EMP_DEPARTMENT,
        positionName: 'Tài xế vận tải',
        baseSalary: dd.fixedSalaryMonthly,
        fullName: dd.fullName,
        phone: dd.phone,
        citizenId: dd.citizenId,
        joinedOn: new Date('2025-01-01T00:00:00.000Z'),
        employmentStatus: 'ACTIVE',
      },
      select: { id: true },
    });

    await tx.driver.update({
      where: { id: dd.id },
      data: {
        status: 'AVAILABLE',
        homeBranchId: jd.crew_branch_id,
        homeLocationId: homeLoc.id,
        allowsOvernight: Boolean(jd.allows_overnight),
        employeeId: employee.id,
      },
    });

    shiftRows.push({
      driverId: dd.id,
      startsAt: SHIFT_START,
      endsAt: SHIFT_END,
      readyAt: SHIFT_START,
      readyAddress: homeLoc.address,
      readyLatitude: homeLoc.latitude,
      readyLongitude: homeLoc.longitude,
      status: 'ACTIVE',
      reason: SHIFT_REASON,
      recordedById: adminUser.id,
    });
  }
  await tx.driverShift.createMany({ data: shiftRows });

  // 4. Ensure all 187 OD warehouse pairs from rolling_500 exist in warehouse_service_routes with no expiration.
  await tx.warehouseServiceRoute.updateMany({
    where: {
      active: true,
      effectiveTo: { not: null, lte: SHIFT_END },
    },
    data: { effectiveTo: null },
  });
  const existingRoutes = await tx.warehouseServiceRoute.findMany({
    where: {
      active: true,
      effectiveFrom: { lte: new Date() },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: SHIFT_END } }],
    },
    select: { sourceLocationId: true, destinationLocationId: true },
  });
  const existingPairKeys = new Set(
    existingRoutes.map((r) => `${r.sourceLocationId}->${r.destinationLocationId}`),
  );
  const newRoutes = [];
  for (const pair of odPairs) {
    const key = `${pair.sourceLocationId}->${pair.destinationLocationId}`;
    if (!existingPairKeys.has(key)) {
      newRoutes.push({
        sourceLocationId: pair.sourceLocationId,
        destinationLocationId: pair.destinationLocationId,
        active: true,
        effectiveFrom: ROUTE_EFFECTIVE_FROM,
        effectiveTo: null,
      });
    }
  }
  if (newRoutes.length > 0) {
    await tx.warehouseServiceRoute.createMany({ data: newRoutes });
  }

  // 5. Upsert DEMO-SCHEDULE-500 customer & link to all active branches.
  const customer = await tx.customer.upsert({
    where: { code: 'DEMO-SCHEDULE-500' },
    update: { name: MARKER },
    create: { code: 'DEMO-SCHEDULE-500', name: MARKER, phone: 'DEMO-NO-CONTACT' },
    select: { id: true },
  });
  const activeBranches = await tx.branch.findMany({
    where: { active: true },
    select: { id: true },
  });
  for (const b of activeBranches) {
    await tx.customerBranch.upsert({
      where: { customerId_branchId: { customerId: customer.id, branchId: b.id } },
      update: {},
      create: { customerId: customer.id, branchId: b.id },
    });
  }

  // 6. Create Orders initially as DRAFT (reviewStatus=null) so hub_order_endpoints_guard allows inserting
  //    orderStops first, then promote Orders to APPROVED+CONFIRMED and Receipts DRAFT -> CONFIRMED.
  const maxOrderedSec = Math.max(...orders.map((o) => o.ordered_at_sec ?? 0));
  const receivedAt = new Date('2026-12-15T12:00:00+07:00');

  const receiptIdByWarehouse = new Map();
  const receiptRows = [];
  const receiptIds = [];
  let receiptSeq = 1;
  for (const whId of new Set(orders.map((o) => o.pickup_location.warehouse_location_id))) {
    const receiptId = randomUUID();
    const loc = locationById.get(whId);
    receiptIdByWarehouse.set(whId, receiptId);
    receiptIds.push(receiptId);
    receiptRows.push({
      id: receiptId,
      receiptNumber: `WR-ROLL500-${String(receiptSeq++).padStart(2, '0')}-${loc.code}`,
      locationId: whId,
      receiptType: 'FROM_SHIPPER',
      status: 'DRAFT',
      handedOverByName: MARKER,
      receivedByUserId: adminUser.id,
      receivedAt,
      notes: MARKER,
    });
  }

  const orderRows = [];
  const stopRows = [];
  const orderItemRows = [];
  const packageRows = [];
  const receiptItemRows = [];
  const demoSnapshotRows = [];

  for (let oIdx = 0; oIdx < orders.length; oIdx++) {
    const o = orders[oIdx];
    const pickupWhId = o.pickup_location.warehouse_location_id;
    const deliveryWhId = o.delivery_location.warehouse_location_id;
    const pickup = locationById.get(pickupWhId);
    const delivery = locationById.get(deliveryWhId);
    const orderedAt = new Date(
      ORDERED_AT_ANCHOR_MS - (maxOrderedSec - (o.ordered_at_sec ?? 0)) * 1000,
    );

    const totalWeightKg = o.items.reduce((s, it) => s + Number(it.weight_kg), 0);
    const totalVolumeM3 = o.items.reduce(
      (s, it) => s + (Number(it.length_cm) * Number(it.width_cm) * Number(it.height_cm)) / 1e6,
      0,
    );

    orderRows.push({
      id: o.id,
      orderNumber: o.order_number,
      customerId: customer.id,
      branchId: pickup.managingBranchId,
      orderType: 'B2B_TRANSPORT',
      status: 'DRAFT',
      packageDataStatus: 'COMPLETE',
      reviewStatus: null,
      notes: MARKER,
      totalPackages: o.items.length,
      totalWeightKg,
      totalVolumeM3,
      totalAmount: o.order_value_vnd ?? 0,
      orderedAt,
    });

    stopRows.push(
      {
        orderId: o.id,
        locationId: pickup.id,
        type: 'PICKUP',
        sequence: 1,
        address: pickup.address,
        latitude: pickup.latitude,
        longitude: pickup.longitude,
        contactName: MARKER,
        contactPhone: 'DEMO-NO-CONTACT',
        windowBasis: 'SERVICE_START',
        serviceDurationMinutes: Math.max(1, Math.ceil((o.pickup_service_time_sec ?? 300) / 60)),
      },
      {
        orderId: o.id,
        locationId: delivery.id,
        type: 'DELIVERY',
        sequence: 2,
        address: delivery.address,
        latitude: delivery.latitude,
        longitude: delivery.longitude,
        contactName: MARKER,
        contactPhone: 'DEMO-NO-CONTACT',
        windowBasis: 'SERVICE_START',
        serviceDurationMinutes: Math.max(1, Math.ceil((o.delivery_service_time_sec ?? 300) / 60)),
      },
    );

    const groupedByOrderItem = new Map();
    for (const item of o.items) {
      const oiId = item.order_item_id || item.id;
      const arr = groupedByOrderItem.get(oiId) || [];
      arr.push(item);
      groupedByOrderItem.set(oiId, arr);
    }

    for (const [oiId, group] of groupedByOrderItem.entries()) {
      const rep = group[0];
      const avgWeightKg = group.reduce((s, it) => s + Number(it.weight_kg), 0) / group.length;
      const avgVolumeM3 =
        group.reduce(
          (s, it) =>
            s + (Number(it.length_cm) * Number(it.width_cm) * Number(it.height_cm)) / 1e6,
          0,
        ) / group.length;
      orderItemRows.push({
        id: oiId,
        orderId: o.id,
        description: rep.description || MARKER,
        quantity: group.length,
        weightKg: avgWeightKg,
        lengthCm: rep.length_cm,
        widthCm: rep.width_cm,
        heightCm: rep.height_cm,
        volumeM3: avgVolumeM3,
      });
    }

    const receiptId = receiptIdByWarehouse.get(pickupWhId);
    for (let pIdx = 0; pIdx < o.items.length; pIdx++) {
      const item = o.items[pIdx];
      const oiId = item.order_item_id || item.id;
      const lengthMm = Math.round(item.length_cm * 10);
      const widthMm = Math.round(item.width_cm * 10);
      const heightMm = Math.round(item.height_cm * 10);
      const weightG = BigInt(Math.round(item.weight_kg * 1000));
      const allowedOrientations = item.allowed_orientations
        ? item.allowed_orientations
        : item.can_rotate === false
          ? ['LXW']
          : undefined;

      const cargoKind = item.cargo_kind || 'STANDARD';
      const isStandardCargo = cargoKind === 'STANDARD';

      packageRows.push({
        id: item.id,
        orderId: o.id,
        orderItemId: oiId,
        packageCode: `${o.order_number}-P${pIdx + 1}`,
        lengthMm,
        widthMm,
        heightMm,
        weightG,
        cargoKind,
        allowUpperTier: isStandardCargo ? Boolean(item.allow_upper_tier) : false,
        noTopLoadRequested: isStandardCargo ? Boolean(item.no_top_load_requested) : false,
        maxTopLoadG: isStandardCargo ? (item.max_top_load_g ?? null) : null,
        ...(allowedOrientations ? { allowedOrientations } : {}),
        measurementSource: 'DEMO',
        measuredAt: receivedAt,
        measuredByUserId: adminUser.id,
        status: 'READY',
        currentLocationId: pickup.id,
        positionObservedAt: receivedAt,
        arrivedAtPickupPointAt: receivedAt,
      });

      receiptItemRows.push({
        receiptId,
        packageId: item.id,
        result: 'RECEIVED',
        condition: 'GOOD',
        measuredLengthMm: lengthMm,
        measuredWidthMm: widthMm,
        measuredHeightMm: heightMm,
        measuredWeightG: weightG,
      });
    }

    demoSnapshotRows.push({
      orderId: o.id,
      position: oIdx + 1,
      payload: o,
    });
  }

  await tx.order.createMany({ data: orderRows });
  console.error('[step] orders created:', orderRows.length);
  await tx.orderStop.createMany({ data: stopRows });
  await tx.order.updateMany({
    where: { id: { in: orders.map((o) => o.id) } },
    data: {
      status: 'CONFIRMED',
      reviewStatus: 'APPROVED',
      submittedAt: receivedAt,
      reviewedAt: receivedAt,
      reviewedByUserId: adminUser.id,
      serviceConfirmedAt: receivedAt,
    },
  });
  await tx.orderItem.createMany({ data: orderItemRows });
  await tx.package.createMany({ data: packageRows });
  await tx.scheduleDemoOrder.createMany({ data: demoSnapshotRows });
  await tx.warehouseReceipt.createMany({ data: receiptRows });
  await tx.warehouseReceiptItem.createMany({ data: receiptItemRows });
  console.error('[step] confirming receipts:', receiptIds.length);
  for (const receiptId of receiptIds) {
    await tx.warehouseReceipt.update({
      where: { id: receiptId },
      data: { status: 'CONFIRMED' },
    });
  }
  console.error('[step] receipts confirmed');

  const savedSnapshot = await tx.scheduleDemoOrder.findMany({
    orderBy: { position: 'asc' },
    select: { orderId: true, position: true, payload: true },
  });
  if (!isDeepStrictEqual(savedSnapshot, demoSnapshotRows)) {
    throw new Error('Saved schedule_demo_orders snapshot mismatch');
  }

  // 7. Post-insert verification matching automatic dispatch filters at 2026-12-16T08:00+07:00
  const checkAt = new Date('2026-12-16T08:00:00+07:00');
  const activeRouteRows = await tx.warehouseServiceRoute.findMany({
    where: {
      active: true,
      effectiveFrom: { lte: checkAt },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: checkAt } }],
      sourceLocation: { active: true, managingBranch: { active: true } },
      destinationLocation: { active: true, managingBranch: { active: true } },
    },
    select: { sourceLocationId: true, destinationLocationId: true },
  });
  const activePairSet = new Set(
    activeRouteRows.map((r) => `${r.sourceLocationId}->${r.destinationLocationId}`),
  );
  const dispatchOrders = await tx.order.findMany({
    where: {
      status: 'CONFIRMED',
      packageDataStatus: 'COMPLETE',
      reviewStatus: 'APPROVED',
      serviceConfirmedAt: { not: null },
      hubRelayLocationId: null,
      items: {
        every: {
          packages: {
            every: {
              status: 'READY',
              currentLocationId: { not: null },
              warehouseReceiptItems: {
                some: {
                  result: 'RECEIVED',
                  condition: 'GOOD',
                  receipt: { status: 'CONFIRMED', receiptType: 'FROM_SHIPPER' },
                },
              },
            },
          },
        },
      },
    },
    select: {
      id: true,
      totalPackages: true,
      stops: { select: { type: true, locationId: true } },
    },
  });
  const eligibleRouteMatched = dispatchOrders.filter((o) => {
    const p = o.stops.find((s) => s.type === 'PICKUP')?.locationId;
    const d = o.stops.find((s) => s.type === 'DELIVERY')?.locationId;
    return p && d && activePairSet.has(`${p}->${d}`);
  });

  const eligibleVehicleRows = await tx.vehicle.findMany({
    where: {
      status: 'AVAILABLE',
      warehousePresenceLocationId: { not: null },
      warehousePresentSince: { not: null },
      homeBranch: { active: true },
    },
    select: {
      currentLatitude: true,
      currentLongitude: true,
      warehousePresenceLocation: { select: { latitude: true, longitude: true } },
    },
  });
  const exactPresenceVehicles = eligibleVehicleRows.filter(
    (v) =>
      v.warehousePresenceLocation &&
      v.currentLatitude === v.warehousePresenceLocation.latitude &&
      v.currentLongitude === v.warehousePresenceLocation.longitude,
  );
  const readyDriverCount = await tx.driver.count({
    where: {
      status: 'AVAILABLE',
      employee: { employmentStatus: 'ACTIVE' },
      shifts: {
        some: {
          status: 'ACTIVE',
          startsAt: { lte: checkAt },
          endsAt: { gt: checkAt },
          readyAt: { lte: checkAt },
        },
      },
    },
  });

  return {
    cancelledPriorOrdersCount,
    cancelledPriorPackagesCount,
    insertedOrders: orderRows.length,
    insertedOrderItems: orderItemRows.length,
    insertedPackages: packageRows.length,
    insertedReceipts: receiptRows.length,
    insertedReceiptItems: receiptItemRows.length,
    addedServiceRoutes: newRoutes.length,
    totalActiveServiceRoutes: activeRouteRows.length,
    verifiedDispatchOrders: eligibleRouteMatched.length,
    verifiedDispatchPackages: eligibleRouteMatched.reduce((s, o) => s + o.totalPackages, 0),
    verifiedExactPresenceVehicles: exactPresenceVehicles.length,
    verifiedDriversOnShiftAtCheckAt: readyDriverCount,
  };
}

if (require.main === module) {
  const db = new PrismaClient();
  const apply = process.argv.includes('--apply');
  db.$transaction(
    async (tx) => {
      const report = await replaceWithRolling500(tx);
      if (!apply) throw new RehearsalRollback(report);
      return report;
    },
    { timeout: 360_000, maxWait: 15_000 },
  )
    .then((report) => console.log(JSON.stringify({ applied: apply, ...report }, null, 2)))
    .catch((error) => {
      if (error instanceof RehearsalRollback) {
        console.log(
          JSON.stringify({ applied: false, rolledBack: true, ...error.report }, null, 2),
        );
        return;
      }
      console.error(error instanceof Error ? error.stack || error.message : String(error));
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
}

module.exports = { replaceWithRolling500 };
