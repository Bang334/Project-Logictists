const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, readdir, writeFile, utimes } = require('node:fs/promises');
const { setTimeout: sleep } = require('node:timers/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { start, fixtures, configure, executeSql, roleMigration, password, PrismaClient } = require('./three-roles-app.cjs');
const { expireDriverGps, cleanOrphanDriverPhotos } = require('../scripts/hub-driver-data-maintenance.cjs');
const { stableJson } = require('../dist/src/hub/hub-command.service');

test('TV3 Driver authority, GPS, private PHOTO and package incident on shared PostgreSQL', { timeout: 90_000 }, async () => {
  configure();
  // The fixture controls scan timing explicitly, independent of the local demo worker.
  process.env.TMS_GPS_ALERT_WORKER = 'false';
  process.env.TMS_ASSIGNMENT_EXPIRY_WORKER = 'true';
  process.env.DRIVER_PROOF_SUPABASE_URL = '';
  process.env.DRIVER_PROOF_SUPABASE_KEY = '';
  process.env.DRIVER_PROOF_STORAGE_ROOT = await mkdtemp(join(tmpdir(), 'tv3-proof-qa-'));
  const db = new PrismaClient();
  let app;
  try {
    const seed = await fixtures(db, { hubGeography: true });
    await executeSql(db, roleMigration());
    for (const code of ['driver.profile.read', 'driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute']) {
      const permission = await db.permission.upsert({ where: { code }, update: {}, create: { code, description: code } });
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
          ...(typeof token === 'string' ? { Authorization: 'Bearer ' + token } : token ? {
            Authorization: 'Bearer ' + token.accessToken, 'X-Branch-Id': token.branchId,
          } : {}), 'Idempotency-Key': key },
        body: form ? payload : payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(12_000),
      });
      const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
      assert.ok([status].flat().includes(response.status), `${route} expected ${status} and returned ${response.status} (${result?.code ?? 'no code'})`);
      return result;
    }
    const owner = await driver(), other = await driver();
    const { accessToken: dispatcher } = await request('/auth/login', 200, undefined, { username: seed.users.admin.username, password });
    const otherBranch = { accessToken: dispatcher, branchId: seed.branches[1].id };
    const driverId = owner.user.driver.id;
    const presencePath = '/hub/driver/presence';
    const fleetPresence = '/fleet/drivers/' + driverId + '/presence';
    assert.equal((await request(presencePath, 200, owner.token)).status, 'OUT_OF_SHIFT');
    await request(presencePath, 403, dispatcher);
    await request(fleetPresence, [403, 404], otherBranch);
    const shift = await db.driverShift.create({ data: { driverId, startsAt: from, endsAt: to, recordedById: seed.users.admin.id, reason: 'QA shift' } });
    const scopedWarehouses = await request(`${presencePath}?search=${encodeURIComponent(origin.code)}`, 200, owner.token);
    assert.equal(scopedWarehouses.status, 'AVAILABLE');
    assert.deepEqual(scopedWarehouses.warehouses.map(row => row.id), [origin.id]);
    assert.equal((await request(presencePath, 404, owner.token, { shiftId: shift.id, warehouseId: destination.id })).code, 'PRESENCE_WAREHOUSE_NOT_FOUND');
    assert.equal((await request(presencePath, 409, owner.token, { shiftId: randomUUID(), warehouseId: origin.id })).code, 'PRESENCE_SHIFT_CHANGED');
    const present = { shiftId: shift.id, warehouseId: origin.id };
    const presenceKey = randomUUID();
    const confirmations = await Promise.all([presenceKey, presenceKey, randomUUID()].map(key => request(presencePath, 201, owner.token, present, key)));
    assert.ok(confirmations.every(row => row.confirmation.id === confirmations[0].confirmation.id));
    assert.equal(await db.driverPresenceConfirmation.count({ where: { shiftId: shift.id } }), 1);
    assert.equal((await request(presencePath, 409, owner.token, { ...present, warehouseId: destination.id }, presenceKey)).code, 'IDEMPOTENCY_CONFLICT');
    assert.deepEqual((await request(fleetPresence, 200, dispatcher)).confirmation, confirmations[0].confirmation);
    assert.equal((await request(presencePath, 200, other.token)).confirmation, null);
    assert.deepEqual((await request('/hub/driver/assignments', 200, owner.token)).items, []);
    const order = await db.order.create({ data: { orderNumber: 'HUB-TV3-' + randomUUID(), branchId: branch.id,
      customerId: seed.customers[0].id, status: 'DRAFT',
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
    const offeredAt = new Date(Date.now() - 31 * 60 * 1000);
    const direct = await db.driverAssignment.update({ where: { id: assignment.id }, data: {
      status: 'ACCEPTED', offeredAt, version: { increment: 1 },
    } });
    const acceptedVersion = { ...version, expectedAssignmentVersion: direct.version };
    const publishedDetail = await request(route, 200, owner.token);
    assert.equal(publishedDetail.assignment.respondedAt, null);
    assert.equal(publishedDetail.assignment.offeredAt, offeredAt.toISOString());
    assert.equal(publishedDetail.tracking.session, null);
    const oldCommand = { ...version, decision: 'ACCEPT' };
    const oldKey = randomUUID();
    assert.equal((await request(response, 409, owner.token, oldCommand, oldKey)).code, 'ASSIGNMENT_RESPONSE_DISABLED');
    assert.equal((await request('/hub/trips/'+trip.id+'/accept', 409, owner.token, { version: trip.version })).code, 'ASSIGNMENT_RESPONSE_DISABLED');
    assert.equal(await db.processedCommand.count({ where: { idempotencyKey: oldKey } }), 0);
    const replayFixtures = [
      { path: response, commandType: 'HUB_DRIVER_ASSIGNMENT_RESPONSE', body: oldCommand,
        payload: { ...oldCommand, tripId: trip.id, assignmentId: assignment.id },
        result: { commandId: randomUUID(), assignment: { id: assignment.id, status: 'ACCEPTED', respondedAt: offeredAt.toISOString() } } },
      { path: '/hub/trips/' + trip.id + '/accept', commandType: 'HUB_DRIVER_ACCEPT', body: { version: trip.version },
        payload: { tripId: trip.id, version: trip.version },
        result: { id: trip.id, version: trip.version, assignmentId: assignment.id, status: 'ACCEPTED', respondedAt: offeredAt.toISOString() } },
    ];
    for (const fixture of replayFixtures) {
      const idempotencyKey = randomUUID();
      await db.processedCommand.create({ data: {
        ...(fixture.result.commandId ? { id: fixture.result.commandId } : {}), actorUserId: owner.user.id,
        commandType: fixture.commandType, idempotencyKey, status: 'COMPLETED',
        requestHash: createHash('sha256').update(stableJson(fixture.payload)).digest('hex'), result: fixture.result,
      } });
      assert.deepEqual(await request(fixture.path, 201, owner.token, fixture.body, idempotencyKey), fixture.result);
      const changed = 'version' in fixture.body ? { version: trip.version + 1 } : { ...oldCommand, expectedTripVersion: trip.version + 1 };
      assert.equal((await request(fixture.path, 409, owner.token, changed, idempotencyKey)).code, 'IDEMPOTENCY_CONFLICT');
      await request(fixture.path, 404, other.token, fixture.body, idempotencyKey);
    }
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
    const tripReport = active + '/trip-incidents';
    const reports = '/hub/trips/' + trip.id + '/trip-incidents';
    const msg = { ...acceptedVersion, kind:'VEHICLE_BREAKDOWN', continuation:'STOP_REQUIRED',
      note:'Stopped at the gate', observedAt: execution.startedAt };
    await request(tripReport, 400, owner.token, {...msg,note:'   '});
    await request(tripReport, 409, owner.token, {...msg,expectedTripVersion:999});
    await request(tripReport, 404, other.token, msg);
    const command = randomUUID();
    const [created,repeated] = await Promise.all([1,2].map(()=>request(tripReport,201,owner.token,msg,command)));
    assert.deepEqual(created,repeated);
    assert.equal(created.status,'OPEN');
    await request(tripReport,409,owner.token,{...msg,note:'changed'},command);
    await request(reports,404,otherBranch);
    await request(reports,403,owner.token);
    const list = await request(reports,200,dispatcher);
    assert.equal(list.total,1);
    assert.equal(list.items[0].continuation,'STOP_REQUIRED');
    const inbox = '/hub/trip-incidents';
    const urgent = await request(inbox+'?priority=URGENT&pageSize=1',200,dispatcher);
    assert.equal(urgent.counts.open,1);
    const filtered = await request('/trip-monitoring?search=unrelated-search',200,dispatcher);
    assert.equal(filtered.total,0);
    assert.equal(filtered.activeReportTotal,1);
    assert.equal((await request('/trip-monitoring',200,otherBranch)).activeReportTotal,0);
    assert.equal(urgent.counts.urgent,1);
    assert.equal(urgent.items[0].trip.managingBranchId,branch.id);
    assert.equal(urgent.items[0].id,created.id);
    assert.equal((await request(inbox,200,otherBranch)).total,0);
    await request(inbox+'?branchId='+branch.id,403,otherBranch);
    await request(inbox,403,owner.token);
    assert.equal((await request(inbox+'?kind=ACCIDENT',200,dispatcher)).total,0);
    const actions = reports + '/' + created.id + '/actions';
    const ack = {action:'ACKNOWLEDGE',version:1,driverMessage:'Received'};
    await request(actions,409,dispatcher,{...ack,action:'RESOLVE'});
    const race = await Promise.all([1,2].map(()=>request(actions,[201,409],dispatcher,ack)));
    assert.equal(race.filter(r=>r.status==='ACKNOWLEDGED').length,1);
    assert.equal(race.filter(r=>r.code==='VERSION_CONFLICT').length,1);
    const resolved = await request(actions,201,dispatcher,{action:'RESOLVE',version:2,driverMessage:'Repaired'});
    assert.equal(resolved.version,3);
    const closed = await request(inbox+'?priority=ACTIVE',200,dispatcher);
    assert.equal(closed.total,0);
    assert.equal(closed.counts.urgent,0);
    assert.equal(closed.counts.resolved,1);
    assert.equal((await request(inbox+'?status=RESOLVED&search='+trip.tripNumber,200,dispatcher)).total,1);
    const feedback = (await request(route+'/trip-incidents',200,owner.token)).items[0];
    assert.equal(feedback.latestDriverMessage,'Repaired');
    assert.equal(feedback.status,'RESOLVED');
    assert.equal(await db.tripIncidentEvent.count({where:{incidentId:created.id}}),3);
    assert.deepEqual(await db.trip.findUnique({where:{id:trip.id}}),persistedTrip);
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
    const monitorGps = '/trip-monitoring/' + trip.id + '/gps';
    const listedTrip = async () => (await request('/trip-monitoring?search='+trip.tripNumber,200,dispatcher)).items[0];
    assert.equal((await listedTrip()).gpsStatus, null);
    assert.equal((await request(monitorGps, 200, dispatcher)).position, null);
    await request(monitorGps, [403, 404], otherBranch);
    await db.trip.update({ where: { id: trip.id }, data: { status: 'IN_PROGRESS', actualStartTime: from } });
    try {
      assert.equal((await request(presencePath, 200, owner.token)).status, 'ON_TRIP');
      assert.equal((await request(presencePath, 409, owner.token, present)).code, 'PRESENCE_UNAVAILABLE');
      const {position,trail} = await request(monitorGps, 200, dispatcher);
      assert.deepEqual(trail,[[[sample.longitude,10.100],[sample.longitude,sample.latitude]]]);
      await db.gpsEvent.updateMany({where:{executionSessionId:execution.id,sequence:1n},data:{accuracyM:50}});
      assert.deepEqual((await request(monitorGps,200,dispatcher)).trail,[]);
      await db.gpsEvent.updateMany({where:{executionSessionId:execution.id,sequence:1n},data:{accuracyM:null}});
      assert.equal((await request(monitorGps,200,dispatcher)).trail.length,1);
      assert.equal(position.freshness, 'FRESH');
      assert.equal((await listedTrip()).gpsStatus, 'FRESH');
      assert.equal(position.measuredAt, sample.measuredAt);
      assert.equal(position.latitude, sample.latitude);
      const old = new Date(Date.now() - 121_000);
      await db.gpsEvent.updateMany({ where: { executionSessionId: execution.id }, data: { measuredAt: old } });
      assert.equal((await request(monitorGps, 200, dispatcher)).position.freshness, 'STALE');
      assert.equal((await listedTrip()).gpsStatus, 'STALE');
      await db.gpsEvent.updateMany({ where: { executionSessionId: execution.id, sequence: 1n }, data: { measuredAt: new Date(execution.startedAt) } });
      await db.gpsEvent.updateMany({ where: { executionSessionId: execution.id, sequence: 2n }, data: { measuredAt: new Date(sample.measuredAt) } });
    } finally {
      await db.trip.update({ where: { id: trip.id }, data: { status: 'DISPATCHED', actualStartTime: null } });
    }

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
    const readiness = async id => (await request(route+'/proof-readiness',200,owner.token)).items.find(r=>r.taskId===id);
    assert.equal((await readiness(target.taskId)).handoverLockedReason,'HUB_VISIT_ARRIVAL_REQUIRED');
    await request(proofs,409,owner.token,photoForm());
    await db.package.updateMany({where:{id:{in:[target.packageId,another.packageId]}},data:{status:'ALLOCATED',currentLocationId:origin.id}});
    await db.tripStop.update({where:{id:stop.id},data:{actualArrivalTime: new Date(execution.startedAt),status:'ARRIVED'}});
    assert.equal((await readiness(target.taskId)).canUploadHandoverPhoto,true);
    const photoKey = randomUUID(), racingPhotoKey = randomUUID();
    const [photo, photoConflict] = await Promise.all([
      request(proofs, [201, 409], owner.token, photoForm(), photoKey),
      request(proofs, [201, 409], owner.token, photoForm(), racingPhotoKey),
    ]);
    const initial = photo.evidenceId ? photo : photoConflict;
    assert.ok(initial.evidenceId);
    assert.equal((photo.evidenceId ? photoConflict : photo).code, 'ACTIVE_PROOF_CHANGED');
    assert.deepEqual(await request(proofs, 201, owner.token, photoForm(), photo.evidenceId ? photoKey : racingPhotoKey), initial);
    const web = '/hub/trips/' + trip.id + '/driver-proofs';
    const image = web + '/' + initial.evidenceId + '/content';
    await request(image,404,otherBranch);
    await request(image,403,owner.token);
    assert.deepEqual(await request(image,200,dispatcher),pixels);
    assert.equal((await request(web,200,dispatcher)).items[0].storageKey,undefined);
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
    await request(image,404,dispatcher);
    assert.equal((await request(web,200,dispatcher)).items[0].id,replacement.evidenceId);
    const incidentRoute = active + '/package-incidents';
    const report = { ...acceptedVersion, ...target, kind: 'DAMAGED', note: 'Synthetic Driver observation', expectedIncidentVersion: 0,
      observedAt: execution.startedAt, proofId: replacement.evidenceId };
    await request(incidentRoute, 404, owner.token, { ...report, ...another });
    const incidentKey = randomUUID();
    const incident = await request(incidentRoute, 201, owner.token, report, incidentKey);
    assert.deepEqual(await request(incidentRoute, 201, owner.token, report, incidentKey), incident);
    const history = '/hub/trips/'+trip.id+'/incidents/'+incident.incidentId+'/events';
    assert.equal((await request(history,200,dispatcher)).items[0].driverProof.id,replacement.evidenceId);
    const append = await request(incidentRoute, 201, owner.token, { ...report, expectedIncidentVersion: incident.version });
    assert.equal(append.incidentId, incident.incidentId);
    assert.equal(await db.hubIncidentEvent.count({ where: { incidentId: incident.incidentId, actorId: owner.user.id } }), 2);

    const third = await request(proofs,201,owner.token,photoForm({replacesId:replacement.evidenceId}));
    assert.equal((await request(web,200,dispatcher)).items[0].id,third.evidenceId);
    assert.equal((await request(history,200,dispatcher)).items.find(e=>e.id===incident.eventId).driverProof.isCurrent,false);
    assert.deepEqual(await request(web+'/'+replacement.evidenceId+'/content',200,dispatcher),pixels);
    const currentFile=join(process.env.DRIVER_PROOF_STORAGE_ROOT,third.evidenceId+'.photo');
    await writeFile(currentFile,Buffer.from('corrupted'));
    assert.equal((await request(web+'/'+third.evidenceId+'/content',503,dispatcher)).code,'DRIVER_PROOF_UNAVAILABLE');
    await writeFile(currentFile,pixels);
    const orphan = join(process.env.DRIVER_PROOF_STORAGE_ROOT, randomUUID() + '.photo');
    await writeFile(orphan, pixels);
    const yesterday = new Date(Date.now() - 172_800_000);
    await utimes(orphan, yesterday, yesterday);
    assert.equal(await cleanOrphanDriverPhotos(db, process.env.DRIVER_PROOF_STORAGE_ROOT), 1);
    assert.equal((await readdir(process.env.DRIVER_PROOF_STORAGE_ROOT)).length, 3);
    const unloadStop = await db.tripStop.create({data:{...at(destination),sequence:2,tripId:trip.id,stopType:'DELIVERY'}});
    const unload = await db.stopTask.create({data:{tripStopId:unloadStop.id,orderId:order.id,allocationId:target.allocationId,
      packageId:target.packageId,action:'UNLOAD',plannedQuantity:1}});
    const unloadTarget={...target,stopId:unloadStop.id,taskId:unload.id};
    await request(proofs,409,owner.token,photoForm(unloadTarget));
    await db.package.update({where:{id:target.packageId},data:{currentLocationId:null,currentTripId:trip.id,status:'LOADED'}});
    await db.stopTask.update({where:{id:target.taskId},data:{actualQuantity:1}});
    await db.tripStop.update({where:{id:stop.id},data:{status:'COMPLETED'}});
    assert.equal((await readiness(target.taskId)).canReplaceHandoverPhoto,true);
    const originalAssignment = await db.driverAssignment.findUniqueOrThrow({where:{id:assignment.id}});
    const departure = new Date();
    await db.tripStop.update({where:{id:stop.id},data:{actualDepartureTime:departure}});
    await db.trip.update({where:{id:trip.id},data:{status:'IN_PROGRESS',actualStartTime:from}});
    try {
      const healthLevels = async () => [
        (await request(monitorGps,200,dispatcher)).gpsHealth.level,
        (await listedTrip()).gpsHealth.level,
        (await request(route,200,owner.token)).gpsHealth.level,
      ];
      assert.deepEqual(await healthLevels(), ['WATCH','WATCH','WATCH']);
      const before = new Date(Date.now()-700000);
      await db.driverAssignment.update({where:{id:assignment.id},data:{respondedAt:before}});
      await db.tripStop.update({where:{id:stop.id},data:{actualArrivalTime:before,actualDepartureTime:before}});
      assert.deepEqual(await healthLevels(), ['OK','OK','OK']);
      const {scanGpsAlerts}=require('../dist/src/trip-monitoring/gps-alerts');
      const reminder=route+'/gps-alert';
      assert.equal((await request(reminder,200,owner.token)).alert,null);
      for (const [seconds,level] of [[320,'WARNING'],[620,'HIGH']]) {
        await db.gpsEvent.updateMany({where:{executionSessionId:execution.id},data:{measuredAt:new Date(Date.now()-seconds*1000)}});
        assert.deepEqual(await healthLevels(), [level,level,level]);
        if (level==='WARNING') {
          const other = new PrismaClient();
          try {
            // Start already owns this row. Scanner must skip it without opening an alert.
            await other.$transaction(async tx=>{
              await tx.$queryRaw`SELECT id FROM trips WHERE id=${trip.id} FOR UPDATE`;
              await scanGpsAlerts(db);
              assert.equal(await tx.gpsAlert.count({where:{tripId:trip.id}}),0);
            });
            // Stop the client between SQL calls immediately after acquiring FOR SHARE.
            let stalled=false;
            const orphan = {
              trip: db.trip,
              $transaction: (fn,opts)=>db.$transaction(tx=>fn(new Proxy(tx,{
                get(target,key) {
                  if(key!=='$queryRaw') return target[key];
                  return async (...args)=>{
                    const rows=await target.$queryRaw(...args);
                    if(args[0].join('').includes('FOR SHARE') && rows.some(r=>r.id===trip.id)){
                      stalled=true;
                      await sleep(6200);
                      await other.$transaction(async cmd=>{
                        await cmd.$queryRaw`SELECT id FROM trips WHERE id=${trip.id} FOR UPDATE NOWAIT`;
                        const [free]=await cmd.$queryRaw`SELECT pg_try_advisory_xact_lock(4278,0) AS ok`;
                        assert.equal(free.ok,true);
                      });
                      console.log('QA idle scanner released trip row and worker lock');
                      throw new Error('QA_CLIENT_PAUSED');
                    }
                    return rows;
                  };
                }
              })),opts)
            };
            await assert.rejects(scanGpsAlerts(orphan),/QA_CLIENT_PAUSED/);
            assert.equal(stalled,true);
          } finally {await other.$disconnect();}
        }
        await Promise.all([scanGpsAlerts(db),scanGpsAlerts(db)]);
        assert.equal((await request(reminder,200,owner.token)).alert.level,level);
        assert.equal((await request('/trip-monitoring?gpsLevel='+level,200,dispatcher)).items[0].id,trip.id);
      }
      const {alert}=await request(reminder,200,owner.token);
      const seen=route+'/gps-alerts/'+alert.alertId+'/seen';
      const act='/trip-monitoring/'+trip.id+'/gps-alerts/'+alert.alertId+'/actions';
      const key=randomUUID();
      assert.equal(alert.version,2);
      assert.equal(alert.driverSeenAt,null);
      await request(reminder,404,other.token);
      await request(act,[403,404],otherBranch,{version:2,action:'ACK'});
      const ack=await request(act,200,dispatcher,{version:2,action:'ACK'},key);
      assert.deepEqual(await request(act,200,dispatcher,{version:2,action:'ACK'},key),ack);
      assert.equal((await request(act,409,dispatcher,{version:2,action:'REMIND'},key)).code,'IDEMPOTENCY_CONFLICT');
      assert.equal((await request(seen,409,owner.token,{version:2})).code,'VERSION_CONFLICT');
      assert.equal((await request(seen,200,owner.token,{version:3})).version,4);
      assert.ok((await listedTrip()).gpsHealth.driverSeenAt);
      assert.equal((await request(act,429,dispatcher,{version:4,action:'REMIND'})).code,'REMINDER_COOLDOWN');
      await db.gpsAlert.update({where:{id:alert.alertId},data:{lastReminderAt:new Date(Date.now()-301000)}});
      assert.equal((await request(act,200,dispatcher,{version:4,action:'REMIND'})).version,5);
      assert.equal((await request(reminder,200,owner.token)).alert.driverSeenAt,null);
      const setAge=seconds=>db.gpsEvent.updateMany({where:{executionSessionId:execution.id},data:{measuredAt:new Date(Date.now()-seconds*1000)}});
      await setAge(180);
      await scanGpsAlerts(db);
      assert.deepEqual(await healthLevels(),['HIGH','HIGH','HIGH']);
      await setAge(1);
      assert.equal((await request(reminder,200,owner.token)).alert,null);
      await scanGpsAlerts(db);
      assert.equal((await request(seen,409,owner.token,{version:5})).code,'ALERT_CLOSED');
      const history=await db.gpsAlertEvent.findMany({where:{alertId:alert.alertId},orderBy:{version:'asc'}});
      assert.deepEqual(history.map(e=>e.action),['AUTO_REMIND','ESCALATE','ACK','SEEN','REMIND','CLOSE']);
      assert.equal(history.at(-1).reason,'RECOVERED');
      await setAge(620);
      await scanGpsAlerts(db);
      const second=(await request(reminder,200,owner.token)).alert;
      assert.equal(second.version,1);
      assert.equal(second.level,'HIGH');
      const restEvent = {tripId:trip.id,actorUserId:owner.user.id,commandId:first.commandId,payload:{assignmentId:assignment.id}};
      await db.executionEvent.create({data:{...restEvent,eventSequence:901,eventType:'DRIVER_REST_STARTED',occurredAt:new Date(Date.now()-1000)}});
      assert.deepEqual(await healthLevels(), ['INACTIVE','INACTIVE','INACTIVE']);
      await scanGpsAlerts(db);
      assert.equal((await db.gpsAlert.findUniqueOrThrow({where:{id:second.alertId}})).closeReason,'REST');
      await db.executionEvent.create({data:{...restEvent,eventSequence:902,eventType:'DRIVER_REST_ENDED',occurredAt:new Date()}});
      assert.deepEqual(await healthLevels(), ['WATCH','WATCH','WATCH']);
    } finally {
      await db.driverAssignment.update({where:{id:assignment.id},data:{respondedAt:originalAssignment.respondedAt}});
      await db.tripStop.update({where:{id:stop.id},data:{actualArrivalTime:new Date(execution.startedAt),actualDepartureTime:departure}});
      await db.gpsEvent.updateMany({where:{executionSessionId:execution.id,sequence:1n},data:{measuredAt:new Date(execution.startedAt)}});
      await db.gpsEvent.updateMany({where:{executionSessionId:execution.id,sequence:2n},data:{measuredAt:new Date(sample.measuredAt)}});
      await db.trip.update({where:{id:trip.id},data:{status:'DISPATCHED',actualStartTime:null}});
    }
    assert.equal((await request(proofs,409,owner.token,photoForm({replacesId:third.evidenceId}))).code,'PACKAGE_HANDOVER_ALREADY_RECORDED');
    assert.deepEqual(await request(proofs,201,owner.token,photoForm(),photo.evidenceId ? photoKey : racingPhotoKey),initial);
    assert.equal((await readiness(target.taskId)).canReportDamage,true);
    await request(proofs,400,owner.token,photoForm({purpose:'INCIDENT',replacesId:third.evidenceId}));
    const incidentPhotoKey=randomUUID(), damage={purpose:'INCIDENT',capturedAt:new Date().toISOString()};
    const evidence=await request(proofs,201,owner.token,photoForm(damage),incidentPhotoKey);
    assert.equal(evidence.purpose,'INCIDENT');
    assert.deepEqual(await request(proofs,201,owner.token,photoForm(damage),incidentPhotoKey),evidence);
    assert.equal((await request(proofs,200,owner.token))[0].id,third.evidenceId);
    assert.equal((await request(web,200,dispatcher)).total,1);
    const damaged={...report,proofId:evidence.evidenceId,expectedIncidentVersion:append.version,observedAt:new Date().toISOString()};
    const recorded=await request(incidentRoute,201,owner.token,damaged);
    assert.equal((await request(incidentRoute,409,owner.token,{...damaged,expectedIncidentVersion:recorded.version})).code,'INCIDENT_PROOF_ALREADY_USED');
    await request(incidentRoute,201,owner.token,{...damaged,expectedIncidentVersion:recorded.version,proofId:undefined});
    const linked=await request(web+'?purpose=INCIDENT',200,dispatcher);
    assert.equal(linked.total,1);
    assert.equal(linked.items[0].incidentEvents[0].id,recorded.eventId);
    assert.equal((await request(web+'?view=HISTORY',200,dispatcher)).total,4);
    assert.deepEqual(await request(image+'?view=HISTORY',200,dispatcher),pixels);
    await request(image+'?view=HISTORY',404,otherBranch);
    await db.tripStop.update({where:{id:unloadStop.id},data:{actualArrivalTime:new Date(),status:'ARRIVED'}});
    assert.equal((await readiness(target.taskId)).canReportDamage,false);
    assert.equal((await readiness(unload.id)).canUploadHandoverPhoto,true);
    const drop=await request(proofs,201,owner.token,photoForm({...unloadTarget,capturedAt:new Date().toISOString()}));
    await db.stopTask.update({where:{id:unload.id},data:{actualQuantity:1}});
    await db.package.update({where:{id:target.packageId},data:{currentTripId:null,currentLocationId:destination.id,status:'DELIVERED'}});
    await request(proofs,409,owner.token,photoForm({...unloadTarget,replacesId:drop.evidenceId}));
    assert.equal((await readiness(unload.id)).canReportDamage,false);
    const oldReceivedAt = new Date(Date.now() - 31 * 86_400_000);
    await db.gpsEvent.updateMany({ where: { executionSessionId: execution.id, sequence: 1n }, data: { receivedAt: oldReceivedAt } });
    assert.ok(await expireDriverGps(db, 30) >= 1);
    assert.equal(await db.gpsEvent.count({ where: { executionSessionId: execution.id } }), 1);

    const [shortened] = await db.$queryRaw`SELECT clock_timestamp() + interval '1 second' AS expires`;
    await db.driverExecutionSession.update({ where: { id: execution.id }, data: { expiresAt: shortened.expires } });
    await sleep(1100);
    assert.equal((await request(active + '/renew', 403, owner.token, {})).code, 'TRACKING_SCOPE_DENIED');
    await request(tripReport,403,owner.token,msg);
    assert.deepEqual(await request(web+'/'+replacement.evidenceId+'/content',200,dispatcher),pixels);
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
    await db.$transaction(async tx => {
      const completedAt = new Date();
      await tx.trip.update({ where: { id: trip.id }, data: { status: 'COMPLETED', actualStartTime: from, actualEndTime: completedAt } });
      const completion = await tx.executionEvent.create({ data: { tripId: trip.id, actorUserId: owner.user.id,
        eventType: 'TRIP_COMPLETED', occurredAt: completedAt, commandId: first.commandId, eventSequence: 990,
        payload: { assignmentId: assignment.id } } });
      await tx.driverAssignment.update({ where: { id: assignment.id }, data: { actualEndTime: completedAt, completionEventId: completion.id } });
    });
    assert.equal((await request(route+'/proof-history',200,fresh)).total,5);
    await request(route+'/proof-history',404,other.token);
    assert.deepEqual(await request(route+'/proof-history/'+evidence.evidenceId+'/content',200,fresh),pixels);
    await request(route+'/proof-history/'+evidence.evidenceId+'/content',404,other.token);
    await request(startRoute,409,fresh,acceptedVersion);
    const offer = await db.trip.create({data:{
      tripNumber:'TV3-EXP-'+randomUUID(), managingBranchId:branch.id, vehicleId:vehicle.id,
      status:'DISPATCHED', plannedStartTime:from, plannedEndTime:to,
      stops:{create:{...at(origin),sequence:1,stopType:'PICKUP',tasks:{create:{
        orderId:order.id,action:'LOAD',plannedQuantity:1,
      }}}},
      assignments:{create:{driverId, startTime:from, endTime:to}},
    },include:{assignments:true}});
    const pending = offer.assignments[0];
    const reservation = {tripId:offer.id, startsAt:from, endsAt:to, status:'ACTIVE'};
    const held = await db.resourceReservation.create({data:{...reservation,driverId}});
    const truck = await db.resourceReservation.create({data:{...reservation,vehicleId:vehicle.id}});
    await db.driverAssignment.update({where:{id:pending.id},data:{offeredAt:new Date(Date.now()-1801000)}});
    const late = await request('/hub/driver/assignments/'+offer.id+'/'+pending.id+'/response',409,fresh,{
      decision:'ACCEPT',expectedTripVersion:offer.version,expectedAssignmentVersion:pending.version,
    });
    assert.equal(late.code,'ASSIGNMENT_RESPONSE_DISABLED');
    assert.equal((await request('/hub/trips/'+offer.id+'/accept',409,fresh,{version:offer.version})).code,'ASSIGNMENT_RESPONSE_DISABLED');
    const unchanged = await db.driverAssignment.findUniqueOrThrow({where:{id:pending.id}});
    assert.equal(unchanged.status,'ASSIGNED');
    assert.equal(unchanged.version,pending.version);
    assert.equal(unchanged.respondedAt,null);
    assert.equal((await db.resourceReservation.findUniqueOrThrow({where:{id:held.id}})).status,'ACTIVE');
    assert.equal((await db.resourceReservation.findUniqueOrThrow({where:{id:truck.id}})).status,'ACTIVE');
    assert.equal((await db.trip.findUniqueOrThrow({where:{id:offer.id}})).status,'DISPATCHED');
    assert.equal(await db.auditLog.count({where:{entityId:pending.id,action:'DRIVER_ASSIGNMENT_EXPIRED'}}),0);
    assert.equal(await db.outboxEvent.count({where:{aggregateId:offer.id,eventType:'HUB_TRIP_UPDATED'}}),0);
  } finally {
    if (app) await app.close();
    await db.$disconnect();
  }
});
