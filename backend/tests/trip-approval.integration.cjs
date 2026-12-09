const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { start, fixtures, configure, executeSql, roleMigration, password, PrismaClient } = require('./three-roles-app.cjs');

test('trip approval checks persisted plans and the expected version on PostgreSQL', async () => {
  configure();
  const setup = new PrismaClient();
  const f = await fixtures(setup, { hubGeography: true });
  await executeSql(setup, roleMigration());
  await setup.$disconnect();
  const { app, db, base } = await start(0, true);
  const login = async key => {
    const response = await fetch(base + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'roles_test_' + key, password }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).accessToken;
  };
  try {
    const [lead, dispatcher] = await Promise.all([login('lead'), login('transport')]);
    const approve = (tripId, expectedVersion, token = lead) => fetch(base + '/trips/' + tripId + '/approve', {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion }),
    });
    const [vehicle] = f.vehicles;
    const [driver] = f.drivers;
    const lastAssignment = await db.driverAssignment.findFirst({ where: { driverId: driver.id }, orderBy: { endTime: 'desc' }, select: { endTime: true } });
    const now = Math.max(Date.now(), lastAssignment?.endTime.getTime() ?? 0);
    const startAt = new Date(now + 3600000);
    const endAt = new Date(now + 7200000);
    const missing = await db.trip.create({ data: {
      tripNumber: randomUUID(), vehicleId: vehicle.id, managingBranchId: f.branches[0].id,
      status: 'PLANNED', version: 2, plannedStartTime: startAt, plannedEndTime: endAt,
    } });
    assert.equal((await approve(missing.id, 2)).status, 409);
    assert.equal((await db.trip.findUniqueOrThrow({ where: { id: missing.id } })).approvedPlanVersion, null);
    const incompleteAssignment = await db.driverAssignment.create({ data: { tripId: missing.id, driverId: driver.id, startTime: startAt, endTime: endAt } });
    assert.equal((await approve(missing.id, 2)).status, 409);
    await db.driverAssignment.delete({ where: { id: incompleteAssignment.id } });

    const vehicleType = await db.vehicleType.findUniqueOrThrow({ where: { id: vehicle.vehicleTypeId } });
    const trip = await db.trip.create({ data: {
      tripNumber: randomUUID(), vehicleId: vehicle.id, managingBranchId: f.branches[0].id,
      status: 'PLANNED', version: 2, plannedStartTime: startAt, plannedEndTime: endAt,
      planningSnapshot: {
        vehicle: { id: vehicle.id, updatedAt: vehicle.updatedAt, vehicleTypeUpdatedAt: vehicleType.updatedAt },
        driver: { id: driver.id, updatedAt: driver.updatedAt },
        orders: [{ id: f.orders[0].id, version: f.orders[0].version }],
      },
      assignments: { create: { driverId: driver.id, startTime: startAt, endTime: endAt, role: 'PRIMARY' } },
      stops: { create: ['PICKUP', 'DELIVERY'].map((stopType, index) => ({
        sequence: index + 1, stopType, address: 'Test approval', latitude: 10, longitude: 106,
        plannedArrivalTime: new Date(startAt.getTime() + index * 600000),
        plannedDepartureTime: new Date(startAt.getTime() + index * 600000 + 60000),
        tasks: { create: { action: index === 0 ? 'LOAD' : 'UNLOAD', plannedQuantity: 1, orderId: f.orders[0].id } },
      })) },
    }, include: { stops: { orderBy: { sequence: 'asc' }, include: { tasks: true } } } });
    await db.tripStop.create({ data: {
      tripId: trip.id, sequence: 0, stopType: 'DEPOT_START', address: 'Test depot', latitude: 10, longitude: 106,
    } });
    assert.equal((await approve(trip.id, 1)).status, 409);
    assert.equal((await approve(trip.id, 2, dispatcher)).status, 403);
    assert.equal((await approve(trip.id, 2)).status, 409);
    const loadPlan = await db.loadPlan.create({ data: {
      tripId: trip.id, revision: 1, sourceTripVersion: 1, initialStateSnapshot: [], geometrySnapshot: {},
      validationStatus: 'VALID', validatorVersion: 'approval-fixture', inputHash: randomUUID(),
      steps: { create: trip.stops.map((stop, index) => ({
        stepNumber: index + 1, stopTaskId: stop.tasks[0].id, operationType: stop.tasks[0].action, validationResult: {},
      })) },
    }, include: { steps: { orderBy: { stepNumber: 'asc' } } } });
    assert.equal((await approve(trip.id, 2)).status, 409);
    await db.loadPlan.update({ where: { id: loadPlan.id }, data: { sourceTripVersion: 2 } });
    await db.loadPlanStep.update({ where: { id: loadPlan.steps[1].id }, data: { stopTaskId: null } });
    assert.equal((await approve(trip.id, 2)).status, 409);
    await db.loadPlanStep.update({ where: { id: loadPlan.steps[1].id }, data: { stopTaskId: trip.stops[1].tasks[0].id } });
    await db.tripStop.update({ where: { id: trip.stops[1].id }, data: { plannedArrivalTime: null } });
    assert.equal((await approve(trip.id, 2)).status, 409);
    await db.tripStop.update({ where: { id: trip.stops[1].id }, data: { plannedArrivalTime: trip.stops[1].plannedArrivalTime } });
    const responses = await Promise.all([approve(trip.id, 2), approve(trip.id, 2)]);
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal((await response.json()).approvedPlanVersion, 2);
    }
    assert.equal(await db.auditLog.count({ where: { entityId: trip.id, action: 'TRIP_PLAN_APPROVED' } }), 1);
    assert.equal(await db.outboxEvent.count({ where: { aggregateId: trip.id, eventType: 'TRIP_PLAN_APPROVED', aggregateVersion: 2 } }), 1);
  } finally {
    await app.close();
  }
});
