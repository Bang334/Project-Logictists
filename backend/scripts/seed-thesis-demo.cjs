// This fixture runs inside the demo-api container against tms_thesis_demo only.
const { createHash } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { PERMISSIONS, DRIVER_PERMISSIONS, WAREHOUSE_PERMISSIONS } = require('./dist/src/auth/access');
const { buildCompanySeedCreateData } = require('./dist/src/settings/settings.helpers');

const base = 'http://127.0.0.1:4000';
const password = 'TMS-Thesis-Demo-2026!';
const timezone = 'Asia/Ho_Chi_Minh';
const dayMs = 86400000;
const networks = [
  { tag: 'han', code: 'BRANCH-HAN', region: 'NORTH', name: 'Miền Bắc', readyOrders: 2, depots: [
    ['WH-HN-01', 'Long Biên', 'KCN Sài Đồng B, Hà Nội', 'HN', 21.0345, 105.9082],
    ['WH-BNH-01', 'Yên Phong', 'KCN Yên Phong, Bắc Ninh', 'BN', 21.1781, 106.071],
  ] },
  { tag: 'dad', code: 'BRANCH-DAD', region: 'CENTRAL', name: 'Miền Trung', readyOrders: 2, depots: [
    ['WH-DAD-01', 'Hòa Cầm', 'KCN Hòa Cầm, Đà Nẵng', 'DD', 16.0125, 108.1874],
    ['WH-QNA-02', 'Điện Nam', 'KCN Điện Nam - Điện Ngọc, Điện Bàn', 'QM', 15.9325, 108.2345],
  ] },
  { tag: 'hcm', code: 'BRANCH-SGN', region: 'SOUTH', name: 'Miền Nam', readyOrders: 3, depots: [
    ['WH-SGN-01', 'Sóng Thần', 'KCN Sóng Thần 1, TP.HCM', 'SG', 10.8924, 106.7582],
    ['WH-DNI-01', 'Amata', 'KCN Amata, Biên Hòa, Đồng Nai', 'DN', 10.9425, 106.8925],
  ] },
];
const demoTruckTypes = [
  { code: 'DEMO-TRUCK-2T', name: '[DEMO] Xe tải 2 tấn', lengthCm: 410, widthCm: 190, heightCm: 190,
    payloadCapacityKg: 2000, volumeCapacityM3: 14.8, rearDoorWidthMm: 1750, rearDoorHeightMm: 1750,
    fuelConsumptionLitersPer100Km: 12, fixedOperatingCostPerTrip: 85000, requiredLicenseCategory: 'C' },
  { code: 'DEMO-TRUCK-5T', name: '[DEMO] Xe tải 5 tấn', lengthCm: 600, widthCm: 230, heightCm: 230,
    payloadCapacityKg: 5000, volumeCapacityM3: 31.7, rearDoorWidthMm: 2150, rearDoorHeightMm: 2150,
    fuelConsumptionLitersPer100Km: 16, fixedOperatingCostPerTrip: 125000, requiredLicenseCategory: 'C' },
];

function localDate(value) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
}

