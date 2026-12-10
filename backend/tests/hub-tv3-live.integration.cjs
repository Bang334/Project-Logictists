const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, readdir, writeFile, utimes } = require('node:fs/promises');
const { setTimeout: sleep } = require('node:timers/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { start, fixtures, configure, executeSql, roleMigration, password, PrismaClient } = require('./three-roles-app.cjs');
const { expireDriverGps, cleanOrphanDriverPhotos } = require('../scripts/hub-driver-data-maintenance.cjs');

test('TV3 Driver authority, GPS, private PHOTO and package incident on shared PostgreSQL', { timeout: 90_000 }, async () => {
  configure();
  process.env.DRIVER_PROOF_STORAGE_ROOT = await mkdtemp(join(tmpdir(), 'tv3-proof-qa-'));
  const db = new PrismaClient();
  let app;
  try {
    const seed = await fixtures(db, { hubGeography: true });
    await executeSql(db, roleMigration());
    for (const code of ['driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute']) {
      const permission = await db.permission.findUniqueOrThrow({ where: { code } });
      const identity = { roleId: seed.roles.DRIVER.id, permissionId: permission.id };
      await db.rolePermission.upsert({ where: { roleId_permissionId: identity }, update: {}, create: identity });
    }
    const runtime = await start(0, true);
    app = runtime.app;
    const [branch] = seed.branches;
    const [origin, destination] = seed.locations;
    const from = new Date(Date.now() - 60_000), to = new Date(Date.now() + 3_600_000);
    function at(location) {
      return { locationId: location.id, address: location.address, latitude: location.latitude, longitude: location.longitude };
    }
    async function driver() {
      const username = 'tv3-' + randomUUID();
      const user = await db.user.create({ data: { username, fullName: 'TV3 fixture', role: 'DRIVER', password: seed.users.admin.password,
        roleScopes: { create: { roleId: seed.roles.DRIVER.id, scopeType: 'BRANCH', branchId: branch.id } },
        driver: { create: { fullName: 'Driver fixture', citizenId: username, phone: '000', licenseNumber: username,
          licenseClass: 'C', licenseExpiry: new Date('2040-01-01'), homeBranchId: branch.id } },
      }, include: { driver: true } });
      const { accessToken } = await request('/auth/login', 200, undefined, { username, password });
      return { user, token: accessToken };
    }
    async function request(route, status, token, payload, key = randomUUID()) {
      const form = payload instanceof FormData;
      const response = await fetch(runtime.base + route, { method: payload === undefined ? 'GET' : 'POST',
        headers: { ...(!form && payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Idempotency-Key': key },
        body: form ? payload : payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(12_000),
      });
      const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
      assert.ok([status].flat().includes(response.status), `${route} expected ${status} and returned ${response.status} (${result?.code ?? 'no code'})`);
      return result;
    }
    const owner = await driver(), other = await driver();
    assert.deepEqual((await request('/hub/driver/assignments', 200, owner.token)).items, []);
    const order = await db.order.create({ data: { orderNumber: 'TV3-' + randomUUID(), branchId: branch.id,
      customerId: seed.customers[0].id, status: 'DRAFT', transportMode: 'HUB_TO_HUB',
      stops: { create: [origin, destination].map((location, index) => ({ ...at(location), type: index ? 'DELIVERY' : 'PICKUP',
        sequence: index + 1, contactName: 'QA', contactPhone: '000' })) },
      items: { create: { description: 'Synthetic cargo', packageType: 'CARTON', quantity: 2, weightKg: 2, volumeM3: 0.002,
        packages: { create: Array.from({ length: 2 }, () => ({ packageCode: 'TV3-' + randomUUID(), lengthMm: 100, widthMm: 100,
          heightMm: 100, weightG: 1000n, measurementSource: 'USER_DECLARED' })) } } },
    }, include: { items: { include: { packages: true } } } });
    const vehicle = await db.vehicle.create({ data: { plateNumber: 'TV3-' + randomUUID(), model: 'Fixture',
      vehicleTypeId: seed.vehicles[0].vehicleTypeId, homeBranchId: branch.id } });
    const trip = await db.trip.create({ data: { tripNumber: 'TV3-' + randomUUID(), managingBranchId: branch.id, vehicleId: vehicle.id,
      status: 'DISPATCHED', plannedStartTime: from, plannedEndTime: to,
      stops: { create: { ...at(origin), sequence: 1, stopType: 'PICKUP' } },
      assignments: { create: { driverId: owner.user.driver.id, status: 'ASSIGNED', startTime: from, endTime: to } },
    }, include: { assignments: true, stops: true } });
    const [assignment] = trip.assignments;
    const [stop] = trip.stops;
    const targetFor = async pkg => {
      const allocation = await db.allocation.create({ data: { tripId: trip.id, orderItemId: order.items[0].id,
        packageId: pkg.id, allocatedQuantity: 1 } });
      const task = await db.stopTask.create({ data: { tripStopId: stop.id, orderId: order.id, allocationId: allocation.id,
        packageId: pkg.id, action: 'LOAD', plannedQuantity: 1 } });
      return { stopId: stop.id, taskId: task.id, packageId: pkg.id, allocationId: allocation.id };
    };
    const target = await targetFor(order.items[0].packages[0]);
    const another = await targetFor(order.items[0].packages[1]);
    const route = '/hub/driver/assignments/' + trip.id;
    const response = route + '/' + assignment.id + '/response';
    const startRoute = route + '/' + assignment.id + '/explicit-start';
    const version = { expectedTripVersion: trip.version, expectedAssignmentVersion: assignment.version };
    await request(route, 404, other.token);
    await request(startRoute, 409, owner.token, version);
    const accepted = await request(response, 201, owner.token, { ...version, decision: 'ACCEPT' });
    const acceptedVersion = { ...version, expectedAssignmentVersion: accepted.assignment.version };
    const startKey = randomUUID();
    const [first, replay] = await Promise.all(Array.from({ length: 2 }, () => request(startRoute, 201, owner.token, acceptedVersion, startKey)));
    assert.deepEqual(first, replay);
    await request(startRoute, 409, owner.token, acceptedVersion);
    const { execution } = first;
    assert.equal(await db.driverExecutionSession.count({ where: { tripId: trip.id, revokedAt: null } }), 1);
    assert.equal(await db.processedCommand.count({ where: { idempotencyKey: startKey } }), 1);
    const persistedTrip = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
    assert.equal(persistedTrip.status, 'DISPATCHED');
    assert.equal(persistedTrip.actualStartTime, null);
    assert.equal(persistedTrip.version, trip.version);
    const active = route + '/executions/' + execution.id;
    const tracking = (await request(route, 200, owner.token)).tracking;
    assert.equal(tracking.session.id, execution.id);
    assert.equal((await request(active + '/renew', 201, owner.token, {})).id, execution.id);
    await request(active + '/gps/latest', 404, other.token);
    const sample = { sequence: '2', measuredAt: new Date().toISOString(), latitude: 10.101, longitude: 106.101 };
    const batch = samples => ({ samples });
    const gps = active + '/gps';
    const stored = await request(gps, 201, owner.token, batch([sample]));
    const duplicate = await request(gps, 201, owner.token, batch([sample]));
    assert.equal(stored.samples[0].outcome, 'STORED');
    assert.equal(duplicate.samples[0].outcome, 'DUPLICATE');
    assert.equal(stored.samples[0].receivedAt, duplicate.samples[0].receivedAt);
    assert.equal((await request(gps, 409, owner.token, batch([{ ...sample, latitude: 10.102 }]))).code, 'GPS_SEQUENCE_CONFLICT');
    await request(gps, 201, owner.token, batch([{ ...sample, sequence: '1', measuredAt: execution.startedAt, latitude: 10.100 }]));
    const latest = await request(gps + '/latest', 200, owner.token);
    assert.equal(latest.position.sequence, '2');
    assert.equal(latest.position.freshness, 'FRESH');
    assert.equal(await db.gpsEvent.count({ where: { executionSessionId: execution.id } }), 2);
    assert.equal(Number((await db.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } })).currentLatitude), sample.latitude);

    const pixels = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZFoAAAAASUVORK5CYII=', 'base64');
    const sha256 = createHash('sha256').update(pixels).digest('hex');
    const photoForm = extra => {
      const form = new FormData();
      const params = { ...acceptedVersion, ...target, mime: 'image/png', size: pixels.length, capturedAt: execution.startedAt, sha256, ...extra };
      Object.entries(params).forEach(([key, value]) => form.set(key, String(value)));
      form.set('file', new Blob([pixels], { type: 'image/png' }), 'synthetic.png');
      return form;
    };
    const proofs = active + '/proofs';
    assert.equal((await request(proofs, 400, owner.token, photoForm({ sha256: '0'.repeat(64) }))).code, 'PHOTO_HASH_MISMATCH');
    const photoKey = randomUUID(), racingPhotoKey = randomUUID();
    const [photo, photoConflict] = await Promise.all([
      request(proofs, [201, 409], owner.token, photoForm(), photoKey),
      request(proofs, [201, 409], owner.token, photoForm(), racingPhotoKey),
    ]);
    const initial = photo.evidenceId ? photo : photoConflict;
    assert.ok(initial.evidenceId);
    assert.equal((photo.evidenceId ? photoConflict : photo).code, 'ACTIVE_PROOF_CHANGED');
    assert.deepEqual(await request(proofs, 201, owner.token, photoForm(), photo.evidenceId ? photoKey : racingPhotoKey), initial);
    const downloads = proofs + '/' + initial.evidenceId;
    assert.deepEqual(await request(downloads, 200, owner.token), pixels);
    await request(downloads, 404, other.token);
    await executeSql(db, `CREATE FUNCTION qa_tv3_fail_photo() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."supersedesId" IS NOT NULL THEN RAISE EXCEPTION 'HUB_QA_TEST_REPLACEMENT_ROLLBACK' USING ERRCODE = '23514'; END IF;
      RETURN NEW; END $$;
      CREATE TRIGGER qa_tv3_fail_photo BEFORE INSERT ON driver_package_proofs
      FOR EACH ROW EXECUTE FUNCTION qa_tv3_fail_photo();`);
    try {
      const failedKey = randomUUID();
      await request(proofs, 409, owner.token, photoForm({ replacesId: initial.evidenceId }), failedKey);
      assert.equal(await db.processedCommand.count({ where: { idempotencyKey: failedKey } }), 0);
      assert.equal(await db.driverPackageProof.count({ where: { executionSessionId: execution.id } }), 1);
      assert.equal((await readdir(process.env.DRIVER_PROOF_STORAGE_ROOT)).length, 1);
    } finally {
      await executeSql(db, `DROP TRIGGER qa_tv3_fail_photo ON driver_package_proofs;
        DROP FUNCTION qa_tv3_fail_photo();`);
    }
    const replaced = await Promise.all([
      request(proofs, [201, 409], owner.token, photoForm({ replacesId: initial.evidenceId })),
      request(proofs, [201, 409], owner.token, photoForm({ replacesId: initial.evidenceId })),
    ]);
    const replacement = replaced.find(result => result.evidenceId);
    assert.equal(replaced.filter(result => result.evidenceId).length, 1);
    assert.equal(await db.driverPackageProof.count({ where: { executionSessionId: execution.id, replacement: null, uploadStatus: 'UPLOADED' } }), 1);
    const incidentRoute = active + '/package-incidents';
    const report = { ...acceptedVersion, ...target, kind: 'DAMAGED', note: 'Synthetic Driver observation', expectedIncidentVersion: 0,
      observedAt: execution.startedAt, proofId: replacement.evidenceId };
    await request(incidentRoute, 404, owner.token, { ...report, ...another });
    const incidentKey = randomUUID();
    const incident = await request(incidentRoute, 201, owner.token, report, incidentKey);
    assert.deepEqual(await request(incidentRoute, 201, owner.token, report, incidentKey), incident);
    const append = await request(incidentRoute, 201, owner.token, { ...report, expectedIncidentVersion: incident.version });
    assert.equal(append.incidentId, incident.incidentId);
    assert.equal(await db.hubIncidentEvent.count({ where: { incidentId: incident.incidentId, actorId: owner.user.id } }), 2);

    const orphan = join(process.env.DRIVER_PROOF_STORAGE_ROOT, randomUUID() + '.photo');
    await writeFile(orphan, pixels);
    const yesterday = new Date(Date.now() - 172_800_000);
    await utimes(orphan, yesterday, yesterday);
    assert.equal(await cleanOrphanDriverPhotos(db, process.env.DRIVER_PROOF_STORAGE_ROOT), 1);
    assert.equal((await readdir(process.env.DRIVER_PROOF_STORAGE_ROOT)).length, 2);
    const oldReceivedAt = new Date(Date.now() - 31 * 86_400_000);
    await db.gpsEvent.updateMany({ where: { executionSessionId: execution.id, sequence: 1n }, data: { receivedAt: oldReceivedAt } });
    assert.ok(await expireDriverGps(db, 30) >= 1);
    assert.equal(await db.gpsEvent.count({ where: { executionSessionId: execution.id } }), 1);

    const [shortened] = await db.$queryRaw`SELECT clock_timestamp() + interval '1 second' AS expires`;
    await db.driverExecutionSession.update({ where: { id: execution.id }, data: { expiresAt: shortened.expires } });
    await sleep(1100);
    assert.equal((await request(active + '/renew', 403, owner.token, {})).code, 'TRACKING_SCOPE_DENIED');
    assert.deepEqual(await request(startRoute, 201, owner.token, acceptedVersion, startKey), first);
    assert.equal((await request(route, 200, owner.token)).tracking.session, null);
    assert.equal(await db.driverExecutionSession.count({ where: { tripId: trip.id } }), 1);

    await request('/auth/logout', 200, owner.token, {});
    await request(gps + '/latest', 401, owner.token);
    const fresh = (await request('/auth/login', 200, undefined, { username: owner.user.username, password })).accessToken;
    assert.equal((await request(route, 200, fresh)).tracking.session, null);
    await request(gps, 403, fresh, batch([sample]));
    const next = await request(startRoute, 201, fresh, acceptedVersion);
    assert.notEqual(next.execution.id, execution.id);
    assert.ok((await db.driverExecutionSession.findUniqueOrThrow({ where: { id: execution.id } })).revokedAt);
    assert.equal(await db.gpsEvent.count({ where: { executionSessionId: next.execution.id } }), 0);
  } finally {
    if (app) await app.close();
    await db.$disconnect();
  }
});
