const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { PrismaClient } = require('@prisma/client');
require('dotenv').config({ path: resolve(__dirname, '../.env'), quiet: true });

const SOURCE_PATH = resolve(
  __dirname,
  '../../optimizer/benchmarks/cases/rolling_100_orders_10_warehouses_8_crews.json',
);
const MARKER = '[DEMO] Bộ 100 đơn · 10 kho · 8 xe/tài xế (rolling_100)';
const SHIFT_REASON = '[ROLLING-100] Ca làm việc bộ dữ liệu 100 đơn · 10 kho · 8 xe/tài xế';
const LEGACY_MARKER = '[DEMO] Bộ 500 đơn · 20 kho · 30 xe/tài xế (rolling_500)';
const LEGACY_SHIFT_REASON = '[ROLLING-500] Ca làm việc bộ dữ liệu 500 đơn · 20 kho · 30 xe/tài xế';
const EMP_DEPARTMENT = 'ROLL100-CREW';
const LEGACY_SOURCE_PATH = resolve(
  __dirname,
  '../../optimizer/benchmarks/cases/rolling_500_orders_20_warehouses_30_crews.json',
);

const SHIFT_START = new Date('2026-12-15T00:00:00+07:00');
const SHIFT_END = new Date('2027-01-31T23:59:59+07:00');
const DEMO_DAY_ONE = new Date('2026-12-20T00:00:00+07:00');
const DAY_MS = 86_400_000;
const ROUTE_EFFECTIVE_FROM = new Date('2026-12-01T00:00:00.000Z');
const ORDERED_AT_ANCHOR_MS = new Date('2026-12-18T23:55:00+07:00').getTime();

class RehearsalRollback extends Error {
  constructor(report) {
    super('Rolling 100 DB replacement rehearsal rolled back');
    this.report = report;
  }
}