async function seedFoundation(db) {
  const hash = await bcrypt.hash(password, 12);
  const today = new Date(localDate(new Date()) + 'T00:00:00+07:00');
  const licenseExpiry = new Date(today.getTime() + 365 * dayMs);
  const validFrom = new Date(today.getTime() - 30 * dayMs);
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(20261208, 4)`;
    const roles = {};
    for (const [code, permissions] of Object.entries({
      ADMIN: PERMISSIONS, WAREHOUSE_OPERATOR: WAREHOUSE_PERMISSIONS, DRIVER: DRIVER_PERMISSIONS,
    })) {
      roles[code] = await tx.accessRole.upsert({ where: { code }, update: {}, create: { code, name: code } });
      for (const permissionCode of permissions) {
        const permission = await tx.permission.upsert({ where: { code: permissionCode }, update: {},
          create: { code: permissionCode, description: permissionCode } });
        const pair = { roleId: roles[code].id, permissionId: permission.id };
        await tx.rolePermission.upsert({ where: { roleId_permissionId: pair }, update: {}, create: pair });
      }
    }
    async function account(username, fullName, roleCode, branchId = null, locationId = null) {
      const scopeType = locationId ? 'LOCATION' : branchId ? 'BRANCH' : 'COMPANY';
      const role = roleCode === 'DRIVER' ? 'DRIVER' : scopeType === 'COMPANY' ? 'ADMIN' : 'STAFF';
      const user = await tx.user.upsert({ where: { username }, update: {},
        create: { username, fullName: '[DEMO] ' + fullName, role, password: hash, branchId, locationId } });
      if (!user.fullName.startsWith('[DEMO]') || user.role !== role) throw new Error('Unexpected account in the demo database');
      const scope = { userId: user.id, roleId: roles[roleCode].id, scopeType, branchId, locationId };
      if (!await tx.userRoleScope.findFirst({ where: scope })) await tx.userRoleScope.create({ data: scope });
      return user;
    }
    const admin = await account('admin', 'Quản trị viên', 'ADMIN');
    if (!await tx.systemSetting.findFirst({ where: { scopeType: 'COMPANY' } })) {
      await tx.systemSetting.create({ data: buildCompanySeedCreateData(admin.id) });
    }
    // This record mirrors the current project's configured policy for a simulation.
    await tx.workPolicy.upsert({ where: { code_revision: { code: 'VN_TTATGTDB_2024', revision: 1 } }, update: {}, create: {
      code: 'VN_TTATGTDB_2024', revision: 1, effectiveFrom: new Date('2025-01-01'), jurisdiction: 'VN',
      approvalReference: 'Luật TTATGTĐB 2024 (36/2024/QH15)',
      limits: { enabled: true, maxDailyDrivingSec: 36000, maxWeeklyDrivingSec: 172800, minInterTripRestSec: 3600,
        dailyRestDurationSec: 28800, shortRestDurationSec: 900, overnightAllowanceVnd: 350000,
        maxContinuousDrivingSec: 14400, restAllowanceDuringService: true },
    } });
    const types = [];
    for (const type of demoTruckTypes) types.push(await tx.vehicleType.upsert({ where: { code: type.code }, update: {}, create: type }));
    const seeds = [];
    for (const network of networks) {
      const { tag, code, region, name } = network;
      const area = await tx.region.upsert({ where: { code: region }, update: {}, create: { code: region, name } });
      const [, , address, , latitude, longitude] = network.depots[0];
      const branch = await tx.branch.upsert({ where: { code }, update: {},
        create: { code, name: '[DEMO] Kho vận ' + name, address, latitude, longitude, regionId: area.id } });
      const customerCode = 'DEMO-CUSTOMER-' + tag.toUpperCase();
      const customer = await tx.customer.upsert({ where: { code: customerCode }, update: {},
        create: { code: customerCode, name: '[DEMO] Khách hàng ' + name, address, phone: '0000000000', contactPerson: '[DEMO] Người gửi' } });
      const username = tag + '_shop_demo';
      const shop = await tx.user.upsert({ where: { username }, update: {},
        create: { username, fullName: '[DEMO] ' + customer.name, role: 'CUSTOMER', password: hash } });
      if (shop.role !== 'CUSTOMER' || !shop.fullName.startsWith('[DEMO]') || (customer.userId && customer.userId !== shop.id)) {
        throw new Error('Unexpected customer account in the demo database');
      }
      if (!customer.userId) await tx.customer.update({ where: { id: customer.id }, data: { userId: shop.id } });
      const customerScope = { customerId: customer.id, branchId: branch.id };
      await tx.customerBranch.upsert({ where: { customerId_branchId: customerScope }, update: {}, create: customerScope });
      const depots = [];
      for (const [index, [depotCode, depot, depotAddress, provinceCode, lat, lng]] of network.depots.entries()) {
        const location = await tx.location.upsert({ where: { code: depotCode }, update: {},
          create: { code: depotCode, name: '[DEMO] Kho ' + depot, address: depotAddress, provinceCode,
            latitude: lat, longitude: lng, type: 'CENTRAL_WAREHOUSE', managingBranchId: branch.id, hasForklift: true } });
        const operator = await account(tag + (index ? '_warehouse_receiving' : '_warehouse'), 'Nhân viên kho ' + depot,
          'WAREHOUSE_OPERATOR', branch.id, location.id);
        const vehicles = [];
        const truckCount = tag === 'hcm' ? 2 : 1;
        for (let truckIndex = 0; truckIndex < truckCount; truckIndex++) {
          const driverNumber = index + 1 + truckIndex * network.depots.length;
          const identity = 'DEMO-' + tag.toUpperCase() + '-' + driverNumber;
          const driverName = 'Tài xế ' + depot + ' ' + driverNumber;
          const employee = await tx.employee.upsert({ where: { employeeCode: identity }, update: {},
            create: { employeeCode: identity, fullName: '[DEMO] ' + driverName, citizenId: identity,
              phone: '0000000000', branchId: branch.id, joinedOn: validFrom, departmentName: 'DEMO', baseSalary: 10000000 } });
          const driverUser = await account(tag + '_driver_' + driverNumber, driverName, 'DRIVER', branch.id);
          const driver = await tx.driver.upsert({ where: { employeeId: employee.id }, update: { fullName: driverUser.fullName },
            create: { employeeId: employee.id, homeBranchId: branch.id, fullName: driverUser.fullName, phone: employee.phone,
              citizenId: identity, licenseNumber: identity, licenseClass: 'C', licenseExpiry, userId: driverUser.id,
              fixedSalaryMonthly: 10000000, tripBasePay: 100000, perKmPay: 1000 } });
          if (!driver.userId) await tx.driver.update({ where: { id: driver.id }, data: { userId: driverUser.id } });
          else if (driver.userId !== driverUser.id) throw new Error('Unexpected driver account link in the demo database');
          const license = { driverId: driver.id, licenseNumber: identity, category: 'C' };
          await tx.driverLicense.upsert({ where: { driverId_licenseNumber_category: license }, update: {},
            create: { ...license, validFrom, validUntil: licenseExpiry, verificationStatus: 'VERIFIED' } });
          const plateNumber = identity;
          const vehicle = await tx.vehicle.upsert({ where: { plateNumber }, update: {},
            create: { plateNumber, model: '[DEMO] Xe kho ' + depot, homeBranchId: branch.id, homeDepotLocationId: location.id,
              vehicleTypeId: types[index].id, currentLatitude: lat, currentLongitude: lng } });
          for (let offset = 0; offset < 7; offset++) {
            const date = localDate(new Date(today.getTime() + offset * dayMs));
            const reason = '[DEMO] Ca lái giả lập ' + date;
            if (await tx.driverShift.findFirst({ where: { driverId: driver.id, reason } })) continue;
            const startsAt = new Date(date + 'T07:00:00+07:00');
            await tx.driverShift.create({ data: { driverId: driver.id, startsAt, endsAt: new Date(date + 'T17:00:00+07:00'),
              readyAt: startsAt, readyAddress: depotAddress, readyLatitude: lat, readyLongitude: lng, reason, recordedById: admin.id } });
          }
          vehicles.push(vehicle);
        }
        depots.push({ location, operator, vehicles });
      }
      seeds.push({ branch, admin, customer, shop, depots, readyOrders: network.readyOrders });
    }
    const pairs = seeds.map(({ depots }) => depots.map(d => d.location));
    pairs.push([seeds[0].depots[0].location, seeds[1].depots[0].location],
      [seeds[1].depots[0].location, seeds[2].depots[0].location],
      [seeds[0].depots[0].location, seeds[2].depots[0].location]);
    for (const [origin, destination] of pairs) {
      for (const [from, to] of [[origin, destination], [destination, origin]]) {
        const path = { sourceLocationId: from.id, destinationLocationId: to.id };
        if (!await tx.warehouseServiceRoute.findFirst({ where: path })) {
          await tx.warehouseServiceRoute.create({ data: { ...path, effectiveFrom: today } });
        }
      }
    }
    return seeds;
  }, { timeout: 30000 });
}

async function api(endpoint, { method = 'GET', token, body, operation } = {}) {
  const response = await fetch(base + endpoint, { method, headers: {
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(operation ? { 'Idempotency-Key': createHash('sha256').update('thesis-demo:' + operation).digest('hex') } : {}),
  }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${endpoint} ${response.status}: ${JSON.stringify(result.message ?? result.code)}`);
  return result;
}

