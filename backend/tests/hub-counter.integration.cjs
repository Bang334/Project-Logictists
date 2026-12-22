const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const { configure, fixtures, password, PrismaClient, start } = require('./three-roles-app.cjs');

test('warehouse counter booking and Shop share orders and keep the source receipt/payment gates', { timeout: 90000 }, async () => {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/tms_direct_assignment_counter[a-z0-9]*_test$/);
  configure();
  const setup = new PrismaClient();
  const tag = randomUUID();
  const phone = '09' + String(Number.parseInt(tag.slice(0, 7), 16) % 100000000).padStart(8, '0');
  const intlPhone = '+84' + phone.slice(1);
  let warehouse, outside, source, destination, administrator, route;
  try {
    const f = await fixtures(setup, { hubGeography: true });
    [source, destination] = f.locations;
    const role = await setup.accessRole.findUniqueOrThrow({ where: { code: 'WAREHOUSE_OPERATOR' } });
    administrator = f.users.admin;
    const staff = location => setup.user.create({ data: {
      username: 'counter-test-' + randomUUID(), fullName: 'Counter warehouse test', role: 'STAFF',
      password: f.users.admin.password, branchId: location.managingBranchId, locationId: location.id,
      roleScopes: { create: { roleId: role.id, scopeType: 'LOCATION', branchId: location.managingBranchId, locationId: location.id } },
    } });
    [warehouse, outside] = await Promise.all([staff(source), staff(destination)]);
    route = await setup.warehouseServiceRoute.findFirst({ where: { sourceLocationId: source.id, destinationLocationId: destination.id } }) ??
      await setup.warehouseServiceRoute.create({ data: { sourceLocationId: source.id, destinationLocationId: destination.id,
        effectiveFrom: new Date(Date.now() - 60000) } });
  } finally {
    await setup.$disconnect();
  }
  const { app, db, base } = await start(0, true);
  async function call(path, token, body, { key = randomUUID(), method = body ? 'POST' : 'GET' } = {}) {
    const response = await fetch(base + path, { method, headers: {
      'Content-Type': 'application/json', 'Idempotency-Key': key, ...(token ? { Authorization: 'Bearer ' + token } : {}),
    }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    return { status: response.status, value: await response.json() };
  }
  async function expect(path, token, status, body, options) {
    const res = await call(path, token, body, options);
    assert.equal(res.status, status, [path, res.value.code, res.value.message].join(' '));
    return res.value;
  }
  const login = async (username, secret = password) => (await expect('/auth/login', null, 200, { username, password: secret })).accessToken;
  const path = '/warehouses/' + source.id;
  const counter = path + '/counter/orders';
  const orders = '/hub/orders';
  const booking = {
    destinationLocationId: destination.id, packagesVerified: true,
    sender: { name: 'Counter booking test', phone: intlPhone },
    recipient: { name: 'Test recipient', phone: '0900000001' },
    items: [{ description: 'Test parcel', packageType: 'CARTON', packages: [
      { lengthMm: 100, widthMm: 200, heightMm: 300, weightG: '1000', cargoKind: 'STANDARD' },
    ] }],
  };
  const accept = row => ({ version: row.version, acceptedProtectionFeeVnd: row.protectionFeeVnd,
    acceptedEstimatedAmountVnd: row.amountVnd, customerAgreed: true });
  try {
    const [staff, otherStaff, admin] = await Promise.all([login(warehouse.username), login(outside.username), login(administrator.username)]);
    await expect(counter, null, 401);
    const denied = await call(counter, otherStaff, booking);
    assert.ok([403, 404].includes(denied.status));
    await expect(counter, admin, 403);
    await expect(counter, staff, 400, { ...booking, customerIdentityVerified: false });
    await expect(counter, staff, 400, { ...booking, packagesVerified: undefined });
    await db.warehouseServiceRoute.update({ where: { id: route.id }, data: { freightTariff: require('@prisma/client').Prisma.DbNull } });
    const noTariff = await expect(counter, staff, 409, booking);
    assert.equal(noTariff.code, 'HUB_COUNTER_TARIFF_REQUIRED');
    assert.equal(await db.user.findUnique({ where: { username: phone } }), null);
    assert.equal(await db.customer.findUnique({ where: { retailPhoneKey: phone } }), null);
    await db.warehouseServiceRoute.update({ where: { id: route.id }, data: { freightTariff: {
      routeId: route.id, referenceTripNumber: 'COUNTER-QA', referenceRevision: '1', operatingCostVnd: 20000,
      referenceLoadKg: 20, minimumVnd: 10000, volumetricKgPerM3: 200,
    } } });

    const key = randomUUID();
    const quote = await expect(counter, staff, 201, booking, { key });
    assert.deepEqual(await expect(counter, staff, 201, booking, { key }), quote);
    assert.equal(quote.createdUsername, phone);
    assert.equal(quote.amountVnd, 10000);
    assert.equal(quote.stage, 'PENDING_REVIEW');
    assert.equal((await expect(counter, staff, 200)).items.find(row => row.id === quote.id)?.stage, 'PENDING_REVIEW');
    const account = await db.user.findUniqueOrThrow({ where: { username: phone } });
    assert.equal(account.role, 'CUSTOMER');
    assert.equal(bcrypt.getRounds(account.password), 12);
    assert.ok(await bcrypt.compare('123456', account.password));
    const customerToken = await login(phone, '123456');
    const pathToQuote = counter + '/' + quote.id + '/confirm-service';
    await expect(pathToQuote, customerToken, 403, accept(quote));
    await expect(pathToQuote, staff, 404, accept(quote));
    const orderPath = orders + '/' + quote.id;
    const pending = await expect(orderPath, customerToken, 200);
    assert.equal(pending.reviewStatus, 'SUBMITTED');
    const payment = path + '/intake-bills/' + quote.id + '/confirm-payment';
    const approval = { version: quote.version, decision: 'APPROVED' };
    const packageId = pending.items[0].packages[0].id;
    const receipts = () => db.warehouseReceipt.findMany({ where: { items: { some: { packageId } } }, include: { items: true } });
    const ready = async () => (await expect(orders + '/ready?search=' + quote.orderNumber, admin, 200)).items;
    await expect(payment, staff, 409, { version: quote.version, amountVnd: 10000 });
    await expect(orderPath + '/review', staff, 403, approval);
    await expect(orderPath + '/confirm-service', customerToken, 409, {
      version: quote.version, acceptedProtectionFeeVnd: quote.protectionFeeVnd, acceptedEstimatedAmountVnd: quote.amountVnd,
    });
    assert.equal((await receipts()).length, 0);
    assert.equal((await ready()).length, 0);
    await db.location.update({ where: { id: destination.id }, data: { receivingFull: true } });
    try {
      await expect(orderPath + '/review', admin, 409, approval);
      assert.equal((await expect(orderPath, customerToken, 200)).reviewStatus, 'SUBMITTED');
      assert.equal((await receipts()).length, 0);
    } finally {
      await db.location.update({ where: { id: destination.id }, data: { receivingFull: false } });
    }
    // A mismatch noticed after the receipt write must roll back the entire approval.
    await db.order.update({ where: { id: quote.id }, data: { hubEstimatedAmountVnd: 1 } });
    await expect(orderPath + '/review', admin, 409, approval);
    assert.equal((await expect(orderPath, customerToken, 200)).reviewStatus, 'SUBMITTED');
    assert.equal((await db.package.findUniqueOrThrow({ where: { id: packageId } })).status, 'DRAFT');
    assert.equal((await receipts()).length, 0);
    await db.order.update({ where: { id: quote.id }, data: { hubEstimatedAmountVnd: quote.amountVnd } });
    const reviewKeys = [randomUUID(), randomUUID()];
    const results = await Promise.all(reviewKeys.map(key => call(orderPath + '/review', admin, approval, { key })));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    assert.equal(results.find(result => result.status === 409).value.code, 'ORDER_VERSION_CONFLICT');
    const winner = results.findIndex(result => result.status === 201);
    assert.deepEqual(await expect(orderPath + '/review', admin, 201, approval, { key: reviewKeys[winner] }), results[winner].value);
    const received = await receipts();
    assert.equal(received.length, 1);
    assert.equal(received[0].status, 'CONFIRMED');
    assert.equal(received[0].locationId, source.id);
    assert.equal(received[0].items[0].measuredWeightG, 1000n);
    assert.equal(received[0].items[0].measuredLengthMm, 100);
    const stored = await db.package.findUniqueOrThrow({ where: { id: packageId } });
    assert.equal(stored.status, 'READY');
    assert.equal(stored.currentLocationId, source.id);
    assert.equal(stored.measuredByUserId, warehouse.id);

    const shopOrder = await expect(orderPath, customerToken, 200);
    assert.equal(await db.customerBranch.count({ where: { customerId: shopOrder.customerId } }), 0);
    assert.equal(shopOrder.status, 'CONFIRMED');
    assert.equal(shopOrder.reviewStatus, 'APPROVED');
    assert.deepEqual(shopOrder.stops.map(stop => stop.serviceDurationMinutes), [15, 15]);
    assert.ok(shopOrder.stops.every(stop => stop.contactEmail === null));
    assert.equal(shopOrder.hubRelayLocationId, null);
    assert.equal(shopOrder.items[0].packages[0].maxTopLoadG, null);
    assert.ok((await expect(orders, customerToken, 200)).items.some(row => row.id === quote.id));
    await expect(orders + '/' + quote.id + '/tracking', customerToken, 200);
    assert.equal(shopOrder.hubFinalAmountVnd, 10000);
    assert.equal((await expect(counter, staff, 200)).items.find(row => row.id === quote.id)?.stage, 'PAYMENT_DUE');
    assert.equal((await ready()).length, 0);
    await expect(payment, staff, 201, { version: shopOrder.version, amountVnd: shopOrder.hubFinalAmountVnd });
    assert.ok((await expect(orderPath, customerToken, 200)).hubPaidAt);
    assert.equal((await ready()).some(row => row.id === quote.id), true);

    const matches = await expect(path + '/counter/customers/lookup', staff, 200, { phone });
    assert.deepEqual(matches.map(match => [match.id, match.accountStatus]), [[shopOrder.customerId, 'ACTIVE']]);
    const otherWarehousePath = '/warehouses/' + destination.id + '/counter';
    const otherMatches = await expect(otherWarehousePath + '/customers/lookup', otherStaff, 200, { phone });
    assert.deepEqual(otherMatches.map(match => match.id), [shopOrder.customerId]);
    const reverseRoute = await db.warehouseServiceRoute.findFirst({ where: { sourceLocationId: destination.id, destinationLocationId: source.id } }) ??
      await db.warehouseServiceRoute.create({ data: { sourceLocationId: destination.id, destinationLocationId: source.id,
        effectiveFrom: new Date(Date.now() - 60000) } });
    await db.warehouseServiceRoute.update({ where: { id: reverseRoute.id }, data: { freightTariff: {
      routeId: reverseRoute.id, referenceTripNumber: 'COUNTER-QA', referenceRevision: '1', operatingCostVnd: 20000,
      referenceLoadKg: 20, minimumVnd: 10000, volumetricKgPerM3: 200,
    } } });
    const crossBranch = await expect(otherWarehousePath + '/orders', otherStaff, 201, { ...booking, destinationLocationId: source.id });
    assert.equal(crossBranch.createdUsername, null);
    const crossBranchDetail = await expect(orders + '/' + crossBranch.id, customerToken, 200);
    assert.equal(crossBranchDetail.branchId, destination.managingBranchId);
    assert.equal(crossBranchDetail.customerId, shopOrder.customerId);
    const existing = await expect(counter, staff, 201, {
      ...booking, pickupServiceDurationMinutes: 0, deliveryServiceDurationMinutes: 10,
    });
    assert.equal(existing.createdUsername, null);
    const legacyOrder = await expect(orders + '/' + existing.id, customerToken, 200);
    assert.equal(legacyOrder.customerId, shopOrder.customerId);
    assert.ok((await expect(orders, customerToken, 200)).items.some(row => row.id === quote.id));
    assert.deepEqual(legacyOrder.stops.map(stop => stop.serviceDurationMinutes), [0, 10]);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: account.id } })).password, account.password);
    const refused = await expect(orders + '/' + existing.id + '/review', admin, 201, { version: existing.version, decision: 'APPROVED' });
    const reason = 'Khách không đồng ý cước chính thức tại kho';
    await expect(path + '/inbound-orders/' + existing.id + '/cancel', staff, 201, { version: refused.version, reason });
    await expect(path + '/intake-bills/' + existing.id + '/confirm-payment', staff, 409, { version: refused.version, amountVnd: 10000 });
    const cancelled = await db.order.findUniqueOrThrow({ where: { id: existing.id }, include: {
      events: { where: { eventType: 'CANCELLED' } }, packages: true,
    } });
    assert.equal(cancelled.status, 'CANCELLED');
    assert.equal(cancelled.hubPaidAt, null);
    assert.equal(cancelled.events[0].payload.reason, reason);
    assert.equal(cancelled.packages[0].status, 'RETURN_HELD');

    const twoParcels = await expect(counter, staff, 201, { ...booking, customerId: shopOrder.customerId,
      items: [{ ...booking.items[0], packages: [booking.items[0].packages[0], booking.items[0].packages[0]] }] });
    await expect(orders + '/' + twoParcels.id + '/review', admin, 201, {
      version: twoParcels.version, decision: 'REJECTED', note: 'Đối chiếu lại bản khai tại quầy',
    });
    assert.equal((await expect(counter, staff, 200)).items.find(row => row.id === twoParcels.id)?.stage, 'REJECTED');
    assert.equal(await db.warehouseReceipt.count({ where: { items: { some: { package: { orderId: twoParcels.id } } } } }), 0);

    const event = await db.orderEvent.findFirstOrThrow({ where: { orderId: quote.id, eventType: 'HUB_COUNTER_ORDER_SUBMITTED' } });
    assert.equal(event.payload.customerVerificationSource, 'WAREHOUSE_SUBMISSION');
    const unlinkedPhone = '07' + phone.slice(2);
    const unlinked = await db.customer.create({ data: {
      name: 'Khách cũ chưa có tài khoản', code: 'COUNTER-UNLINKED-' + tag, phone: unlinkedPhone,
      branches: { create: { branchId: destination.managingBranchId } },
    } });
    const linked = await expect(counter, staff, 201, {
      ...booking, sender: { name: unlinked.name, phone: unlinkedPhone },
    });
    assert.equal(linked.createdUsername, unlinkedPhone);
    const linkedToken = await login(unlinkedPhone, '123456');
    assert.equal((await expect(orders + '/' + linked.id, linkedToken, 200)).customerId, unlinked.id);
    await db.customer.create({ data: {
      name: 'Hồ sơ trùng số', code: 'COUNTER-DUPLICATE-' + tag, phone: unlinkedPhone,
      branches: { create: { branchId: source.managingBranchId } },
    } });
    const ambiguous = await expect(counter, staff, 409, {
      ...booking, sender: { name: unlinked.name, phone: unlinkedPhone },
    });
    assert.equal(ambiguous.code, 'COUNTER_CUSTOMER_AMBIGUOUS');
    const { packagesVerified, ...orderInput } = booking;
    const selfPlaced = await expect(orders, customerToken, 201, { ...orderInput, sourceLocationId: source.id, customerId: shopOrder.customerId,
      pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10 });
    const submitted = await expect(orders + '/' + selfPlaced.id + '/submit', customerToken, 201, { version: selfPlaced.version });
    const selfPlacedPath = orders + '/' + selfPlaced.id;
    const quoted = await expect(selfPlacedPath + '/warehouse-quote', admin, 201, { version: submitted.version });
    assert.equal(quoted.amountVnd, 10000);
    const approved = await expect(selfPlacedPath + '/review', admin, 201, {
      version: submitted.version, decision: 'APPROVED', expectedAutomaticAmountVnd: quoted.amountVnd, estimatedAmountVnd: 11000,
    });
    assert.equal(approved.status, 'DRAFT');
    assert.equal(approved.hubEstimatedAmountVnd, 11000);
    assert.equal(approved.hubFinalAmountVnd, null);
    const customerConfirmed = await expect(selfPlacedPath + '/confirm-service', customerToken, 201, {
      version: approved.version, acceptedProtectionFeeVnd: 0, acceptedEstimatedAmountVnd: 11000,
    });
    assert.equal(customerConfirmed.status, 'CONFIRMED');
    await expect(counter + '/' + selfPlaced.id + '/intake-decision', staff, 404, {
      version: customerConfirmed.version, decision: 'CANCEL', customerAgreed: true,
    });
    const receipt = await expect(path + '/receipts', staff, 201, { receiptType: 'FROM_SHIPPER', items: [
      { packageId: customerConfirmed.items[0].packages[0].id, result: 'RECEIVED', condition: 'GOOD',
        measuredLengthMm: 100, measuredWidthMm: 200, measuredHeightMm: 300, measuredWeightG: '13000',
        discrepancyReason: 'Reweighed at warehouse' },
    ] });
    const handoffPath = path + '/inbound-orders?view=handoff&orderNumber=' + encodeURIComponent(selfPlaced.orderNumber);
    const handoff = async () => (await expect(handoffPath, staff, 200)).items.find(row => row.id === selfPlaced.id);
    assert.equal((await handoff()).payment, undefined);
    await expect(path + '/receipts/' + receipt.id + '/confirm', staff, 201, { version: receipt.version });
    const billed = await expect(selfPlacedPath, customerToken, 200);
    assert.equal(billed.hubEstimatedAmountVnd, 11000);
    assert.equal(billed.hubFinalAmountVnd, 13000);
    assert.deepEqual((await handoff()).payment, { version: billed.version, amountVnd: 13000 });
  } finally {
    await app.close();
  }
});
