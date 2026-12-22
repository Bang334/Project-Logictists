const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { io } = require('../../frontend/node_modules/socket.io-client');
const { OutboxEventPublisher } = require('../dist/src/common/services/outbox-event.publisher');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { start, fixtures, configure, executeSql, roleMigration, password, PrismaClient } = require('./three-roles-app.cjs');

// Requires the isolated roles-test database and a local optimizer.
const optimizerPort = Number(process.env.HUB_HANDOFF_OPTIMIZER_PORT ?? 58000);
assert.ok(Number.isInteger(optimizerPort) && optimizerPort >= 1 && optimizerPort <= 65535);
const optimizer = 'http://127.0.0.1:' + optimizerPort;
const millimeters = centimeters => Math.round(centimeters * 10);
const handoffCases = ['automatic-borrowed', 'automatic-shared', 'automatic-admin', 'same-branch-end', 'foreign-branch-end', 'departure-shared', 'grouped-visit',
  'spatial', 'routing', 'cancel-ready', 'cancel-assigned', 'cancel-loaded', 'cancel-shared', 'cancel-race', 'cancel-trip',
  'cancel-trip-race', 'cancel-trip-split', 'relay', 'recovery-rejection', 'recovery-breakdown', 'warehouse-admin', 'account-admin', 'account-employee-profile',
  'driver-replacement-fallback', 'driver-replacement', 'driver-replacement-race', 'driver-replacement-after-arrive'];
const selectedCases = process.env.HUB_HANDOFF_CASES?.split(',').map(name => name.trim()) ?? handoffCases;
const directAssignmentCases = selectedCases.every(name => name.startsWith('driver-replacement') ||
  name === 'automatic-admin' || name === 'grouped-visit');

async function plan(mode, vehicleId, orderId, packages, source, destination) {
  const vehicle = { id: vehicleId, plate_number: 'FIXTURE', length_cm: 100, width_cm: 100, height_cm: 100, payload_limit_kg: 500 };
  const items = packages.map(pkg => ({
    id: pkg.id, order_id: pkg.orderId ?? orderId, length_cm: 100, width_cm: 100, height_cm: 25, weight_kg: Number(pkg.weightG) / 1000,
    cargo_kind: 'STANDARD', allow_upper_tier: true, max_top_load_g: 30000,
  }));
  const point = loc => ({ id: loc.id, name: loc.name, latitude: loc.latitude, longitude: loc.longitude });
  const pickup = point(source), delivery = point(destination);
  const payload = mode === 'routing' ? {
    job_id: randomUUID(), vehicle, depot: pickup, max_time_seconds: 3,
    orders: [{ id: orderId, order_number: orderId, pickup_location: pickup, delivery_location: delivery, items, service_time_sec: 60 }],
    // A deterministic road matrix for the isolated optimizer case, not provider data.
    distance_matrix_meters: [[0, 0, 12000], [0, 0, 12000], [12000, 12000, 0]],
    duration_matrix_seconds: [[0, 0, 900], [0, 0, 900], [900, 900, 0]],
  } : { vehicle, stops: [
    { stop_id: 'pickup', sequence: 1, stop_type: 'PICKUP', items_to_load: mode === 'grouped-visit' ? items.slice(0, 2) : items },
    ...(mode === 'grouped-visit' ? [{ stop_id: 'pickup-2', sequence: 2, stop_type: 'PICKUP', items_to_load: items.slice(2) }] : []),
    { stop_id: 'delivery', sequence: mode === 'grouped-visit' ? 3 : 2, stop_type: 'DELIVERY', items_to_unload: packages.map(pkg => pkg.id) },
  ] };
  const response = await fetch(optimizer + (mode === 'routing' ? '/optimize' : '/validate-spatial'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, demo_stacking: { max_tiers: 3, lift_clearance_cm: 5, owner_mode: 'ANY_CUSTOMER', max_top_load_percent: 30 } }),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  let schedule;
  if (mode === 'routing') {
    assert.equal(result.status, 'SUCCESS', JSON.stringify(result.diagnostics));
    schedule = result.stops.filter(s => s.order_id === orderId);
    assert.deepEqual(schedule.map(s => [s.stop_type, s.location_id]), [['PICKUP', source.id], ['DELIVERY', destination.id]]);
  }
  const packing = mode === 'routing' ? result.spatial_validation : result;
  assert.ok(packing?.is_valid && packing.demo_stacking, JSON.stringify({ valid: packing?.is_valid, code: packing?.violation_code, stacking: packing?.demo_stacking }));
  const loaded = packing.step_states.find(s => s.placed_items.length === packages.length);
  const unloaded = packing.step_states.find(s => s.unload_sequence?.length === packages.length);
  assert.ok(loaded && unloaded);
  assert.ok(loaded.placed_items.some(p => p.z > 0 && p.support_item_id), 'Fixture must exercise stacked cargo');
  assert.deepEqual(unloaded.placed_items, []);
  return { steps: mode === 'grouped-visit' ? packing.step_states : [loaded, unloaded], schedule };
}