async function seedWorkflow(db, seed) {
  const { branch, admin, customer, shop, depots, readyOrders } = seed;
  const tokens = [];
  const login = async user => {
    const { accessToken } = await api('/auth/login', { method: 'POST', body: { username: user.username, password } });
    tokens.push(accessToken);
    return accessToken;
  };
  const post = (token, endpoint, body, operation) => api(endpoint, { method: 'POST', token, body, operation });
  try {
    const adminToken = await login(admin);
    const shopToken = await login(shop);
    let sourceOperator;
    for (const [index, { location, operator, vehicles }] of depots.entries()) {
      const token = await login(operator);
      if (index === 0) sourceOperator = token;
      for (const vehicle of vehicles) {
        const checkIns = await db.auditLog.count({
          where: { entityType: 'Vehicle', entityId: vehicle.id, action: 'WAREHOUSE_CHECK_IN' },
        });
        if (checkIns === 0) {
          await post(adminToken, `/warehouses/${location.id}/vehicles/${vehicle.id}/check-in`,
            { expectedUpdatedAt: vehicle.updatedAt.toISOString() }, 'arrival:' + vehicle.plateNumber);
        }
      }
    }
    const [source, target] = depots.map(depot => depot.location);
    const fixtures = [
      ...Array.from({ length: readyOrders }, (_, index) => ({ code: 'ready-' + (index + 1), count: index + 2, stage: 'ready' })),
      { code: 'waiting-sender', count: 2, stage: 'waiting' },
      { code: 'draft', count: 1, stage: 'draft' },
    ];
    for (const fixture of fixtures) {
      const ref = `${branch.code}:${fixture.code}`;
      const contact = { name: '[DEMO] Người bàn giao', phone: '0000000000' };
      const boxes = Array.from({ length: fixture.count }, () =>
        ({ lengthMm: 550, widthMm: 400, heightMm: 300, weightG: '12000', cargoKind: 'STANDARD', allowUpperTier: true }));
      let order = await post(shopToken, '/hub/orders', { customerId: customer.id, sourceLocationId: source.id, destinationLocationId: target.id,
        sender: contact, recipient: { ...contact, name: '[DEMO] Người nhận' }, pickupServiceDurationMinutes: 10,
        deliveryServiceDurationMinutes: 10, notes: '[DEMO] ' + ref, items: [{ description: '[DEMO] Thùng hàng mẫu', packageType: 'CARTON', packages: boxes }],
      }, ref + ':order');
      if (fixture.stage === 'draft') continue;
      const root = '/hub/orders/' + order.id;
      order = await post(shopToken, root + '/submit', { version: order.version }, ref + ':submit');
      order = await post(adminToken, root + '/review', { version: order.version, decision: 'APPROVED' }, ref + ':review');
      order = await post(shopToken, root + '/confirm-service', { version: order.version, acceptedProtectionFeeVnd: 0,
        acceptedEstimatedAmountVnd: order.hubEstimatedAmountVnd ?? undefined }, ref + ':service');
      if (fixture.stage === 'waiting') continue;
      const receipts = `/warehouses/${source.id}/receipts`;
      const receipt = await post(sourceOperator, receipts, { receiptType: 'FROM_SHIPPER', handedOverByName: contact.name,
        notes: '[DEMO] Phiếu đo và nhận hàng giả lập', items: order.items.flatMap(item => item.packages).map(pkg => ({
          packageId: pkg.id, result: 'RECEIVED', condition: 'GOOD',
          measuredLengthMm: pkg.declaredLengthMm, measuredWidthMm: pkg.declaredWidthMm,
          measuredHeightMm: pkg.declaredHeightMm, measuredWeightG: String(pkg.declaredWeightG),
        })),
      }, ref + ':receipt');
      await post(sourceOperator, `${receipts}/${receipt.id}/confirm`, { version: receipt.version }, ref + ':receive');
    }
    const ready = await db.order.count({ where: { branchId: branch.id, status: 'CONFIRMED', packages: { some: { status: 'READY' } } } });
    console.log(JSON.stringify({ branch: branch.code, demoWarehouses: depots.length, readyOrders: ready }));
  } finally {
    await Promise.allSettled(tokens.map(token => api('/auth/logout', { method: 'POST', token })));
  }
}

async function main() {
  const target = new URL(process.env.DATABASE_URL);
  if (target.hostname !== 'demo-db' || target.pathname !== '/tms_thesis_demo') throw new Error('Use the isolated demo-api service.');
  const db = new PrismaClient();
  try {
    const [connection] = await db.$queryRaw`SELECT current_database() AS actual`;
    if (connection.actual !== 'tms_thesis_demo') throw new Error('Demo database verification failed.');
    const seeds = await seedFoundation(db);
    // The rolling demo starts with the three Sóng Thần orders in the shared FIFO queue.
    const south = seeds.find(seed => seed.branch.code === 'BRANCH-SGN');
    for (const seed of [south, ...seeds.filter(seed => seed !== south)]) await seedWorkflow(db, seed);
  } finally {
    await db.$disconnect();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