function loadAndValidateDataset() {
  const dataset = JSON.parse(readFileSync(SOURCE_PATH, 'utf8').replace(/^\uFEFF/, ''));
  const orders = dataset.orders;
  const vehicles = dataset.vehicles;
  const drivers = dataset.drivers;

  if (!Array.isArray(orders) || orders.length !== 100) {
    throw new Error(`Expected 100 orders, got ${orders?.length}`);
  }
  const allItems = orders.flatMap((order) => order.items || []);
  if (allItems.length !== 340) {
    throw new Error(`Expected 340 packages, got ${allItems.length}`);
  }
  if (new Set(orders.map((o) => o.id)).size !== 100) {
    throw new Error('Duplicate order.id in dataset');
  }
  if (new Set(orders.map((o) => o.order_number)).size !== 100) {
    throw new Error('Duplicate order_number in dataset');
  }
  if (new Set(allItems.map((i) => i.id)).size !== 340) {
    throw new Error('Duplicate item.id in dataset');
  }
  for (const item of allItems) {
    const volCm3 = Number(item.length_cm) * Number(item.width_cm) * Number(item.height_cm);
    if (!(volCm3 > 500_000)) {
      throw new Error(`Package ${item.id} volume ${volCm3 / 1e6} m3 must be > 0.50 m3`);
    }
  }

  const uniqueVehicles = new Map();
  for (const v of vehicles) {
    if (!uniqueVehicles.has(v.source_vehicle_id)) uniqueVehicles.set(v.source_vehicle_id, v);
  }
  const uniqueDrivers = new Map();
  for (const d of drivers) {
    if (!uniqueDrivers.has(d.source_driver_id)) uniqueDrivers.set(d.source_driver_id, d);
  }
  if (uniqueVehicles.size !== 8 || uniqueDrivers.size !== 8) {
    throw new Error(
      `Expected 8 vehicles & 14 drivers, got ${uniqueVehicles.size} / ${uniqueDrivers.size}`,
    );
  }
  for (const v of uniqueVehicles.values()) {
    if (Number(v.payload_limit_kg) > 8000) {
      throw new Error(`Vehicle ${v.plate_number} payload ${v.payload_limit_kg} exceeds 8000 kg`);
    }
  }
  const largestPayload = Math.max(...Array.from(uniqueVehicles.values(), (vehicle) => vehicle.payload_limit_kg));
  if (largestPayload !== 8000 || !orders.some((order) =>
    order.items.length === 10 && order.items.every((item) => item.weight_kg === 1000)
  )) {
    throw new Error('The 10-ton split demonstration requires ten 1-ton packages and a largest truck of 8 tons');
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
  if (warehouseIds.size !== 10) {
    throw new Error(`Expected 10 warehouses, got ${warehouseIds.size}`);
  }

  return {
    orders,
    uniqueVehicles: [...uniqueVehicles.values()],
    uniqueDrivers: [...uniqueDrivers.values()],
    firstDayDriverCount: drivers.filter((driver) => driver.service_day_index === 0).length,
    warehouseIds: [...warehouseIds],
    odPairs: [...odPairs.values()],
  };
}

async function replaceWithRolling100(tx) {
  await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(41240, 100)`;

  const { orders, uniqueVehicles, uniqueDrivers, firstDayDriverCount, warehouseIds, odPairs } =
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
    select: { id: true, vehicleTypeRecord: { select: { payloadCapacityKg: true } } },
  });
  if (dbVehicles.length !== 8) {
    throw new Error(`Expected 8 matching DB vehicles, found ${dbVehicles.length}`);
  }
  const payloadByVehicleId = new Map(dbVehicles.map((vehicle) => [vehicle.id, vehicle.vehicleTypeRecord.payloadCapacityKg]));
  for (const vehicle of uniqueVehicles) {
    if (payloadByVehicleId.get(vehicle.source_vehicle_id) !== vehicle.payload_limit_kg) {
      throw new Error(`DB vehicle ${vehicle.source_vehicle_id} has a different payload limit from the replay`);
    }
  }

  const dbDrivers = await tx.driver.findMany({
    where: { id: { in: driverIds } },
    include: {
      employee: { select: { id: true, employmentStatus: true } },
    },
  });
  if (dbDrivers.length !== 8) {
    throw new Error(`Expected 8 matching DB drivers, found ${dbDrivers.length}`);
  }
  const dbDriverById = new Map(dbDrivers.map((d) => [d.id, d]));

  const lockedRes = await tx.resourceReservation.count({
    where: {
      status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] },
      OR: [{ vehicleId: { in: vehicleIds } }, { driverId: { in: driverIds } }],
    },
  });
  if (lockedRes > 0) {
    throw new Error(`Found ${lockedRes} active reservations locking rolling_100 crews`);
  }

  const orderIds = orders.map((o) => o.id);
  const [foreignSnapshotRows, activeJobs, alreadyPresentOrders] = await Promise.all([
    tx.scheduleDemoOrder.count({ where: { order: { OR: [{ notes: null }, { notes: { not: LEGACY_MARKER } }] } } }),
    tx.optimizationJob.count({ where: { status: { in: ['PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING'] } } }),
    tx.order.count({ where: { id: { in: orderIds } } }),
  ]);
  if (foreignSnapshotRows || activeJobs || alreadyPresentOrders) {
    throw new Error(`Replacement blocked: unrelated snapshots=${foreignSnapshotRows}, active jobs=${activeJobs}, existing rolling-100 orders=${alreadyPresentOrders}`);
  }

  // Archive only orders belonging to the previous demonstration and still awaiting dispatch.
  const priorPendingOrders = await tx.order.findMany({
    where: {
      notes: LEGACY_MARKER,
      status: { in: ['DRAFT', 'CONFIRMED'] },
    },
    select: { id: true },
  });
  const priorPendingOrderIds = priorPendingOrders.map((o) => o.id);
  let cancelledPriorOrdersCount = 0;
  let cancelledPriorPackagesCount = 0;
  if (priorPendingOrderIds.length > 0) {
    const updOrders = await tx.order.updateMany({
      where: { id: { in: priorPendingOrderIds }, status: { in: ['DRAFT', 'CONFIRMED'] } },
      data: { status: 'CANCELLED' },
    });
    cancelledPriorOrdersCount = updOrders.count;

    const updPkgs = await tx.package.updateMany({
      where: {
        orderId: { in: priorPendingOrderIds },
        status: { in: ['DRAFT', 'READY'] },
      },
      data: { status: 'CANCELLED' },
    });
    cancelledPriorPackagesCount = updPkgs.count;
  }

  await tx.scheduleDemoOrder.deleteMany({ where: { order: { notes: LEGACY_MARKER } } });

  const reservedRows = await tx.resourceReservation.findMany({
    where: {
      status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] },
    },
    select: { driverId: true, vehicleId: true },
  });
  const reservedDriverIds = reservedRows.map((r) => r.driverId).filter(Boolean);
  await tx.driverShift.updateMany({
    where: { reason: LEGACY_SHIFT_REASON, driverId: { notIn: reservedDriverIds }, status: 'ACTIVE' },
    data: { status: 'CANCELLED' },
  });

  const legacyDataset = JSON.parse(readFileSync(LEGACY_SOURCE_PATH, 'utf8').replace(/^\uFEFF/, ''));
  const retainedVehicles = new Set([...vehicleIds, ...reservedRows.map((r) => r.vehicleId)]);
  const legacyVehicleIds = [...new Set(legacyDataset.vehicles.map((vehicle) => vehicle.source_vehicle_id))];
  await tx.vehicle.updateMany({
    where: { id: { in: legacyVehicleIds.filter((id) => !retainedVehicles.has(id)) }, status: 'AVAILABLE' },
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

  const shiftRows = [];
  for (let idx = 0; idx < uniqueDrivers.length; idx++) {
    const jd = uniqueDrivers[idx];
    const dd = dbDriverById.get(jd.source_driver_id);
    if (!dd) throw new Error(`Missing driver ${jd.source_driver_id}`);
    const homeLoc = locationById.get(jd.home_location_id);
    if (!homeLoc) throw new Error(`Missing home location ${jd.home_location_id}`);

    if (dd.employee && dd.employee.employmentStatus !== 'ACTIVE') {
      throw new Error(`Driver ${dd.id} has an inactive employee record`);
    }
    const employee = dd.employee ?? await tx.employee.create({
      data: {
        employeeCode: `ROLL100-EMP-${String(idx + 1).padStart(2, '0')}`,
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
        allowsOvernight: Boolean(jd.allows_overnight ?? true),
        employeeId: employee.id,
      },
    });

    const readyAt = jd.service_day_index === 0
      ? SHIFT_START
      : new Date(DEMO_DAY_ONE.getTime() + jd.service_day_index * DAY_MS);
    shiftRows.push({
      driverId: dd.id,
      startsAt: readyAt,
      endsAt: SHIFT_END,
      readyAt,
      readyAddress: homeLoc.address,
      readyLatitude: homeLoc.latitude,
      readyLongitude: homeLoc.longitude,
      status: 'ACTIVE',
      reason: SHIFT_REASON,
      recordedById: adminUser.id,
    });
  }
  await tx.driverShift.createMany({ data: shiftRows });

  // Add missing demo routes without changing effective dates on existing routes.
  const existingRoutes = await tx.warehouseServiceRoute.findMany({
    where: {
      active: true,
      effectiveFrom: { lte: SHIFT_START },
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

  // Link the demo customer to the branches that manage the ten warehouses.
  const customer = await tx.customer.upsert({
    where: { code: 'DEMO-SCHEDULE-100' },
    update: { name: MARKER },
    create: { code: 'DEMO-SCHEDULE-100', name: MARKER, phone: 'DEMO-NO-CONTACT' },
    select: { id: true },
  });
  const branchIds = new Set(locations.map((location) => location.managingBranchId));
  for (const branchId of branchIds) {
    await tx.customerBranch.upsert({
      where: { customerId_branchId: { customerId: customer.id, branchId } },
      update: {},
      create: { customerId: customer.id, branchId },
    });
  }

  // 6. Insert 100 orders (DRAFT -> CONFIRMED+APPROVED), 200 zero-window stops (windowStart/End = null),
  //    340 READY packages, FROM_SHIPPER receipts (CONFIRMED), and exact schedule_demo_orders snapshot.
  const maxOrderedSec = Math.max(...orders.map((o) => o.ordered_at_sec ?? 0));
  const receivedAt = new Date('2026-12-19T06:00:00+07:00');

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
      receiptNumber: `WR-ROLL100-${String(receiptSeq++).padStart(2, '0')}-${loc.code}`,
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
        windowStart: null,
        windowEnd: null,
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
        windowStart: null,
        windowEnd: null,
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
    where: { id: { in: orderIds } },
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

  // 8. Post-insert verification matching automatic dispatch filters at 2026-12-20T08:00+07:00
  const checkAt = new Date(DEMO_DAY_ONE.getTime() + 8 * 3_600_000);
  const verifiedNullWindowStops = await tx.orderStop.count({
    where: {
      orderId: { in: orderIds },
      windowStart: null,
      windowEnd: null,
    },
  });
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
      id: { in: orderIds },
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
      id: { in: vehicleIds },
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
  const countReadyDrivers = (at) => tx.driver.count({
    where: {
      id: { in: driverIds },
      status: 'AVAILABLE',
      employee: { employmentStatus: 'ACTIVE' },
      shifts: {
        some: {
          status: 'ACTIVE',
          startsAt: { lte: at },
          endsAt: { gt: at },
          readyAt: { lte: at },
        },
      },
    },
  });
  const readyDriverCount = await countReadyDrivers(checkAt);
  const secondDayReadyDriverCount = await countReadyDrivers(new Date(checkAt.getTime() + DAY_MS));

  if (
    eligibleRouteMatched.length !== orders.length ||
    verifiedNullWindowStops !== orders.length * 2 ||
    exactPresenceVehicles.length !== uniqueVehicles.length ||
    readyDriverCount !== firstDayDriverCount ||
    secondDayReadyDriverCount !== uniqueDrivers.length
  ) {
    throw new Error('Post-import validation failed for the demo orders, stops, vehicles or driver shifts');
  }

  return {
    cancelledPriorOrdersCount,
    cancelledPriorPackagesCount,
    insertedOrders: orderRows.length,
    insertedOrderItems: orderItemRows.length,
    insertedPackages: packageRows.length,
    verifiedNullWindowStops,
    insertedReceipts: receiptRows.length,
    insertedReceiptItems: receiptItemRows.length,
    addedServiceRoutes: newRoutes.length,
    totalActiveServiceRoutes: activeRouteRows.length,
    verifiedDispatchOrders: eligibleRouteMatched.length,
    verifiedDispatchPackages: eligibleRouteMatched.reduce((s, o) => s + o.totalPackages, 0),
    verifiedExactPresenceVehicles: exactPresenceVehicles.length,
    verifiedDriversOnShiftAtCheckAt: readyDriverCount,
    verifiedDriversOnShiftOnDayTwo: secondDayReadyDriverCount,
  };
}

if (require.main === module) {
  const db = new PrismaClient();
  const apply = process.argv.includes('--apply');
  db.$transaction(
    async (tx) => {
      const report = await replaceWithRolling100(tx);
      if (!apply) throw new RehearsalRollback(report);
      return report;
    },
    { timeout: 360_000, maxWait: 15_000, isolationLevel: 'Serializable' },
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

module.exports = { replaceWithRolling100 };
