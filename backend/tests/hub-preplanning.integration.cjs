const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { start, fixtures, configure, executeSql, roleMigration, password, PrismaClient } = require('./three-roles-app.cjs');
const { assertHubPlanningOrders } = require('../dist/src/hub/hub-planning');

test('Hub order intake to dispatch preview on isolated PostgreSQL', { timeout: 90000 }, async t => {
  configure();
  const setup = new PrismaClient();
  let f;
  try {
    f = await fixtures(setup, { hubGeography: true });
    await executeSql(setup, roleMigration());
    await executeSql(setup, readFileSync(join(__dirname, '../prisma/migrations/20261201010000_hub_operational_permissions/migration.sql'), 'utf8'));
  } finally { await setup.$disconnect(); }
  const { app, db, base } = await start(0, true);
  const [source, destination] = f.locations;
  const branchId = source.managingBranchId;
  const otherBranchId = destination.managingBranchId;
  const tenant = randomUUID();
  async function request(path, token, expected, payload, method = payload === undefined ? 'GET' : 'POST', key = randomUUID()) {
    const response = await fetch(base + path, {
      method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
        'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    assert.equal(response.status, expected, [path, data.code, data.message].join(' '));
    return data;
  }
  const login = async username => (await request('/auth/login', null, 200, { username, password })).accessToken;
  const orderPath = '/hub/orders';
  const receiptPath = '/warehouses/' + source.id + '/receipts';
  const inbound = token => request('/warehouses/' + source.id + '/inbound-orders', token, 200);
  const measure = (id, fields = {}) => ({
    packageId: id, result: 'RECEIVED', condition: 'GOOD', measuredLengthMm: 100,
    measuredWidthMm: 200, measuredHeightMm: 300, measuredWeightG: '1000', ...fields,
  });
  const received = packageId => ({ packageId, result: 'RECEIVED', condition: 'GOOD' });

  try {
    const customer = await db.user.create({ data: { username: 'preplan-customer-' + tenant,
      fullName: 'Customer fixture', role: 'CUSTOMER', password: f.users.admin.password } });
    const profile = await db.customer.create({ data: { code: 'PREPLAN-' + tenant, name: 'Customer fixture', phone: '000',
      userId: customer.id, branches: { create: [{ branchId }, { branchId: otherBranchId }] } } });
    const staffRole = await db.accessRole.findUniqueOrThrow({ where: { code: 'WAREHOUSE_OPERATOR' } });
    async function warehouseUser(location) {
      return db.user.create({ data: { username: 'preplan-warehouse-' + randomUUID(),
        fullName: 'Warehouse fixture', role: 'STAFF', password: f.users.admin.password,
        branchId: location.managingBranchId, locationId: location.id, roleScopes: { create: {
          roleId: staffRole.id, scopeType: 'LOCATION', branchId: location.managingBranchId, locationId: location.id,
        } } } });
    }
    const staff = await warehouseUser(source);
    const otherStaff = await warehouseUser(destination);
    const actor = await login(customer.username);
    const dispatcher = await login(f.users.transport.username);
    const otherDispatcher = await login(f.users.other.username);
    const admin = await login(f.users.admin.username);
    const lead = await login(f.users.lead.username);
    const warehouse = await login(staff.username);
    const outsideWarehouse = await login(otherStaff.username);
    const details = {
      customerId: profile.id, sourceLocationId: source.id, destinationLocationId: destination.id,
      sender: { name: 'QA sender', phone: '0900000000' }, recipient: { name: 'QA recipient', phone: '0900000001' },
      pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
      items: [{ description: 'QA package', packageType: 'CARTON',
        packages: Array.from({ length: 2 }, () => ({ lengthMm: 100, widthMm: 200, heightMm: 300, weightG: '1000' })) }],
    };
    const automaticQueue = (token, branch) => request('/orders/available-for-dispatch?' + new URLSearchParams({
      transportMode: 'HUB_TO_HUB', dispatchMode: 'AUTOMATIC', branchId: branch,
    }), token, 200);
    const manualQueue = token => request(orderPath + '/ready', token, 200);
    const hasOrder = (items, order) => items.some(row => row.id === order.id);
    const confirmBody = (row, acceptedProtectionFeeVnd = 0) => ({ version: row.version, acceptedProtectionFeeVnd });
    const create = (body = details) => request(orderPath, actor, 201, body);
    const submit = row => request(orderPath + '/' + row.id + '/submit', actor, 201, { version: row.version });
    const review = (row, decision, note) => request(orderPath + '/' + row.id + '/review', dispatcher, 201, { version: row.version, decision, note });
    const confirm = row => request(orderPath + '/' + row.id + '/confirm-service', actor, 201, confirmBody(row));
    const receipt = items => request(receiptPath, warehouse, 201, { receiptType: 'FROM_SHIPPER', items });
    const track = row => request(orderPath + '/' + row.id + '/tracking', actor, 200);
    const currentPackages = order => db.package.findMany({ where: { orderId: order.id } });
    let order, readyOrder, incompleteOrder, activeRoute;
    await t.test('active one-way route, invalid endpoints and customer ownership', async () => {
      const route = { sourceLocationId: source.id, destinationLocationId: destination.id, effectiveFrom: new Date(Date.now() - 60000).toISOString() };
      await request('/warehouses/service-routes', dispatcher, 403, route);
      activeRoute = await request('/warehouses/service-routes', admin, 201, route);
      await request(orderPath, actor, 400, { ...details, destinationLocationId: source.id });
      assert.equal((await request(orderPath, actor, 409, {
        ...details, sourceLocationId: destination.id, destinationLocationId: source.id,
      })).code, 'HUB_ROUTE_UNAVAILABLE');
      await request(orderPath, actor, 404, { ...details, customerId: f.customers[0].id });
      await request(orderPath, actor, 400, { ...details, items: [] });
      const key = randomUUID();
      order = await request(orderPath, actor, 201, details, 'POST', key);
      assert.equal(order.hubEstimatedAmountVnd, null);
      assert.equal(order.hubFinalAmountVnd, null);
      const replay = await request(orderPath, actor, 201, details, 'POST', key);
      assert.equal(replay.id, order.id);
      assert.equal(order.status, 'DRAFT');
      assert.equal(order.items[0].packages.length, 2);
      assert.equal(hasOrder((await inbound(warehouse)).items, order), false);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, order), false);
    });
    await t.test('submit, request more information, edit, approve and confirm service', async () => {
      const path = orderPath + '/' + order.id;
      await request(path + '/confirm-service', actor, 409, confirmBody(order));
      order = await submit(order);
      assert.equal(order.reviewStatus, 'SUBMITTED');
      const patch = { ...details, version: order.version };
      await request(path, actor, 409, patch, 'PATCH');
      const approval = { version: order.version, decision: 'APPROVED' };
      await request(path + '/review', actor, 403, approval);
      await request(path + '/review', lead, 403, approval);
      await request(path + '/review', otherDispatcher, 404, approval);
      await request(path + '/review', dispatcher, 400, { ...approval, decision: 'NEEDS_INFORMATION' });
      order = await review(order, 'NEEDS_INFORMATION', 'Supplement the packing description');
      const oldIds = order.items[0].packages.map(pkg => pkg.id).sort();
      order = await request(path, actor, 200, { ...details, version: order.version, notes: 'Packing detail supplied',
        items: [{ ...details.items[0], id: order.items[0].id, packages: order.items[0].packages.map(pkg => ({
          id: pkg.id, lengthMm: 100, widthMm: 200, heightMm: 300, weightG: '1000',
        })) }],
      }, 'PATCH');
      assert.deepEqual(order.items[0].packages.map(pkg => pkg.id).sort(), oldIds);
      order = await submit(order);
      await request(path + '/review', dispatcher, 409, { version: order.version - 1, decision: 'APPROVED' });
      order = await review(order, 'APPROVED');
      await request(path + '/confirm-service', actor, 409, confirmBody(order, 1));
      order = await confirm(order);
      assert.equal(order.status, 'CONFIRMED');
      assert.ok(order.serviceConfirmedAt);
      assert.ok((await currentPackages(order)).every(pkg => pkg.status === 'DRAFT' && !pkg.currentLocationId));
      assert.equal(hasOrder((await inbound(warehouse)).items, order), true);
      await request('/warehouses/' + source.id + '/inbound-orders', outsideWarehouse, 404);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, order), false);
      assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), order), false);
    });
    await t.test('receipt draft, measurements, permissions, confirmation and retry', async () => {
      const [a, b] = await currentPackages(order);
      const pending = { receiptType: 'FROM_SHIPPER', items: [{ packageId: a.id, result: 'PENDING' }] };
      await request(receiptPath, outsideWarehouse, 404, pending);
      await request(receiptPath, dispatcher, 403, pending);
      await db.package.update({ where: { id: b.id }, data: { declaredLengthMm: null, declaredWidthMm: null, declaredHeightMm: null } });
      await request(receiptPath, warehouse, 400, { receiptType: 'FROM_SHIPPER', items: [received(b.id)] });
      await db.package.update({ where: { id: b.id }, data: {
        declaredLengthMm: b.declaredLengthMm, declaredWidthMm: b.declaredWidthMm, declaredHeightMm: b.declaredHeightMm,
      } });
      const defaults = await receipt([received(b.id)]);
      assert.deepEqual(defaults.items.map(({ measuredLengthMm, measuredWidthMm, measuredHeightMm, measuredWeightG }) =>
        [measuredLengthMm, measuredWidthMm, measuredHeightMm, measuredWeightG]), [[100, 200, 300, '1000']]);
      await request(receiptPath + '/' + defaults.id + '/cancel', warehouse, 201,
        { version: defaults.version, reason: 'Reopen as part of the complete handoff' });
      const draft = await request(receiptPath, warehouse, 201, pending);
      await request(receiptPath + '/' + draft.id + '/confirm', warehouse, 409, { version: draft.version });
      const measuredItems = [{ ...received(a.id), measuredLengthMm: 105 }, received(b.id)];
      await request(receiptPath, warehouse, 409, { receiptType: 'FROM_SHIPPER', items: measuredItems });
      const changed = await request(receiptPath + '/' + draft.id, warehouse, 200, {
        receiptType: 'FROM_SHIPPER', version: draft.version, items: measuredItems,
      }, 'PATCH');
      await request(receiptPath + '/' + changed.id + '/confirm', warehouse, 400, { version: changed.version });
      const fixed = await request(receiptPath + '/' + changed.id, warehouse, 200, {
        receiptType: 'FROM_SHIPPER', version: changed.version,
        items: [{ ...measuredItems[0], discrepancyReason: 'Repacked in a larger carton' }, received(b.id)],
      }, 'PATCH');
      const path = receiptPath + '/' + fixed.id + '/confirm';
      const key = randomUUID();
      const results = await Promise.all([1, 2].map(() => request(path, warehouse, 201, { version: fixed.version }, 'POST', key)));
      assert.deepEqual(results[0], results[1]);
      assert.equal(results[0].status, 'CONFIRMED');
      assert.equal(await db.packageEvent.count({ where: { packageId: { in: [a.id, b.id] }, eventType: 'WAREHOUSE_RECEIVED' } }), 2);
      const measured = await db.package.findUniqueOrThrow({ where: { id: a.id } });
      assert.equal(measured.declaredLengthMm, 100);
      assert.equal(measured.lengthMm, 105);
      assert.equal(measured.widthMm, 200);
      assert.equal(measured.heightMm, 300);
      assert.equal(measured.weightG, 1000n);
      assert.equal(measured.currentLocationId, source.id);
      assert.equal(measured.measuredByUserId, staff.id);
      assert.ok(measured.measuredAt);
      assert.ok((await currentPackages(order)).every(pkg => pkg.status === 'READY'));
      assert.equal(hasOrder((await inbound(warehouse)).items, order), false);
      const billsPath = `/warehouses/${source.id}/intake-bills`;
      const bill = (await request(billsPath, warehouse, 200)).items.find(row => row.id === order.id);
      assert.equal(bill.amountVnd, null);
      assert.equal(bill.paidAt, null);
      await request(`${billsPath}/${order.id}/confirm-payment`, warehouse, 409, { version: bill.version, amountVnd: 0 });
      const inventoryPath = `/warehouses/${source.id}/packages`;
      const search = new URLSearchParams({ packageCode: ` ${a.packageCode.toLowerCase()} `, pageSize: '1' });
      const found = await request(`${inventoryPath}?${search}`, warehouse, 200);
      assert.equal(found.total, 1);
      assert.equal(found.items[0].id, a.id);
      await request(`${inventoryPath}?${search}`, outsideWarehouse, 404);
      readyOrder = order;
    });
    await t.test('received, missing and damaged packages do not prematurely release the order', async () => {
      const draft = await create({ ...details, items: [{ ...details.items[0],
        packages: [...details.items[0].packages, details.items[0].packages[0]] }] });
      incompleteOrder = await confirm(await review(await submit(draft), 'APPROVED'));
      const [good, missing, damaged] = await currentPackages(incompleteOrder);
      const count = await receipt([measure(good.id), { packageId: missing.id, result: 'MISSING', discrepancyReason: 'No handover' },
        measure(damaged.id, { condition: 'DAMAGED', discrepancyReason: 'Broken carton' })]);
      await request(receiptPath + '/' + count.id + '/confirm', warehouse, 201, { version: count.version });
      const indexed = new Map((await currentPackages(incompleteOrder)).map(pkg => [pkg.id, pkg]));
      assert.equal(indexed.get(good.id).status, 'READY');
      assert.equal(indexed.get(missing.id).status, 'DRAFT');
      assert.equal(indexed.get(missing.id).currentLocationId, null);
      assert.equal(indexed.get(damaged.id).status, 'DAMAGED');
      assert.equal(indexed.get(damaged.id).currentLocationId, source.id);
      assert.equal(hasOrder((await inbound(warehouse)).items, incompleteOrder), false);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, incompleteOrder), false);
      assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), incompleteOrder), false);
    });
    await t.test('customer can cancel a damaged intake while missing cargo still blocks a partial shipment', async () => {
      const warehousePath = `/warehouses/${source.id}`;
      const orderDetail = row => request(`${orderPath}/${row.id}`, actor, 200);
      const current = await orderDetail(incompleteOrder);
      const packages = await currentPackages(current);
      const damaged = packages.find(pkg => pkg.status === 'DAMAGED');
      const missing = packages.find(pkg => pkg.status === 'DRAFT');
      const handoff = (await request(`${warehousePath}/inbound-orders?view=handoff`, warehouse, 200)).items.find(row => row.id === current.id);
      assert.deepEqual(handoff.damageReview, { version: current.version, packages: [{ id: damaged.id, packageCode: damaged.packageCode }],
        shippableCount: 1, missingCount: 1, amountVnd: null });
      assert.equal(handoff.payment, undefined);
      const decisionPath = `${orderPath}/${current.id}/intake/decision`;
      await request(`${warehousePath}/inbound-orders/${current.id}/cancel`, warehouse, 400,
        { version: current.version, reason: 'Obsolete operation', severelyDamagedPackageId: damaged.id });
      assert.equal((await request(decisionPath, actor, 409, { version: current.version, decision: 'ACCEPT_REMAINING',
        acceptedAmountVnd: 1000 })).code, 'HUB_INTAKE_MISSING_PACKAGES');
      const key = randomUUID();
      const input = { version: current.version, decision: 'CANCEL' };
      const cancelled = await request(decisionPath, actor, 201, input, 'POST', key);
      assert.deepEqual(await request(decisionPath, actor, 201, input, 'POST', key), cancelled);
      assert.equal(cancelled.status, 'CANCELLED');
      assert.equal(cancelled.hubPaidAt, null);
      assert.equal(cancelled.hubIntakeReview.state, 'CANCELLED');
      assert.match(cancelled.cancellation.reason, /hư hỏng/);
      assert.deepEqual(cancelled.hubWarehouseReturn, { warehouseId: source.id, status: 'PENDING', pendingPackageCount: 2, returnedPackageCount: 0 });
      assert.ok(!(await request(`${warehousePath}/intake-invoices`, warehouse, 200)).items.some(item => item.id === current.id));
      for (const pkg of await currentPackages(current)) {
        assert.equal(pkg.status, pkg.id === missing.id ? 'CANCELLED' : 'RETURN_HELD');
        assert.equal(pkg.currentLocationId, pkg.id === missing.id ? null : source.id);
      }
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, current), false);
      assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), current), false);
    });
    await t.test('READY appears at the correct planning boundary and tracking has warehouse evidence', async () => {
      for (const token of [dispatcher, otherDispatcher]) {
        const row = (await manualQueue(token)).items.find(item => item.id === readyOrder.id);
        assert.ok(row);
        assert.equal(row.packages.length, 2);
        assert.doesNotMatch(JSON.stringify(row), /0900000000|0900000001|QA sender|QA recipient/);
      }
      assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), readyOrder), true);
      assert.equal(hasOrder(await automaticQueue(otherDispatcher, otherBranchId), readyOrder), false);
      await request(orderPath + '/' + readyOrder.id, otherDispatcher, 404);
      await request(orderPath + '/ready', warehouse, 403);
      const tracking = await track(readyOrder);
      assert.ok(tracking.packages.every(pkg => pkg.status === 'READY' &&
        pkg.currentLocation.id === source.id && pkg.events.some(event => event.eventType === 'WAREHOUSE_RECEIVED')));
      assert.ok(tracking.packages.every(pkg => pkg.currentTrip === null && pkg.tripIds.length === 0));
      assert.equal(await db.allocation.count({ where: { orderItem: { orderId: { in: [readyOrder.id, incompleteOrder.id] } } } }), 0);
    });
    await t.test('rejection and customer cancellation keep orders out of planning', async () => {
      const rejected = await review(await submit(await create()), 'REJECTED', 'Cannot serve requested cargo');
      const rejectedPath = orderPath + '/' + rejected.id;
      await request(rejectedPath + '/submit', actor, 409, { version: rejected.version });
      await request(rejectedPath + '/confirm-service', actor, 409, confirmBody(rejected));
      const waiting = await confirm(await review(await submit(await create()), 'APPROVED'));
      const dispatcherDenied = await request(orderPath + '/' + waiting.id + '/cancel', dispatcher, 403,
        { version: waiting.version, reason: 'Cancellation attempted after customer confirmation' });
      assert.equal(dispatcherDenied.code, 'HUB_DISPATCHER_CANCEL_AFTER_CONFIRMATION');
      const cancelled = await request(orderPath + '/' + waiting.id + '/cancel', actor, 201,
        { version: waiting.version, reason: 'Customer cancelled before warehouse receipt' });
      assert.equal(cancelled.status, 'CANCELLED');
      assert.equal(hasOrder((await inbound(warehouse)).items, waiting), false);
      const offered = await review(await submit(await create()), 'APPROVED');
      const offeredPath = orderPath + '/' + offered.id;
      assert.equal((await request(offeredPath, actor, 200)).hubCustomerCanCancel, true);
      const declined = await request(offeredPath + '/cancel', actor, 201, { version: offered.version, reason: 'Customer declined the proposal' });
      assert.equal(declined.status, 'CANCELLED');
      assert.equal(declined.hubCustomerCanCancel, false);
      assert.equal(declined.hubWarehouseReturn, null);
      const draft = await review(await submit(await create()), 'APPROVED');
      const cancelledByDispatcher = await request(orderPath + '/' + draft.id + '/cancel', dispatcher, 201,
        { version: draft.version, reason: 'Cancellation before customer confirmation' });
      assert.equal(cancelledByDispatcher.status, 'CANCELLED');
      const available = (await manualQueue(dispatcher)).items;
      assert.equal(hasOrder(available, rejected) || hasOrder(available, cancelled), false);
    });
    await t.test('route suspension removes a ready order from both planning previews and their totals', async () => {
      const path = '/warehouses/service-routes/' + activeRoute.id;
      const autoPaged = '/orders/available-for-dispatch?' + new URLSearchParams({
        transportMode: 'HUB_TO_HUB', dispatchMode: 'AUTOMATIC', branchId, limit: '1',
      });
      const paged = async () => {
        const response = await fetch(base + autoPaged, { headers: { Authorization: 'Bearer ' + dispatcher }, signal: AbortSignal.timeout(12000) });
        assert.equal(response.status, 200);
        return [Number(response.headers.get('X-Total-Count')), Number(response.headers.get('X-Total-Packages'))];
      };
      const [countBefore, packagesBefore] = await paged();
      const suspended = await request(path, admin, 200, {
        active: false, expectedUpdatedAt: activeRoute.updatedAt, reason: 'QA route suspension',
      }, 'PATCH');
      assert.equal(suspended.active, false);
      try {
        assert.equal((await request(orderPath, actor, 409, details)).code, 'HUB_ROUTE_UNAVAILABLE');
        assert.equal(hasOrder((await manualQueue(dispatcher)).items, readyOrder), false);
        assert.equal(hasOrder(await request('/orders/available-for-dispatch?transportMode=HUB_TO_HUB&branchId=' + branchId, dispatcher, 200), readyOrder), false);
        assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), readyOrder), false);
        assert.deepEqual(await paged(), [countBefore - 1, packagesBefore - 2]);
        await request('/warehouses/service-routes', admin, 201, {
          sourceLocationId: destination.id, destinationLocationId: source.id,
          effectiveFrom: new Date(Date.now() - 60000).toISOString(),
        });
        assert.equal(hasOrder((await manualQueue(dispatcher)).items, readyOrder), false);
        assert.deepEqual(await paged(), [countBefore - 1, packagesBefore - 2]);
      } finally {
        await request(path, admin, 200, { active: true, expectedUpdatedAt: suspended.updatedAt,
          reason: 'Restore QA route after the suspension check' }, 'PATCH');
      }
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, readyOrder), true);
      assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), readyOrder), true);
      assert.deepEqual(await paged(), [countBefore, packagesBefore]);
    });
    await t.test('vehicle check-in, loading-door setup and check-out affect the vehicle shortlist', async () => {
      const type = await db.vehicleType.create({ data: { code: 'PREPLAN-' + tenant, name: 'QA truck',
        lengthCm: 400, widthCm: 200, heightCm: 200, payloadCapacityKg: 1000, volumeCapacityM3: 16 } });
      const vehicle = await db.vehicle.create({ data: { plateNumber: 'PREPLAN-' + tenant, model: 'QA truck',
        homeBranchId: branchId, homeDepotLocationId: source.id, vehicleTypeId: type.id } });
      const vehiclePath = '/warehouses/' + source.id + '/vehicles/' + vehicle.id;
      const shortlist = token => request('/vehicles/available?transportMode=HUB_TO_HUB', token, 200);
      assert.ok((await shortlist(dispatcher)).every(row => row.id !== vehicle.id));
      await request(vehiclePath + '/check-in', warehouse, 403, { expectedUpdatedAt: vehicle.updatedAt.toISOString() });
      await request(vehiclePath + '/check-in', otherDispatcher, 404, { expectedUpdatedAt: vehicle.updatedAt.toISOString() });
      const present = await request(vehiclePath + '/check-in', dispatcher, 201, { expectedUpdatedAt: vehicle.updatedAt.toISOString() });
      assert.ok(present.warehousePresentSince);
      assert.ok((await shortlist(dispatcher)).every(row => row.id !== vehicle.id));
      await request('/hub/vehicle-types/' + type.id + '/door', admin, 200, {
        expectedUpdatedAt: type.updatedAt.toISOString(), rearDoorWidthMm: 1900, rearDoorHeightMm: 1900,
      }, 'PATCH');
      const eligible = (await shortlist(dispatcher)).find(row => row.id === vehicle.id);
      assert.equal(eligible.planningDepotLocation.id, source.id);
      assert.ok((await shortlist(otherDispatcher)).every(row => row.id !== vehicle.id));
      await request(vehiclePath + '/check-out', warehouse, 403, { expectedUpdatedAt: present.updatedAt });
      await request(vehiclePath + '/check-out', dispatcher, 201, { expectedUpdatedAt: present.updatedAt });
      assert.ok((await shortlist(dispatcher)).every(row => row.id !== vehicle.id));
      const since = new Date();
      // Fixture for a vehicle that ended its previous trip at a foreign depot.
      const foreignParked = await db.vehicle.create({ data: { plateNumber: 'PREPLAN-BORROW-' + tenant, model: 'QA truck',
        homeBranchId: branchId, homeDepotLocationId: source.id, vehicleTypeId: type.id,
        warehousePresenceLocationId: destination.id, warehousePresentSince: since,
        currentLatitude: destination.latitude, currentLongitude: destination.longitude } });
      const records = await request('/vehicles/hub-use-approvals', lead, 200);
      assert.equal(records.find(row => row.id === foreignParked.id).locationId, destination.id);
      assert.ok((await shortlist(otherDispatcher)).every(row => row.id !== foreignParked.id));
      const approvalPath = '/vehicles/' + foreignParked.id + '/hub-use-approval';
      const approval = { locationId: destination.id, warehousePresentSince: since.toISOString() };
      await request(approvalPath, dispatcher, 403, approval);
      await request(approvalPath, lead, 409, { ...approval, warehousePresentSince: new Date(since.getTime() - 60000).toISOString() });
      const borrowed = await request(approvalPath, lead, 201, approval);
      assert.equal(borrowed.recipientBranchId, otherBranchId);
      assert.ok((await shortlist(otherDispatcher)).some(row => row.id === foreignParked.id));
      await request('/warehouses/' + destination.id + '/vehicles/' + foreignParked.id + '/check-out', otherDispatcher, 201,
        { expectedUpdatedAt: foreignParked.updatedAt.toISOString() });
      assert.ok((await shortlist(otherDispatcher)).every(row => row.id !== foreignParked.id));
    });
    await t.test('driver shortlist respects the account, shift boundary and approved leave at the requested start', async () => {
      const driver = f.drivers[0];
      const shortlist = token => request('/drivers/available?transportMode=HUB_TO_HUB', token, 200);
      const atTime = at => request('/drivers/available?transportMode=HUB_TO_HUB&at=' + encodeURIComponent(at), dispatcher, 200);
      assert.ok((await shortlist(dispatcher)).every(row => row.id !== driver.id));
      for (const code of ['driver.profile.read', 'driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute']) {
        const permission = await db.permission.upsert({ where: { code }, update: {}, create: { code, description: code } });
        const identity = { roleId: f.roles.DRIVER.id, permissionId: permission.id };
        await db.rolePermission.upsert({ where: { roleId_permissionId: identity }, update: {}, create: identity });
      }
      const account = await db.user.create({ data: { username: 'preplan-driver-' + tenant, fullName: 'Driver fixture',
        password: f.users.admin.password, role: 'DRIVER', branchId, roleScopes: { create: {
          roleId: f.roles.DRIVER.id, scopeType: 'BRANCH', branchId,
        } } } });
      await db.driver.update({ where: { id: driver.id }, data: { userId: account.id } });
      const driverToken = await login(account.username);
      const presencePath = '/hub/driver/presence';
      assert.equal((await request(presencePath, driverToken, 200)).status, 'OUT_OF_SHIFT');
      assert.ok((await shortlist(dispatcher)).every(row => row.id !== driver.id));
      assert.ok((await shortlist(otherDispatcher)).every(row => row.id !== driver.id));
      const startsAt = new Date(Date.now() - 60000);
      const shift = await db.driverShift.create({ data: { driverId: driver.id, startsAt,
        endsAt: new Date(Date.now() + 3600000), reason: 'QA preplanning shift', recordedById: f.users.admin.id,
        readyAt: startsAt, readyAddress: source.address, readyLatitude: source.latitude, readyLongitude: source.longitude } });
      const confirmPresence = { shiftId: shift.id, warehouseId: source.id };
      assert.equal((await request(presencePath, driverToken, 200)).status, 'AVAILABLE');
      assert.ok((await shortlist(dispatcher)).some(row => row.id === driver.id));
      assert.ok((await atTime(shift.endsAt.toISOString())).every(row => row.id !== driver.id));
      assert.ok((await atTime(shift.startsAt.toISOString())).some(row => row.id === driver.id));
      await request('/drivers/available?transportMode=HUB_TO_HUB&at=2026-12-13T08:00', dispatcher, 400);
      await request(presencePath, driverToken, 404, { ...confirmPresence, warehouseId: destination.id });
      const checked = await request(presencePath, driverToken, 201, confirmPresence);
      assert.equal(checked.confirmation.warehouse.id, source.id);
      const repeated = await request(presencePath, driverToken, 201, confirmPresence);
      assert.equal(repeated.confirmation.id, checked.confirmation.id);
      const employee = await db.employee.create({ data: { branchId, employeeCode: 'QALEAVE-' + tenant, fullName: 'QA Driver', joinedOn: new Date() } });
      await db.driver.update({ where: { id: driver.id }, data: { employeeId: employee.id } });
      const leave = await db.employeeLeave.create({ data: { employeeId: employee.id, startsAt, endsAt: new Date(Date.now() + 30 * 60000),
        leaveType: 'ANNUAL', approvalStatus: 'APPROVED', recordedById: f.users.lead.id } });
      assert.equal((await request(presencePath, driverToken, 200)).status, 'UNAVAILABLE');
      assert.ok((await shortlist(dispatcher)).every(row => row.id !== driver.id));
      assert.ok((await atTime(leave.endsAt.toISOString())).some(row => row.id === driver.id));
    });
    await t.test('warehouse capacity, rerouting and confirmed payment gate the new order flow', async () => {
      const path = '/warehouses/' + source.id + '/receiving-status';
      const original = await request(path, warehouse, 200);
      assert.equal(original.full, false);
      for (const token of [null, warehouse, dispatcher, admin]) {
        await request(path, token, 404, { full: true, expectedUpdatedAt: original.updatedAt }, 'PATCH');
      }
      assert.deepEqual(await request(path, warehouse, 200), original);

      // Seed a historical full warehouse to exercise retained order and rerouting behavior.
      const full = await db.$transaction(async tx => {
        const location = await tx.location.update({ where: { id: source.id }, data: { receivingFull: true } });
        await tx.auditLog.create({ data: { entityType: 'Location', entityId: source.id, action: 'WAREHOUSE_UPDATED',
          actorUserId: staff.id, performedBy: staff.id, changeSummary: { receivingFull: true, previousReceivingFull: false } } });
        return location;
      });
      await request(path, warehouse, 404, { full: false, expectedUpdatedAt: full.updatedAt.toISOString() }, 'PATCH');
      assert.equal((await request(path, warehouse, 200)).full, true);

      const replacement = await db.location.create({ data: {
        code: 'REPLACEMENT-' + tenant, name: 'Replacement warehouse', type: 'CENTRAL_WAREHOUSE',
        managingBranchId: branchId, provinceCode: source.provinceCode,
        address: 'Alternative depot', latitude: source.latitude + 0.02, longitude: source.longitude,
      } });
      await request('/warehouses/service-routes', admin, 201, {
        sourceLocationId: replacement.id, destinationLocationId: destination.id, effectiveFrom: new Date(Date.now() - 60000).toISOString(),
      });
      const { MapboxService } = require('../dist/src/mapbox/mapbox.service');
      const maps = app.get(MapboxService);
      let routeDistance = 20001;
      maps.getRoadMatrix = async coordinates => ({
        distancesMeters: coordinates.map((_, row) => coordinates.map((_, col) => row === col ? 0 : routeDistance)),
        durationsSeconds: coordinates.map((_, row) => coordinates.map((_, col) => row === col ? 0 : 500)),
      });
      const requestedAddresses = { sender: { address: 'QA origin', latitude: source.latitude, longitude: source.longitude },
        recipient: { address: 'QA destination', latitude: destination.latitude, longitude: destination.longitude } };
      const proposed = await submit(await create({ ...details, requestedAddresses }));
      const orderUrl = orderPath + '/' + proposed.id;
      const fullListPath = orderPath + '?' + new URLSearchParams({ search: proposed.orderNumber, warehouseReceiving: 'FULL' });
      const fullList = await request(fullListPath, dispatcher, 200);
      const pickupId = proposed.stops.find(stop => stop.type === 'PICKUP').id;
      assert.equal(fullList.total, 1);
      assert.deepEqual(fullList.items[0].fullWarehouseStops, [pickupId]);
      assert.equal((await request(fullListPath, otherDispatcher, 200)).total, 0);
      assert.ok((await request(orderUrl, dispatcher, 200)).warehouseFullReportedAt[source.id]);
      assert.equal((await request(orderUrl, actor, 200)).fullWarehouseStops, undefined);
      const excluded = await request(orderUrl + '/warehouse-options', dispatcher, 200);
      assert.equal(excluded.source.options.some(option => option.id === replacement.id), false);
      const quote = { version: proposed.version, sourceReplacementId: replacement.id };
      await request(orderUrl + '/warehouse-quote', dispatcher, 409, quote);
      routeDistance = 20000;
      const options = await request(orderUrl + '/warehouse-options', dispatcher, 200);
      assert.equal(options.source.full, true);
      assert.ok(options.source.options.some(option => option.id === replacement.id && option.distanceMeters === 20000));
      assert.deepEqual(await request(orderUrl + '/warehouse-quote', dispatcher, 201, quote), { amountVnd: null });
      assert.equal((await request(orderUrl, dispatcher, 200)).version, proposed.version);
      await request(orderUrl + '/review', dispatcher, 409, { version: proposed.version, decision: 'APPROVED', estimatedAmountVnd: 225000 });
      const approved = await request(orderUrl + '/review', dispatcher, 201, {
        version: proposed.version, decision: 'APPROVED', sourceReplacementId: replacement.id, estimatedAmountVnd: 225000,
      });
      assert.equal(approved.stops.find(stop => stop.type === 'PICKUP').locationId, replacement.id);
      assert.equal((await request(fullListPath, dispatcher, 200)).total, 0);
      const consent = { ...confirmBody(approved), acceptedEstimatedAmountVnd: 225000 };
      await request(orderUrl + '/confirm-service', actor, 409, { ...consent, acceptedEstimatedAmountVnd: 225001 });
      await request(orderUrl + '/confirm-service', dispatcher, 403, consent);
      await request(orderUrl + '/confirm-service', actor, 201, consent);
      await db.location.update({ where: { id: source.id }, data: { receivingFull: false } });

      const second = await submit(await create());
      const billed = await request(orderPath + '/' + second.id + '/review', dispatcher, 201, {
        version: second.version, decision: 'APPROVED', estimatedAmountVnd: 220000,
      });
      const billedUrl = orderPath + '/' + billed.id;
      const confirmed = await request(billedUrl + '/confirm-service', actor, 201, { ...confirmBody(billed), acceptedEstimatedAmountVnd: 220000 });
      const [received, missing] = await currentPackages(confirmed);
      const draft = await receipt([measure(received.id), { packageId: missing.id, result: 'MISSING', discrepancyReason: 'In transit to source' }]);
      await request(receiptPath + '/' + draft.id + '/confirm', warehouse, 201, { version: draft.version });
      const counted = await request(billedUrl, actor, 200);
      const handoffPath = '/warehouses/' + source.id + '/inbound-orders?' +
        new URLSearchParams({ view: 'handoff', orderNumber: billed.orderNumber.toLowerCase() });
      const waitingForCustomer = (await request(handoffPath, warehouse, 200)).items.find(item => item.id === billed.id);
      assert.equal(waitingForCustomer?.handoffStep, 'AWAITING_CUSTOMER');
      assert.deepEqual(waitingForCustomer?.packages, []);
      assert.equal(waitingForCustomer?.payment, undefined);
      await request(handoffPath, outsideWarehouse, 404);
      await request(billedUrl + '/intake/quote', dispatcher, 409, { version: counted.version, amountVnd: 100000 });
      await request(billedUrl + '/intake/decision', actor, 201, { version: counted.version, decision: 'SUPPLEMENT' });
      const supplement = await receipt([measure(missing.id)]);
      await request(receiptPath + '/' + supplement.id + '/confirm', warehouse, 201, { version: supplement.version });
      const completedCount = await request(billedUrl, actor, 200);
      const intakeQuote = await request(billedUrl + '/intake/quote', dispatcher, 201, { version: completedCount.version, amountVnd: 100000 });
      const accepted = await request(billedUrl + '/intake/decision', actor, 201, {
        version: intakeQuote.version, decision: 'ACCEPT', acceptedAmountVnd: 100000,
      });
      await request(`/warehouses/${source.id}/inbound-orders/${accepted.id}/cancel`, warehouse, 409,
        { version: accepted.version, reason: 'Ordinary cancellation cannot replace intake reconciliation' });
      const paymentPath = '/warehouses/' + source.id + '/intake-bills';
      const handoff = await request(handoffPath, warehouse, 200);
      const payable = handoff.items.find(item => item.id === accepted.id);
      assert.equal(payable?.handoffStep, 'PAY');
      assert.deepEqual(payable?.payment, { version: accepted.version, amountVnd: 100000 });
      assert.deepEqual(payable?.packages, []);
      assert.equal(hasOrder((await inbound(warehouse)).items, accepted), false);
      const queue = await request(paymentPath, warehouse, 200);
      assert.equal(queue.items.find(item => item.id === accepted.id).amountVnd, 100000);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, accepted), false);
      const { assertHubPlanningOrders } = require('../dist/src/hub/hub-planning');
      await assert.rejects(db.$transaction(tx => assertHubPlanningOrders(tx, [accepted.id], 'READY')),
        error => error.getResponse().code === 'HUB_WAREHOUSE_PAYMENT_REQUIRED');
      const payUrl = paymentPath + '/' + accepted.id + '/confirm-payment';
      const payment = { version: accepted.version, amountVnd: 100000 };
      await request(payUrl, dispatcher, 403, payment);
      await request(payUrl, warehouse, 409, { ...payment, amountVnd: 100001 });
      const key = randomUUID();
      const paid = await request(payUrl, warehouse, 201, payment, 'POST', key);
      assert.deepEqual(await request(payUrl, warehouse, 201, payment, 'POST', key), paid);
      assert.equal(hasOrder((await request(handoffPath, warehouse, 200)).items, accepted), false);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, accepted), true);
      assert.ok((await request(billedUrl, actor, 200)).hubPaidAt);
    });

    const createFreightReference = async () => {
      const sample = await db.trip.create({ data: {
        tripNumber: 'PRICE-QA-' + randomUUID().toUpperCase(), vehicleId: f.vehicles[0].id, managingBranchId: branchId,
        status: 'COMPLETED', version: 2, approvedPlanVersion: 1, plannedStartTime: new Date('2026-12-10T01:00:00Z'),
        plannedEndTime: new Date('2026-12-10T02:00:00Z'),
        stops: { create: [source, destination].map((point, index) => ({
          sequence: index + 1, stopType: index === 0 ? 'PICKUP' : 'DELIVERY', locationId: point.id,
          address: point.address, latitude: point.latitude, longitude: point.longitude, status: 'COMPLETED',
        })) },
      } });
      await db.tripCostEstimate.create({ data: { tripId: sample.id, planVersion: 1, source: 'OPTIMIZER', amountVnd: 30000, approvedAt: new Date(),
        breakdown: { operating: { FUEL: 10000, VEHICLE: 10000, DRIVER: 8000, TOLL: 2000, OVERNIGHT: 0 }, modelAdjustments: { LATE_DELIVERY: 100000 } } } });
      const route = await db.warehouseServiceRoute.findUniqueOrThrow({ where: { id: activeRoute.id } });
      return { url: '/warehouses/service-routes/' + route.id + '/freight-tariff', definition: {
        referenceTripNumber: sample.tripNumber, referenceLoadKg: 10, minimumVnd: 100,
        volumetricKgPerM3: 250, expectedUpdatedAt: route.updatedAt.toISOString(),
      } };
    };

    await t.test('source discrepancies require an agreed price, capture supplements and preserve returns', async () => {
      const open = async () => confirm(await review(await submit(await create()), 'APPROVED'));
      const read = row => request(orderPath + '/' + row.id, actor, 200);
      const decide = (row, decision, acceptedAmountVnd, expected = 201) => request(orderPath + '/' + row.id + '/intake/decision', actor, expected,
        { version: row.version, decision, acceptedAmountVnd });
      const quote = (row, amountVnd, who = dispatcher, expected = 201) => request(orderPath + '/' + row.id + '/intake/quote', who, expected,
        { version: row.version, amountVnd });
      const confirmReceipt = draft => request(receiptPath + '/' + draft.id + '/confirm', warehouse, 201, { version: draft.version });
      const startWithPackages = async (size, automatic = false) => {
        const draft = await create({ ...details, items: [{ ...details.items[0], packages: Array(size).fill(details.items[0].packages[0]) }] });
        const submitted = await submit(draft);
        const url = orderPath + '/' + submitted.id;
        const estimate = automatic
          ? (await request(url + '/warehouse-quote', dispatcher, 201, { version: submitted.version })).amountVnd : undefined;
        const approved = await request(url + '/review', dispatcher, 201,
          { version: submitted.version, decision: 'APPROVED', expectedAutomaticAmountVnd: estimate });
        return request(url + '/confirm-service', actor, 201, { ...confirmBody(approved), acceptedEstimatedAmountVnd: estimate });
      };
      const pay = (row, amount) => request(`/warehouses/${source.id}/intake-bills/${row.id}/confirm-payment`,
        warehouse, 201, { version: row.version, amountVnd: amount });
      const first = await startWithPackages(5);
      const pieces = await currentPackages(first);
      const received = pieces.slice(0, 3), missing = pieces.slice(3);
      const originalReceipt = await confirmReceipt(await receipt([
        ...received.map(pkg => measure(pkg.id)),
        ...missing.map(pkg => ({ packageId: pkg.id, result: 'MISSING', discrepancyReason: 'Still with sender' })),
      ]));
      const short = await read(first);
      assert.equal(short.hubIntakeReview.state, 'AWAITING_CUSTOMER');
      await quote(short, 125000, otherDispatcher, 404);
      await quote(short, 125000, actor, 403);
      await quote(short, 125000, dispatcher, 409);
      assert.equal((await decide(short, 'ACCEPT', 125000, 409)).code, 'HUB_INTAKE_MISSING_PACKAGES');
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, short), false);

      const awaiting = await decide(short, 'SUPPLEMENT');
      assert.equal(awaiting.hubIntakeReview.state, 'AWAITING_SUPPLEMENT');
      assert.deepEqual(new Set((await inbound(warehouse)).items.find(row => row.id === awaiting.id).packages.map(pkg => pkg.id)),
        new Set(missing.map(pkg => pkg.id)));
      await confirmReceipt(await receipt([measure(missing[0].id)]));
      const partial = await read(first);
      assert.equal(partial.hubIntakeReview.receivedCount, 4);
      assert.equal(partial.hubIntakeReview.state, 'AWAITING_SUPPLEMENT');
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, partial), false);
      await confirmReceipt(await receipt([measure(missing[1].id)]));
      const finalRequired = await read(awaiting);
      assert.equal(finalRequired.hubIntakeReview.state, 'AWAITING_FINAL_QUOTE');
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, finalRequired), false);
      const final = await quote(finalRequired, 200000);
      assert.equal(final.hubIntakeReview.state, 'AWAITING_FINAL_CUSTOMER');
      const supplemented = await decide(final, 'ACCEPT', 200000);
      assert.equal(supplemented.totalPackages, 5);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, supplemented), false);
      await pay(supplemented, 200000);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, supplemented), true);
      assert.equal((await currentPackages(first)).length, 5);
      assert.equal(originalReceipt.items.length, 5);

      const cancelledShort = await startWithPackages(5);
      const cancelPieces = await currentPackages(cancelledShort);
      const oldReceipt = await confirmReceipt(await receipt([
        ...cancelPieces.slice(0, 3).map(pkg => measure(pkg.id)),
        ...cancelPieces.slice(3).map(pkg => ({ packageId: pkg.id, result: 'MISSING', discrepancyReason: 'Still with sender' })),
      ]));
      const cancellationUrl = orderPath + '/' + cancelledShort.id + '/intake/decision';
      const cancelCommand = { version: (await read(cancelledShort)).version, decision: 'CANCEL' };
      const cancelKey = randomUUID();
      const [cancellation, replay] = await Promise.all([
        request(cancellationUrl, actor, 201, cancelCommand, 'POST', cancelKey),
        request(cancellationUrl, actor, 201, cancelCommand, 'POST', cancelKey),
      ]);
      assert.deepEqual(replay, cancellation);
      assert.equal(cancellation.status, 'CANCELLED');
      const oldPackages = await currentPackages(cancelledShort);
      assert.equal(oldPackages.filter(pkg => pkg.status === 'RETURN_HELD').length, 3);
      assert.equal(oldPackages.filter(pkg => pkg.status === 'CANCELLED').length, 2);
      for (const pkg of oldPackages.filter(pkg => pkg.status === 'RETURN_HELD')) {
        await request(`/warehouses/${source.id}/packages/${pkg.id}/intake-return`, warehouse, 201,
          { version: pkg.version, reason: 'Khách nhận lại tại quầy để gửi đơn mới' });
      }
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, cancelledShort), false);
      assert.equal(await db.warehouseReceiptItem.count({ where: { receiptId: oldReceipt.id } }), 5);

      const createExcess = async () => {
        const excess = await open();
        const declared = await currentPackages(excess);
        const draft = await request(receiptPath, warehouse, 201, { receiptType: 'FROM_SHIPPER', items: declared.map(pkg => measure(pkg.id)),
          intakeExtras: [{ orderId: excess.id, description: 'Ngoài bản khai', lengthMm: 100, widthMm: 200, heightMm: 300, weightG: '1200', condition: 'GOOD', cargoKind: 'STANDARD' }] });
        await confirmReceipt(draft);
        return read(excess);
      };
      const counted = await createExcess();
      assert.equal(counted.hubIntakeReview.receivedCount, 3);
      assert.equal(counted.hubIntakeReview.extraPackageIds.length, 1);
      const offered = await quote(counted, 300000);
      await decide(offered, 'SUPPLEMENT', undefined, 409);
      const cancelled = await decide(offered, 'CANCEL');
      assert.equal(cancelled.status, 'CANCELLED');
      const held = await currentPackages(counted);
      assert.equal(held.length, 3);
      assert.ok(held.every(pkg => pkg.status === 'RETURN_HELD' && pkg.currentLocationId === source.id));
      await request('/warehouses/' + source.id + '/packages/' + held[0].id + '/intake-return', warehouse, 201, { version: held[0].version, reason: 'Khách nhận lại' });
      assert.equal((await db.package.findUniqueOrThrow({ where: { id: held[0].id } })).currentLocationId, null);

      const excessAccepted = await decide(await quote(await createExcess(), 320000), 'ACCEPT', 320000);
      assert.equal(excessAccepted.totalPackages, 3);
      await pay(excessAccepted, 320000);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, excessAccepted), true);

      const { url, definition } = await createFreightReference();
      await request(url, admin, 200, definition, 'PATCH');
      const replacement = await startWithPackages(3, true);
      assert.notEqual(replacement.orderNumber, cancelledShort.orderNumber);
      await confirmReceipt(await receipt((await currentPackages(replacement)).map(pkg => measure(pkg.id))));
      const replacementBill = await read(replacement);
      assert.ok(replacementBill.hubFinalAmountVnd > 0);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, replacement), false);
      await pay(replacementBill, replacementBill.hubFinalAmountVnd);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, replacement), true);
    });
    await t.test('warehouse or customer consent bills only sound cargo and preserves the damaged package at source', async () => {
      const tariff = { kind: 'NETWORK_DISTANCE', routeId: activeRoute.id, policyVersion: 1, distanceMeters: 200000,
        rateVndPerKg: 5000, minimumVnd: 0, volumetricKgPerM3: 100 };
      const warehousePath = `/warehouses/${source.id}`;
      const detail = row => request(`${orderPath}/${row.id}`, actor, 200);
      for (const consentByWarehouse of [true, false]) {
        // Use both a mixed line and two separate lines to cover partial and fully excluded order items.
        const items = consentByWarehouse ? details.items : details.items[0].packages.map((pkg, i) => ({
          ...details.items[0], description: 'Box ' + i, packages: [pkg],
        }));
        const approved = await review(await submit(await create({ ...details, items })), 'APPROVED');
        const order = await request(`${orderPath}/${approved.id}/confirm-service`, actor, 201, {
          ...confirmBody(approved), ...(approved.hubEstimatedAmountVnd == null ? {} : {
            acceptedEstimatedAmountVnd: approved.hubEstimatedAmountVnd,
          }),
        });
        await db.order.update({ where: { id: order.id }, data: { hubTariffSnapshot: [tariff] } });
        const [good, damaged] = await currentPackages(order);
        const draft = await receipt([measure(good.id), measure(damaged.id, {
          condition: 'DAMAGED', measuredWeightG: '8000', discrepancyReason: 'Broken package and check-in weight difference',
        })]);
        const commandPath = `${warehousePath}/inbound-orders/${order.id}/accept-remaining`;
        const customerPath = `${orderPath}/${order.id}/intake/decision`;
        const bill = `${warehousePath}/intake-bills/${order.id}/confirm-payment`;
        await request(commandPath, warehouse, 409, { version: order.version, acceptedAmountVnd: 5000 });
        await request(`${receiptPath}/${draft.id}/confirm`, warehouse, 201, { version: draft.version });
        const current = await detail(order);
        assert.equal(current.hubIntakeReview.amountVnd, 5000);
        assert.equal(current.hubIntakeReview.damage.shippableCount, 1);
        assert.deepEqual(current.hubIntakeReview.damage.packageIds, [damaged.id]);
        const input = { version: current.version, acceptedAmountVnd: 5000 };
        await request(commandPath, outsideWarehouse, 404, input);
        await request(commandPath, warehouse, 409, { ...input, acceptedAmountVnd: 45000 });
        await request(bill, warehouse, 409, { version: current.version, amountVnd: 5000 });
        const key = randomUUID();
        if (consentByWarehouse) {
          const accepted = await request(commandPath, warehouse, 201, input, 'POST', key);
          assert.deepEqual(await request(commandPath, warehouse, 201, input, 'POST', key), accepted);
          await request(customerPath, actor, 409, { ...input, decision: 'ACCEPT_REMAINING' });
        } else {
          const body = { ...input, decision: 'ACCEPT_REMAINING' };
          const accepted = await request(customerPath, actor, 201, body, 'POST', key);
          assert.deepEqual(await request(customerPath, actor, 201, body, 'POST', key), accepted);
        }
        const accepted = await detail(order);
        assert.equal(accepted.status, 'CONFIRMED');
        assert.equal(accepted.hubFinalAmountVnd, 5000);
        assert.equal(accepted.totalPackages, 1);
        assert.deepEqual(accepted.items.flatMap(item => item.packages.map(pkg => pkg.id)), [good.id]);
        const held = (await currentPackages(order)).find(pkg => pkg.id === damaged.id);
        assert.equal(held.status, 'RETURN_HELD');
        assert.equal(held.currentLocationId, source.id);
        assert.equal(held.orderItemId, null);
        const receiptLine = await db.warehouseReceiptItem.findFirstOrThrow({ where: { packageId: damaged.id } });
        assert.equal(receiptLine.condition, 'DAMAGED');
        const inventory = await request(`${warehousePath}/packages?packageCode=${held.packageCode}`, warehouse, 200);
        assert.equal(inventory.items[0].intakeReturnPending, true);
        assert.equal(hasOrder((await manualQueue(dispatcher)).items, order), false);
        await request(bill, warehouse, 201, { version: accepted.version, amountVnd: 5000 });
        await db.$transaction(tx => assertHubPlanningOrders(tx, [order.id], 'READY', undefined, undefined, branchId));
        const ready = (await manualQueue(dispatcher)).items.find(item => item.id === order.id);
        assert.deepEqual(ready.packages.map(pkg => pkg.id), [good.id]);
        assert.equal(hasOrder(await automaticQueue(dispatcher, branchId), order), true);
        await request(`${warehousePath}/packages/${held.id}/intake-return`, warehouse, 201, { version: held.version, reason: 'QA sender' });
        assert.equal((await currentPackages(order)).find(pkg => pkg.id === damaged.id).status, 'CANCELLED');
      }
    });
    await t.test('approved optimizer reference prices the order, keeps the rate and bills measured cargo', async () => {
      const { url: tariffUrl, definition } = await createFreightReference();
      await request(tariffUrl, dispatcher, 403, definition, 'PATCH');
      const configured = await request(tariffUrl, admin, 200, definition, 'PATCH');
      assert.equal(configured.freightTariff.operatingCostVnd, 30000);

      const preview = await create();
      assert.equal(preview.hubEstimatedAmountVnd, 9000);
      assert.equal(preview.hubFinalAmountVnd, null);
      assert.equal(preview.hubAutomaticFreight, false);
      assert.equal((await request(`${orderPath}/${preview.id}`, actor, 200)).hubEstimatedAmountVnd, 9000);
      const heavier = { ...details, items: [{ ...details.items[0], packages: [
        { ...details.items[0].packages[0], weightG: '3000' }, details.items[0].packages[1],
      ] }] };
      const revised = await request(`${orderPath}/${preview.id}`, actor, 200, { ...heavier, version: preview.version }, 'PATCH');
      assert.equal(revised.hubEstimatedAmountVnd, 15000);
      const restored = await request(`${orderPath}/${preview.id}`, actor, 200, { ...details, version: revised.version }, 'PATCH');
      const proposed = await submit(restored);
      assert.equal(proposed.hubEstimatedAmountVnd, 9000);
      const proposedUrl = orderPath + '/' + proposed.id;
      const quote = await request(proposedUrl + '/warehouse-quote', dispatcher, 201, { version: proposed.version });
      assert.equal(quote.amountVnd, 9000);
      const decision = { version: proposed.version, decision: 'APPROVED', expectedAutomaticAmountVnd: quote.amountVnd };
      await request(proposedUrl + '/review', dispatcher, 409, { ...decision, expectedAutomaticAmountVnd: 8999 });
      const approved = await request(proposedUrl + '/review', dispatcher, 201, decision);
      assert.equal(approved.hubEstimatedAmountVnd, 9000);
      assert.equal(approved.hubAutomaticFreight, true);
      assert.equal(approved.hubTariffSnapshot, undefined);
      const url = orderPath + '/' + approved.id;
      const confirmed = await request(url + '/confirm-service', actor, 201, { ...confirmBody(approved), acceptedEstimatedAmountVnd: 9000 });
      await request(tariffUrl, admin, 200, { ...definition, expectedUpdatedAt: configured.updatedAt, minimumVnd: 60000 }, 'PATCH');
      const [first, second] = await currentPackages(confirmed);
      const draft = await receipt([measure(first.id), measure(second.id, { measuredWeightG: '3000', discrepancyReason: 'Reweighed at warehouse' })]);
      await request(receiptPath + '/' + draft.id + '/confirm', warehouse, 201, { version: draft.version });
      const billed = await request(url, actor, 200);
      assert.equal(billed.hubFinalAmountVnd, 15000);
      assert.equal(billed.hubEstimatedAmountVnd, 9000);
      const billedTracking = await track(billed);
      assert.equal(billedTracking.hubEstimatedAmountVnd, 9000);
      assert.equal(billedTracking.hubFinalAmountVnd, 15000);
      assert.equal(billedTracking.hubPaidAmountVnd, null);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, billed), false);
      const payUrl = '/warehouses/' + source.id + '/intake-bills/' + billed.id + '/confirm-payment';
      const paid = await request(payUrl, warehouse, 201, { version: billed.version, amountVnd: 15000 });
      assert.equal(paid.amountVnd, 15000);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, billed), true);
      await request(`/warehouses/${source.id}/inbound-orders/${billed.id}/cancel`, warehouse, 409,
        { version: paid.version, reason: 'Paid order must be handled separately' });

      const makeReceivedOrder = async (sharedReceipt = false) => {
        const openOrder = async () => {
          const waiting = await review(await submit(await create()), 'APPROVED');
          return request(orderPath + '/' + waiting.id + '/confirm-service', actor, 201,
            { ...confirmBody(waiting), acceptedEstimatedAmountVnd: waiting.hubEstimatedAmountVnd });
        };
        const confirmed = await openOrder();
        const url = orderPath + '/' + confirmed.id;
        const packages = await currentPackages(confirmed);
        const otherPackages = sharedReceipt ? await currentPackages(await openOrder()) : [];
        const draft = await receipt([...packages, ...otherPackages].map(pkg => measure(pkg.id)));
        const receiptHistory = `${receiptPath}?orderId=${confirmed.id}`;
        assert.equal((await request(receiptHistory, warehouse, 200)).total, 0);
        const handoff = `/warehouses/${source.id}/inbound-orders?view=handoff&orderNumber=${confirmed.orderNumber}`;
        const unconfirmed = (await request(handoff, warehouse, 200)).items[0];
        assert.equal(unconfirmed.id, confirmed.id);
        assert.equal(unconfirmed.payment, undefined);
        assert.equal(unconfirmed.canCancelAtWarehouse, undefined);
        assert.equal((await request(url, actor, 200)).hubCustomerCanCancel, false);
        assert.equal((await request(url + '/cancel', actor, 403,
          { version: confirmed.version, reason: 'Warehouse already has a draft receipt' })).code, 'HUB_CUSTOMER_CANCEL_UNAVAILABLE');
        const confirmedReceipt = await request(receiptPath + '/' + draft.id + '/confirm', warehouse, 201, { version: draft.version });
        assert.equal(confirmedReceipt.items.length, packages.length + otherPackages.length);
        const confirmedReceipts = await request(receiptHistory, warehouse, 200);
        assert.equal(confirmedReceipts.total, 1);
        assert.equal(confirmedReceipts.items[0].id, draft.id);
        assert.equal(confirmedReceipts.items[0].items.length, packages.length);
        assert.ok(confirmedReceipts.items[0].items.every(item => item.package.orderId === confirmed.id));
        return request(url, actor, 200);
      };

      const receivedOrder = await makeReceivedOrder(true);
      const receivedUrl = `${orderPath}/${receivedOrder.id}`;
      const warehousePath = '/warehouses/' + source.id;
      const cancelPath = `${warehousePath}/inbound-orders/${receivedOrder.id}/cancel`;
      const cancelBody = { version: receivedOrder.version, reason: 'Customer declined final freight' };
      const paymentPath = `${warehousePath}/intake-bills/${receivedOrder.id}/confirm-payment`;
      const handoffUrl = `${warehousePath}/inbound-orders?view=handoff&orderNumber=${receivedOrder.orderNumber}`;
      const payable = (await request(handoffUrl, warehouse, 200)).items[0];
      assert.equal(payable.canCancelAtWarehouse, true);
      assert.equal(payable.payment.amountVnd, receivedOrder.hubFinalAmountVnd);
      const invoicesPath = `${warehousePath}/intake-invoices?pageSize=100`;
      await request(invoicesPath, dispatcher, 403);
      assert.equal((await request(invoicesPath, warehouse, 200)).items.some(row => row.id === receivedOrder.id), false);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, receivedOrder), false);
      await request(receivedUrl + '/cancel', actor, 403, cancelBody);
      await request(cancelPath, dispatcher, 403, cancelBody);
      await request(`/warehouses/${destination.id}/inbound-orders/${receivedOrder.id}/cancel`, outsideWarehouse, 404, cancelBody);
      assert.equal((await request(cancelPath, warehouse, 409, { ...cancelBody, version: cancelBody.version - 1 })).code, 'ORDER_VERSION_CONFLICT');
      const cancelKey = randomUUID();
      const cancelled = await request(cancelPath, warehouse, 201, cancelBody, 'POST', cancelKey);
      assert.deepEqual(await request(cancelPath, warehouse, 201, cancelBody, 'POST', cancelKey), cancelled);
      assert.equal(cancelled.status, 'CANCELLED');
      assert.equal(cancelled.pendingPackageCount, 2);
      assert.equal(await db.orderEvent.count({ where: { orderId: receivedOrder.id, eventType: 'CANCELLED' } }), 1);
      await request(paymentPath, warehouse, 409, { version: cancelled.version, amountVnd: receivedOrder.hubFinalAmountVnd });
      assert.equal((await request(handoffUrl, warehouse, 200)).total, 0);
      assert.equal(hasOrder((await manualQueue(dispatcher)).items, receivedOrder), false);
      const shown = await request(receivedUrl, actor, 200);
      assert.equal(shown.hubPaidAt, null);
      const declinedInvoice = (await request(invoicesPath, warehouse, 200)).items.find(row => row.id === receivedOrder.id);
      assert.equal(declinedInvoice.amountVnd, receivedOrder.hubFinalAmountVnd);
      assert.equal(declinedInvoice.paidAt, null);
      assert.ok(declinedInvoice.refusedAt);
      assert.equal(declinedInvoice.refusalReason, cancelBody.reason);
      assert.deepEqual(shown.hubWarehouseReturn, { warehouseId: source.id, status: 'PENDING', pendingPackageCount: 2, returnedPackageCount: 0 });
      const held = await currentPackages(receivedOrder);
      assert.ok(held.every(pkg => pkg.status === 'RETURN_HELD' && pkg.currentLocationId === source.id));
      const inventory = await request(`${warehousePath}/packages?pageSize=100`, warehouse, 200);
      assert.equal(inventory.items.filter(pkg => pkg.orderId === receivedOrder.id && pkg.intakeReturnPending).length, 2);
      for (const [index, pkg] of held.entries()) {
        await request(`${warehousePath}/packages/${pkg.id}/intake-return`, warehouse, 201, { version: pkg.version, reason: 'QA sender' });
        const latest = await track(receivedOrder);
        assert.deepEqual(latest.hubWarehouseReturn, { warehouseId: source.id,
          status: index === 0 ? 'PENDING' : 'RETURNED', pendingPackageCount: 1 - index, returnedPackageCount: index + 1 });
        assert.ok(latest.packages.find(item => item.id === pkg.id).events.some(event => event.eventType === 'RETURNED'));
      }
      assert.ok((await currentPackages(receivedOrder)).every(pkg => pkg.status === 'CANCELLED' && pkg.currentLocationId === null));

      const race = await makeReceivedOrder();
      const write = (path, body) => fetch(base + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + warehouse, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ version: race.version, ...body }), signal: AbortSignal.timeout(12000),
      });
      const [payResult, cancelResult] = await Promise.all([
        write(`${warehousePath}/intake-bills/${race.id}/confirm-payment`, { amountVnd: race.hubFinalAmountVnd }),
        write(`${warehousePath}/inbound-orders/${race.id}/cancel`, { reason: 'Customer declined final freight' }),
      ]);
      assert.deepEqual([payResult.status, cancelResult.status].sort(), [201, 409]);
      const raceOrder = await request(`${orderPath}/${race.id}`, actor, 200);
      assert.equal(!!raceOrder.hubPaidAt, payResult.status === 201);
      assert.equal(raceOrder.status === 'CANCELLED', cancelResult.status === 201);
      const invoice = (await request(invoicesPath, warehouse, 200)).items.find(row => row.id === race.id);
      assert.equal(Boolean(invoice.paidAt), payResult.status === 201);
      assert.equal(Boolean(invoice.refusedAt), cancelResult.status === 201);

      const receiptFilter = `${receiptPath}?orderId=${receivedOrder.id}`;
      const [filteredReceipt] = (await request(receiptFilter, warehouse, 200)).items;
      assert.equal(filteredReceipt.items.length, held.length);
      assert.ok(filteredReceipt.items.every(item => item.package.orderId === receivedOrder.id));
    });
    await t.test('one network policy prices the declared and received cargo using the approved snapshot', async () => {
      const rule = { operatingCostVnd: 30000, referenceLoadKg: 10, referenceDistanceMeters: 200000,
        volumetricKgPerM3: 250, minimumVnd: 0, marginPercent: 10, distanceByRoute: { [activeRoute.id]: 200000 } };
      await db.hubFreightPolicy.create({ data: { id: 'network', version: 1, rule } });
      const draft = await create();
      assert.equal(draft.hubEstimatedAmountVnd, 10002);
      const approved = await review(await submit(draft), 'APPROVED');
      const url = `${orderPath}/${approved.id}`;
      await request(url + '/confirm-service', actor, 409, confirmBody(approved));
      const confirmed = await request(url + '/confirm-service', actor, 201,
        { ...confirmBody(approved), acceptedEstimatedAmountVnd: 10002 });
      await db.hubFreightPolicy.update({ where: { id: 'network' }, data: { version: 2, rule: { ...rule, operatingCostVnd: 60000 } } });
      const [first, second] = await currentPackages(confirmed);
      const counted = await receipt([measure(first.id), measure(second.id, { measuredWeightG: '3000', discrepancyReason: 'Warehouse scale' })]);
      await request(`${receiptPath}/${counted.id}/confirm`, warehouse, 201, { version: counted.version });
      const billed = await request(url, actor, 200);
      assert.equal(billed.hubEstimatedAmountVnd, 10002);
      assert.equal(billed.hubFinalAmountVnd, 16670);
    });
  } finally { await app.close(); }
});
