const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { start, fixtures, configure, executeSql, roleMigration, password, PrismaClient } = require('./three-roles-app.cjs');

// Run against a disposable Hub QA snapshot with the execution and driver presence migrations applied.
test('Hub Driver scope, GPS lease and completion evidence on PostgreSQL', { timeout: 90000 }, async () => {
  configure();
  const setup = new PrismaClient();
  let f;
  try {
    f = await fixtures(setup, { hubGeography: true });
    await executeSql(setup, roleMigration());
    await executeSql(setup, readFileSync(join(__dirname, '../prisma/migrations/20261201010000_hub_operational_permissions/migration.sql'), 'utf8'));
    for (const code of ['driver.profile.read', 'driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute']) {
      const permission = await setup.permission.upsert({ where: { code }, update: {}, create: { code, description: code } });
      const identity = { roleId: f.roles.DRIVER.id, permissionId: permission.id };
      await setup.rolePermission.upsert({ where: { roleId_permissionId: identity }, update: {}, create: identity });
    }
  } finally {
    await setup.$disconnect();
  }
  const { app, db, base } = await start(0, true);
  const [branch, otherBranch] = f.branches;
  const warehouse = f.locations[0];
  const suffix = randomUUID();
  const now = Date.now();
  const startTime = new Date(now - 30 * 60000);
  const endTime = new Date(now + 30 * 60000);
  const atWarehouse = { locationId: warehouse.id, address: warehouse.address, latitude: warehouse.latitude, longitude: warehouse.longitude };
  async function request(path, token, body, expected, key = randomUUID()) {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000),
    });
    const result = await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(result));
    return result;
  }
  const login = async (username, status = 200) => request('/auth/login', undefined, { username, password }, status);
  async function makeDriver(name) {
    const user = await db.user.create({ data: { username: name + '-' + suffix, fullName: name, role: 'DRIVER',
      password: f.users.admin.password, roleScopes: { create: { roleId: f.roles.DRIVER.id, scopeType: 'BRANCH', branchId: branch.id } },
    } });
    const driver = await db.driver.create({ data: { fullName: name, citizenId: name + suffix, phone: '000', userId: user.id,
      licenseNumber: 'lic-' + name + suffix, licenseClass: 'C', licenseExpiry: new Date('2040-01-01'), homeBranchId: branch.id,
    } });
    return { user, driver };
  }
  async function makeTrip(driver) {
    const vehicle = await db.vehicle.create({ data: { plateNumber: 'QA-' + randomUUID(), model: 'QA',
      vehicleTypeId: f.vehicles[0].vehicleTypeId, homeBranchId: branch.id,
    } });
    const order = await db.order.create({ data: { orderNumber: 'HUB-QA-' + randomUUID(), branchId: branch.id,
      customerId: f.customers[0].id, status: 'DRAFT',
      stops: { create: [
        { ...atWarehouse, type: 'PICKUP', sequence: 1, contactName: 'QA', contactPhone: '000' },
        { locationId: f.locations[1].id, address: f.locations[1].address, latitude: f.locations[1].latitude,
          longitude: f.locations[1].longitude, type: 'DELIVERY', sequence: 2, contactName: 'QA', contactPhone: '000' },
      ] },
      items: { create: { description: 'QA package', packageType: 'CARTON', quantity: 1, weightKg: 1, volumeM3: 0.001,
        packages: { create: { packageCode: 'QA-' + randomUUID(), lengthMm: 100, widthMm: 100, heightMm: 100,
          weightG: 1000n, measurementSource: 'USER_DECLARED',
        } },
      } },
    }, include: { items: { include: { packages: true } } } });
    const trip = await db.trip.create({ data: { tripNumber: 'QA-' + randomUUID(), managingBranchId: branch.id,
      vehicleId: vehicle.id, status: 'DISPATCHED', plannedStartTime: startTime, plannedEndTime: endTime,
      stops: { create: [
        { ...atWarehouse, sequence: 1, stopType: 'PICKUP', actualArrivalTime: startTime, status: 'COMPLETED',
          tasks: { create: { orderId: order.id, action: 'LOAD', plannedQuantity: 1, actualQuantity: 1 } } },
        { ...atWarehouse, sequence: 2, stopType: 'DEPOT_END' },
      ] },
      assignments: { create: { driverId: driver.id, startTime, endTime, status: 'ASSIGNED' } },
    }, include: { assignments: true, stops: { orderBy: { sequence: 'asc' } } } });
    const [item] = order.items;
    const [pkg] = item.packages;
    const allocation = await db.allocation.create({ data: { tripId: trip.id, orderItemId: item.id, packageId: pkg.id, allocatedQuantity: 1 } });
    const task = await db.stopTask.findFirstOrThrow({ where: { tripStopId: trip.stops[0].id } });
    await db.stopTask.update({ where: { id: task.id }, data: { allocationId: allocation.id, packageId: pkg.id } });
    return { trip, assignment: trip.assignments[0], from: trip.stops[0], end: trip.stops[1], vehicle, pkg, allocation, task };
  }
  try {
    const a = await makeDriver('driver-a');
    const b = await makeDriver('driver-b');
    const aToken = (await login(a.user.username)).accessToken;
    const shift = await db.driverShift.create({ data: { driverId: a.driver.id, startsAt: startTime,
      endsAt: endTime, recordedById: f.users.admin.id, reason: 'QA warehouse presence' } });
    const checkInPath = '/hub/driver/presence';
    const checkInPayload = { shiftId: shift.id, warehouseId: warehouse.id };
    const beforeTripKey = randomUUID();
    const beforeTrip = await request(checkInPath, aToken, checkInPayload, 201, beforeTripKey);
    assert.deepEqual(await request('/hub/trips', aToken, undefined, 200), { total: 0, items: [], page: 1, pageSize: 25 });
    const second = await makeTrip(b.driver);
    assert.equal((await request('/hub/trips', aToken, undefined, 200)).total, 0);
    await request('/hub/trips/' + second.trip.id, aToken, undefined, 404);
    await request('/hub/trips/' + second.trip.id + '/finish', aToken, { version: second.trip.version }, 404);
    const first = await makeTrip(a.driver);
    await assert.rejects(db.driverAssignment.create({ data: {
      tripId: first.trip.id, driverId: b.driver.id, role: 'PRIMARY', status: 'ASSIGNED',
      startTime: endTime, endTime: new Date(+endTime + 60000),
    } }), { code: 'P2002' });
    const bToken = (await login(b.user.username)).accessToken;
    const secondDriverPath = '/hub/driver/assignments/' + second.trip.id;
    for (const status of ['DRAFT', 'PLANNED']) {
      await db.trip.update({ where: { id: second.trip.id }, data: { status } });
      assert.equal((await request('/hub/driver/assignments', bToken, undefined, 200)).items.length, 0);
      await request(secondDriverPath, bToken, undefined, 404);
    }
    await db.trip.update({ where: { id: second.trip.id }, data: { status: 'DISPATCHED' } });
    const offer = await request(secondDriverPath, bToken, undefined, 200);
    assert.equal(offer.assignment.status, 'ASSIGNED');
    const dispatcher = (await login('roles_test_transport')).accessToken;
    const lead = (await login('roles_test_lead')).accessToken;
    const otherDispatcher = (await login('roles_test_other')).accessToken;
    assert.notEqual(branch.id, otherBranch.id);
    const warehouseRole = await db.accessRole.findUniqueOrThrow({ where: { code: 'WAREHOUSE_OPERATOR' } });
    const operator = await db.user.create({ data: { username: 'warehouse-' + suffix, fullName: 'QA Warehouse', role: 'STAFF',
      password: f.users.admin.password, roleScopes: { create: { roleId: warehouseRole.id, scopeType: 'LOCATION',
        branchId: branch.id, locationId: warehouse.id } },
    } });
    const warehouseToken = (await login(operator.username)).accessToken;
    assert.deepEqual((await request('/hub/trips', aToken, undefined, 200)).items.map(t => t.id), [first.trip.id]);
    await request('/hub/trips/' + first.trip.id, bToken, undefined, 404);
    const warehouseStop = (trip, stop) => '/warehouses/' + warehouse.id + '/trips/' + trip.id + '/stops/' + stop.id;
    await request('/hub/trips/' + first.trip.id + '/stops/' + first.from.id + '/depart', aToken, { version: first.trip.version }, 404);
    await request('/hub/trips/' + first.trip.id + '/stops/' + first.end.id + '/arrive', aToken, { version: first.trip.version }, 404);
    await request(warehouseStop(first.trip, first.from) + '/depart', aToken, { version: first.trip.version }, 403);
    await request('/warehouses/' + warehouse.id + '/receipts', aToken, {}, 403);

    const acceptPath = '/hub/trips/' + first.trip.id + '/accept';
    const acceptBody = { version: first.trip.version };
    await request(acceptPath, dispatcher, acceptBody, 403);
    await request(acceptPath, bToken, acceptBody, 404);
    await request(acceptPath, aToken, { version: first.trip.version + 1 }, 409);
    const acceptKey = randomUUID();
    const accepted = await Promise.all([
      request(acceptPath, aToken, acceptBody, 201, acceptKey),
      request(acceptPath, aToken, acceptBody, 201, acceptKey),
    ]);
    assert.deepEqual(accepted[0], accepted[1]);
    assert.equal(accepted[0].status, 'ACCEPTED');
    assert.equal(accepted[0].version, first.trip.version + 1);
    const acceptance = await db.executionEvent.findMany({ where: { tripId: first.trip.id, eventType: 'driver.assignment.accepted' } });
    assert.equal(acceptance.length, 1);
    assert.equal(acceptance[0].actorUserId, a.user.id);
    assert.equal(acceptance[0].occurredAt.toISOString(), accepted[0].respondedAt);
    first.trip.version = accepted[0].version;

    const authSession = await db.authSession.findFirstOrThrow({ where: { userId: a.user.id, revokedAt: null } });
    const lease = { tripId: first.trip.id, tripVersion: first.trip.version, assignmentId: first.assignment.id,
      authSessionId: authSession.id, expiresAt: new Date(Date.now() + 240000) };
    const results = await Promise.allSettled([db.driverExecutionSession.create({ data: lease }), db.driverExecutionSession.create({ data: lease })]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'P2002');
    const session = results.find(r => r.status === 'fulfilled').value;
    const otherSession = await db.authSession.findFirstOrThrow({ where: { userId: b.user.id, revokedAt: null } });
    await assert.rejects(db.driverExecutionSession.create({ data: { ...lease, authSessionId: otherSession.id } }), /HUB_DRIVER_SESSION_SCOPE/);
    const gps = { driverId: a.driver.id, vehicleId: first.vehicle.id, tripId: first.trip.id, executionSessionId: session.id,
      deviceCode: 'qa-device', deviceSessionId: session.id, sequence: 1n, latitude: 10, longitude: 106, measuredAt: session.startedAt };
    await db.gpsEvent.create({ data: gps });
    await assert.rejects(db.gpsEvent.create({ data: { ...gps, deviceCode: 'another-device' } }), { code: 'P2002' });
    await assert.rejects(db.gpsEvent.create({ data: { ...gps, sequence: 2n, measuredAt: new Date(+session.startedAt - 1) } }), /HUB_DRIVER_GPS_SCOPE_OR_TIME/);
    const photo = { executionSessionId: session.id, stopTaskId: first.task.id, packageId: first.pkg.id,
      allocationId: first.allocation.id, storageKey: 'qa-private/' + suffix, sha256: 'a'.repeat(64),
      mediaType: 'image/jpeg', sizeBytes: 1024, capturedAt: new Date(),
    };
    await assert.rejects(db.driverPackageProof.create({ data: { ...photo, allocationId: second.allocation.id } }), /HUB_DRIVER_PROOF_SCOPE/);
    const proof = await db.driverPackageProof.create({ data: photo });
    const incident = await db.hubIncident.create({ data: { stopId: first.from.id, packageId: first.pkg.id, kind: 'DAMAGED' } });
    const report = { incidentId: incident.id, actorId: a.user.id, action: 'DRIVER_REPORTED', observedAt: photo.capturedAt, driverProofId: proof.id };
    await assert.rejects(db.hubIncidentEvent.create({ data: report }), /HUB_DRIVER_INCIDENT_EVIDENCE_SCOPE/);
    await db.driverPackageProof.update({ where: { id: proof.id }, data: { uploadStatus: 'UPLOADED', uploadedAt: new Date() } });
    await assert.rejects(db.hubIncidentEvent.create({ data: { ...report, actorId: b.user.id } }), /HUB_DRIVER_INCIDENT_EVIDENCE_SCOPE/);
    const reported = await db.hubIncidentEvent.create({ data: report });
    assert.deepEqual(reported.observedAt, photo.capturedAt);
    const reportPath = '/hub/driver/assignments/' + first.trip.id + '/executions/' + session.id + '/package-incidents';
    const reportBody = {
      stopId: first.from.id, taskId: first.task.id, packageId: first.pkg.id, allocationId: first.allocation.id,
      expectedTripVersion: first.trip.version, expectedAssignmentVersion: first.assignment.version + 1,
      expectedIncidentVersion: incident.version, kind: 'DAMAGED', note: 'Kiện bị móp', observedAt: photo.capturedAt.toISOString(), proofId: proof.id,
    };
    const reportKey = randomUUID();
    const saved = await request(reportPath, aToken, reportBody, 201, reportKey);
    assert.deepEqual(await request(reportPath, aToken, reportBody, 201, reportKey), saved);
    const webReports = '/hub/driver-incident-reports';
    const visible = await request(webReports, dispatcher, undefined, 200);
    const matching = visible.items.filter(row => row.id === saved.eventId);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].note, reportBody.note);
    assert.equal(matching[0].tripNumber, first.trip.tripNumber);
    assert.equal(matching[0].packageCode, first.pkg.packageCode);
    assert.equal((await request(webReports, otherDispatcher, undefined, 200)).items.some(row => row.id === saved.eventId), false);
    await request(webReports + '?branchId=' + branch.id, otherDispatcher, undefined, 403);
    await request(webReports, warehouseToken, undefined, 403);
    await request(webReports, aToken, undefined, 403);
    const depart = await request(warehouseStop(first.trip, first.from) + '/depart', warehouseToken, { version: first.trip.version }, 201);
    const started = await db.trip.findUniqueOrThrow({ where: { id: first.trip.id } });
    assert.equal(started.status, 'IN_PROGRESS');
    assert.ok(started.actualStartTime);
    const monitoring = '/trip-monitoring?search=' + encodeURIComponent(first.trip.tripNumber);
    const pendingDriverIncidents = async () => (await request(monitoring, dispatcher, undefined, 200))
      .items.find(row => row.id === first.trip.id)?.pendingDriverIncidentCount;
    assert.equal(await pendingDriverIncidents(), 1, 'Multiple app reports for one incident count once');
    const tripIncidents = '/hub/trips/' + first.trip.id + '/incidents';
    const incidentPage = await request(tripIncidents + '?source=DRIVER', dispatcher, undefined, 200);
    const entry = incidentPage.items.find(row => row.id === saved.incidentId);
    assert.equal(entry.events[0].note, reportBody.note);
    await request(tripIncidents + '?source=DRIVER', otherDispatcher, undefined, 404);
    const take = { action: 'take', version: entry.version, note: 'Điều phối viên đã tiếp nhận báo cáo.' };
    const takeKey = randomUUID();
    const acknowledged = await request(tripIncidents + '/' + entry.id + '/actions', dispatcher, take, 201, takeKey);
    assert.deepEqual(await request(tripIncidents + '/' + entry.id + '/actions', dispatcher, take, 201, takeKey), acknowledged);
    assert.equal(await pendingDriverIncidents(), 0);
    const mobileIncidents = await request('/hub/driver/assignments/' + first.trip.id + '/package-incidents', aToken, undefined, 200);
    assert.equal(mobileIncidents.find(row => row.id === entry.id)?.status, 'IN_PROGRESS');
    const costList = '/trip-costs/actual';
    const confirmCosts = costList + '/' + first.trip.id + '/confirm';
    const entryPath = '/trips/' + first.trip.id + '/costs/actual';
    const costBody = { category: 'FUEL', amountVnd: '100000', occurredAt: startTime.toISOString(), sourceReference: 'QA-FUEL', commandId: randomUUID() };
    await request(entryPath, dispatcher, costBody, 201);
    const readCost = async () => (await request(costList, lead, undefined, 200)).items.find(row => row.id === first.trip.id);
    assert.equal((await readCost()).confirmationToken, null);
    await request(confirmCosts, lead, { confirmationToken: 'a'.repeat(64) }, 409);
    const final = await request(warehouseStop(first.trip, first.end) + '/arrive', warehouseToken, { version: depart.version }, 201);
    const complete = '/hub/trips/' + first.trip.id + '/complete';
    const key = randomUUID();
    await request(complete, otherDispatcher, { version: final.version }, 404);
    await request('/hub/trips/' + first.trip.id + '/finish', bToken, { version: final.version }, 404);
    const beforeEvents = await db.executionEvent.count({ where: { tripId: first.trip.id } });
    const beforeOutbox = await db.outboxEvent.count({ where: { aggregateId: first.trip.id } });

    // A test-only trigger strips the link after the assignment guard has accepted it.
    await executeSql(db, `
      CREATE FUNCTION qa_discard_completion_link() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW."completionEventId" = NULL; NEW."actualEndTime" = NULL; RETURN NEW; END $$;
      CREATE TRIGGER zz_qa_discard_completion_link BEFORE UPDATE ON driver_assignments
      FOR EACH ROW WHEN (NEW."completionEventId" IS NOT NULL) EXECUTE FUNCTION qa_discard_completion_link();
    `);
    try {
      await request(complete, dispatcher, { version: final.version }, 409, key);
      const persisted = await db.trip.findUniqueOrThrow({ where: { id: first.trip.id } });
      assert.equal(persisted.status, 'IN_PROGRESS');
      assert.equal(persisted.version, final.version);
      assert.equal(await db.executionEvent.count({ where: { tripId: first.trip.id } }), beforeEvents);
      assert.equal(await db.outboxEvent.count({ where: { aggregateId: first.trip.id } }), beforeOutbox);
      assert.equal(await db.processedCommand.count({ where: { idempotencyKey: key } }), 0);
      assert.equal((await db.driverExecutionSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt, null);
    } finally {
      await executeSql(db, `
        DROP TRIGGER zz_qa_discard_completion_link ON driver_assignments;
        DROP FUNCTION qa_discard_completion_link();
      `);
    }
    const replies = await Promise.all([
      request(complete, dispatcher, { version: final.version }, 201, key),
      request(complete, dispatcher, { version: final.version }, 201, key),
    ]);
    assert.deepEqual(replies[0], replies[1]);
    const actual = await db.trip.findUniqueOrThrow({ where: { id: first.trip.id } });
    const event = await db.executionEvent.findFirstOrThrow({ where: { tripId: actual.id, eventType: 'TRIP_COMPLETED' } });
    const assignment = await db.driverAssignment.findUniqueOrThrow({ where: { id: first.assignment.id } });
    assert.equal(actual.status, 'COMPLETED');
    await db.tripCostEstimate.create({ data: { tripId: actual.id, planVersion: actual.approvedPlanVersion ?? actual.version,
      amountVnd: '120000', source: 'MANUAL', approvedAt: startTime } });
    const quote = await readCost();
    assert.equal(quote.estimateVnd, '120000.0000');
    assert.equal(quote.differenceVnd, '-20000.0000');
    assert.equal(quote.actual[0].approved, null);
    await request(costList, dispatcher, undefined, 403);
    await request(costList + '?branchId=' + otherBranch.id, lead, undefined, 403);
    await request(entryPath, dispatcher, { ...costBody, category: 'TOLL', amountVnd: '50000', commandId: randomUUID() }, 201);
    await request(confirmCosts, lead, { confirmationToken: quote.confirmationToken }, 409);
    const currentCost = await readCost();
    assert.equal(currentCost.differenceVnd, '30000.0000');
    await Promise.all([0, 1].map(() => request(confirmCosts, lead, { confirmationToken: currentCost.confirmationToken }, 201)));
    const confirmedCost = await readCost();
    assert.equal(confirmedCost.actual[0].approved, '150000.0000');
    assert.equal(confirmedCost.pendingCount, 0);
    assert.equal(await db.auditLog.count({ where: { entityType: 'Trip', entityId: actual.id, action: 'TRIP_ACTUAL_COSTS_CONFIRMED' } }), 1);
    assert.equal(event.actorUserId, f.users.transport.id);
    assert.equal(event.id, assignment.completionEventId);
    assert.deepEqual(event.occurredAt, assignment.actualEndTime);
    assert.deepEqual(event.occurredAt, actual.actualEndTime);
    assert.equal(await db.executionEvent.count({ where: { tripId: actual.id, eventType: 'TRIP_COMPLETED' } }), 1);
    assert.equal(await db.processedCommand.count({ where: { idempotencyKey: key } }), 1);
    assert.equal(await db.outboxEvent.count({ where: { aggregateId: actual.id } }), beforeOutbox + 2);
    assert.deepEqual((await db.driverExecutionSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt, actual.actualEndTime);
    await assert.rejects(db.gpsEvent.create({ data: { ...gps, sequence: 2n } }), /HUB_DRIVER_GPS_SCOPE_OR_TIME/);

    const fleetPresencePath = '/fleet/drivers/' + a.driver.id + '/presence';
    const needsCheckIn = await request(fleetPresencePath, dispatcher, undefined, 200);
    assert.equal(needsCheckIn.status, 'AVAILABLE');
    assert.equal(needsCheckIn.confirmation, null);
    assert.equal((await request(checkInPath, aToken, undefined, 200)).confirmation, null);
    const backAtWarehouseKey = randomUUID();
    const [backAtWarehouse, replay, repeated] = await Promise.all([
      request(checkInPath, aToken, checkInPayload, 201, backAtWarehouseKey),
      request(checkInPath, aToken, checkInPayload, 201, backAtWarehouseKey),
      request(checkInPath, aToken, checkInPayload, 201),
    ]);
    assert.notEqual(backAtWarehouse.confirmation.id, beforeTrip.confirmation.id, 'A trip completed between check-ins at the same warehouse');
    assert.ok(Date.parse(beforeTrip.confirmation.confirmedAt) < +actual.actualEndTime);
    assert.ok(Date.parse(backAtWarehouse.confirmation.confirmedAt) >= +actual.actualEndTime);
    assert.deepEqual(replay, backAtWarehouse);
    assert.deepEqual(repeated, backAtWarehouse);
    assert.deepEqual(await request(checkInPath, aToken, checkInPayload, 201, beforeTripKey), beforeTrip);
    assert.deepEqual((await request(fleetPresencePath, dispatcher, undefined, 200)).confirmation, backAtWarehouse.confirmation);
    assert.equal(await db.driverPresenceConfirmation.count({ where: { shiftId: shift.id } }), 2);

    const departurePath = warehouseStop(second.trip, second.from) + '/depart';
    const departureBody = { version: second.trip.version };
    const departureKey = randomUUID();
    const premature = await request(departurePath, warehouseToken, departureBody, 409, departureKey);
    assert.equal(premature.code, 'HUB_PRIMARY_DRIVER_NOT_ACCEPTED');
    assert.equal((await db.trip.findUniqueOrThrow({ where: { id: second.trip.id } })).actualStartTime, null);
    assert.equal((await db.tripStop.findUniqueOrThrow({ where: { id: second.from.id } })).actualDepartureTime, null);

    const responsePath = secondDriverPath + '/' + second.assignment.id + '/response';
    const response = { expectedTripVersion: second.trip.version, expectedAssignmentVersion: second.assignment.version, decision: 'ACCEPT' };
    const responseKey = randomUUID();
    const outbox = { aggregateId: second.trip.id, eventType: { in: ['HUB_TRIP_UPDATED', 'WAREHOUSE_UPDATED'] } };
    const beforeResponse = await db.outboxEvent.count({ where: outbox });
    const acceptedResponses = await Promise.all([0, 1].map(() => request(responsePath, bToken, response, 201, responseKey)));
    assert.deepEqual(acceptedResponses[0], acceptedResponses[1]);
    assert.equal(acceptedResponses[0].assignment.status, 'ACCEPTED');
    assert.equal(await db.outboxEvent.count({ where: outbox }), beforeResponse + 2);
    assert.equal(await db.executionEvent.count({ where: { tripId: second.trip.id, eventType: 'driver.assignment.accepted' } }), 1);
    const stops = await request('/warehouses/' + warehouse.id + '/stops', warehouseToken, undefined, 200);
    assert.equal(stops.items.find(stop => stop.id === second.from.id).trip.departureDriverStatus, 'ACCEPTED');
    const secondDepart = await request(departurePath, warehouseToken, departureBody, 201, departureKey);
    const secondEnd = await request(warehouseStop(second.trip, second.end) + '/arrive', warehouseToken, { version: secondDepart.version }, 201);
    await request('/hub/trips/' + second.trip.id + '/finish', bToken, { version: secondEnd.version }, 201);
    assert.equal((await request(secondDriverPath, bToken, undefined, 200)).trip.status, 'COMPLETED');

    // Exercise recovery of a trip started by an earlier version of the API.
    const legacy = await makeTrip(b.driver);
    await db.trip.update({ where: { id: legacy.trip.id }, data: { status: 'IN_PROGRESS', actualStartTime: startTime } });
    await db.tripStop.update({ where: { id: legacy.from.id }, data: { actualDepartureTime: startTime } });
    const legacyEnd = await request(warehouseStop(legacy.trip, legacy.end) + '/arrive', warehouseToken, { version: legacy.trip.version }, 201);
    const recoveredPath = '/hub/trips/' + legacy.trip.id;
    const blocked = await request(recoveredPath + '/complete', dispatcher, { version: legacyEnd.version }, 409);
    assert.equal(blocked.code, 'HUB_PRIMARY_DRIVER_NOT_ACCEPTED');
    const recovered = await request(recoveredPath + '/accept', bToken, { version: legacyEnd.version }, 201);
    await request(recoveredPath + '/finish', bToken, { version: recovered.version }, 201);
    const driverEvent = await db.executionEvent.findFirstOrThrow({ where: { tripId: legacy.trip.id, eventType: 'TRIP_COMPLETED' } });
    assert.equal(driverEvent.actorUserId, b.user.id);
    assert.deepEqual((await request(fleetPresencePath, dispatcher, undefined, 200)).confirmation, backAtWarehouse.confirmation);
  } finally {
    await app.close();
  }
});
