// Run inside the trip QA backend. All operational changes use the same APIs as Web and Mobile.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { qaAllowsEarlyDeparture } = require('./dist/src/hub/qa-departure');

const api = 'http://127.0.0.1:4000';
const fixturePassword = 'TMS-Thesis-Demo-2026!';
const smoke = process.argv.includes('--smoke');
const scenario = smoke ? '[QA] Kiểm chứng khởi hành sớm' : '[QA] Chuyến demo khởi hành sớm';
const driverName = smoke ? 'hcm_driver_3' : 'hcm_driver_1';
const tokens = [];

async function call(path, token, body, method = body ? 'POST' : 'GET', key = randomUUID()) {
  const response = await fetch(api + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(45_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify({ message: result.message, code: result.code, fieldErrors: result.fieldErrors })}`);
  return result;
}

async function login(username) {
  const { accessToken } = await call('/auth/login', null, { username, password: fixturePassword });
  assert.ok(accessToken);
  tokens.push(accessToken);
  return accessToken;
}

const locationInput = ({ id, address, latitude, longitude }) => ({ locationId: id, address, latitude, longitude });

async function prepare(db) {
  const dispatcher = await login('hcm_transport');
  const lead = await login('hcm_lead');
  let trip = await db.trip.findFirst({ where: { notes: scenario }, orderBy: { createdAt: 'desc' } });
  if (!trip) {
    const source = await db.location.findUniqueOrThrow({ where: { code: 'WH-SGN-01' } });
    const destination = await db.location.findUniqueOrThrow({ where: { code: 'WH-DNI-01' } });
    const driver = await db.driver.findFirstOrThrow({ where: { user: { username: driverName } } });
    const vehicle = await db.vehicle.findUniqueOrThrow({ where: { plateNumber: smoke ? 'DEMO-HCM-3' : 'DEMO-HCM-1' } });
    const shift = await db.driverShift.findFirstOrThrow({ where: { driverId: driver.id, startsAt: { gt: new Date() } }, orderBy: { startsAt: 'asc' } });
    const order = await db.order.findFirstOrThrow({ where: {
      branchId: source.managingBranchId, status: 'CONFIRMED', notes: { startsWith: '[DEMO]' },
      packages: { some: { status: 'READY' }, every: { status: 'READY' } },
      AND: [{ stops: { some: { type: 'PICKUP', locationId: source.id } } }, { stops: { some: { type: 'DELIVERY', locationId: destination.id } } }],
    }, orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }] });
    trip = await call('/trips', dispatcher, { branchId: source.managingBranchId, idempotencyKey: order.id,
      vehicleId: vehicle.id, driverId: driver.id, plannedStartTime: shift.startsAt.toISOString(),
      plannedEndTime: new Date(shift.startsAt.getTime() + 2 * 60 * 60 * 1000).toISOString(),
      startLocation: locationInput(source), endLocation: locationInput(destination), orderIds: [order.id], notes: scenario });
  }
  if (trip.status === 'PLANNED') {
    if (trip.approvedPlanVersion == null) {
      const { estimate } = await call(`/trips/${trip.id}/costs`, lead);
      trip = await call(`/trips/${trip.id}/approve`, lead, { expectedVersion: trip.version,
        ...(estimate?.revision ? { expectedCostRevision: estimate.revision } : {}) }, 'PATCH');
    }
    trip = await call(`/trips/${trip.id}/publish`, dispatcher, { expectedVersion: trip.version }, 'PATCH');
  }
  return db.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { stops: { orderBy: { sequence: 'asc' }, include: { tasks: true } } } });
}

async function verify(db, trip) {
  if (trip.status === 'COMPLETED') {
    assert.ok(await db.executionEvent.findFirst({ where: { tripId: trip.id, eventType: 'warehouse.hub.departed', payload: { path: ['qaEarlyDeparture'], equals: true } } }));
    return trip;
  }
  const driver = await login(driverName);
  const origin = await login('hcm_warehouse');
  const destination = await login('hcm_warehouse_receiving');
  const driverPath = `/hub/driver/assignments/${trip.id}`;
  const detail = await call(driverPath, driver);
  assert.equal(detail.qaEarlyDeparture, true);
  assert.equal(detail.assignment.status, 'ASSIGNED');
  await call(`${driverPath}/${detail.assignment.id}/response`, driver,
    { expectedTripVersion: detail.trip.version, expectedAssignmentVersion: detail.assignment.version, decision: 'ACCEPT' });
  const [start, pickup, delivery] = ['DEPOT_START', 'PICKUP', 'DELIVERY'].map(type => trip.stops.find(stop => stop.stopType === type));
  const milestone = (stop, action, token, version) => call(`/warehouses/${stop.locationId}/trips/${trip.id}/stops/${stop.id}/${action}`, token, { version, visit: true });
  const arrived = await milestone(start, 'arrive', origin, detail.trip.version);
  await assert.rejects(milestone(start, 'depart', origin, arrived.version), /409/);
  const loaded = await call(`/warehouses/${pickup.locationId}/stops/${pickup.id}/load`, origin, { expectedTripVersion: arrived.version, visit: true });
  const departed = await milestone(start, 'depart', origin, loaded.version);
  assert.equal((await call(driverPath, driver)).trip.status, 'IN_PROGRESS');
  const actual = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
  assert.ok(actual.actualStartTime < trip.plannedStartTime, 'The planned time must remain in the future when the trip starts.');
  await milestone(delivery, 'arrive', destination, departed.version);
  const receipts = `/warehouses/${delivery.locationId}/receipts`;
  const receipt = await call(receipts, destination, { receiptType: 'FROM_TRIP', tripStopId: delivery.id, handedOverByName: driverName,
    items: delivery.tasks.map(task => ({ packageId: task.packageId, result: 'RECEIVED', condition: 'GOOD' })) });
  await call(`${receipts}/${receipt.id}/confirm`, destination, { version: receipt.version });
  const unloaded = await call(driverPath, driver);
  await call(`/hub/trips/${trip.id}/finish`, driver, { version: unloaded.trip.version });
  const finished = await call(driverPath, driver);
  assert.equal(finished.trip.status, 'COMPLETED');
  return finished.trip;
}

async function main() {
  assert.ok(qaAllowsEarlyDeparture(), 'Run inside the isolated trip QA backend.');
  const db = new PrismaClient();
  try {
    const [{ name }] = await db.$queryRaw`SELECT current_database() AS name`;
    assert.equal(name, 'tms_thesis_demo');
    const trip = await prepare(db);
    const result = smoke ? await verify(db, trip) : trip;
    console.log(JSON.stringify({ tripNumber: result.tripNumber, status: result.status, driver: driverName, plannedStartTime: result.plannedStartTime }));
  } finally {
    await Promise.allSettled(tokens.map(token => call('/auth/logout', token, undefined, 'POST')));
    await db.$disconnect();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
