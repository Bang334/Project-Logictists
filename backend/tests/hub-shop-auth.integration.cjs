const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { start, fixtures, configure, password, PrismaClient } = require('./three-roles-app.cjs');

test('Shop Auth projects current Customer bindings and Hub rechecks ownership', { timeout: 90000 }, async () => {
  configure();
  const setup = new PrismaClient();
  let fixture;
  try {
    fixture = await fixtures(setup, { hubGeography: true });
  } finally {
    await setup.$disconnect();
  }
  const { app, db, base } = await start(0, true);
  const suffix = randomUUID();
  const [source, destination] = fixture.locations;
  const [branch] = fixture.branches;

  async function request(path, expected, token, body, branchId) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(branchId ? { 'X-Branch-Id': branchId } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json();
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(result));
    return result;
  }
  const login = (username, status) => request('/auth/login', status, undefined, { username, password });
  const customerFields = ({ id, code, name }) => ({ id, code, name });
  const makeAccount = label => db.user.create({ data: {
    username: 'shop-' + label + '-' + suffix, fullName: 'Shop QA', password: fixture.users.admin.password, role: 'CUSTOMER',
  } });
  const makeCustomer = (label, userId) => db.customer.create({ data: { code: label + '-' + suffix, name: label,
    userId, phone: '000', branches: { create: { branchId: branch.id } },
  } });
  const makeOrder = customerId => db.order.create({ data: { orderNumber: 'HUB-QA-SHOP-' + randomUUID(),
    customerId, branchId: branch.id, status: 'DRAFT',
    stops: { create: [source, destination].map((warehouse, i) => ({
      locationId: warehouse.id, address: warehouse.address, latitude: warehouse.latitude, longitude: warehouse.longitude,
      type: i === 0 ? 'PICKUP' : 'DELIVERY', sequence: i + 1, contactName: 'QA', contactPhone: '000',
    })) },
  } });
  const booking = {
    sourceLocationId: destination.id, destinationLocationId: source.id,
    sender: { name: 'QA', phone: '0900000000' }, recipient: { name: 'QA', phone: '0900000001' },
    pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
    items: [{ description: 'QA', packageType: 'CARTON',
      packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] }],
  };
  try {
    const account = await makeAccount('customer');
    const unbound = await makeAccount('unbound');
    const direct = await makeCustomer('QA-SHOP-A', account.id);
    const linked = await makeCustomer('QA-SHOP-B');
    const foreign = await makeCustomer('QA-SHOP-C');
    const binding = await db.customerUser.create({ data: { customerId: linked.id, userId: account.id } });
    await db.customerUser.create({ data: { customerId: foreign.id, userId: unbound.id, active: false } });
    await db.userRoleScope.create({ data: { userId: account.id, roleId: fixture.roles.ADMIN.id, scopeType: 'COMPANY' } });
    const orders = await Promise.all([direct.id, linked.id, foreign.id].map(makeOrder));

    const denied = await login(unbound.username, 403);
    assert.equal(denied.code, 'NO_SCOPE');
    const signed = await login(account.username, 200);
    const customers = [direct, linked].map(customerFields);
    assert.deepEqual(signed.user.customers, customers);
    assert.deepEqual(signed.user.grants, []);
    assert.deepEqual(signed.user.permissions, []);
    assert.deepEqual((await request('/auth/profile', 200, signed.accessToken)).customers, customers);
    const staff = await login(fixture.users.admin.username, 200);
    assert.deepEqual(staff.user.customers, []);

    const own = await request('/hub/orders', 200, signed.accessToken);
    assert.deepEqual(own.items.map(order => order.id).sort(), [orders[0].id, orders[1].id].sort());
    assert.deepEqual((await request('/hub/orders?customerId=' + foreign.id, 200, signed.accessToken)).items, []);
    await request('/hub/orders/' + orders[0].id + '/tracking', 200, signed.accessToken);
    await request('/hub/orders/' + orders[2].id + '/tracking', 404, signed.accessToken);
    await request('/hub/orders/' + orders[2].id + '/submit', 404, signed.accessToken, { version: orders[2].version });
    await request('/hub/orders', 404, signed.accessToken, {
      customerId: foreign.id, sourceLocationId: source.id, destinationLocationId: destination.id,
      sender: { name: 'QA', phone: '0900000000' }, recipient: { name: 'QA', phone: '0900000001' },
      pickupServiceDurationMinutes: 10, deliveryServiceDurationMinutes: 10,
      items: [{ description: 'QA', packageType: 'CARTON',
        packages: [{ lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }],
      }],
    });
    await request('/trips', 403, signed.accessToken);

    if (!await db.warehouseServiceRoute.findFirst({ where: {
      sourceLocationId: destination.id, destinationLocationId: source.id, active: true, effectiveTo: null,
    } })) await db.warehouseServiceRoute.create({ data: {
      sourceLocationId: destination.id, destinationLocationId: source.id, effectiveFrom: new Date(Date.now() - 60000),
    } });
    const serviceBranch = destination.managingBranchId;
    const crossBranch = await request('/hub/orders', 201, signed.accessToken, { ...booking, customerId: direct.id });
    assert.equal(crossBranch.branchId, serviceBranch);
    assert.equal((await request('/hub/orders/' + crossBranch.id + '/submit', 201, signed.accessToken, { version: crossBranch.version })).reviewStatus, 'SUBMITTED');
    const options = await request('/customers/lookup?search=' + encodeURIComponent(direct.code), 200, staff.accessToken, undefined, serviceBranch);
    assert.deepEqual(options.items, [customerFields(direct)]);
    const standalone = await request('/customers', 201, staff.accessToken, { name: 'QA tạo toàn mạng ' + suffix, phone: '0900000003' }, serviceBranch);
    assert.deepEqual(standalone.branches, []);
    const adminCreated = await request('/hub/orders', 201, staff.accessToken, { ...booking, customerId: standalone.id }, serviceBranch);
    assert.equal(adminCreated.branchId, serviceBranch);
    const registeredUser = 'shop-global-' + suffix;
    await request('/auth/register/customer', 201, undefined, { username: registeredUser, fullName: 'Shop toàn mạng', phone: '0900000004', password });
    const registered = await login(registeredUser, 200);
    const profileId = registered.user.customers[0].id;
    assert.equal(await db.customerBranch.count({ where: { customerId: profileId } }), 0);
    assert.equal((await request('/hub/orders', 201, registered.accessToken, { ...booking, customerId: profileId })).branchId, serviceBranch);
    await request('/hub/orders', 404, registered.accessToken, { ...booking, customerId: direct.id });

    await db.customerUser.update({ where: { id: binding.id }, data: { active: false } });
    assert.deepEqual((await request('/auth/profile', 200, signed.accessToken)).customers, [customerFields(direct)]);
    await request('/hub/orders/' + orders[1].id, 404, signed.accessToken);
    const refreshed = await request('/auth/refresh', 200, signed.accessToken, {});
    assert.deepEqual(refreshed.user.customers, [customerFields(direct)]);

    await db.customer.update({ where: { id: direct.id }, data: { userId: null } });
    assert.equal((await request('/auth/profile', 401, refreshed.accessToken)).code, 'NO_SCOPE');
    await request('/auth/refresh', 401, refreshed.accessToken, {});
    assert.equal(await db.orderEvent.count({ where: { orderId: orders[2].id } }), 0);
    assert.equal(await db.order.count({ where: { customerId: foreign.id } }), 1);
  } finally {
    await app.close();
  }
});
