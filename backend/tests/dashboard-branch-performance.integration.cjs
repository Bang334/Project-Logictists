const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { configure, fixtures, executeSql, roleMigration, start, password, PrismaClient } = require('./three-roles-app.cjs');

const from = '2031-01-01T17:00:00.000Z';
const to = '2031-01-02T17:00:00.000Z';
const during = new Date('2031-01-02T08:00:00.000Z');
const money = (amount, records = 1, currency = 'VND') => ({ currency, amount, records });

test('branch overview, scoped detail and money sources over HTTP and PostgreSQL', { timeout: 60000 }, async () => {
  configure();
  const setup = new PrismaClient();
  const run = randomUUID();
  let f, third;
  try {
    f = await fixtures(setup);
    await executeSql(setup, roleMigration());
    third = await setup.branch.create({ data: { code: 'PERF-C-' + run, name: 'PERF Miền Trung', address: 'Test', latitude: 16, longitude: 108 } });
    const [north, south] = f.branches;
    await setup.order.createMany({ data: [
      { orderNumber: 'RELAY-' + run, branchId: north.id, customerId: f.customers[0].id, orderType: 'B2B_TRANSPORT',
        orderedAt: new Date(from), status: 'IN_TRANSIT', transportMode: 'HUB_TO_HUB', hubRelayLocationId: f.locations[1].id },
      { orderNumber: 'DONE-' + run, branchId: north.id, customerId: f.customers[0].id, orderType: 'B2B_TRANSPORT',
        orderedAt: during, status: 'COMPLETED' },
      { orderNumber: 'CANCELLED-' + run, branchId: south.id, customerId: f.customers[1].id, orderType: 'B2B_TRANSPORT',
        orderedAt: during, status: 'CANCELLED' },
      { orderNumber: 'BOUNDARY-' + run, branchId: north.id, customerId: f.customers[0].id, orderType: 'B2B_TRANSPORT',
        orderedAt: new Date(to), status: 'CONFIRMED' },
      { orderNumber: 'RETAIL-' + run, branchId: north.id, customerId: f.customers[0].id, orderType: 'RETAIL_PICKUP',
        orderedAt: during, status: 'CONFIRMED' },
    ] });

    const [northTrip, southTrip] = f.trips;
    await setup.trip.update({ where: { id: northTrip.id }, data: { approvedPlanVersion: 2 } });
    await setup.trip.update({ where: { id: southTrip.id }, data: { approvedPlanVersion: 1 } });
    await setup.tripCostEstimate.createMany({ data: [
      { tripId: northTrip.id, planVersion: 1, amountVnd: '100', source: 'OPTIMIZER', approvedAt: during },
      { tripId: northTrip.id, planVersion: 2, amountVnd: '1000.2500', source: 'OPTIMIZER', approvedAt: during },
      { tripId: southTrip.id, planVersion: 1, amountVnd: '2000', source: 'MANUAL', approvedAt: during },
    ] });
    const unrelated = await setup.trip.create({ data: { tripNumber: 'PERF-NO-BUDGET-' + run, vehicleId: f.vehicles[0].id,
      managingBranchId: north.id, status: 'COMPLETED', plannedStartTime: during, plannedEndTime: new Date(to) } });
    await setup.costEntry.createMany({ data: [
      { tripId: northTrip.id, amount: '900.1250', approvalStatus: 'APPROVED', basis: 'ACTUAL', occurredAt: during, category: 'FUEL' },
      { tripId: northTrip.id, amount: '345', approvalStatus: 'PENDING', basis: 'ACTUAL', occurredAt: during, category: 'FUEL' },
      { tripId: northTrip.id, amount: '690', approvalStatus: 'APPROVED', basis: 'PLANNED', occurredAt: during, category: 'FUEL' },
      { tripId: northTrip.id, amount: '812', approvalStatus: 'APPROVED', basis: 'ACTUAL', occurredAt: new Date(to), category: 'FUEL' },
      { tripId: unrelated.id, amount: '5', approvalStatus: 'APPROVED', basis: 'ACTUAL', occurredAt: during, category: 'FUEL' },
      { tripId: southTrip.id, amount: '12', currency: 'USD', approvalStatus: 'APPROVED', basis: 'ACTUAL', occurredAt: during, category: 'TOLL' },
    ] });
    const invoice = (label, branchId, status) => setup.invoice.create({ data: {
      invoiceNumber: label + '-' + run, branchId, status, customerId: f.customers[0].id, createdById: f.users.admin.id,
    } });
    const [a, b, voided] = await Promise.all([invoice('NORTH', north.id, 'PAID'), invoice('SOUTH', south.id, 'PARTIALLY_PAID'),
      invoice('VOID', north.id, 'VOID')]);
    const payment = (label, status, direction, paidAt, allocations) => setup.payment.create({ data: {
      paymentNumber: label + '-' + run, status, direction, paidAt, amount: 6000,
      method: 'BANK_TRANSFER', recordedById: f.users.admin.id, allocations: { create: allocations },
    } });
    await Promise.all([
      payment('COMPLETED', 'COMPLETED', 'INBOUND', during, [
        { invoiceId: a.id, amount: '3000.2500' }, { invoiceId: b.id, amount: '2000' }, { invoiceId: voided.id, amount: '900' },
      ]),
      payment('PENDING', 'PENDING', 'INBOUND', during, [{ invoiceId: a.id, amount: '1800' }]),
      payment('REFUNDED', 'REFUNDED', 'INBOUND', during, [{ invoiceId: a.id, amount: '600' }]),
      payment('OUTBOUND', 'COMPLETED', 'OUTBOUND', during, [{ invoiceId: a.id, amount: '400' }]),
      payment('BOUNDARY', 'COMPLETED', 'INBOUND', new Date(to), [{ invoiceId: a.id, amount: '300' }]),
      payment('UNALLOCATED', 'COMPLETED', 'INBOUND', during, []),
    ]);
  } finally {
    await setup.$disconnect();
  }

  const { app, base } = await start();
  const route = '/dashboard/branch-performance?' + new URLSearchParams({ from, to });
  async function get(path, token, branch) {
    const response = await fetch(base + path, { headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(branch ? { 'x-branch-id': branch } : {}),
    } });
    return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
  }
  async function login(user) {
    const response = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: user.username, password }) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body.accessToken;
  }
  try {
    const admin = await login(f.users.admin), lead = await login(f.users.lead), dispatcher = await login(f.users.transport);
    const [north, south] = f.branches;
    const result = await get(route, admin);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.cache, 'private, no-store');
    assert.equal(result.body.branchId, null);
    const branches = new Map(result.body.branches.map(branch => [branch.id, branch]));
    assert.equal(branches.size, 3);
    assert.equal(result.body.totals.orders.total, 3);
    assert.deepEqual(result.body.totals.finance, {
      budget: [money('1000.2500')],
      expenses: [money('12.0000', 1, 'USD'), money('905.1250', 2)],
      receipts: [money('5000.2500', 2)],
      variance: [money('-100.1250')],
    });
    assert.equal(branches.get(north.id).orders.byStatus.find(row => row.status === 'IN_TRANSIT').count, 1);
    assert.equal(branches.get(south.id).orders.byStatus.find(row => row.status === 'CANCELLED').count, 1);
    assert.equal(branches.get(third.id).orders.total, 0);
    assert.deepEqual(branches.get(third.id).finance.receipts, []);
    assert.deepEqual(branches.get(south.id).finance.budget, []);
    assert.deepEqual(branches.get(south.id).finance.receipts, [money('2000.0000')]);

    const northAdmin = await get(route + '&branchId=' + north.id, admin);
    const northLead = await get(route, lead);
    assert.equal(northAdmin.status, 200, JSON.stringify(northAdmin.body));
    assert.equal(northLead.status, 200, JSON.stringify(northLead.body));
    assert.equal(northLead.body.branchId, north.id);
    assert.deepEqual(northLead.body.branches, [branches.get(north.id)]);
    assert.deepEqual(northAdmin.body.branches, northLead.body.branches);
    assert.deepEqual((await get(route, admin, north.id)).body.totals, northLead.body.totals);
    assert.equal((await get(route + '&branchId=' + south.id, lead)).status, 403);
    assert.equal((await get(route, lead, south.id)).status, 403);
    assert.equal((await get(route + '&branchId=' + south.id, admin, north.id)).status, 403);
    assert.equal((await get(route, dispatcher)).status, 403);
    assert.equal((await get(route)).status, 401);
    assert.equal((await get('/dashboard/branch-performance?from=' + encodeURIComponent(to) + '&to=' + encodeURIComponent(from), admin)).status, 400);
    const empty = await get('/dashboard/branch-performance?' + new URLSearchParams({ from: to, to: '2031-01-03T17:00:00.000Z' }), lead);
    assert.equal(empty.body.totals.orders.total, 1);
    assert.deepEqual(empty.body.totals.finance.budget, []);
    assert.deepEqual(empty.body.totals.finance.expenses, [money('812.0000')]);
    assert.deepEqual(empty.body.totals.finance.receipts, [money('300.0000')]);
  } finally {
    await app.close();
  }
});