test('warehouse handoff and cancellation on PostgreSQL with actual optimizer validation', { timeout: 180000 }, async t => {
  assert.ok(selectedCases.every(name => handoffCases.includes(name)), 'HUB_HANDOFF_CASES contains an unknown case.');
  configure();
  process.env.OPTIMIZER_URL = optimizer;
  // QA fixtures must not inherit the local demo order or crew filters.
  for (const key of ['TMS_HUB_AUTO_DEMO_ORDER_IDS', 'TMS_HUB_AUTO_DEMO_CUSTOMER_IDS', 'TMS_HUB_AUTO_INCLUDE_CREATED_FROM',
    'TMS_HUB_DEMO_COHORT_BRANCH', 'TMS_HUB_AUTO_DEMO_RESOURCE_TAG']) process.env[key] = '';
  const setup = new PrismaClient();
  let f, accounts, relayFinal, relayLead;
  try {
    if (selectedCases.some(name => name.startsWith('automatic-'))) {
      assert.equal(await setup.order.count({
        where: {
          OR: [{ reviewStatus: { not: null } }, { orderNumber: { startsWith: 'HUB-' } }],
          packages: { some: { status: 'READY', currentTripId: null } },
        },
      }), 0, 'Automatic handoff cases require a clean QA database with no ready hub orders from previous runs.');
    }
    f = await fixtures(setup, { hubGeography: true });
    f.locations = await Promise.all(f.locations.map((warehouse, index) => setup.location.create({ data: {
      code: 'handoff-warehouse-' + randomUUID(), name: warehouse.name, type: 'CENTRAL_WAREHOUSE',
      managingBranchId: warehouse.managingBranchId, provinceCode: warehouse.provinceCode, address: warehouse.address,
      latitude: index === 1 ? 10.1 : warehouse.latitude, longitude: warehouse.longitude,
    } })));
    await executeSql(setup, roleMigration());
    await executeSql(setup, readFileSync(join(__dirname, '../prisma/migrations/20261201010000_hub_operational_permissions/migration.sql'), 'utf8'));
    const [completionTrigger] = await setup.$queryRaw`SELECT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = 'trips'::regclass AND tgname = 'trip_completion_evidence'
    ) AS present`;
    if (!completionTrigger.present) {
      // A schema-only QA bootstrap must install the real deferred completion constraint.
      const current = readFileSync(join(__dirname, '../prisma/migrations/20261208110000_hub_driver_execution/migration.sql'), 'utf8');
      const initial = readFileSync(join(__dirname, '../prisma/migrations/20261013090000_driver_trip_completion/migration.sql'), 'utf8');
      await executeSql(setup, current.slice(current.indexOf('CREATE OR REPLACE FUNCTION validate_trip_completion()'), current.indexOf('-- Hub completion has no legacy')));
      await executeSql(setup, initial.slice(initial.indexOf('CREATE CONSTRAINT TRIGGER trip_completion_evidence'), initial.lastIndexOf('COMMIT;')));
    }
    await setup.vehicleType.update({ where: { code: 'ROLE-TYPE' },
      data: { rearDoorWidthMm: 1900, rearDoorHeightMm: 1900 } });
    for (const code of ['driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute']) {
      const permission = await setup.permission.upsert({ where: { code }, update: {}, create: { code, description: code } });
      const identity = { roleId: f.roles.DRIVER.id, permissionId: permission.id };
      await setup.rolePermission.upsert({ where: { roleId_permissionId: identity }, update: {}, create: identity });
    }
    const role = await setup.accessRole.findUniqueOrThrow({ where: { code: 'WAREHOUSE_OPERATOR' } });
    relayFinal = await setup.location.create({ data: {
      code: 'relay-final-' + randomUUID(), name: 'Relay final warehouse', type: 'CENTRAL_WAREHOUSE',
      managingBranchId: f.branches[0].id, provinceCode: 'HP', address: 'Relay final', latitude: 10.2, longitude: 106,
    } });
    relayLead = await setup.user.create({ data: { username: 'relay-lead-' + randomUUID(), fullName: 'Relay lead',
      role: 'DISPATCHER', password: f.users.admin.password,
      roleScopes: { create: { roleId: f.roles.BRANCH_DISPATCH_LEAD.id, scopeType: 'BRANCH', branchId: f.branches[1].id } },
    } });
    accounts = await Promise.all([...f.locations, relayFinal].map(location => setup.user.create({ data: {
      username: 'handoff-' + randomUUID(), fullName: 'Handoff fixture', role: 'STAFF', password: f.users.admin.password,
      branchId: location.managingBranchId, locationId: location.id,
      roleScopes: { create: { roleId: role.id, scopeType: 'LOCATION', branchId: location.managingBranchId, locationId: location.id } },
    } })));
  } finally { await setup.$disconnect(); }
  const { app, db, base } = await start(0, true);
  app.useLogger(['error']);
  // Exercise the real trip API and spatial validator with a deterministic road provider.
  const { MapboxService } = require('../dist/src/mapbox/mapbox.service');
  const maps = app.get(MapboxService);
  maps.getRoute = async coordinates => {
    const stationary = coordinates.every(point => point.join() === coordinates[0].join());
    return { distanceKm: stationary ? 0 : 12, durationMinutes: stationary ? 0 : 30, geometry: { type: 'LineString', coordinates } };
  };
  maps.getRoadMatrix = async coordinates => ({
    durationsSeconds: coordinates.map(a => coordinates.map(b => a.join() === b.join() ? 0 : 600)),
    distancesMeters: coordinates.map(a => coordinates.map(b => a.join() === b.join() ? 0 : 12000)),
  });
  async function call(path, token, body, expected, key = randomUUID(), method = 'POST') {
    const response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key,
        ...(typeof token === 'string' ? { Authorization: 'Bearer ' + token } : token ? {
          Authorization: 'Bearer ' + token.accessToken, 'X-Branch-Id': token.branchId,
        } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
    });
    const result = await response.json();
    const detail = path + ' ' + JSON.stringify(result.message ?? result.code ?? '');
    if (Array.isArray(expected)) {
      assert.ok(expected.includes(response.status), response.status + ' ' + detail);
      return { status: response.status, result };
    }
    assert.equal(response.status, expected, detail);
    return result;
  }
  // The warehouse-only fixture does not log in to the Driver app.
  const acceptFixtureAssignment = tripId => db.driverAssignment.updateMany({
    where: { tripId, role: 'PRIMARY', status: 'ASSIGNED' },
    data: { status: 'ACCEPTED', respondedAt: new Date() },
  });
  // Exercise operating milestones after the scheduled start without waiting for the planning fixture's future shift.
  const reachScheduledStart = tripId => db.trip.update({
    where: { id: tripId }, data: { plannedStartTime: new Date() },
  });
  const login = async username => (await call('/auth/login', null, { username, password }, 200)).accessToken;
  const driverUser = branchId => db.user.create({
    data: { username: 'handoff-driver-' + randomUUID(), fullName: 'Driver fixture', role: 'DRIVER',
      password: f.users.admin.password, branchId,
      roleScopes: { create: { roleId: f.roles.DRIVER.id, scopeType: 'BRANCH', branchId } },
    },
  });
  try {
    // Login attempt counters are shared by IP. Serialize fixture logins so the
    // assertions below exercise cancellation contention, not login cleanup.
    const tokens = [];
    for (const username of accounts.map(a => a.username)) tokens.push(await login(username));
    const [sourceToken, destToken, finalToken] = tokens;
    const admin = await login('roles_test_admin');
    const dispatcher = directAssignmentCases ? admin : await login('roles_test_transport');
    const lead = directAssignmentCases ? admin : await login('roles_test_lead');
    const outsideDispatcher = directAssignmentCases ? { accessToken: admin, branchId: f.branches[1].id } : await login('roles_test_other');
    const secondLead = directAssignmentCases ? admin : await login(relayLead.username);
    const [source, destination] = f.locations;
    const checkIn = (location, vehicle, token, expected = 201) => call(
      '/warehouses/' + location.id + '/vehicles/' + vehicle.id + '/check-in',
      token, { expectedUpdatedAt: vehicle.updatedAt.toISOString() }, expected,
    );
    const readVehicle = id => db.vehicle.findUniqueOrThrow({ where: { id } });
    const hubVehicles = (branchId, token) => call(
      '/vehicles/available?transportMode=HUB_TO_HUB&branchId=' + branchId,
      token, undefined, 200, undefined, 'GET',
    );
    const vehicleType = await db.vehicleType.create({ data: {
      code: 'handoff-' + randomUUID(), name: 'Handoff test', lengthCm: 100, widthCm: 100, heightCm: 100,
      rearDoorHeightMm: 1000, rearDoorWidthMm: 1000, payloadCapacityKg: 500, volumeCapacityM3: 1,
    } });
    await db.warehouseServiceRoute.create({ data: {
      sourceLocationId: source.id, destinationLocationId: destination.id, effectiveFrom: new Date(Date.now() - 60000),
    } });
    await db.warehouseServiceRoute.create({ data: { sourceLocationId: destination.id, destinationLocationId: relayFinal.id, effectiveFrom: new Date(Date.now() - 60000) } });
    if (!directAssignmentCases) await t.test('vehicle-presence-toggle', async () => {
      const vehicle = await db.vehicle.create({ data: { plateNumber: 'presence-' + randomUUID(), model: 'Presence fixture',
        homeBranchId: source.managingBranchId, homeDepotLocationId: source.id, vehicleTypeId: vehicleType.id } });
      const vehiclesUrl = `/warehouses/${source.id}/vehicles`;
      const checkout = `${vehiclesUrl}/${vehicle.id}/check-out`;
      const get = (url, token, status = 200) => call(url, token, undefined, status, undefined, 'GET');
      const lookupUrl = (id, plate) => `/warehouses/${id}/vehicles/lookup?plateNumber=${encodeURIComponent(plate)}`;
      const search = lookupUrl(source.id, vehicle.plateNumber.replaceAll('-', '.').toUpperCase());
      const parkedRow = async () => (await get(vehiclesUrl + '?view=parked', sourceToken)).items.find(row => row.id === vehicle.id);
      const overviewRow = async (location, token) => (await get(`/warehouses/${location.id}/vehicles?view=parking-overview`, token)).items.find(row => row.id === vehicle.id);
      const actionState = async () => {
        const data = await get(vehiclesUrl + '?view=roster', dispatcher);
        const row = data.items.find(item => item.id === vehicle.id);
        return [row.canCheckIn, row.canCheckOut];
      };
      assert.deepEqual(await actionState(), [true, false]);
      assert.equal(await parkedRow(), undefined);
      const staffRoster = (await get(vehiclesUrl + '?view=roster', sourceToken)).items.find(row => row.id === vehicle.id);
      assert.deepEqual([staffRoster.canCheckIn, staffRoster.canCheckOut], [false, false]);
      await get(vehiclesUrl + '?view=parking-overview', sourceToken, 403);
      await get(vehiclesUrl + '?view=parking-overview', admin, 403);
      let overview = await overviewRow(source, dispatcher);
      assert.equal(overview.source, 'REGISTERED_DEPOT');
      assert.equal(overview.warehousePresentSince, null);
      assert.equal(await overviewRow(destination, outsideDispatcher), undefined);
      assert.deepEqual(await get(search, dispatcher), { state: 'CHECK_IN',
        vehicle: { id: vehicle.id, plateNumber: vehicle.plateNumber, updatedAt: vehicle.updatedAt.toISOString() } });
      await get(search, outsideDispatcher, 404);
      await get(search, sourceToken, 403);
      await get(search, lead, 403);
      await get(lookupUrl(source.id, '%'), dispatcher, 400);
      assert.deepEqual(await get(lookupUrl(source.id, 'unknown-' + randomUUID().slice(0, 8)), dispatcher), { state: 'NOT_FOUND' });
      const lastLocationAt = new Date(Date.now() - 60000);
      const withPosition = await db.vehicle.update({ where: { id: vehicle.id }, data: {
        currentLatitude: source.latitude, currentLongitude: source.longitude, lastLocationAt,
      } });
      overview = await overviewRow(source, dispatcher);
      assert.equal(overview.source, 'LAST_POSITION');
      assert.equal(overview.lastLocationAt, lastLocationAt.toISOString());
      assert.equal(overview.warehousePresentSince, null);
      assert.ok((await hubVehicles(source.managingBranchId, dispatcher)).every(row => row.id !== vehicle.id));
      await checkIn(source, withPosition, sourceToken, 403);
      await checkIn(source, withPosition, outsideDispatcher, 404);
      const parked = await checkIn(source, withPosition, dispatcher);
      assert.deepEqual(await actionState(), [false, true]);
      assert.equal((await parkedRow()).source, 'WAREHOUSE');
      assert.equal((await overviewRow(source, dispatcher)).source, 'WAREHOUSE');
      assert.equal((await parkedRow()).warehousePresentSince, parked.warehousePresentSince);
      assert.deepEqual(await get(search, dispatcher), { state: 'PARKED' });
      assert.deepEqual(await get(lookupUrl(destination.id, vehicle.plateNumber), outsideDispatcher), { state: 'OTHER_WAREHOUSE' });
      assert.ok((await hubVehicles(source.managingBranchId, dispatcher)).some(row => row.id === vehicle.id));
      const body = { expectedUpdatedAt: parked.updatedAt };
      await call(checkout, outsideDispatcher, body, 404);
      await call(checkout, sourceToken, body, 403);
      await call(checkout, dispatcher, { expectedUpdatedAt: vehicle.updatedAt.toISOString() }, 409);
      const key = randomUUID();
      const checkedOut = await Promise.all([call(checkout, dispatcher, body, 201, key), call(checkout, dispatcher, body, 201, key)]);
      assert.deepEqual(checkedOut[0], checkedOut[1]);
      assert.equal(checkedOut[0].warehousePresentSince, null);
      assert.equal(checkedOut[0].warehousePresenceLocationId, null);
      assert.equal(checkedOut[0].status, 'AVAILABLE');
      assert.deepEqual(await actionState(), [true, false]);
      assert.equal(await parkedRow(), undefined);
      assert.equal(await overviewRow(source, dispatcher), undefined);
      assert.deepEqual(await get(lookupUrl(destination.id, vehicle.plateNumber), outsideDispatcher), { state: 'OUTSIDE_HOME_DEPOT' });
      assert.ok((await hubVehicles(source.managingBranchId, dispatcher)).every(row => row.id !== vehicle.id));
      const audit = await db.auditLog.findMany({ where: { entityType: 'Vehicle', entityId: vehicle.id, action: 'WAREHOUSE_CHECK_OUT' } });
      assert.equal(audit.length, 1);
      assert.equal(audit[0].actorUserId, f.users.transport.id);
      assert.equal(audit[0].changeSummary.departedAt, checkedOut[0].updatedAt);
      const returned = await checkIn(source, await readVehicle(vehicle.id), dispatcher);
      assert.notEqual(returned.warehousePresentSince, parked.warehousePresentSince);
      assert.deepEqual(await actionState(), [false, true]);
      await call(checkout, dispatcher, body, 409);
      assert.equal((await call(checkout, dispatcher, body, 201, key)).warehousePresentSince, null);
      assert.equal((await readVehicle(vehicle.id)).warehousePresentSince.toISOString(), returned.warehousePresentSince);
      const maintenance = await db.vehicle.update({ where: { id: vehicle.id }, data: { status: 'MAINTENANCE' } });
      assert.equal((await parkedRow()).status, 'MAINTENANCE');
      const departed = await call(checkout, dispatcher, { expectedUpdatedAt: maintenance.updatedAt.toISOString() }, 201);
      assert.equal(departed.status, 'MAINTENANCE');
      assert.deepEqual(await get(search, dispatcher), { state: 'UNAVAILABLE' });
    });
    for (const mode of selectedCases) await t.test(mode, async () => {
      if (mode === 'warehouse-admin') {
        const profile = { name: 'QA warehouse', address: 'QA initial address', latitude: source.latitude,
          longitude: source.longitude, workStartTime: '07:00', workEndTime: '17:00' };
        const warehouse = await call('/warehouses', admin, { ...profile, branchId: source.managingBranchId,
          provinceCode: source.provinceCode, code: 'QA-' + randomUUID().toUpperCase().slice(0, 12) }, 201);
        const searchWarehouses = (token, search, page = 1) => call(
          '/warehouses?' + new URLSearchParams({ search, page: String(page), pageSize: '1' }),
          token, undefined, 200, undefined, 'GET',
        );
        for (const term of ['qa WAREHOUSE', ' INITIAL ADDRESS ']) {
          const found = await searchWarehouses(admin, term);
          assert.equal(found.total, 1);
          assert.deepEqual(found.items.map(item => item.id), [warehouse.id]);
          assert.deepEqual((await searchWarehouses(admin, term, 2)).items, []);
        }
        assert.equal((await searchWarehouses(sourceToken, profile.name)).total, 0);
        assert.equal((await searchWarehouses(admin, '%')).total, 0);
        const path = '/warehouses/' + warehouse.id;
        const change = { ...profile, address: 'QA new address', workEndTime: '18:00', expectedUpdatedAt: warehouse.updatedAt };
        await call(path, lead, change, 403, undefined, 'PATCH');
        await call(path + '/deactivate', dispatcher, { expectedUpdatedAt: warehouse.updatedAt }, 403, undefined, 'PATCH');
        await call(path, admin, { ...change, workEndTime: '07:00' }, 400, undefined, 'PATCH');
        const edits = await Promise.all(['QA new address', 'QA conflicting address'].map(address =>
          call(path, admin, { ...change, address }, [200, 409], undefined, 'PATCH')));
        assert.deepEqual(edits.map(item => item.status).sort(), [200, 409]);
        const updated = edits.find(item => item.status === 200).result;
        assert.equal(updated.workStartTime, '00:00');
        assert.equal(updated.workEndTime, '24:00');
        assert.deepEqual(updated.operatingWindows, [{ start_sec: 0, end_sec: 86400 }]);
        assert.equal(updated.managingBranchId, warehouse.managingBranchId);
        await call(path + '/deactivate', admin, { expectedUpdatedAt: warehouse.updatedAt }, 409, undefined, 'PATCH');
        const openTrip = await db.trip.create({ data: { tripNumber: randomUUID(), managingBranchId: source.managingBranchId,
          vehicleId: f.vehicles[0].id, status: 'DRAFT', plannedStartTime: new Date(), plannedEndTime: new Date(Date.now() + 3600000),
          stops: { create: { sequence: 1, stopType: 'DEPOT_START', locationId: warehouse.id, address: warehouse.address,
            latitude: warehouse.latitude, longitude: warehouse.longitude } } } });
        const payload = { expectedUpdatedAt: updated.updatedAt };
        const blocked = await call(path + '/deactivate', admin, payload, 409, undefined, 'PATCH');
        assert.equal(blocked.code, 'WAREHOUSE_IN_USE');
        await db.trip.update({ where: { id: openTrip.id }, data: { status: 'CANCELLED' } });
        const key = randomUUID();
        const stopped = await call(path + '/deactivate', admin, payload, 200, key, 'PATCH');
        assert.equal(stopped.active, false);
        assert.deepEqual(await call(path + '/deactivate', admin, payload, 200, key, 'PATCH'), stopped);
        assert.equal(await db.auditLog.count({ where: { entityType: 'Location', entityId: warehouse.id, action: 'WAREHOUSE_DEACTIVATED' } }), 1);
        assert.equal(await db.tripStop.count({ where: { tripId: openTrip.id, locationId: warehouse.id } }), 1);
        const network = await call('/warehouses/network?pageSize=100', admin, undefined, 200, undefined, 'GET');
        assert.ok(network.items.every(row => row.id !== warehouse.id));
        const auditQuery = new URLSearchParams({ entityType: 'Location', action: 'WAREHOUSE_DEACTIVATED', branchId: source.managingBranchId,
          entityId: warehouse.id, from: new Date(Date.now() - 3600000).toISOString(), to: new Date(Date.now() + 60000).toISOString() });
        const audit = await call('/audit-logs?' + auditQuery, admin, undefined, 200, undefined, 'GET');
        assert.ok(audit.items.some(item => item.entityId === warehouse.id));

        const raceWarehouse = await call('/warehouses', admin, { ...profile, branchId: source.managingBranchId,
          provinceCode: source.provinceCode, code: 'QA-' + randomUUID().toUpperCase().slice(0, 12) }, 201);
        await db.warehouseServiceRoute.create({ data: { sourceLocationId: raceWarehouse.id, destinationLocationId: destination.id,
          effectiveFrom: new Date(Date.now() - 60000) } });
        const orderInput = {
          customerId: f.customers[0].id, sourceLocationId: raceWarehouse.id, destinationLocationId: destination.id,
          sender: { name: 'QA', phone: '0900000000' }, recipient: { name: 'QA', phone: '0900000001' },
          pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
          items: [{ description: 'QA', packageType: 'CARTON', packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] }],
        };
        const [createdOrder, deactivated] = await Promise.all([
          call('/hub/orders', dispatcher, orderInput, [201, 400]),
          call('/warehouses/' + raceWarehouse.id + '/deactivate', admin, { expectedUpdatedAt: raceWarehouse.updatedAt }, [200, 409], undefined, 'PATCH'),
        ]);
        assert.deepEqual([createdOrder.status, deactivated.status], createdOrder.status === 201 ? [201, 409] : [400, 200]);
        return;
      }
      if (mode === 'account-employee-profile') {
        const fixtureCode = 'ACCOUNT-QA-' + randomUUID();
        const employee = (suffix, branchId, employmentStatus = 'ACTIVE') => db.employee.create({ data: {
          employeeCode: fixtureCode + suffix, branchId, fullName: 'QA employee ' + suffix, joinedOn: new Date(), employmentStatus,
        } });
        const available = await employee('A', source.managingBranchId);
        const other = await employee('B', destination.managingBranchId);
        const inactive = await employee('C', source.managingBranchId, 'TERMINATED');
        const query = `/users/employee-profiles?branchId=${source.managingBranchId}&search=${fixtureCode}`;
        await call(query, dispatcher, undefined, 403, undefined, 'GET');
        const list = () => call(query, admin, undefined, 200, undefined, 'GET');
        const employeeSummary = { id: available.id, employeeCode: available.employeeCode, fullName: available.fullName };
        assert.deepEqual(await list(), [employeeSummary]);
        const body = { fullName: available.fullName, password, roleCode: 'WAREHOUSE_OPERATOR', branchIds: [source.managingBranchId], locationId: source.id };
        const create = (employeeId, username = 'qa-user-' + randomUUID(), key) => call('/users', admin, { ...body, employeeId, username }, [201, 409], key);
        for (const invalid of [other, inactive]) assert.equal((await create(invalid.id)).result.code, 'EMPLOYEE_PROFILE_UNAVAILABLE');
        const attempts = Array.from({ length: 2 }, () => ({ username: 'qa-user-' + randomUUID(), key: randomUUID() }));
        const results = await Promise.all(attempts.map(({ username, key }) => create(available.id, username, key)));
        assert.deepEqual(results.map(row => row.status).sort(), [201, 409]);
        const winner = results.findIndex(row => row.status === 201);
        const userId = results[winner].result.id;
        const replay = await create(available.id, attempts[winner].username, attempts[winner].key);
        assert.equal(replay.result.id, userId);
        assert.equal((await create(other.id, attempts[winner].username, attempts[winner].key)).result.code, 'IDEMPOTENCY_CONFLICT');
        assert.equal(await db.user.count({ where: { username: { in: attempts.map(row => row.username) } } }), 1);
        assert.equal((await db.employee.findUniqueOrThrow({ where: { id: available.id } })).userId, userId);
        const detail = await call('/users/' + userId, admin, undefined, 200, undefined, 'GET');
        assert.deepEqual(detail.employee, employeeSummary);
        const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: userId, action: 'ACCOUNT_CREATED' } });
        assert.equal(audit.changeSummary.employeeId, available.id);
        assert.deepEqual(await list(), []);
        assert.equal((await create(undefined)).status, 201);
        return;
      }
      if (mode === 'account-admin') {
        const makeAccount = (role, scopes = undefined) => db.user.create({ data: { role, username: 'qa-user-' + randomUUID(),
          fullName: 'QA account', password: f.users.admin.password, branchId: source.managingBranchId, roleScopes: scopes } });
        const branchGrant = role => ({ create: { roleId: f.roles[role].id, branchId: source.managingBranchId, scopeType: 'BRANCH' } });
        const customer = await makeAccount('CUSTOMER');
        await db.customer.create({ data: { code: 'QA-' + randomUUID(), name: 'QA customer', phone: '000', userId: customer.id,
          branches: { create: { branchId: source.managingBranchId } } } });
        const customerToken = await login(customer.username);
        const driver = await makeAccount('DRIVER', branchGrant('DRIVER'));
        await db.driver.create({ data: { userId: driver.id, fullName: 'QA driver', citizenId: randomUUID(),
          licenseNumber: randomUUID(), licenseClass: 'C', licenseExpiry: new Date('2035-12-31'),
          homeBranchId: source.managingBranchId, phone: '000' } });
        const driverToken = await login(driver.username);
        const leadAccount = await makeAccount('DISPATCHER', branchGrant('BRANCH_DISPATCH_LEAD'));
        const dispatchAccount = await makeAccount('DISPATCHER', branchGrant('TRANSPORT_DISPATCHER'));
        const staff = await makeAccount('STAFF');
        const protectedAccount = await makeAccount('ADMIN');
        const inheritedAdmin = await makeAccount('STAFF', { create: { roleId: f.roles.ADMIN.id, scopeType: 'COMPANY' } });
        const lock = (account, token, expected = 200) => call('/users/' + account.id + '/lock', token,
          { expectedUpdatedAt: account.updatedAt.toISOString() }, expected, undefined, 'PATCH');
        await lock(customer, dispatcher, 403);
        await lock(customer, sourceToken, 403);
        await lock(protectedAccount, admin, 403);
        await lock(inheritedAdmin, admin, 403);
        for (const account of [customer, driver, leadAccount, dispatchAccount, staff]) {
          assert.equal((await lock(account, admin)).active, false);
          assert.equal(await db.auditLog.count({ where: { entityId: account.id, action: 'ACCOUNT_LOCKED' } }), 1);
        }
        await call('/auth/profile', customerToken, undefined, 401, undefined, 'GET');
        await call('/auth/profile', driverToken, undefined, 401, undefined, 'GET');
        await call('/auth/login', null, { username: customer.username, password }, 401);
        const locked = await db.user.findUniqueOrThrow({ where: { id: customer.id } });
        const unlocked = await call('/users/' + customer.id + '/unlock', admin, { expectedUpdatedAt: locked.updatedAt.toISOString() }, 200, undefined, 'PATCH');
        assert.equal(unlocked.active, true);
        await call('/auth/profile', customerToken, undefined, 401, undefined, 'GET');
        assert.ok(await login(customer.username));
        const lockedDriver = await db.user.findUniqueOrThrow({ where: { id: driver.id } });
        const unlockedDriver = await call('/users/' + driver.id + '/unlock', admin,
          { expectedUpdatedAt: lockedDriver.updatedAt.toISOString() }, 200, undefined, 'PATCH');
        assert.equal(unlockedDriver.active, true);
        await call('/auth/profile', driverToken, undefined, 401, undefined, 'GET');
        return;
      }
      const automatic = mode.startsWith('automatic-');
      const borrowed = mode === 'automatic-borrowed';
      const separateStart = !automatic && !mode.startsWith('driver-replacement') &&
        !['grouped-visit', 'relay', 'cancel-ready', 'cancel-assigned', 'cancel-trip', 'cancel-trip-race', 'cancel-trip-split'].includes(mode);
      const startDepot = separateStart ? await db.location.create({ data: {
        code: 'handoff-start-' + randomUUID(), name: 'Handoff starting depot', type: 'CENTRAL_WAREHOUSE',
        managingBranchId: source.managingBranchId, provinceCode: source.provinceCode, address: source.address,
        latitude: source.latitude, longitude: source.longitude,
      } }) : source;
      const employee = await db.employee.create({ data: {
        employeeCode: randomUUID(), branchId: source.managingBranchId, fullName: 'Driver fixture', citizenId: randomUUID(), phone: '000', joinedOn: new Date(),
      } });
      const driver = await db.driver.create({ data: {
        fullName: employee.fullName, citizenId: employee.citizenId, phone: employee.phone, licenseNumber: randomUUID(),
        licenseClass: 'C', licenseExpiry: new Date('2035-12-31'), homeBranchId: source.managingBranchId, employeeId: employee.id,
        userId: (await driverUser(source.managingBranchId)).id,
      } });
      const { getNextDayPlanningEpoch } = require('../dist/src/trips/service-day');
      const replacementCase = mode.startsWith('driver-replacement');
      // Keep these shifts outside the other handoff scenarios' fixture dates.
      const replacementDays = mode === 'driver-replacement-after-arrive' ? 21 : mode === 'driver-replacement-race' ? 14 : 7;
      const startHour = (replacementCase ? replacementDays * 24 : 0) + (mode === 'driver-replacement-fallback' ? 10 : 8);
      const date = automatic || replacementCase
        ? new Date(+getNextDayPlanningEpoch([], 'Asia/Ho_Chi_Minh') + startHour * 3600000)
        : new Date(Date.now() + (mode === 'spatial' ? 1 : 2) * 86400000);
      const end = new Date(date.getTime() + (automatic ? 8 : 1) * 3600000);
      const shift = await db.driverShift.create({ data: {
        driverId: driver.id, startsAt: date, endsAt: end, readyAt: date, readyAddress: source.address,
        readyLatitude: source.latitude, readyLongitude: source.longitude, reason: 'Isolated handoff test', recordedById: f.users.admin.id,
      } });
      let vehicle = await db.vehicle.create({ data: {
        plateNumber: 'handoff-' + randomUUID(), model: 'Handoff test', vehicleTypeId: vehicleType.id,
        homeBranchId: borrowed ? destination.managingBranchId : source.managingBranchId,
        homeDepotLocationId: borrowed ? destination.id : startDepot.id,
        ...(borrowed ? { warehousePresenceLocationId: source.id, warehousePresentSince: new Date(),
          currentLatitude: source.latitude, currentLongitude: source.longitude } : {}),
      } });
      const autoApproval = borrowed ? await call('/vehicles/' + vehicle.id + '/hub-use-approval', secondLead,
        { locationId: source.id, warehousePresentSince: vehicle.warehousePresentSince.toISOString() }, 201) : null;
      if (mode === 'automatic-shared') {
        const unchecked = await db.vehicle.create({ data: {
          plateNumber: 'unchecked-' + randomUUID(), model: 'Unverified test vehicle',
          vehicleTypeId: vehicleType.id, homeBranchId: source.managingBranchId, homeDepotLocationId: source.id,
          currentLatitude: source.latitude, currentLongitude: source.longitude, lastLocationAt: new Date(),
        } });
        const concurrent = await Promise.all([checkIn(source, vehicle, dispatcher), checkIn(source, vehicle, dispatcher)]);
        assert.ok(concurrent[0].warehousePresentSince);
        assert.equal(concurrent[0].warehousePresentSince, concurrent[1].warehousePresentSince);
        assert.equal(await db.auditLog.count({ where: { entityType: 'Vehicle', entityId: vehicle.id, action: 'WAREHOUSE_CHECK_IN' } }), 1);
        const eligible = await hubVehicles(source.managingBranchId, dispatcher);
        assert.ok(eligible.some(row => row.id === vehicle.id));
        assert.ok(eligible.every(row => row.id !== unchecked.id));
      } else if (!borrowed) {
        await checkIn(startDepot, vehicle, dispatcher);
      }
      vehicle = await readVehicle(vehicle.id);
      const makeOrder = () => db.order.create({ data: {
        orderNumber: randomUUID(), branchId: source.managingBranchId, customerId: f.customers[0].id,
        status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: new Date(), packageDataStatus: 'COMPLETE',
        submittedAt: new Date(), reviewedAt: new Date(), reviewedByUserId: f.users.lead.id,
        ...(mode === 'relay' ? { hubRelayLocationId: destination.id } : {}),
        stops: { create: [source, mode === 'relay' ? relayFinal : destination].map((loc, i) => ({
          type: i ? 'DELIVERY' : 'PICKUP', sequence: i + 1, locationId: loc.id, address: loc.address,
          latitude: loc.latitude, longitude: loc.longitude, contactName: 'Fixture', contactPhone: '000',
        })) },
      } });
      const order = await makeOrder();
      const line = await db.orderItem.create({ data: { orderId: order.id, description: 'Fixture', quantity: 3, weightKg: 127, volumeM3: 0.75 } });
      const packages = await Promise.all([100000n, 22000n, 5000n].map(weightG => db.package.create({ data: {
        packageCode: randomUUID(), orderId: order.id, orderItemId: line.id, status: 'DRAFT',
        cargoKind: 'STANDARD', allowUpperTier: true, maxTopLoadG: 30000,
        lengthMm: 1000, widthMm: 1000, heightMm: 250, weightG, measurementSource: 'CUSTOMER_DECLARED',
        declaredLengthMm: 1000, declaredWidthMm: 1000, declaredHeightMm: 250, declaredWeightG: weightG,
      } })));
      const sharedOrder = automatic || ['cancel-shared', 'departure-shared'].includes(mode) ? await makeOrder() : null;
      if (sharedOrder) {
        const sharedLine = await db.orderItem.create({ data: { orderId: sharedOrder.id, description: 'Top package', quantity: 1, weightKg: 5, volumeM3: 0.25 } });
        packages[2] = await db.package.update({ where: { id: packages[2].id }, data: { orderId: sharedOrder.id, orderItemId: sharedLine.id } });
        await db.orderItem.update({ where: { id: line.id }, data: { quantity: 2, weightKg: 122, volumeM3: 0.5 } });
      }
      const originPath = '/warehouses/' + source.id + '/receipts';
      const originReceipt = await call(originPath, sourceToken, {
        receiptType: 'FROM_SHIPPER', items: packages.map(pkg => ({
          packageId: pkg.id, result: 'RECEIVED', condition: 'GOOD', measuredLengthMm: 1000, measuredWidthMm: 1000,
          measuredHeightMm: 250, measuredWeightG: String(pkg.weightG),
        })),
      }, 201);
      await call(originPath + '/' + originReceipt.id + '/confirm', sourceToken, { version: 1 }, 201);
      assert.equal(await db.package.count({ where: { id: { in: packages.map(p => p.id) }, status: 'READY', currentLocationId: source.id } }), 3);
      if (automatic) {
        const axios = require('axios');
        const { OutboxWorkerService } = require('../dist/src/common/services/outbox-worker.service');
        const worker = app.get(OutboxWorkerService);
        const requests = [];
        const observer = axios.interceptors.request.use(config => {
          const path = config.url?.split('?')[0];
          if (path === optimizer + '/optimize-fleet/candidates' || path === optimizer + '/optimize-fleet/jobs') {
            requests.push(config.data.calendar_work_minutes_by_day);
          }
          return config;
        });
        const driverList = '/drivers/available?transportMode=HUB_TO_HUB&branchId=' + source.managingBranchId +
          '&at=' + encodeURIComponent(date.toISOString());
        const availableDrivers = await call(driverList, dispatcher, undefined, 200, undefined, 'GET');
        assert.ok(availableDrivers.some(row => row.id === driver.id));
        assert.ok(!availableDrivers.some(row => row.id === f.drivers[0].id));
        await db.driver.update({ where: { id: f.drivers[0].id }, data: { status: 'ON_LEAVE' } });
        try {
          const job = await call('/trips/automatic-optimization', dispatcher, {
            transportMode: 'HUB_TO_HUB', idempotencyKey: randomUUID(),
            ...(mode === 'automatic-admin' ? { companyWide: true } : { branchId: source.managingBranchId }),
            scheduleMode: 'CURRENT_TIME', customStartTime: date.toISOString(), searchBudgetSeconds: 8,
          }, 201);
          const jobPath = '/trips/automatic-optimization/jobs/' + job.id;
          let result = job;
          const until = Date.now() + 45_000;
          while (['PENDING', 'RUNNING', 'RETRYING'].includes(result.status) && Date.now() < until) {
            await worker.processBatch();
            await new Promise(resolve => setTimeout(resolve, 300));
            result = await call(jobPath, dispatcher, undefined, 200, undefined, 'GET');
          }
          assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
          assert.ok(requests.length && requests.every(days => Object.keys(days).length >= 7 &&
            Object.values(days).every(minutes => minutes > 0 && minutes <= 1440)), JSON.stringify(requests));
          assert.equal(result.result.routes.length, 1);
          assert.deepEqual(new Set(result.result.routes[0].stops.map(stop => stop.order_id)), new Set([order.id, sharedOrder.id]));
          assert.equal(result.result.unassigned_orders.length, 0);
          const costSelectionReason = 'Đối chiếu tổng chi phí và hạn giao';
          if (mode === 'automatic-admin') {
            const driverUser = await db.user.findUniqueOrThrow({ where: { id: driver.userId } });
            const driverToken = await login(driverUser.username);
            const appPath = '/hub/driver/assignments';
            const before = await call(appPath, driverToken, undefined, 200, undefined, 'GET');
            assert.equal(before.items.length, 0);
            const applied = await call('/trip-costs/optimization-jobs/' + job.id + '/apply', admin, { candidateNumber: 1, costSelectionReason }, 201);
            assert.equal(applied.publishedTripCount, 1);
            const after = await call(appPath, driverToken, undefined, 200, undefined, 'GET');
            assert.equal(after.items.length, 1);
            assert.equal(after.items[0].trip.id, applied.trips[0].id);
            assert.equal(after.items[0].trip.status, 'DISPATCHED');
            const offer = after.items[0].assignment;
            assert.equal(offer.status, 'ACCEPTED');
            assert.equal(offer.respondedAt, null);
            assert.equal(await db.driverExecutionSession.count({ where: { tripId: applied.trips[0].id } }), 0);
            return;
          }
          const { trips: [created] } = await call('/trip-costs/optimization-jobs/' + job.id + '/apply', dispatcher, { candidateNumber: 1, costSelectionReason }, 201);
          const trip = await db.trip.findUniqueOrThrow({ where: { id: created.id },
            include: { stops: { orderBy: { sequence: 'asc' }, include: { tasks: true } }, assignments: true } });
          const packing = await db.loadPlan.findFirstOrThrow({ where: { tripId: trip.id }, include: { steps: { include: { placements: true } } } });
          assert.equal(trip.vehicleId, vehicle.id);
          assert.equal(trip.managingBranchId, source.managingBranchId);
          if (autoApproval) {
            assert.equal(trip.stops.find(stop => stop.stopType === 'DEPOT_START').locationId, source.id);
            assert.equal((await db.hubVehicleUseApproval.findUniqueOrThrow({ where: { id: autoApproval.id } })).tripId, trip.id);
          }
          assert.equal(trip.assignments[0].driverId, driver.id);
          assert.equal(packing.validationStatus, 'VALID');
          assert.ok(packing.steps.some(step => step.placements.filter(p => p.zMm > 0 && p.supportPackageId).length === 2));
          const costPath = '/trips/' + trip.id + '/costs';
          const costs = await call(costPath, lead, undefined, 200, randomUUID(), 'GET');
          assert.equal(costs.selectionReason, costSelectionReason);
          assert.equal(costs.estimate?.source, 'OPTIMIZER');
          assert.equal(costs.estimate?.approvedAt, null);
          assert.equal(Number(costs.estimate.amountVnd), Object.values(costs.estimate.breakdown).reduce((sum, amount) => sum + amount, 0));
          const routeCost = result.result.routes[0].cost;
          assert.deepEqual(costs.estimate.costDetails, {
            components: {
              FUEL_BASE: routeCost.base_fuel_cost_vnd,
              FUEL_LOAD_SURCHARGE: routeCost.load_fuel_surcharge_vnd,
              DRIVER_FIXED_SALARY: routeCost.driver_fixed_salary_allocation_vnd,
              DRIVER_TRIP_PAY: routeCost.driver_trip_pay_vnd,
            },
            modelAdjustments: {
              CARGO_HOLDING: routeCost.cargo_holding_cost_vnd,
              LATE_DELIVERY: routeCost.late_delivery_penalty_vnd,
              WEIGHT_BALANCE: routeCost.weight_balance_penalty_vnd ?? null,
            },
          });
          const publishPath = '/trips/' + trip.id + '/publish';
          const beforeApproval = await call(publishPath, dispatcher, { expectedVersion: trip.version }, 409, randomUUID(), 'PATCH');
          assert.equal(beforeApproval.code, 'TRIP_PLAN_APPROVAL_REQUIRED');
          assert.match(beforeApproval.message, /Trưởng chi nhánh/);
          await db.user.update({ where: { id: driver.userId }, data: { active: false } });
          try {
            const blockedApproval = await call('/trips/' + trip.id + '/approve', lead,
              { expectedVersion: trip.version, expectedCostRevision: costs.estimate.revision }, 409, randomUUID(), 'PATCH');
            assert.equal(blockedApproval.code, 'HUB_DRIVER_ACCOUNT_REQUIRED');
          } finally {
            await db.user.update({ where: { id: driver.userId }, data: { active: true } });
          }
          await call('/trips/' + trip.id + '/approve', lead, { expectedVersion: trip.version, expectedCostRevision: costs.estimate.revision }, 200, randomUUID(), 'PATCH');
          const frozen = await call(costPath, lead, undefined, 200, randomUUID(), 'GET');
          assert.ok(frozen.estimate.approvedAt);
          assert.equal(frozen.estimate.revision, costs.estimate.revision);
          assert.deepEqual(frozen.estimate.costDetails, costs.estimate.costDetails);
          await db.userRoleScope.updateMany({ where: { userId: driver.userId }, data: { active: false } });
          try {
            const blocked = await call(publishPath, dispatcher, { expectedVersion: trip.version }, 409, randomUUID(), 'PATCH');
            assert.equal(blocked.code, 'HUB_DRIVER_ACCOUNT_REQUIRED');
          } finally {
            await db.userRoleScope.updateMany({ where: { userId: driver.userId }, data: { active: true } });
          }
          const published = await call(publishPath, dispatcher, { expectedVersion: trip.version }, 200, randomUUID(), 'PATCH');
          await acceptFixtureAssignment(trip.id);
          await reachScheduledStart(trip.id);
          let version = published.version;
          for (const stop of trip.stops) {
            assert.ok([source.id, destination.id].includes(stop.locationId));
            const token = stop.locationId === source.id ? sourceToken : destToken;
            const warehouse = '/warehouses/' + stop.locationId;
            const visit = warehouse + '/trips/' + trip.id + '/stops/' + stop.id;
            version = (await call(visit + '/arrive', token, { version }, 201)).version;
            if (stop.tasks.some(task => task.action === 'LOAD')) {
              version = (await call(warehouse + '/stops/' + stop.id + '/load', token, { expectedTripVersion: version }, 201)).version;
            }
            const unloaded = stop.tasks.filter(task => task.action === 'UNLOAD');
            if (unloaded.length) {
              const receipt = await call(warehouse + '/receipts', token, { receiptType: 'FROM_TRIP', tripStopId: stop.id,
                items: unloaded.map(task => ({ packageId: task.packageId, result: 'RECEIVED', condition: 'GOOD' })) }, 201);
              await call(warehouse + '/receipts/' + receipt.id + '/confirm', token, { version: 1 }, 201);
              version = (await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).version;
            }
            if (stop.stopType !== 'DEPOT_END') version = (await call(visit + '/depart', token, { version }, 201)).version;
          }
          assert.equal((await call('/hub/trips/' + trip.id + '/complete', dispatcher, { version }, 201)).status, 'COMPLETED');
          assert.equal(await db.order.count({ where: { id: { in: [order.id, sharedOrder.id] }, status: 'COMPLETED' } }), 2);
          assert.equal(await db.package.count({ where: { id: { in: packages.map(pkg => pkg.id) }, status: 'DELIVERED', currentLocationId: destination.id } }), 3);
        } finally {
          axios.interceptors.request.eject(observer);
          await db.driver.update({ where: { id: f.drivers[0].id }, data: { status: f.drivers[0].status } });
          if (borrowed) await db.driver.update({ where: { id: driver.id }, data: { status: 'ON_LEAVE' } });
        }
        return;
      }
      const cancelOrder = sharedOrder ?? order;
      const cancelPath = '/hub/orders/' + cancelOrder.id + '/cancel';
      const cancelBody = async (id = cancelOrder.id) => ({ version: (await db.order.findUniqueOrThrow({ where: { id } })).version, reason: 'Customer cancelled before warehouse departure' });
      if (mode === 'cancel-ready') {
        const body = await cancelBody();
        await call(cancelPath, outsideDispatcher, body, 404);
        const key = randomUUID();
        const cancelled = await call(cancelPath, admin, body, 201, key);
        assert.deepEqual(await call(cancelPath, admin, body, 201, key), cancelled);
        assert.equal(cancelled.status, 'CANCELLED');
        assert.equal(await db.package.count({ where: { orderId: order.id, status: 'CANCELLED', currentLocationId: source.id } }), 3);
        assert.equal((await db.warehouseReceipt.findUniqueOrThrow({ where: { id: originReceipt.id } })).status, 'CONFIRMED');
        return;
      }
      const locate = loc => ({ locationId: loc.id, address: loc.address, latitude: loc.latitude, longitude: loc.longitude });
      const legInput = (warehouse, crew, at, continuation = false, recovery = false) => ({
        branchId: warehouse.managingBranchId, idempotencyKey: randomUUID(), vehicleId: crew.vehicle.id, driverId: crew.driver.id,
        plannedStartTime: at.toISOString(), plannedEndTime: new Date(at.getTime() + 3600000).toISOString(),
        startLocation: locate(warehouse), endLocation: locate(warehouse), orderIds: [order.id],
        ...(continuation ? { hubRelayLeg: 'OUTBOUND' } : {}),
        ...(recovery ? { hubPartialRecovery: true } : {}),
      });
      const createLeg = (warehouse, crew, at, token, continuation = false, expected = 201, recovery = false) =>
        call('/trips', token, legInput(warehouse, crew, at, continuation, recovery), expected);
      if (mode === 'relay') {
        const input = legInput(source, { vehicle, driver }, date);
        const allocations = { packageId: { in: packages.map(pkg => pkg.id) } };
        const command = { commandType: 'CREATE_TRIP', idempotencyKey: input.idempotencyKey };
        const axios = require('axios');
        let rejected = false;
        const unavailable = axios.interceptors.request.use(config => {
          if (config.url !== optimizer + '/validate-spatial') return config;
          rejected = true;
          throw new Error('QA: spatial validation unavailable');
        });
        try {
          const failure = await call('/trips', dispatcher, input, 503);
          assert.ok(rejected, 'The spatial validator failure must be the source of HTTP 503. Response: ' + JSON.stringify(failure));
        } finally {
          axios.interceptors.request.eject(unavailable);
        }
        assert.equal(await db.trip.count({ where: { vehicleId: vehicle.id } }), 0);
        assert.equal(await db.allocation.count({ where: allocations }), 0);
        assert.equal(await db.resourceReservation.count({ where: { OR: [{ vehicleId: vehicle.id }, { driverId: driver.id }] } }), 0);
        assert.equal(await db.processedCommand.count({ where: command }), 0);
        assert.equal(await db.package.count({ where: { orderId: order.id, status: 'READY', currentLocationId: source.id } }), 3);

        const first = await call('/trips', dispatcher, input, 201);
        assert.equal((await call('/trips', dispatcher, input, 201)).id, first.id);
        await call('/trips', dispatcher, { ...input, notes: 'Different plan under the same key' }, 409);
        assert.equal(await db.trip.count({ where: { vehicleId: vehicle.id } }), 1);
        assert.equal(await db.processedCommand.count({ where: command }), 1);
        assert.equal(await db.allocation.count({ where: { ...allocations, tripId: first.id } }), 3);
        assert.equal(first.hubRelayLeg, 'INBOUND');
        assert.equal(first.stops.find(s => s.stopType === 'DELIVERY').locationId, destination.id);
        const secondType = vehicleType;
        const employee = await db.employee.create({ data: { employeeCode: randomUUID(), branchId: destination.managingBranchId,
          fullName: 'Relay driver', citizenId: randomUUID(), phone: '000', joinedOn: new Date() } });
        const secondDriver = await db.driver.create({ data: { fullName: employee.fullName, citizenId: employee.citizenId, phone: employee.phone,
          licenseNumber: randomUUID(), licenseClass: 'C', licenseExpiry: new Date('2035-12-31'),
          homeBranchId: destination.managingBranchId, employeeId: employee.id, userId: (await driverUser(destination.managingBranchId)).id } });
        const secondVehicle = await db.vehicle.create({ data: { plateNumber: 'relay-' + randomUUID(), model: 'Relay test', vehicleTypeId: secondType.id,
          homeBranchId: destination.managingBranchId, homeDepotLocationId: destination.id } });
        await checkIn(destination, secondVehicle, outsideDispatcher);
        const secondDate = new Date(date.getTime() + 86400000);
        await db.driverShift.create({ data: { driverId: secondDriver.id, startsAt: secondDate, endsAt: new Date(secondDate.getTime() + 3600000), readyAt: secondDate,
          readyAddress: destination.address, readyLatitude: destination.latitude, readyLongitude: destination.longitude, reason: 'Relay fixture', recordedById: f.users.admin.id } });
        const release = async (trip, approver, dispatcher, intake, intakeToken, deliveryLoc, deliveryToken, items) => {
          await call('/trips/' + trip.id + '/approve', approver, { expectedVersion: trip.version }, 200, randomUUID(), 'PATCH');
          const publishPath = '/trips/' + trip.id + '/publish';
          const publishBody = { expectedVersion: trip.version };
          const publishKey = randomUUID();
          const planAssignment = await db.driverAssignment.findFirstOrThrow({ where: { tripId: trip.id, role: 'PRIMARY' } });
          const [published, replay] = await Promise.all([0, 1].map(() => call(publishPath, dispatcher, publishBody, 200, publishKey, 'PATCH')));
          assert.deepEqual(replay, published);
          const mismatch = await call(publishPath, dispatcher, { expectedVersion: trip.version + 1 }, 409, publishKey, 'PATCH');
          assert.equal(mismatch.code, 'IDEMPOTENCY_CONFLICT');
          await call(publishPath, approver, publishBody, 403, publishKey, 'PATCH');
          await call(publishPath, dispatcher, publishBody, 400, randomUUID(), 'PATCH');
          const assignedDriver = await db.driver.findUniqueOrThrow({ where: { id: planAssignment.driverId }, include: { user: true } });
          const driverToken = await login(assignedDriver.user.username);
          const offer = await call('/hub/driver/assignments/' + trip.id, driverToken, undefined, 200, undefined, 'GET');
          const event = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: trip.id, eventType: 'TRIP_PUBLISHED' } });
          assert.equal(offer.assignment.offeredAt, published.publishedAt);
          assert.equal(event.createdAt.toISOString(), published.publishedAt);
          assert.ok(event.createdAt > planAssignment.offeredAt);
          assert.equal(await db.outboxEvent.count({ where: { aggregateId: trip.id, eventType: 'TRIP_PUBLISHED' } }), 1);
          const command = await db.processedCommand.findFirstOrThrow({ where: { commandType: 'PUBLISH_TRIP', idempotencyKey: publishKey } });
          assert.deepEqual(command.result, published);
          await acceptFixtureAssignment(trip.id);
          const [start, pickup, delivery] = ['DEPOT_START', 'PICKUP', 'DELIVERY'].map(type => trip.stops.find(s => s.stopType === type));
          const milestone = (stop, action, version) => call('/hub/driver/assignments/' + trip.id + '/visits/' + stop.id + '/' + action, driverToken, { version }, 201);
          const arrived = await milestone(start, 'arrive', published.version);
          assert.deepEqual(await call(publishPath, dispatcher, publishBody, 200, publishKey, 'PATCH'), published);
          await reachScheduledStart(trip.id);
          const loaded = await call('/warehouses/' + intake.id + '/stops/' + pickup.id + '/load', intakeToken, { expectedTripVersion: arrived.version }, 201);
          const left = await milestone(start, 'depart', loaded.version);
          await milestone(delivery, 'arrive', left.version);
          const path = '/warehouses/' + deliveryLoc.id + '/receipts';
          const receipt = await call(path, deliveryToken, { receiptType: 'FROM_TRIP', tripStopId: delivery.id, items }, 201);
          await call(path + '/' + receipt.id + '/confirm', deliveryToken, { version: 1 }, 201);
          return delivery;
        };
        const ready = (warehouse, token) => call('/orders/available-for-dispatch?transportMode=HUB_TO_HUB&branchId=' + warehouse.managingBranchId, token, undefined, 200, undefined, 'GET');
        const temporary = (warehouse, token, detail = false, status = 200) => call(
          `/warehouses/${warehouse.id}/destination-order${detail ? '' : 's'}?view=temporary&orderNumber=${encodeURIComponent(order.orderNumber)}`,
          token, undefined, status, undefined, 'GET');
        assert.equal((await temporary(source, sourceToken)).total, 0);
        assert.equal((await temporary(destination, destToken)).total, 0);
        await temporary(destination, sourceToken, true, 404);
        assert.equal((await ready(destination, outsideDispatcher)).some(row => row.id === order.id), false);
        const good = pkg => ({ packageId: pkg.id, result: 'RECEIVED', condition: 'GOOD' });
        const relayStop = await release(first, lead, dispatcher, source, sourceToken, destination, destToken,
          [...packages.slice(0, 2).map(good), { packageId: packages[2].id, result: 'MISSING', discrepancyReason: 'Fixture relay gap' }]);
        const temporaryList = await temporary(destination, destToken);
        assert.deepEqual(temporaryList.items, [{ orderNumber: order.orderNumber, expectedCount: 3, custodyCount: 2 }]);
        const temporaryDetail = await temporary(destination, destToken, true);
        assert.equal(temporaryDetail.role, 'TEMPORARY');
        assert.equal(temporaryDetail.packages.filter(pkg => pkg.atWarehouse).length, 2);
        const offered = (await ready(destination, outsideDispatcher)).find(row => row.id === order.id);
        assert.equal(offered.hubRelayLeg, 'OUTBOUND');
        assert.deepEqual(new Set(offered.packages.map(p => p.id)), new Set(packages.slice(0, 2).map(p => p.id)));
        assert.equal((await ready(source, dispatcher)).some(row => row.id === order.id), false);
        await createLeg(destination, { vehicle: secondVehicle, driver: secondDriver }, secondDate, dispatcher, true, 403);
        assert.equal(await db.hubIncident.count({ where: { packageId: packages[2].id, kind: 'MISSING' } }), 1);
        assert.equal(await db.package.count({ where: { orderId: order.id, status: 'DELIVERED' } }), 0);
        const second = await createLeg(destination, { vehicle: secondVehicle, driver: secondDriver }, secondDate, outsideDispatcher, true);
        assert.equal(second.hubRelayLeg, 'OUTBOUND');
        assert.equal(second.stops.find(s => s.stopType === 'DELIVERY').locationId, relayFinal.id);
        assert.equal(await db.allocation.count({ where: { tripId: second.id, legNumber: 2 } }), 2);
        await release(second, secondLead, outsideDispatcher, destination, destToken, relayFinal, finalToken, packages.slice(0, 2).map(good));
        assert.equal((await temporary(destination, destToken)).total, 0);
        assert.equal((await temporary(relayFinal, finalToken)).total, 0);
        assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, 'IN_TRANSIT');
        assert.equal(await db.package.count({ where: { orderId: order.id, status: 'DELIVERED', currentLocationId: relayFinal.id } }), 2);
        assert.equal((await db.package.findUniqueOrThrow({ where: { id: packages[2].id } })).currentTripId, first.id);
        const historyCustomer = await db.user.create({ data: { username: 'relay-shop-' + randomUUID(), fullName: 'Relay QA Shop',
          role: 'CUSTOMER', password: f.users.admin.password } });
        await db.customer.update({ where: { id: order.customerId }, data: { userId: historyCustomer.id } });
        const historyToken = await login(historyCustomer.username);
        try {
          const tracked = await call('/hub/orders/' + order.id + '/tracking', historyToken, undefined, 200, undefined, 'GET');
          for (const pkg of packages.slice(0, 2)) {
            const delivered = tracked.packages.find(row => row.id === pkg.id);
            assert.equal(delivered.currentTrip, null);
            assert.equal(delivered.status, 'DELIVERED');
            assert.deepEqual(delivered.tripIds, [first.id, second.id]);
          }
          const missing = tracked.packages.find(row => row.id === packages[2].id);
          assert.equal(missing.currentTrip.id, first.id);
          assert.deepEqual(missing.tripIds, [first.id]);
        } finally {
          await db.customer.update({ where: { id: order.customerId }, data: { userId: f.customers[0].userId } });
        }
        const receipts = '/warehouses/' + destination.id + '/receipts';
        const supplement = await call(receipts, destToken, { receiptType: 'FROM_TRIP', tripStopId: relayStop.id, items: [good(packages[2])] }, 201);
        await call(receipts + '/' + supplement.id + '/confirm', destToken, { version: 1 }, 201);
        const recovered = (await ready(destination, outsideDispatcher)).find(row => row.id === order.id);
        assert.deepEqual(recovered.packages.map(item => item.id), [packages[2].id]);
        return;
      }
      const split = mode === 'cancel-trip-split';
      const grouped = mode === 'grouped-visit';
      const tripPackages = split ? packages.slice(0, 2) : packages;
      const { steps, schedule } = await plan(mode, vehicle.id, order.id, tripPackages, source, destination);
      const assigned = await db.order.update({ where: { id: order.id }, data: { status: 'ASSIGNED', version: { increment: 1 } } });
      const sharedAssigned = sharedOrder && await db.order.update({ where: { id: sharedOrder.id }, data: { status: 'ASSIGNED', version: { increment: 1 } } });
      const trip = await db.trip.create({ data: {
        tripNumber: randomUUID(), vehicleId: vehicle.id, managingBranchId: source.managingBranchId,
        status: 'PLANNED', plannedStartTime: date, plannedEndTime: end,
        assignments: { create: { driverId: driver.id, startTime: date, endTime: end } },
        reservations: { create: [{ vehicleId: vehicle.id }, { driverId: driver.id }].map(resource => ({
          ...resource, startsAt: date, endsAt: end, status: 'HELD',
        })) },
        planningSnapshot: {
          vehicle: { id: vehicle.id, updatedAt: vehicle.updatedAt, vehicleTypeUpdatedAt: vehicleType.updatedAt },
          driver: { id: driver.id, updatedAt: driver.updatedAt },
          orders: [assigned, ...(sharedAssigned ? [sharedAssigned] : [])].map(o => ({ id: o.id, version: o.version })),
          // Test fixture: the driver's ready point is the depot, so no travel is needed.
          driverArrival: { shiftId: shift.id, shiftVersion: shift.version, readyAt: date, readyLatitude: source.latitude,
            readyLongitude: source.longitude, depotLatitude: source.latitude, depotLongitude: source.longitude, travelSeconds: 0,
            provider: 'MAPBOX', checkedAt: new Date() },
        },
        stops: { create: (grouped ? [source, source, destination] : [source, destination]).map((loc, i, route) => ({
          sequence: i + 1, stopType: i === route.length - 1 ? 'DELIVERY' : 'PICKUP', locationId: loc.id, address: loc.address,
          latitude: loc.latitude, longitude: loc.longitude,
          plannedArrivalTime: new Date(date.getTime() + (schedule?.[i].arrival_time_sec ?? i * 900) * 1000),
          plannedDepartureTime: new Date(date.getTime() + (schedule?.[i].departure_time_sec ?? i * 900 + 60) * 1000),
          tasks: { create: (grouped && i < 2 ? (i === 0 ? tripPackages.slice(0, 2) : tripPackages.slice(2)) : tripPackages)
            .map(pkg => ({ orderId: pkg.orderId, packageId: pkg.id, action: i === route.length - 1 ? 'UNLOAD' : 'LOAD', plannedQuantity: 1 })) },
        })) },
      }, include: { stops: { orderBy: { sequence: 'asc' }, include: { tasks: true } } } });
      const [pickup] = trip.stops;
      const delivery = trip.stops.at(-1);
      const finalDepot = ['foreign-branch-end', 'grouped-visit'].includes(mode) ? destination :
        mode === 'same-branch-end' ? relayFinal : mode === 'cancel-loaded' ? startDepot : source;
      const [startStop, endStop] = await db.$transaction(async tx => {
        const start = await tx.tripStop.create({ data: { tripId: trip.id, sequence: 0, stopType: 'DEPOT_START', ...locate(startDepot) } });
        const endDepot = await tx.tripStop.create({ data: { tripId: trip.id, sequence: trip.stops.length + 1, stopType: 'DEPOT_END', ...locate(finalDepot) } });
        for (const pkg of tripPackages) {
          const allocation = await tx.allocation.create({ data: {
            tripId: trip.id, orderItemId: pkg.orderItemId, packageId: pkg.id, allocatedQuantity: 1, status: 'ACTIVE',
          } });
          await tx.stopTask.updateMany({ where: { tripStop: { tripId: trip.id }, packageId: pkg.id }, data: { allocationId: allocation.id } });
        }
        await tx.package.updateMany({ where: { id: { in: packages.map(pkg => pkg.id) } }, data: { status: 'ALLOCATED' } });
        const loadPlan = await tx.loadPlan.create({ data: {
          tripId: trip.id, revision: 1, sourceTripVersion: 1, initialStateSnapshot: [],
          geometrySnapshot: { lengthMm: 1000, widthMm: 1000, heightMm: 1000, doorPosition: 'REAR' }, validationStatus: 'VALID',
          validatorVersion: 'integration-' + mode, inputHash: randomUUID(),
        } });
        for (const [i, step] of steps.entries()) {
          const saved = await tx.loadPlanStep.create({ data: {
            loadPlanId: loadPlan.id, stepNumber: i + 1, operationType: 'STOP_STATE', validationResult: step,
            tasks: { connect: trip.stops[i].tasks.map(({ id }) => ({ id })) },
            placements: { create: step.placed_items.map(p => ({
              packageId: p.item_id, xMm: millimeters(p.x), yMm: millimeters(p.y), zMm: millimeters(p.z), orientation: 'ALIGNED_0',
              effectiveLengthMm: millimeters(p.length_cm), effectiveWidthMm: millimeters(p.width_cm), effectiveHeightMm: millimeters(p.height_cm),
            })) },
          } });
          for (const p of step.placed_items.filter(p => p.support_item_id)) await tx.loadPlacement.update({
            where: { loadPlanStepId_packageId: { loadPlanStepId: saved.id, packageId: p.item_id } }, data: { supportPackageId: p.support_item_id },
          });
        }
        return [start, endDepot];
      });
      if (split) {
        const otherTrip = await db.trip.create({ data: { tripNumber: randomUUID(), vehicleId: f.vehicles[0].id, managingBranchId: source.managingBranchId,
          status: 'PLANNED', plannedStartTime: date, plannedEndTime: end } });
        await db.allocation.create({ data: { tripId: otherTrip.id, orderItemId: line.id, packageId: packages[2].id, allocatedQuantity: 1, status: 'ACTIVE' } });
      }
      if (mode === 'cancel-assigned') {
        assert.equal((await call(cancelPath, admin, await cancelBody(), 201)).status, 'CANCELLED');
        assert.equal((await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).status, 'CANCELLED');
        assert.equal(await db.allocation.count({ where: { tripId: trip.id, status: 'RELEASED' } }), 3);
        assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'RELEASED' } }), 2);
        assert.equal(await db.stopTask.count({ where: { orderId: order.id, cancelledAt: { not: null } } }), 6);
        return;
      }
      if (mode === 'departure-shared') {
        const tripPath = '/trips/' + trip.id;
        const costPath = tripPath + '/costs';
        const draft = { planVersion: 1, amountVnd: '100000.2500', sourceReference: 'Định mức chuyến thử' };
        await call(costPath, outsideDispatcher, undefined, 404, randomUUID(), 'GET');
        await call(costPath, sourceToken, undefined, 403, randomUUID(), 'GET');
        await call(costPath + '/estimate', lead, draft, 403, randomUUID(), 'PUT');
        const saved = await call(costPath + '/estimate', dispatcher, draft, 200, randomUUID(), 'PUT');
        const revised = await call(costPath + '/estimate', dispatcher, { ...draft, amountVnd: '110000.2500', expectedRevision: saved.revision }, 200, randomUUID(), 'PUT');
        await call(tripPath + '/approve', lead, { expectedVersion: 1, expectedCostRevision: saved.revision }, 409, randomUUID(), 'PATCH');
        await call(tripPath + '/approve', lead, { expectedVersion: 1, expectedCostRevision: revised.revision }, 200, randomUUID(), 'PATCH');
        await call(costPath + '/estimate', dispatcher, { ...draft, expectedRevision: revised.revision }, 409, randomUUID(), 'PUT');
      } else {
        await call('/trips/' + trip.id + '/approve', lead, { expectedVersion: 1 }, 200, randomUUID(), 'PATCH');
      }
      const publishPath = '/trips/' + trip.id + '/publish';
      const publishKey = randomUUID();
      const published = await call(publishPath, dispatcher, { expectedVersion: 1 }, 200, publishKey, 'PATCH');
      if (mode.startsWith('driver-replacement')) {
        const tripPath = '/trips/' + trip.id;
        const path = tripPath + '/driver-replacement';
        const driverPath = '/hub/driver/assignments/' + trip.id;
        const originalUser = await db.user.findUniqueOrThrow({ where: { id: driver.userId } });
        const originalToken = await login(originalUser.username);
        const original = await db.driverAssignment.findFirstOrThrow({ where: { tripId: trip.id, driverId: driver.id } });
        const expectedTripVersion = published.version;
        const reject = { expectedTripVersion, expectedAssignmentVersion: original.version, decision: 'REJECT' };
        const response = driverPath + '/' + original.id + '/response';
        const getCandidates = (token, status = 200) => call(path + '/candidates', token, undefined, status, undefined, 'GET');
        assert.deepEqual(await call(publishPath, dispatcher, { expectedVersion: 1 }, 200, publishKey, 'PATCH'), published);
        assert.equal(await db.outboxEvent.count({ where: { aggregateId: trip.id, eventType: 'TRIP_PUBLISHED' } }), 1);
        assert.equal(original.status, 'ACCEPTED');
        assert.equal(original.respondedAt, null);
        assert.equal(original.offeredAt.toISOString(), published.publishedAt);
        assert.equal(await db.driverExecutionSession.count({ where: { tripId: trip.id } }), 0);
        await call(response, originalToken, { ...reject, reason: '   ' }, 400);
        const reason = 'Tài xế báo không thể chạy.';
        assert.equal((await call(response, originalToken, { ...reject, reason }, 409)).code, 'ASSIGNMENT_RESPONSE_DISABLED');
        const listed = await call('/trip-monitoring?search=' + encodeURIComponent(trip.tripNumber), dispatcher, undefined, 200, undefined, 'GET');
        const rejectedRow = listed.items.find(row => row.id === trip.id);
        assert.equal(rejectedRow.executionSource, 'HUB_WAREHOUSE');
        assert.ok(rejectedRow.assignments.some(a => a.role === 'PRIMARY' && a.status === 'ACCEPTED' && a.respondedAt === null));
        const publication = await db.outboxEvent.findFirstOrThrow({ where: { aggregateId: trip.id, eventType: 'TRIP_PUBLISHED' } });
        assert.equal(await db.executionEvent.count({ where: { tripId: trip.id, eventType: { in: ['driver.assignment.rejected', 'driver.assignment.accepted'] } } }), 0);
        const stopPath = '/warehouses/' + source.id + '/stops';
        const warehouseSnapshot = await call(stopPath, sourceToken, undefined, 200, undefined, 'GET');
        assert.equal(warehouseSnapshot.items.find(stop => stop.trip.id === trip.id).trip.departureDriverStatus, 'ACCEPTED');
        if (mode === 'driver-replacement') {
          const socket = io(base, { auth: { token: dispatcher }, transports: ['websocket'], reconnection: false });
          try {
            await once(socket, 'connect', { signal: AbortSignal.timeout(5000) });
            const joined = await socket.timeout(3000).emitWithAck('join:branch', source.managingBranchId);
            assert.equal(joined.ok, true);
            const [[update]] = await Promise.all([
              once(socket, 'trip:updated', { signal: AbortSignal.timeout(5000) }),
              app.get(OutboxEventPublisher).publish(publication),
            ]);
            assert.deepEqual(update, { id: trip.id, version: expectedTripVersion });
            const refreshed = await call('/trip-monitoring/' + trip.id, dispatcher, undefined, 200, undefined, 'GET');
            assert.ok(refreshed.assignments.some(assignment => assignment.id === original.id &&
              assignment.status === 'ACCEPTED' && assignment.respondedAt === null));
          } finally {
            socket.disconnect();
          }
        }
        assert.deepEqual((await getCandidates(dispatcher)).candidates, []);
        if (mode === 'driver-replacement-fallback') {
          const cancel = await call('/hub/trips/' + trip.id + '/cancel', dispatcher, {
            version: expectedTripVersion, reason: 'Không có tài xế thay thế',
          }, 201);
          assert.equal(cancel.status, 'CANCELLED');
          assert.equal(await db.package.count({ where: {
            id: { in: tripPackages.map(pkg => pkg.id) }, status: 'READY', currentLocationId: source.id, currentTripId: null,
          } }), tripPackages.length);
          assert.equal(await db.allocation.count({ where: { tripId: trip.id, status: 'RELEASED' } }), tripPackages.length);
          assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'RELEASED' } }), 2);
          assert.equal((await db.driverAssignment.findUniqueOrThrow({ where: { id: original.id } })).rejectionReason, null);
          return;
        }
        await getCandidates(directAssignmentCases ? sourceToken : lead, 403);
        await getCandidates(outsideDispatcher, 404);
        const makeDriver = async (fullName, longitude, shiftEnd = end) => {
          const account = await driverUser(source.managingBranchId);
          const employee = await db.employee.create({ data: { employeeCode: randomUUID(),
            branchId: source.managingBranchId, fullName, joinedOn: new Date() } });
          const candidate = await db.driver.create({ data: {
            fullName, citizenId: randomUUID(), phone: '000', licenseNumber: randomUUID(), licenseClass: 'C',
            licenseExpiry: new Date('2035-12-31'), homeBranchId: source.managingBranchId, employeeId: employee.id, userId: account.id,
          } });
          await db.driverShift.create({ data: { driverId: candidate.id, startsAt: date, endsAt: shiftEnd,
            readyAt: date, readyAddress: source.address, readyLatitude: source.latitude, readyLongitude: longitude,
            reason: 'Fixture', recordedById: f.users.admin.id } });
          return { candidate, account };
        };
        const far = await makeDriver('Không kịp đến kho', source.longitude + 0.1);
        const shortShift = await makeDriver('Ca kết thúc sớm', source.longitude, new Date(end.getTime() - 60000));
        const replacement = await makeDriver('Tài xế thay thế', source.longitude);
        assert.deepEqual((await getCandidates(dispatcher)).candidates.map(row => row.id), [replacement.candidate.id]);
        const selectDriver = (driverId, status = 200, version = expectedTripVersion) =>
          call(path, dispatcher, { expectedVersion: version, driverId, reason }, status);
        const startPath = driverPath + '/' + original.id + '/explicit-start';
        const startBody = { expectedAssignmentVersion: original.version, expectedTripVersion };
        await call(path, dispatcher, { expectedVersion: expectedTripVersion, driverId: replacement.candidate.id }, 400);
        if (mode === 'driver-replacement-after-arrive') {
          await call(startPath, originalToken, startBody, 201);
          const blockedBySession = await selectDriver(replacement.candidate.id, 409);
          assert.equal(blockedBySession.code, 'HTTP_409');
          const arrived = await call(driverPath + '/visits/' + startStop.id + '/arrive', originalToken,
            { version: expectedTripVersion }, 201);
          assert.equal(await db.stopTask.count({ where: { tripStop: { tripId: trip.id }, actualQuantity: { gt: 0 } } }), 0);
          assert.equal(await db.package.count({ where: { currentTripId: trip.id } }), 0);
          assert.equal(await db.tripStop.count({ where: { tripId: trip.id, actualDepartureTime: { not: null } } }), 0);
          const blockedAfterArrival = await selectDriver(replacement.candidate.id, 409, arrived.version);
          assert.equal(blockedAfterArrival.code, 'HTTP_409');
          assert.equal((await db.driverAssignment.findUniqueOrThrow({ where: { id: original.id } })).status, 'ACCEPTED');
          assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'ACTIVE' } }), 2);
          t.diagnostic('Start first → replacement 409 HTTP_409; Arrive without LOAD → replacement 409 HTTP_409');
          return;
        }
        if (mode === 'driver-replacement-race') {
          const [changed, started] = await Promise.all([
            selectDriver(replacement.candidate.id, [200, 409]),
            call(startPath, originalToken, startBody, [201, 404]),
          ]);
          assert.notEqual(changed.status === 200, started.status === 201);
          if (changed.status === 200) assert.equal(started.result.code, 'ASSIGNMENT_NOT_FOUND');
          else assert.equal(changed.result.code, 'HTTP_409');
          assert.equal(await db.driverExecutionSession.count({ where: { tripId: trip.id } }), started.status === 201 ? 1 : 0);
          assert.equal(await db.auditLog.count({ where: { entityId: trip.id, action: 'TRIP_DRIVER_REPLACED' } }), started.status === 201 ? 0 : 1);
          return;
        }
        await selectDriver(far.candidate.id, 409);
        await selectDriver(shortShift.candidate.id, 409);
        await selectDriver(replacement.candidate.id, 409, expectedTripVersion - 1);
        // The dispatcher still has the original candidate list when another trip books B.
        const competingTrip = await db.trip.create({ data: {
          tripNumber: randomUUID(), vehicleId: f.vehicles[0].id, managingBranchId: source.managingBranchId,
          status: 'PLANNED', plannedStartTime: date, plannedEndTime: end,
          assignments: { create: { driverId: replacement.candidate.id, startTime: date, endTime: end } },
          reservations: { create: { driverId: replacement.candidate.id, startsAt: date, endsAt: end, status: 'HELD' } },
        } });
        assert.deepEqual((await getCandidates(dispatcher)).candidates, []);
        await selectDriver(replacement.candidate.id, 409);
        assert.equal((await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).version, expectedTripVersion);
        await db.resourceReservation.deleteMany({ where: { tripId: competingTrip.id } });
        await db.trip.delete({ where: { id: competingTrip.id } });
        await db.stopTask.update({ where: { id: pickup.tasks[0].id }, data: { actualQuantity: 1 } });
        await selectDriver(replacement.candidate.id, 409);
        await db.stopTask.update({ where: { id: pickup.tasks[0].id }, data: { actualQuantity: null } });
        const [saved, retry] = await Promise.all([selectDriver(replacement.candidate.id), selectDriver(replacement.candidate.id)]);
        assert.deepEqual(saved, retry);
        assert.equal(saved.version, expectedTripVersion + 1);
        const revisedTrip = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        assert.equal(revisedTrip.status, 'PLANNED');
        const oldDriverStart = await call(startPath, originalToken, startBody, 404);
        assert.equal(oldDriverStart.code, 'ASSIGNMENT_NOT_FOUND');
        t.diagnostic('Replacement first → old driver Start 404 ASSIGNMENT_NOT_FOUND');
        assert.equal(revisedTrip.approvedPlanVersion, null);
        for (const property of ['tripNumber', 'vehicleId', 'routeGeometry', 'plannedStartTime', 'plannedEndTime']) {
          assert.deepEqual(revisedTrip[property], trip[property]);
        }
        const plans = await db.loadPlan.findMany({ where: { tripId: trip.id }, orderBy: { revision: 'asc' },
          include: { steps: { include: { placements: { orderBy: { packageId: 'asc' } }, tasks: { select: { id: true }, orderBy: { id: 'asc' } } } } } });
        assert.deepEqual(plans.map(plan => plan.sourceTripVersion), [1, saved.version]);
        const shape = plan => plan.steps.sort((a, b) => a.stepNumber - b.stepNumber).map(step => ({
          tasks: step.tasks, validationResult: step.validationResult,
          placements: step.placements.map(({ id, createdAt, loadPlanStepId, ...placement }) => placement),
        }));
        assert.deepEqual(shape(plans[1]), shape(plans[0]));
        assert.equal(await db.allocation.count({ where: { tripId: trip.id, status: 'ACTIVE' } }), tripPackages.length);
        assert.equal(await db.auditLog.count({ where: { entityId: trip.id, action: 'TRIP_DRIVER_REPLACED' } }), 1);
        const historical = await db.driverAssignment.findUniqueOrThrow({ where: { id: original.id } });
        assert.equal(historical.status, 'CANCELLED');
        assert.equal(historical.role, 'FORMER_PRIMARY');
        assert.equal(historical.rejectionReason, null);
        assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, driverId: driver.id, status: 'RELEASED' } }), 1);
        const newToken = await login(replacement.account.username);
        await call(driverPath, newToken, undefined, 404, undefined, 'GET');
        await call(tripPath + '/publish', dispatcher, { expectedVersion: saved.version }, 409, undefined, 'PATCH');
        await call(tripPath + '/approve', lead, { expectedVersion: saved.version }, 200, undefined, 'PATCH');
        const republished = await call(tripPath + '/publish', dispatcher, { expectedVersion: saved.version }, 200, undefined, 'PATCH');
        await call(driverPath, originalToken, undefined, 404, undefined, 'GET');
        const offer = await call(driverPath, newToken, undefined, 200, undefined, 'GET');
        assert.equal(offer.assignment.driverId, replacement.candidate.id);
        assert.equal(offer.assignment.status, 'ACCEPTED');
        assert.equal(offer.assignment.respondedAt, null);
        const newPlan = await call(driverPath + '/published-plan', newToken, undefined, 200, undefined, 'GET');
        assert.equal(newPlan.plan?.id ?? newPlan.id, plans[1].id);
        assert.equal(offer.assignment.offeredAt, republished.publishedAt);
        const disabled = await call(driverPath + '/' + offer.assignment.id + '/response', newToken, {
          expectedTripVersion: republished.version, expectedAssignmentVersion: offer.assignment.version, decision: 'ACCEPT',
        }, 409);
        assert.equal(disabled.code, 'ASSIGNMENT_RESPONSE_DISABLED');
        assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'ACTIVE' } }), 2);
        return;
      }
      if (mode === 'grouped-visit') {
        const driverAccount = await db.user.findUniqueOrThrow({ where: { id: driver.userId } });
        const driverToken = await login(driverAccount.username);
        const tripPath = '/hub/trips/' + trip.id;
        const assignmentPath = '/hub/driver/assignments/' + trip.id;
        const driverMilestone = (stop, action) => assignmentPath + '/visits/' + stop.id + '/' + action;
        const readFinish = (token = driverToken, expected = 200) => call(assignmentPath, token, undefined, expected, undefined, 'GET');
        await readFinish(sourceToken, 403);
        const initial = await readFinish();
        assert.equal(initial.finishReadiness.reasonCode, 'TRIP_NOT_STARTED');
        assert.equal(initial.assignment.status, 'ACCEPTED');
        const milestone = (location, stop, action) => `/warehouses/${location.id}/trips/${trip.id}/stops/${stop.id}/${action}`;
        const arrival = milestone(source, startStop, 'arrive');
        const departure = milestone(source, startStop, 'depart');
        const load = `/warehouses/${source.id}/stops/${pickup.id}/load`;
        const sourceRows = (await call(`/warehouses/${source.id}/stops?pageBy=trip`, sourceToken, undefined, 200, undefined, 'GET')).items;
        const visitStops = [startStop.id, pickup.id, trip.stops[1].id];
        assert.deepEqual(sourceRows.filter(row => visitStops.includes(row.id)).map(row => row.visitId), visitStops.map(() => startStop.id));
        await reachScheduledStart(trip.id);
        await call(driverMilestone(startStop, 'arrive'), sourceToken, { version: published.version }, 403);
        assert.equal((await call(driverMilestone(startStop, 'arrive'), driverToken, { version: published.version }, 409)).code,
          'HUB_EXECUTION_SESSION_REQUIRED');
        await call(arrival, sourceToken, { version: published.version, visit: true }, 404);
        await call(departure, sourceToken, { version: published.version, visit: true }, 404);
        await call(tripPath + '/accept', driverToken, { version: published.version }, 409);
        await call(assignmentPath + '/' + initial.assignment.id + '/explicit-start', driverToken, {
          expectedTripVersion: published.version, expectedAssignmentVersion: initial.assignment.version,
        }, 201);
        const atSource = await call(driverMilestone(startStop, 'arrive'), driverToken, { version: published.version }, 201);
        const warehouseUpdate = version => db.outboxEvent.findFirstOrThrow({ where: {
          aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: version, eventType: 'WAREHOUSE_UPDATED',
        } });
        assert.ok((await warehouseUpdate(atSource.version)).payload.locationIds.includes(source.id));
        const arrived = await db.tripStop.findMany({ where: { id: { in: visitStops } }, orderBy: { sequence: 'asc' } });
        assert.deepEqual(arrived.map(stop => stop.status), ['COMPLETED', 'ARRIVED', 'ARRIVED']);
        assert.ok(arrived[0].actualArrivalTime);
        assert.ok(arrived.every(stop => stop.actualArrivalTime?.getTime() === arrived[0].actualArrivalTime.getTime()));
        assert.equal((await call(driverMilestone(startStop, 'depart'), driverToken, { version: atSource.version }, 409)).code,
          'HUB_HANDOFF_PENDING');
        await call(load, driverToken, { expectedTripVersion: atSource.version, visit: true }, 403);
        const checkedTaskIds = trip.stops.filter(stop => visitStops.includes(stop.id))
          .flatMap(stop => stop.tasks.filter(task => task.action === 'LOAD').map(task => task.id));
        const loadBody = { expectedTripVersion: atSource.version, visit: true, checkedTaskIds };
        const incomplete = await call(load, sourceToken, { ...loadBody, checkedTaskIds: checkedTaskIds.slice(0, -1) }, 409);
        assert.equal(incomplete.code, 'WAREHOUSE_LOAD_SELECTION_MISMATCH');
        assert.equal(await db.package.count({ where: { currentTripId: trip.id } }), 0);
        const [lastPackage] = packages.slice(2);
        await db.package.update({ where: { id: lastPackage.id }, data: { weightG: lastPackage.weightG + 1000n } });
        const changedPacking = await call(load, sourceToken, loadBody, 409);
        assert.equal(changedPacking.code, 'HUB_PACKING_INPUT_CHANGED');
        assert.equal(await db.packageEvent.count({ where: { tripId: trip.id, eventType: 'HANDED_OVER' } }), 0);
        assert.equal(await db.package.count({ where: { currentTripId: trip.id } }), 0);
        await db.package.update({ where: { id: lastPackage.id }, data: { weightG: lastPackage.weightG } });
        const loadCommand = randomUUID();
        const [loaded, duplicate] = await Promise.all([call(load, sourceToken, loadBody, 201, loadCommand), call(load, sourceToken, loadBody, 201, loadCommand)]);
        assert.deepEqual(duplicate, loaded);
        assert.equal(await db.package.count({ where: { id: { in: packages.map(pkg => pkg.id) }, status: 'LOADED', currentTripId: trip.id } }), packages.length);
        const handovers = await db.packageEvent.findMany({ where: { tripId: trip.id, eventType: 'HANDED_OVER' } });
        assert.equal(handovers.length, packages.length);
        for (const stop of trip.stops.filter(stop => visitStops.includes(stop.id))) {
          const expectedPackages = stop.tasks.filter(task => task.action === 'LOAD').map(task => task.packageId);
          assert.deepEqual(handovers.filter(event => event.metadata.stopId === stop.id).map(event => event.packageId).sort(), expectedPackages.sort());
        }
        assert.equal(await db.stopTask.count({ where: { id: { in: checkedTaskIds }, actualQuantity: 1 } }), checkedTaskIds.length);
        assert.equal(await db.executionEvent.count({ where: { tripId: trip.id, eventType: 'warehouse.packages.loaded' } }), 1);
        const next = await readFinish();
        assert.equal(next.arrivalReadiness.reasonCode, 'HUB_VISIT_ALREADY_ARRIVED');
        assert.equal(next.departureReadiness.visit.stopId, startStop.id);
        assert.deepEqual(next.departureReadiness.visit.stopIds, visitStops);
        assert.equal((await call(driverMilestone(delivery, 'arrive'), driverToken, { version: loaded.version }, 409)).code,
          'HUB_PREVIOUS_VISIT_PENDING');
        assert.equal((await call(driverMilestone(startStop, 'depart'), driverToken, { version: atSource.version }, 409)).code,
          'HUB_TRIP_VERSION_CONFLICT');
        const beforeDeparture = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        assert.equal(beforeDeparture.status, 'DISPATCHED');
        assert.equal(beforeDeparture.actualStartTime, null);
        let departed;
        if (process.env.TMS_HUB_GPS_DEPARTURE === 'true') {
          assert.equal(next.departureReadiness.reasonCode, 'HUB_GPS_DEPARTURE_REQUIRED');
          assert.equal((await call(driverMilestone(startStop, 'depart'), driverToken, { version: loaded.version }, 409)).code,
            'HUB_GPS_DEPARTURE_REQUIRED');
          const ready = await db.executionEvent.findFirstOrThrow({ where: { tripId: trip.id, eventType: 'warehouse.hub.departure_ready' } });
          assert.equal(ready.tripStopId, startStop.id);
          const assignment = await db.driverAssignment.findUniqueOrThrow({ where: { id: initial.assignment.id } });
          const driverPath = '/hub/driver/assignments/' + trip.id;
          const { execution } = await call(driverPath + '/' + assignment.id + '/explicit-start', driverToken,
            { expectedTripVersion: loaded.version, expectedAssignmentVersion: assignment.version }, 201);
          const gps = driverPath + '/executions/' + execution.id + '/gps';
          const sample = (sequence, offset) => ({
            sequence: String(sequence), measuredAt: new Date().toISOString(),
            latitude: Number((source.latitude + offset).toFixed(6)), longitude: source.longitude, accuracyM: 10,
          });
          await call(gps, driverToken, { samples: [sample(1, 0)] }, 201);
          const outside = sample(2, 0.003);
          await call(gps, driverToken, { samples: [outside] }, 201);
          assert.equal((await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).actualStartTime, null);
          await new Promise(resolve => setTimeout(resolve, 5100));
          const outsideAgain = sample(3, 0.004);
          await call(gps, driverToken, { samples: [outsideAgain] }, 201);
          await call(gps, driverToken, { samples: [outsideAgain] }, 201);
          departed = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
          assert.equal(departed.actualStartTime?.toISOString(), outside.measuredAt);
          assert.equal(await db.executionEvent.count({ where: { tripId: trip.id, eventType: 'warehouse.hub.departed_gps' } }), 1);
        } else {
          assert.equal(next.departureReadiness.canDepart, true);
          const departKey = randomUUID();
          const input = { version: loaded.version };
          const [result, replay] = await Promise.all([
            call(driverMilestone(startStop, 'depart'), driverToken, input, 201, departKey),
            call(driverMilestone(startStop, 'depart'), driverToken, input, 201, departKey),
          ]);
          departed = result;
          assert.deepEqual(result, replay);
          assert.equal(await db.executionEvent.count({ where: { tripId: trip.id, eventType: 'warehouse.hub.departed', actorUserId: driverAccount.id } }), 1);
        }
        const departedStops = await db.tripStop.findMany({ where: { id: { in: visitStops } } });
        assert.equal(departed.status, 'IN_PROGRESS');
        assert.ok((await warehouseUpdate(departed.version)).payload.locationIds.includes(source.id));
        assert.ok(departedStops[0].actualDepartureTime);
        assert.ok(departedStops.every(stop => stop.actualDepartureTime?.getTime() === departedStops[0].actualDepartureTime.getTime()));
        const nextArrival = (await readFinish()).arrivalReadiness;
        assert.equal(nextArrival.canArrive, true);
        assert.equal(nextArrival.visit.isFinal, true);
        const atDestination = await call(assignmentPath + '/visits/' + nextArrival.visit.stopId + '/arrive', driverToken,
          { version: departed.version }, 201);
        assert.equal((await readFinish()).finishReadiness.reasonCode, 'CARGO_REMAINING');
        const notReady = await call(tripPath + '/finish', driverToken, { version: atDestination.version }, 409);
        assert.equal(notReady.reasonCode, 'CARGO_REMAINING');
        const receiptPath = `/warehouses/${destination.id}/receipts`;
        const receiptBody = { receiptType: 'FROM_TRIP', tripStopId: delivery.id, visitDraft: true,
          handedOverByName: driverAccount.fullName, items: packages.map(pkg => ({ packageId: pkg.id, result: 'RECEIVED', condition: 'GOOD' })) };
        await call(receiptPath, driverToken, receiptBody, 403);
        const receipt = await call(receiptPath, destToken, receiptBody, 201);
        await call(receiptPath, destToken, receiptBody, 409);
        const lookupOrder = location => `/warehouses/${location.id}/destination-order?orderNumber=${encodeURIComponent(order.orderNumber)}`;
        const destinationList = (location, token, status = 200) => call(
          `/warehouses/${location.id}/destination-orders?pageSize=1&orderNumber=${encodeURIComponent(order.orderNumber.toLowerCase())}`,
          token, undefined, status, undefined, 'GET');
        const destinationLookup = () => call(lookupOrder(destination), destToken, undefined, 200, undefined, 'GET');
        const collectionPath = location => `/warehouses/${location.id}/destination-orders/${order.id}/confirm-collection`;
        const orderVersion = async () => (await db.order.findUniqueOrThrow({ where: { id: order.id } })).version;
        const packageCode = (await db.package.findUniqueOrThrow({ where: { id: packages[0].id } })).packageCode;
        const tripSearch = (location, code, token) => call(
          `/warehouses/${location.id}/stops?pageBy=trip&pageSize=1&packageCode=${encodeURIComponent(code)}`, token, undefined, 200, undefined, 'GET');
        const draftLookup = await destinationLookup();
        assert.equal(draftLookup.role, 'DESTINATION');
        assert.equal(draftLookup.state, 'INCOMPLETE');
        assert.equal(draftLookup.expectedCount, packages.length);
        assert.equal(draftLookup.receivedCount, 0);
        assert.ok(draftLookup.packages.every(pkg => pkg.result === 'PENDING' && pkg.pendingReceipt));
        assert.deepEqual(await destinationList(destination, destToken), { total: 1, page: 1, pageSize: 1,
          items: [{ orderNumber: order.orderNumber, expectedCount: packages.length, custodyCount: 0 }] });
        await call(collectionPath(destination), destToken, { version: await orderVersion() }, 409);
        assert.equal((await destinationList(source, sourceToken)).total, 0);
        await destinationList(destination, sourceToken, 404);
        assert.deepEqual(await call(lookupOrder(source), sourceToken, undefined, 200, undefined, 'GET'),
          { role: 'SOURCE', orderNumber: order.orderNumber });
        await call(lookupOrder(destination), sourceToken, undefined, 404, undefined, 'GET');
        const foundTrip = await tripSearch(destination, packageCode, destToken);
        assert.equal(foundTrip.total, 1);
        assert.ok(foundTrip.items.some(stop => stop.id === delivery.id));
        assert.equal((await tripSearch(source, packageCode, sourceToken)).total, 0);
        assert.equal((await tripSearch(destination, packageCode + '-UNKNOWN', destToken)).total, 0);
        const readDelivery = async () => {
          const page = await call('/warehouses/' + destination.id + '/stops?pageBy=trip', destToken, undefined, 200, undefined, 'GET');
          return page.items.find(stop => stop.id === delivery.id);
        };
        const waiting = await readDelivery();
        assert.equal(waiting.status, 'ARRIVED');
        assert.deepEqual(waiting.receiptDraft, { id: receipt.id, receiptNumber: receipt.receiptNumber, version: receipt.version, hasPendingItems: false });
        assert.ok(waiting.tasks.some(task => task.package?.order?.orderNumber === order.orderNumber));
        assert.equal((await readFinish()).finishReadiness.canFinish, false);
        await call(receiptPath + '/' + receipt.id + '/confirm', destToken, { version: receipt.version }, 201);
        const destinationOrder = await destinationLookup();
        assert.equal(destinationOrder.state, 'COMPLETE');
        assert.equal(destinationOrder.receivedCount, packages.length);
        assert.equal(destinationOrder.custodyCount, packages.length);
        assert.ok(destinationOrder.packages.every(pkg => pkg.result === 'RECEIVED' && pkg.receiptNumber === receipt.receiptNumber));
        assert.equal((await destinationList(destination, destToken)).items[0].custodyCount, packages.length);
        const receivedStop = await readDelivery();
        assert.equal(receivedStop.receiptDraft, null);
        assert.equal(receivedStop.status, 'COMPLETED');
        const received = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        const ready = await readFinish();
        assert.deepEqual(ready.finishReadiness, { canFinish: true, reasonCode: null, message: null });
        assert.equal(ready.trip.version, received.version);
        assert.equal(ready.departureReadiness.reasonCode, 'HUB_FINAL_VISIT_USE_FINISH');
        assert.equal((await call(assignmentPath + '/visits/' + ready.departureReadiness.visit.stopId + '/depart', driverToken,
          { version: received.version }, 409)).code, 'HUB_FINAL_VISIT_USE_FINISH');
        await call(tripPath + '/finish', driverToken, { version: atDestination.version }, 409);
        await call(milestone(destination, delivery, 'depart'), destToken, { version: received.version, visit: true }, 404);
        const finished = await call(tripPath + '/finish', driverToken, { version: received.version }, 201);
        assert.equal(finished.status, 'COMPLETED');
        assert.equal((await tripSearch(destination, packageCode, destToken)).total, 1);
        const completed = await readFinish();
        assert.equal(completed.trip.status, 'COMPLETED');
        assert.equal(completed.finishReadiness.reasonCode, 'TRIP_ALREADY_COMPLETED');
        assert.equal(await db.package.count({ where: { id: { in: packages.map(pkg => pkg.id) }, status: 'DELIVERED',
          currentLocationId: destination.id, currentTripId: null } }), packages.length);
        assert.equal(await db.executionEvent.count({ where: { tripId: trip.id, eventType: 'TRIP_COMPLETED', actorUserId: driverAccount.id } }), 1);
        const [{ collection }] = (await destinationList(destination, destToken)).items;
        assert.deepEqual(collection, { orderId: order.id, version: await orderVersion() });
        const body = { version: collection.version };
        await call(collectionPath(destination), sourceToken, body, 404);
        await call(collectionPath(source), sourceToken, body, 404);
        await call(collectionPath(destination), dispatcher, body, 403);
        const keys = [randomUUID(), randomUUID()];
        const outcomes = await Promise.all(keys.map(key =>
          call(collectionPath(destination), destToken, body, [201, 409], key)));
        assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), [201, 409]);
        const winner = outcomes.findIndex(outcome => outcome.status === 201);
        const collected = outcomes[winner].result;
        const replay = await call(collectionPath(destination), destToken, body, 201, keys[winner]);
        assert.deepEqual(collected, replay);
        assert.equal(collected.version, collection.version + 1);
        assert.ok(Date.parse(collected.collectedAt));
        await call(collectionPath(destination), destToken, body, 409);
        await call(collectionPath(destination), destToken, { version: collected.version }, 409);
        assert.equal((await destinationList(destination, destToken)).total, 0);
        await call(lookupOrder(destination), destToken, undefined, 404, undefined, 'GET');
        assert.equal(await db.package.count({ where: { id: { in: packages.map(pkg => pkg.id) }, status: 'DELIVERED',
          currentLocationId: null, currentTripId: null, releasedAt: new Date(collected.collectedAt) } }), packages.length);
        assert.equal(await db.packageEvent.count({ where: { packageId: { in: packages.map(pkg => pkg.id) },
          eventType: 'COLLECTED', locationId: destination.id, actorUserId: { not: null } } }), packages.length);
        assert.equal(await db.orderEvent.count({ where: { orderId: order.id, eventType: 'HUB_DESTINATION_COLLECTED' } }), 1);
        assert.equal((await db.warehouseReceipt.findUniqueOrThrow({ where: { id: receipt.id } })).status, 'CONFIRMED');
        return;
      }
      await acceptFixtureAssignment(trip.id);
      assert.equal(published.status, 'DISPATCHED');
      const load = '/warehouses/' + source.id + '/stops/' + pickup.id + '/load';
      const driverAccount = await db.user.findUniqueOrThrow({ where: { id: driver.userId } });
      const executionToken = await login(driverAccount.username);
      const visitPath = (stop, action) => '/hub/driver/assignments/' + trip.id + '/visits/' + stop.id + '/' + action;
      const visit = (stop, action, version, expected = 201, key) => call(visitPath(stop, action), executionToken, { version }, expected, key);
      const complete = (token, version, expected = 201, key) => call('/hub/trips/' + trip.id + '/complete', token, { version }, expected, key);
      await call(load, dispatcher, { expectedTripVersion: published.version }, 403);
      await call(load, destToken, { expectedTripVersion: published.version }, 404);
      await call(load, sourceToken, { expectedTripVersion: published.version }, 409);
      await call(visitPath(startStop, 'arrive'), admin, { version: published.version }, 403);
      await call(visitPath(startStop, 'arrive'), destToken, { version: published.version }, 403);
      await visit(delivery, 'arrive', published.version, 409);
      await visit(startStop, 'arrive', 1, 409);
      const firstArrivalKey = randomUUID();
      const arrivals = await Promise.all([0, 1].map(() => visit(startStop, 'arrive', published.version, 201, firstArrivalKey)));
      assert.deepEqual(arrivals[0], arrivals[1]);
      assert.equal(await db.executionEvent.count({ where: { tripStopId: startStop.id, eventType: 'warehouse.hub.arrived', actorUserId: driverAccount.id } }), 1);
      const firstDepartureKey = randomUUID();
      const plannedDeparture = (await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).plannedStartTime;
      if (mode !== 'departure-shared') await reachScheduledStart(trip.id);
      const started = await visit(startStop, 'depart', arrivals[0].version, 201, firstDepartureKey);
      if (mode === 'departure-shared') {
        assert.equal(started.status, 'IN_PROGRESS');
        const early = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        assert.deepEqual(early.plannedStartTime, plannedDeparture);
        assert.ok(early.actualStartTime && early.actualStartTime < plannedDeparture);
        assert.deepEqual((await db.tripStop.findUniqueOrThrow({ where: { id: startStop.id } })).actualDepartureTime, early.actualStartTime);
        assert.equal((await db.order.findUniqueOrThrow({ where: { id: cancelOrder.id } })).status, 'ASSIGNED');
        assert.equal((await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).version, started.version);
        assert.equal(await db.allocation.count({ where: { tripId: trip.id, orderItem: { orderId: cancelOrder.id }, releasedAt: null } }), 1);
        const costPath = '/trips/' + trip.id + '/costs';
        const body = { commandId: randomUUID(), category: 'TOLL', amountVnd: '125000.1250',
          occurredAt: new Date(Date.now() - 2 * 86400000).toISOString(), sourceReference: 'COST-TEST-1' };
        await call(costPath + '/actual', outsideDispatcher, body, 404);
        await call(costPath + '/actual', admin, body, 403);
        await call(costPath + '/actual', dispatcher, { ...body, amountVnd: '0' }, 400);
        await call(costPath + '/actual', dispatcher, { ...body, occurredAt: '2026-01-01T01:00:00' }, 400);
        const [first, retry] = await Promise.all([0, 1].map(() => call(costPath + '/actual', dispatcher, body, 201)));
        assert.deepEqual(first, retry);
        await call(costPath + '/actual', dispatcher, { ...body, amountVnd: '1' }, 409);
        const reviewPath = costPath + '/actual/' + first.id;
        await call(reviewPath, dispatcher, { decision: 'APPROVED' }, 403, randomUUID(), 'PATCH');
        await call(reviewPath, lead, { decision: 'REJECTED' }, 400, randomUUID(), 'PATCH');
        const other = await call(costPath + '/actual', dispatcher, { ...body, commandId: randomUUID(), amountVnd: '999', sourceReference: 'COST-TEST-2' }, 201);
        await call(costPath + '/actual/' + other.id, lead, { decision: 'REJECTED', reason: 'Chứng từ chưa khớp' }, 200, randomUUID(), 'PATCH');
        await Promise.all([0, 1].map(() => call(reviewPath, lead, { decision: 'APPROVED' }, 200, randomUUID(), 'PATCH')));
        await call(reviewPath, lead, { decision: 'REJECTED', reason: 'Không ghi đè quyết định' }, 409, randomUUID(), 'PATCH');
        const ledger = await call(costPath, admin, undefined, 200, randomUUID(), 'GET');
        assert.equal(ledger.estimate.amountVnd, '110000.25');
        assert.equal(ledger.estimate.planVersion, 1);
        assert.equal(ledger.count, 2);
        assert.equal(ledger.entries.find(row => row.id === other.id).reviewReason, 'Chứng từ chưa khớp');
        assert.deepEqual(ledger.approved, [{ currency: 'VND', amount: '125000.1250', count: 1 }]);
        assert.equal(ledger.differenceVnd, '14999.8750');
        assert.equal(await db.auditLog.count({ where: { entityId: trip.id, action: 'TRIP_ACTUAL_COST_REVIEWED' } }), 2);
      }
      const atPickup = await visit(pickup, 'arrive', started.version);
      await visit(pickup, 'depart', atPickup.version, 409);
      if (mode === 'cancel-trip' || mode === 'cancel-trip-race' || split) {
        const path = '/hub/trips/' + trip.id + '/cancel';
        const body = { version: atPickup.version, reason: 'Test cancellation before loading' };
        await call(path, outsideDispatcher, body, 404);
        await call(path, lead, body, 403);
        if (mode === 'cancel-trip-race') {
          const send = (route, token, input) => fetch(base + route, {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
            body: JSON.stringify(input),
          });
          const [cancelled, loaded] = await Promise.all([send(path, dispatcher, body), send(load, sourceToken, { expectedTripVersion: atPickup.version })]);
          assert.deepEqual([cancelled.status, loaded.status].sort(), [201, 409], await cancelled.text() + await loaded.text());
          return;
        }
        const key = randomUUID();
        const cancelled = await call(path, dispatcher, body, 201, key);
        assert.deepEqual(await call(path, dispatcher, body, 201, key), cancelled);
        assert.equal(cancelled.status, 'CANCELLED');
        assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'RELEASED' } }), 2);
        assert.equal(await db.stopTask.count({ where: { tripStop: { tripId: trip.id }, cancelledAt: { not: null } } }), split ? 4 : 6);
        const queue = await call('/orders/available-for-dispatch?transportMode=HUB_TO_HUB&branchId=' + source.managingBranchId, dispatcher, undefined, 200, undefined, 'GET');
        const offer = queue.find(row => row.id === order.id);
        assert.deepEqual(new Set(offer.packages.map(pkg => pkg.id)), new Set(tripPackages.map(pkg => pkg.id)));
        await call(load, sourceToken, { expectedTripVersion: cancelled.version }, 409);
        if (split) {
          assert.equal(offer.hubPartialRecovery, true);
          const replacement = await createLeg(source, { vehicle, driver }, date, dispatcher, false, 201, true);
          await call('/trips/' + replacement.id + '/approve', lead, { expectedVersion: replacement.version }, 200, randomUUID(), 'PATCH');
          await call('/trips/' + replacement.id + '/publish', dispatcher, { expectedVersion: replacement.version }, 200, randomUUID(), 'PATCH');
          const driverAccount = await db.user.findUniqueOrThrow({ where: { id: driver.userId } });
          const driverToken = await login(driverAccount.username);
          const appPath = '/hub/driver/assignments';
          const appPage = await call(appPath + '?limit=1', driverToken, undefined, 200, undefined, 'GET');
          assert.deepEqual(appPage.items.map(row => [row.trip.id, row.assignment.status]), [[replacement.id, 'ACCEPTED']]);
          assert.equal(appPage.nextOffset, null);
          await call(appPath + '/' + trip.id, driverToken, undefined, 404, undefined, 'GET');
          await call(appPath + '/' + trip.id + '/published-plan', driverToken, undefined, 404, undefined, 'GET');
          const cancelledDetail = await call('/trip-monitoring/' + trip.id, dispatcher, undefined, 200, undefined, 'GET');
          assert.equal(cancelledDetail.status, 'CANCELLED');
          assert.ok(cancelledDetail.assignments.some(row => row.status === 'CANCELLED'));
          assert.equal(appPage.items[0].assignment.respondedAt, null);
          assert.equal(await db.allocation.count({ where: { tripId: replacement.id, releasedAt: null } }), 2);
          assert.equal(await db.allocation.count({ where: { packageId: packages[2].id, releasedAt: null } }), 1);
        }
        return;
      }
      const body = { expectedTripVersion: atPickup.version };
      if (mode === 'spatial') {
        await db.loadPlan.updateMany({ where: { tripId: trip.id }, data: { sourceTripVersion: 2 } });
        const rejected = await call(load, sourceToken, body, 409);
        assert.equal(rejected.code, 'HUB_VALIDATED_PLAN_REQUIRED');
        assert.equal(await db.packageEvent.count({ where: { tripId: trip.id, eventType: 'HANDED_OVER' } }), 0);
        await db.loadPlan.updateMany({ where: { tripId: trip.id }, data: { sourceTripVersion: 1 } });
      }
      const key = randomUUID();
      const results = await Promise.all([call(load, sourceToken, body, 201, key), call(load, sourceToken, body, 201, key)]);
      assert.deepEqual(results[0], results[1]);
      await call(load, sourceToken, { expectedTripVersion: atPickup.version + 1 }, 409, key);
      assert.equal(await db.packageEvent.count({ where: { tripId: trip.id, eventType: 'HANDED_OVER' } }), 3);
      assert.equal(await db.package.count({ where: { currentTripId: trip.id, status: 'LOADED', currentLocationId: null } }), 3);
      const loadedCancellation = await call('/hub/trips/' + trip.id + '/cancel', dispatcher, { version: results[0].version, reason: 'Test after load' }, 409);
      assert.equal(loadedCancellation.code, 'HUB_TRIP_ALREADY_HANDLED');
      if (mode === 'cancel-loaded' || mode === 'cancel-race' || mode === 'cancel-shared') {
        const body = await cancelBody();
        const withdraw = '/warehouses/' + source.id + '/stops/' + pickup.id + '/orders/' + cancelOrder.id + '/cancellation-unload';
        const departPath = visitPath(pickup, 'depart');
        if (sharedOrder) {
          const unsafe = await call('/hub/orders/' + order.id + '/cancel', admin, await cancelBody(order.id), 409);
          assert.equal(unsafe.code, 'HUB_CANCEL_REPLAN_REQUIRED');
          assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).hubCancelReason, null);
        }
        if (mode === 'cancel-race') {
          const request = (path, token, data) => fetch(base + path, {
            method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
            body: JSON.stringify(data),
          });
          const [cancel, depart] = await Promise.all([request(cancelPath, admin, body), request(departPath, executionToken, { version: results[0].version })]);
          assert.deepEqual([cancel.status, depart.status].sort(), [201, 409], await cancel.text() + ' / ' + await depart.text());
          return;
        }
        const requestKey = randomUUID();
        const pending = await call(cancelPath, admin, body, 201, requestKey);
        assert.equal(pending.hubCancellationPending, true);
        assert.equal(pending.status, 'ASSIGNED');
        assert.deepEqual(await call(cancelPath, admin, body, 201, requestKey), pending);
        const pendingTrip = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        const queue = await call('/warehouses/' + source.id + '/stops?pageSize=100', sourceToken, undefined, 200, undefined, 'GET');
        const jobs = queue.items.find(stop => stop.id === pickup.id).cancellations;
        assert.equal(jobs[0].orderId, cancelOrder.id);
        assert.equal(jobs[0].packageCodes.length, sharedOrder ? 1 : 3);
        const blocked = await visit(pickup, 'depart', pendingTrip.version, 409);
        assert.equal(blocked.code, 'HUB_CANCEL_UNLOAD_PENDING');
        await call(withdraw, dispatcher, { version: pendingTrip.version }, 403);
        await call(withdraw, destToken, { version: pendingTrip.version }, 404);
        await call(withdraw, sourceToken, { version: pendingTrip.version - 1 }, 409);
        const confirmKey = randomUUID();
        const cancelled = await call(withdraw, sourceToken, { version: pendingTrip.version }, 201, confirmKey);
        assert.equal(cancelled.status, 'CANCELLED');
        assert.deepEqual(await call(withdraw, sourceToken, { version: pendingTrip.version }, 201, confirmKey), cancelled);
        assert.equal(await db.package.count({ where: { orderId: cancelOrder.id, status: 'CANCELLED', currentLocationId: source.id, currentTripId: null } }), sharedOrder ? 1 : 3);
        assert.equal(await db.packageEvent.count({ where: { tripId: trip.id, eventType: 'RETURNED', actorUserId: accounts[0].id } }), sharedOrder ? 1 : 3);
        const closedOrder = await db.order.findUniqueOrThrow({ where: { id: cancelOrder.id } });
        assert.equal(closedOrder.hubCancelReason, null);
        const afterUnload = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        const afterDepart = await visit(pickup, 'depart', afterUnload.version);
        assert.equal(await db.packageEvent.count({ where: { tripId: trip.id, eventType: 'DEPARTED' } }), sharedOrder ? 2 : 0);
        if (sharedOrder) {
          await visit(delivery, 'arrive', afterDepart.version);
          const path = '/warehouses/' + destination.id + '/receipts';
          const receipt = await call(path, destToken, { receiptType: 'FROM_TRIP', tripStopId: delivery.id,
            items: packages.slice(0, 2).map(pkg => ({ packageId: pkg.id, result: 'RECEIVED', condition: 'GOOD' })) }, 201);
          await call(path + '/' + receipt.id + '/confirm', destToken, { version: 1 }, 201);
          assert.equal(await db.package.count({ where: { orderId: order.id, status: 'DELIVERED' } }), 2);
        } else {
          const skipped = await db.tripStop.findUniqueOrThrow({ where: { id: delivery.id } });
          assert.equal(skipped.status, 'SKIPPED');
          assert.equal(skipped.actualArrivalTime, null);
          const ended = await visit(endStop, 'arrive', afterDepart.version);
          assert.equal((await complete(dispatcher, ended.version)).status, 'COMPLETED');
        }
        return;
      }
      const departureKey = randomUUID();
      const depart = () => visit(pickup, 'depart', results[0].version, 201, departureKey);
      const [departed, repeatedDeparture] = mode === 'departure-shared'
        ? await Promise.all([depart(), depart()]) : [await depart()];
      if (mode === 'departure-shared' && sharedOrder) {
        assert.deepEqual(repeatedDeparture, departed);
        await visit(pickup, 'depart', results[0].version, 409);
        const command = await db.processedCommand.findUniqueOrThrow({ where: { actorUserId_commandType_idempotencyKey: {
          actorUserId: driverAccount.id, commandType: 'HUB_DRIVER_VISIT_DEPART', idempotencyKey: departureKey,
        } } });
        const events = await db.orderEvent.findMany({ where: { commandId: command.id } });
        assert.deepEqual(new Set(events.map(event => event.orderId)), new Set([order.id, sharedOrder.id]));
        assert.equal(events.length, 2);
        assert.ok(events.every(event => event.eventType === 'HUB_DEPARTED' && event.actorUserId === driverAccount.id && event.payload.stopId === pickup.id));
        const departureEvents = await db.packageEvent.findMany({ where: { tripId: trip.id, eventType: 'DEPARTED' } });
        assert.equal(departureEvents.length, 3);
        assert.deepEqual(new Set(departureEvents.map(event => event.packageId)), new Set(packages.map(pkg => pkg.id)));
        assert.ok(departureEvents.every(event => event.actorUserId === driverAccount.id && event.metadata.commandId === command.id));
        const departedOrders = await db.order.findMany({ where: { id: { in: [order.id, sharedOrder.id] }, status: 'IN_TRANSIT' } });
        assert.equal(departedOrders.length, 2);
        for (const departedOrder of departedOrders) {
          const updates = await db.outboxEvent.findMany({ where: { aggregateType: 'Order', aggregateId: departedOrder.id,
            aggregateVersion: departedOrder.version, eventType: 'HUB_ORDER_UPDATED' } });
          assert.equal(updates.length, 1);
          assert.equal(updates[0].payload.customerId, departedOrder.customerId);
          assert.deepEqual(updates[0].payload.locationIds, [source.id]);
        }
        await assert.rejects(db.orderEvent.create({ data: {
          orderId: order.id, commandId: command.id, eventType: 'HUB_DEPARTED',
        } }), { code: 'P2002' });
      }
      const afterDeparture = await call(cancelPath, admin, await cancelBody(), 409);
      assert.equal(afterDeparture.code, 'HUB_ORDER_ALREADY_DEPARTED');
      const path = '/warehouses/' + destination.id + '/receipts';
      const good = pkg => ({ packageId: pkg.id, result: 'RECEIVED', condition: 'GOOD' });
      if (mode.startsWith('recovery-')) {
        const pkg = packages[0];
        const incidentsPath = '/hub/trips/' + trip.id + '/incidents';
        const get = (url, token, status = 200) => call(url, token, undefined, status, undefined, 'GET');
        const create = items => call(path, destToken, { receiptType: 'FROM_TRIP', tripStopId: delivery.id,
          handedOverByName: 'Fixture handover', items }, 201);
        const held = { packageId: pkg.id, result: 'RETURNED_TO_WAREHOUSE', condition: 'GOOD' };
        const draft = await create([held, ...packages.slice(1).map(good)]);
        const confirm = (token, expected, key) => call(path + '/' + draft.id + '/confirm', token, { version: 1 }, expected, key);
        await confirm(destToken, 409);
        const breakdown = mode === 'recovery-breakdown';
        if (breakdown) {
          const task = await db.stopTask.findFirstOrThrow({ where: { tripStopId: delivery.id, packageId: pkg.id } });
          await call(incidentsPath + '/breakdown', outsideDispatcher, { taskId: task.id, note: 'Fixture breakdown' }, 404);
          await call(incidentsPath + '/breakdown', dispatcher, { taskId: task.id, note: 'Fixture breakdown' }, 201);
        } else {
          await visit(delivery, 'arrive', departed.version);
          await confirm(destToken, 409);
          const refused = await create([{ packageId: pkg.id, result: 'REJECTED', discrepancyReason: 'Fixture rejection' },
            ...packages.slice(1).map(p => ({ packageId: p.id, result: 'MISSING', discrepancyReason: 'Await recount' }))]);
          await call(path + '/' + refused.id + '/confirm', destToken, { version: 1 }, 201);
        }
        const incident = (await get(incidentsPath, dispatcher)).items.find(row => row.package.packageCode === pkg.packageCode);
        assert.equal(incident.kind, breakdown ? 'BREAKDOWN' : 'REJECTED');
        const action = (token, data, status = 201) => call(incidentsPath + '/' + incident.id + '/actions', token, { note: 'Fixture recovery', ...data }, status);
        const taken = await action(dispatcher, { action: 'take', version: incident.version, dueAt: new Date(Date.now() - 60_000).toISOString() });
        const submitted = await action(dispatcher, { action: 'submit', version: taken.version, returnToWarehouse: true });
        await action(dispatcher, { action: 'approve', version: submitted.version }, 403);
        const approved = await action(lead, { action: 'approve', version: submitted.version });
        await action(dispatcher, { action: 'resolve', version: approved.version, evidenceRef: 'ref' }, 409);
        const stillLoaded = await db.package.findUniqueOrThrow({ where: { id: pkg.id } });
        assert.deepEqual([stillLoaded.status, stillLoaded.currentTripId, stillLoaded.currentLocationId], ['LOADED', trip.id, null]);
        const period = new URLSearchParams({ from: new Date(Date.now() - 86400000).toISOString(), to: new Date(Date.now() + 86400000).toISOString(), incidents: 'overdue' });
        const operationsUrl = '/dashboard/operations?' + period;
        await get(operationsUrl, destToken, 403);
        const dashboard = await get(operationsUrl, dispatcher);
        assert.ok(dashboard.overdueCount > 0 && dashboard.incidents.some(row => row.id === incident.id));
        assert.ok(dashboard.observedStops > 0);
        assert.equal(dashboard.emptyDistanceKm, null);
        assert.equal((await get(operationsUrl, outsideDispatcher)).incidents.some(row => row.id === incident.id), false);
        if (breakdown) {
          await confirm(destToken, 409);
          await visit(delivery, 'arrive', departed.version);
          await db.costEntry.create({ data: { tripId: trip.id, currency: 'VND', category: 'Fixture', basis: 'ACTUAL',
            amount: '12500.2500', approvalStatus: 'APPROVED', occurredAt: new Date() } });
          await db.costEntry.create({ data: { tripId: trip.id, currency: 'VND', category: 'Fixture', basis: 'PLANNED',
            amount: '50000', approvalStatus: 'APPROVED', occurredAt: new Date() } });
          assert.deepEqual((await get(operationsUrl, lead)).actualCosts, [{ currency: 'VND', amount: '12500.2500', entries: 1 }]);
        }
        const stopQueue = await get('/warehouses/' + destination.id + '/stops?pageSize=100', destToken);
        assert.deepEqual(stopQueue.items.find(stop => stop.id === delivery.id).recoveryPackageIds, [pkg.id]);
        const ordinary = await create(packages.map(good));
        await call(path + '/' + ordinary.id + '/confirm', destToken, { version: 1 }, 409);
        await confirm(sourceToken, 404);
        await confirm(admin, 403);
        const receiptKey = randomUUID();
        const duplicateDraft = await create([held, ...packages.slice(1).map(good)]);
        const confirmRace = async (receiptId, key) => {
          const response = await fetch(base + path + '/' + receiptId + '/confirm', {
            method: 'POST', headers: { Authorization: 'Bearer ' + destToken, 'Content-Type': 'application/json', 'Idempotency-Key': key },
            body: JSON.stringify({ version: 1 }),
          });
          return { status: response.status, result: await response.json() };
        };
        const contenders = [draft.id, duplicateDraft.id];
        const confirmed = await Promise.all(contenders.map((id, index) => confirmRace(id, index ? pkg.id : receiptKey)));
        assert.deepEqual(confirmed.map(row => row.status).sort(), [201, 409]);
        const winner = confirmed.findIndex(row => row.status === 201);
        assert.deepEqual(await confirmRace(contenders[winner], winner ? pkg.id : receiptKey), confirmed[winner]);
        const custody = await db.package.findUniqueOrThrow({ where: { id: pkg.id } });
        assert.deepEqual([custody.status, custody.currentLocationId, custody.currentTripId], ['RETURN_HELD', destination.id, null]);
        assert.equal(await db.allocation.count({ where: { packageId: pkg.id, releasedAt: null } }), 0);
        assert.equal(await db.packageEvent.count({ where: { packageId: pkg.id, eventType: 'RETURNED', actorUserId: accounts[1].id } }), 1);
        const history = await get(incidentsPath + '/' + incident.id + '/events', dispatcher);
        assert.ok(history.items.some(row => row.action === 'RECOVERY_RECEIVED' && row.receiptItem.receipt.id === contenders[winner] && row.note.includes('Fixture handover')));
        assert.equal((await get(operationsUrl, dispatcher)).incidents.some(row => row.id === incident.id), false);
        const monitoring = await get('/trip-monitoring/' + trip.id, dispatcher);
        assert.ok(['ON_TIME', 'LATE'].includes(monitoring.stops.find(stop => stop.id === delivery.id).timing.status));
        const loadedTrip = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
        const afterDelivery = await visit(delivery, 'depart', loadedTrip.version);
        const atEnd = await visit(endStop, 'arrive', afterDelivery.version);
        await complete(dispatcher, atEnd.version, 201);
        assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, 'IN_TRANSIT');
        return;
      }
      const atDelivery = await visit(delivery, 'arrive', departed.version);
      await complete(dispatcher, atDelivery.version, 409);
      if (mode === 'spatial') {
        const visiting = await readVehicle(vehicle.id);
        assert.equal(visiting.status, 'ON_TRIP');
        assert.equal(visiting.warehousePresenceLocationId, destination.id);
        assert.ok((await hubVehicles(source.managingBranchId, dispatcher)).every(row => row.id !== vehicle.id));
        await checkIn(startDepot, visiting, dispatcher, 409);
      }
      const items = packages.map(good);
      if (mode === 'spatial') {
        items[1] = { packageId: packages[1].id, result: 'MISSING', discrepancyReason: 'Fixture missing' };
        items[2] = { packageId: packages[2].id, result: 'RECEIVED', condition: 'DAMAGED', discrepancyReason: 'Fixture damaged' };
        await call(path, destToken, { receiptType: 'FROM_TRIP', tripStopId: delivery.id, items: [{ ...items[1], discrepancyReason: '' }] }, 400);
      }
      const receiptBody = { receiptType: 'FROM_TRIP', tripStopId: delivery.id, items };
      await call(path, sourceToken, receiptBody, 404);
      const receipt = await call(path, destToken, receiptBody, 201);
      const confirm = path + '/' + receipt.id + '/confirm';
      const receiptKey = randomUUID();
      const [first, retry] = await Promise.all([call(confirm, destToken, { version: 1 }, 201, receiptKey), call(confirm, destToken, { version: 1 }, 201, receiptKey)]);
      assert.deepEqual(first, retry);
      assert.equal(first.status, 'CONFIRMED');
      assert.equal(await db.packageEvent.count({ where: { tripId: trip.id, eventType: { in: ['WAREHOUSE_RECEIVED', 'WAREHOUSE_DISCREPANCY'] } } }), 3);
      const cargo = await Promise.all(packages.map(({ id }) => db.package.findUniqueOrThrow({ where: { id } })));
      const allDelivered = mode !== 'spatial';
      assert.deepEqual(cargo.map(p => [p.status, p.currentLocationId, p.currentTripId]), allDelivered
        ? packages.map(() => ['DELIVERED', destination.id, null])
        : [['DELIVERED', destination.id, null], ['LOADED', null, trip.id], ['DAMAGED', destination.id, null]]);
      assert.equal((await db.tripStop.findUniqueOrThrow({ where: { id: delivery.id } })).status, allDelivered ? 'COMPLETED' : 'ARRIVED');
      assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, allDelivered ? 'COMPLETED' : 'IN_TRANSIT');
      if (mode === 'departure-shared' && sharedOrder) {
        assert.equal((await db.order.findUniqueOrThrow({ where: { id: sharedOrder.id } })).status, 'COMPLETED');
      }
      const current = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
      const incidents = '/hub/trips/' + trip.id + '/incidents';
      const get = (path, token, expected = 200) => call(path, token, undefined, expected, undefined, 'GET');
      const cases = await get(incidents, dispatcher);
      assert.equal(cases.total, mode === 'spatial' ? 2 : 0);
      await complete(outsideDispatcher, current.version, 404);
      await complete(lead, current.version, 403);
      await complete(destToken, current.version, 403);
      if (mode !== 'foreign-branch-end') await complete(dispatcher, current.version, 409);
      if (mode === 'spatial') {
        const lookup = await get(`/warehouses/${destination.id}/destination-order?orderNumber=${encodeURIComponent(order.orderNumber)}`, destToken);
        assert.equal(lookup.state, 'INCOMPLETE');
        assert.deepEqual([lookup.receivedCount, lookup.custodyCount, lookup.expectedCount], [2, 2, 3]);
        const byCode = new Map(lookup.packages.map(pkg => [pkg.packageCode, pkg]));
        assert.equal(byCode.get(cargo[1].packageCode).result, 'MISSING');
        assert.equal(byCode.get(cargo[1].packageCode).atWarehouse, false);
        assert.equal(byCode.get(cargo[2].packageCode).damaged, true);
        await visit(delivery, 'depart', current.version, 409);
        await visit(endStop, 'arrive', current.version, 409);
        assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'ACTIVE' } }), 2);
        const missing = cases.items.find(item => item.kind === 'MISSING');
        const damaged = cases.items.find(item => item.kind === 'DAMAGED');
        assert.equal(missing.package.currentTrip.tripNumber, trip.tripNumber);
        assert.equal(damaged.package.currentLocation.name, destination.name);
        await get(incidents, outsideDispatcher, 404);
        await get(incidents, destToken, 403);
        assert.equal((await get(incidents, admin)).total, 2);
        const action = (data, token = dispatcher, expected = 201, key) =>
          call(incidents + '/' + missing.id + '/actions', token, { note: 'Isolated test evidence', ...data }, expected, key);
        const dueAt = '2026-12-05T08:00:00.000Z';
        await action({ action: 'take', version: 1 }, lead, 403);
        const takeKey = randomUUID();
        const taken = await action({ action: 'take', version: 1, dueAt }, dispatcher, 201, takeKey);
        assert.deepEqual(await action({ action: 'take', version: 1, dueAt }, dispatcher, 201, takeKey), taken);
        const [a, b] = await Promise.all(['First update', 'Concurrent update'].map(note => fetch(base + incidents + '/' + missing.id + '/actions', {
          method: 'POST', headers: { authorization: 'Bearer ' + dispatcher, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
          body: JSON.stringify({ action: 'update', version: taken.version, note }),
        })));
        assert.deepEqual([a.status, b.status].sort(), [201, 409]);
        const pending = await action({ action: 'submit', version: taken.version + 1 });
        assert.equal(pending.status, 'PENDING_REVIEW');
        await action({ action: 'approve', version: pending.version }, dispatcher, 403);
        const approved = await action({ action: 'approve', version: pending.version }, lead);
        assert.equal(approved.status, 'IN_PROGRESS');
        assert.equal((await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).version, current.version);
        await action({ action: 'resolve', version: approved.version }, dispatcher, 400);
        const nextProposal = await action({ action: 'submit', version: approved.version });
        const supplement = async item => {
          const extra = await call(path, destToken, { receiptType: 'FROM_TRIP', tripStopId: delivery.id, items: [item] }, 201);
          await call(path + '/' + extra.id + '/confirm', destToken, { version: 1 }, 201);
          return extra;
        };
        const refused = await supplement({ packageId: packages[1].id, result: 'REJECTED', discrepancyReason: 'Fixture rejection' });
        const review = (await get(incidents + '?status=PENDING_REVIEW', lead)).items[0];
        assert.equal(review.id, missing.id);
        assert.equal(review.kind, 'REJECTED');
        assert.equal(review.dueAt, dueAt);
        await action({ action: 'approve', version: nextProposal.version }, lead, 409);
        await action({ action: 'approve', version: review.version }, lead, 409);
        await action({ action: 'return', version: review.version }, lead);
        const corrected = await supplement(good(packages[1]));
        const caseAfterReceipt = (await get(incidents, dispatcher)).items.find(item => item.id === missing.id);
        assert.equal(caseAfterReceipt.events[0].receiptItem.condition, 'GOOD');
        const detailPath = incidents + '/' + missing.id;
        assert.deepEqual(await get(detailPath, dispatcher), caseAfterReceipt);
        assert.deepEqual(await get(detailPath, admin), caseAfterReceipt);
        await get(detailPath, outsideDispatcher, 404);
        await get(detailPath, destToken, 403);
        await get(incidents + '/' + randomUUID(), dispatcher, 404);
        const closed = await action({ action: 'resolve', version: caseAfterReceipt.version });
        assert.equal(closed.status, 'RESOLVED');
        const history = await get(incidents + '/' + missing.id + '/events', dispatcher);
        assert.equal(history.items.filter(item => item.action === 'UPDATE').length, 1);
        assert.deepEqual(new Set(history.items.flatMap(item => item.receiptItem ? [item.receiptItem.receipt.id] : [])),
          new Set([receipt.id, refused.id, corrected.id]));
        assert.equal((await get(incidents + '?status=RESOLVED', dispatcher)).items[0].id, missing.id);
        assert.equal((await get(incidents + '?status=OPEN', dispatcher)).items[0].id, damaged.id);
        assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, 'IN_TRANSIT');
        return;
      }
      let atEnd = current;
      if (mode !== 'foreign-branch-end') {
        const afterDelivery = await visit(delivery, 'depart', current.version);
        assert.equal((await readVehicle(vehicle.id)).warehousePresentSince, null);
        await complete(dispatcher, afterDelivery.version, 409);
        atEnd = await visit(endStop, 'arrive', afterDelivery.version);
      }
      const arrivedVehicle = await readVehicle(vehicle.id);
      assert.equal(arrivedVehicle.warehousePresenceLocationId, finalDepot.id);
      assert.equal(arrivedVehicle.status, 'ON_TRIP');
      if (mode === 'foreign-branch-end') {
        const visiting = await get(`/warehouses/${destination.id}/stops?view=today`, destToken);
        const visitRow = visiting.items.find(row => row.id === endStop.id);
        assert.equal(visitRow.trip.vehicle.plateNumber, vehicle.plateNumber);
        assert.equal(visitRow.trip.vehicle.status, 'ON_TRIP');
        assert.ok(visitRow.actualArrivalTime);
        await get(`/warehouses/${destination.id}/stops?view=today`, sourceToken, 404);
        const homeRoster = await get(`/warehouses/${startDepot.id}/vehicles?view=roster`, dispatcher);
        assert.equal(homeRoster.items.find(row => row.id === vehicle.id)?.canCheckIn, false);
        const parkedVehicles = await get(`/warehouses/${destination.id}/vehicles?view=parked`, destToken);
        assert.ok(parkedVehicles.items.every(row => row.id !== vehicle.id));
        assert.deepEqual(await get(`/warehouses/${destination.id}/vehicles/lookup?plateNumber=${encodeURIComponent(vehicle.plateNumber)}`, outsideDispatcher),
          { state: 'TRIP' });
      }
      assert.ok((await hubVehicles(source.managingBranchId, dispatcher)).every(row => row.id !== vehicle.id));
      assert.ok((await hubVehicles(destination.managingBranchId, outsideDispatcher)).every(row => row.id !== vehicle.id));
      const finalVisit = mode === 'foreign-branch-end' ? delivery : endStop;
      assert.equal((await visit(finalVisit, 'depart', atEnd.version, 409)).code, 'HUB_FINAL_VISIT_USE_FINISH');
      if (mode === 'same-branch-end') {
        // Simulate an older trip having arrival evidence but missing the vehicle's cached parking location.
        await db.vehicle.update({ where: { id: vehicle.id }, data: { warehousePresenceLocationId: null, warehousePresentSince: null } });
      }
      const closeKey = randomUUID();
      const finishes = await Promise.all([complete(dispatcher, atEnd.version, 201, closeKey), complete(dispatcher, atEnd.version, 201, closeKey)]);
      assert.deepEqual(finishes[0], finishes[1]);
      assert.equal(finishes[0].status, 'COMPLETED');
      assert.equal((await hubVehicles(source.managingBranchId, dispatcher)).find(row => row.id === vehicle.id)?.planningDepotLocation.id,
        mode === 'foreign-branch-end' ? undefined : finalDepot.id);
      assert.equal((await readVehicle(vehicle.id)).warehousePresentSince.toISOString(), arrivedVehicle.warehousePresentSince.toISOString());
      assert.equal(await db.auditLog.count({ where: { entityType: 'Vehicle', entityId: vehicle.id, action: 'WAREHOUSE_CHECK_IN' } }), 1);
      assert.equal(await db.resourceReservation.count({ where: { tripId: trip.id, status: 'RELEASED' } }), 2);
      assert.equal(await db.executionEvent.count({ where: { tripId: trip.id, eventType: 'TRIP_COMPLETED', actorUserId: f.users.transport.id } }), 1);
      if (mode !== 'foreign-branch-end') return;

      const parked = await get('/warehouses/' + destination.id + '/vehicles', destToken);
      assert.equal(parked.items.find(row => row.id === vehicle.id)?.warehousePresentSince, arrivedVehicle.warehousePresentSince.toISOString());
      const roster = await get(`/warehouses/${destination.id}/vehicles?view=roster`, outsideDispatcher);
      const guest = roster.items.find(row => row.id === vehicle.id);
      assert.equal(guest.homeDepot, false);
      assert.equal(guest.status, 'AVAILABLE');
      assert.equal(guest.canCheckIn, false);
      assert.equal(guest.canCheckOut, true);
      assert.equal(guest.warehousePresentSince, arrivedVehicle.warehousePresentSince.toISOString());
      const completedVisits = await get(`/warehouses/${destination.id}/stops?view=today`, destToken);
      assert.equal(completedVisits.items.find(row => row.id === endStop.id)?.trip.status, 'COMPLETED');
      const tripParked = (await get(`/warehouses/${destination.id}/vehicles?view=parked`, destToken)).items.find(row => row.id === vehicle.id);
      assert.equal(tripParked.source, 'TRIP');
      assert.equal(tripParked.warehousePresentSince, arrivedVehicle.warehousePresentSince.toISOString());
      const foreignOverview = (await get(`/warehouses/${destination.id}/vehicles?view=parking-overview`, outsideDispatcher)).items;
      assert.equal(foreignOverview.find(row => row.id === vehicle.id)?.source, 'TRIP');
      const formerDepotOverview = (await get(`/warehouses/${startDepot.id}/vehicles?view=parking-overview`, dispatcher)).items;
      assert.ok(formerDepotOverview.every(row => row.id !== vehicle.id));
      assert.ok((await hubVehicles(destination.managingBranchId, outsideDispatcher)).every(row => row.id !== vehicle.id));
      const approvalList = '/vehicles/hub-use-approvals?branchId=' + source.managingBranchId;
      await get(approvalList, dispatcher, 403);
      const candidate = (await get(approvalList, lead)).find(row => row.id === vehicle.id);
      assert.equal(candidate.locationId, destination.id);
      const permissionPath = '/vehicles/' + vehicle.id + '/hub-use-approval';
      const presence = { locationId: destination.id, warehousePresentSince: candidate.warehousePresentSince };
      await call(permissionPath, secondLead, presence, 403);
      await call(permissionPath, lead, { ...presence, warehousePresentSince: new Date(+arrivedVehicle.warehousePresentSince - 1).toISOString() }, 409);
      const approvalKey = randomUUID();
      const approvals = await Promise.all([call(permissionPath, lead, presence, 201, approvalKey), call(permissionPath, lead, presence, 201)]);
      assert.equal(approvals[0].id, approvals[1].id);
      await call(permissionPath, lead, { ...presence, locationId: source.id }, 409, approvalKey);
      const offered = (await hubVehicles(destination.managingBranchId, outsideDispatcher)).find(row => row.id === vehicle.id);
      assert.equal(offered.planningDepotLocation.id, destination.id);
      assert.equal(offered.homeDepotLocation.id, startDepot.id);

      const receivingFixture = f.drivers[1];
      const receivingDriver = receivingFixture.userId ? receivingFixture : await db.driver.update({
        where: { id: receivingFixture.id }, data: { userId: (await driverUser(destination.managingBranchId)).id },
      });
      f.drivers[1] = receivingDriver;
      const nextStart = new Date(Date.now() + 5 * 86400000);
      const nextEnd = new Date(+nextStart + 3 * 3600000);
      for (const offset of [0, 86400000]) await db.driverShift.create({ data: {
        driverId: receivingDriver.id, startsAt: new Date(+nextStart + offset), endsAt: new Date(+nextEnd + offset), readyAt: new Date(+nextStart + offset),
        readyAddress: destination.address, readyLatitude: destination.latitude, readyLongitude: destination.longitude,
        reason: 'Vehicle reuse fixture', recordedById: f.users.admin.id,
      } });
      const nextOrder = async () => {
        const order = await db.order.create({ data: {
          orderNumber: 'HUB-' + randomUUID(), branchId: destination.managingBranchId, customerId: f.customers[1].id, orderType: 'B2B_TRANSPORT',
          status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: new Date(), packageDataStatus: 'COMPLETE',
          submittedAt: new Date(), reviewedAt: new Date(), reviewedByUserId: relayLead.id,
          stops: { create: [destination, relayFinal].map((loc, i) => ({ ...locate(loc), type: i ? 'DELIVERY' : 'PICKUP', sequence: i + 1,
            contactName: 'Fixture', contactPhone: '000' })) },
        } });
        const item = await db.orderItem.create({ data: { orderId: order.id, description: 'Vehicle reuse', quantity: 1, weightKg: 5, volumeM3: 0.015 } });
        const pkg = await db.package.create({ data: { packageCode: randomUUID(), orderId: order.id, orderItemId: item.id,
          lengthMm: 300, widthMm: 200, heightMm: 250, weightG: 5000n, status: 'DRAFT', measurementSource: 'CUSTOMER_DECLARED',
          declaredLengthMm: 300, declaredWidthMm: 200, declaredHeightMm: 250, declaredWeightG: 5000n } });
        const path = '/warehouses/' + destination.id + '/receipts';
        const receipt = await call(path, destToken, { receiptType: 'FROM_SHIPPER', items: [{ ...good(pkg), measuredLengthMm: 300,
          measuredWidthMm: 200, measuredHeightMm: 250, measuredWeightG: '5000' }] }, 201);
        await call(path + '/' + receipt.id + '/confirm', destToken, { version: 1 }, 201);
        return order.id;
      };
      const orderIds = [await nextOrder(), await nextOrder()];
      const window = `/fleet/vehicles/${vehicle.id}/availability?startsAt=${nextStart.toISOString()}&endsAt=${nextEnd.toISOString()}`;
      assert.equal((await get(window, outsideDispatcher)).profile.homeBranchId, source.managingBranchId);
      const nextPlan = (orderId, offset) => ({
        branchId: destination.managingBranchId, vehicleId: vehicle.id, driverId: receivingDriver.id, idempotencyKey: randomUUID(),
        plannedStartTime: new Date(+nextStart + offset).toISOString(), plannedEndTime: new Date(+nextEnd + offset).toISOString(),
        startLocation: locate(destination), endLocation: locate(destination), orderIds: [orderId],
      });
      const plans = orderIds.map((orderId, index) => nextPlan(orderId, index * 86400000));
      const attempts = await Promise.all(plans.map(body => call('/trips', outsideDispatcher, body, [201, 403, 409])));
      const created = attempts.filter(attempt => attempt.status === 201);
      assert.equal(created.length, 1, JSON.stringify(attempts));
      const second = created[0].result;
      const winningPlan = attempts.findIndex(attempt => attempt.status === 201);
      assert.equal((await call('/trips', outsideDispatcher, plans[winningPlan], 201)).id, second.id);
      assert.equal((await db.hubVehicleUseApproval.findUniqueOrThrow({ where: { id: approvals[0].id } })).tripId, second.id);
      assert.equal((await get('/trips/' + second.id, outsideDispatcher)).vehicleId, vehicle.id);
      assert.ok((await hubVehicles(destination.managingBranchId, outsideDispatcher)).every(row => row.id !== vehicle.id));
      await call('/hub/trips/' + second.id + '/cancel', outsideDispatcher, { version: second.version, reason: 'Vehicle reuse fixture replacement' }, 201);
      assert.equal((await call(permissionPath, lead, presence, 201, approvalKey)).id, approvals[0].id);
      assert.ok((await hubVehicles(destination.managingBranchId, outsideDispatcher)).every(row => row.id !== vehicle.id));
      const replacementApproval = await call(permissionPath, lead, presence, 201);
      assert.notEqual(replacementApproval.id, approvals[0].id);
      const replacement = await call('/trips', outsideDispatcher, { ...plans[winningPlan],
        orderIds: plans[1 - winningPlan].orderIds, idempotencyKey: randomUUID() }, 201);
      assert.equal((await db.hubVehicleUseApproval.findUniqueOrThrow({ where: { id: replacementApproval.id } })).tripId, replacement.id);
      await call('/trips/' + replacement.id + '/approve', secondLead, { expectedVersion: replacement.version }, 200, randomUUID(), 'PATCH');
      const released = await call('/trips/' + replacement.id + '/publish', outsideDispatcher, { expectedVersion: replacement.version }, 200, randomUUID(), 'PATCH');
      assert.equal(released.status, 'DISPATCHED');
      const assignedVehicle = await readVehicle(vehicle.id);
      assert.equal(assignedVehicle.homeBranchId, source.managingBranchId);
      await call(`/warehouses/${destination.id}/vehicles/${vehicle.id}/check-out`, outsideDispatcher,
        { expectedUpdatedAt: assignedVehicle.updatedAt.toISOString() }, 409);
    });
  } finally { await app.close(); }
});
