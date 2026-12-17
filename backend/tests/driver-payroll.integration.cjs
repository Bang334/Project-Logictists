const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const { start, fixtures, configure, password } = require('./three-roles-app.cjs');

test('driver payroll drafts persist separately and serialize retries on isolated PostgreSQL', async () => {
  configure();
  const { app, db, base } = await start(0, true);
  const path = '/settings/driver-pay/drafts';
  async function request(url, { token, body, key = randomUUID(), status = 200 } = {}) {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(22000) });
    const data = await response.json();
    assert.equal(response.status, status, `${url} ${JSON.stringify(data)}`);
    return data;
  }
  try {
    const { drivers: [driver, otherDriver], branches: [branch, otherBranch], vehicles: [vehicle], users, roles } = await fixtures(db);
    await db.driver.update({ where: { id: driver.id }, data: { fixedSalaryMonthly: 10_000_000, tripBasePay: 100_000, perKmPay: 1000 } });
    await db.driverPayPolicy.create({ data: { id: 'company', fixedSalaryMonthly: 10_000_000, tripBasePay: 100_000,
      perKmPay: 1000, lateShiftPayPerHour: 20_000, nightPayPercent: 30, mealAllowance: 40_000 } });
    const from = new Date('2026-06-30T21:30:00+07:00');
    const to = new Date('2026-06-30T23:30:00+07:00');
    const trip = await db.trip.create({ data: { tripNumber: 'PAYROLL-QA', vehicleId: vehicle.id, managingBranchId: otherBranch.id,
      status: 'IN_PROGRESS', plannedStartTime: from, plannedEndTime: to, actualStartTime: from, totalDistanceKm: 999 } });
    const command = await db.processedCommand.create({ data: { commandType: 'PAYROLL_QA_FIXTURE', actorUserId: users.admin.id,
      idempotencyKey: randomUUID(), requestHash: 'fixture', status: 'COMPLETED' } });
    const event = await db.executionEvent.create({ data: { tripId: trip.id, actorUserId: users.admin.id, commandId: command.id,
      occurredAt: to, eventType: 'TRIP_COMPLETED' } });
    const assignment = await db.driverAssignment.create({ data: { tripId: trip.id, driverId: driver.id, status: 'ACCEPTED',
      startTime: from, endTime: to, actualEndTime: to, completionEventId: event.id } });
    const token = (await request('/auth/login', { body: { username: users.admin.username, password } })).accessToken;
    const permissionDriversRead = await db.permission.findUniqueOrThrow({ where: { code: 'drivers.read' } });
    await db.rolePermission.create({ data: { roleId: roles.BRANCH_DISPATCH_LEAD.id, permissionId: permissionDriversRead.id } });
    const leadToken = (await request('/auth/login', { body: { username: users.lead.username, password } })).accessToken;
    const permission = await db.permission.upsert({ where: { code: 'driver.profile.read' }, update: {},
      create: { code: 'driver.profile.read', description: 'Driver reads own profile' } });
    await db.rolePermission.create({ data: { roleId: roles.DRIVER.id, permissionId: permission.id } });
    const passwordHash = await bcrypt.hash(password, 4);
    async function loginDriver(profile) {
      const account = await db.user.create({ data: { username: `payroll_driver_${profile.id}`, fullName: 'QA driver',
        role: 'DRIVER', password: passwordHash } });
      await db.driver.update({ where: { id: profile.id }, data: { userId: account.id } });
      await db.userRoleScope.create({ data: { userId: account.id, branchId: profile.homeBranchId, roleId: roles.DRIVER.id, scopeType: 'BRANCH' } });
      return (await request('/auth/login', { body: { username: account.username, password } })).accessToken;
    }
    const driverToken = await loginDriver(driver);
    const otherDriverToken = await loginDriver(otherDriver);
    const ownPath = '/hub/driver/payroll/summary?month=2026-06';
    const statisticsPath = '/settings/driver-pay/statistics?month=2026-06';
    await request(statisticsPath, { token: driverToken, status: 403 });
    await request(`${statisticsPath}&branchId=${otherBranch.id}`, { token: leadToken, status: 403 });
    const beforeFinish = await request(statisticsPath, { token: leadToken });
    assert.deepEqual(beforeFinish.branches, []);
    assert.deepEqual(beforeFinish.items.map(row => [row.id, row.tripCount]), [[driver.id, 0]]);
    const before = (await request(ownPath, { token: driverToken })).payroll;
    assert.equal(before.amounts.trip, '0');
    assert.equal(before.amounts.gross, beforeFinish.items[0].amounts.gross);
    await db.trip.update({ where: { id: trip.id }, data: { status: 'COMPLETED', actualEndTime: to } });
    const updatedStats = await request(`${statisticsPath}&review=REVIEW&search=ROLE-EMP-0`, { token: leadToken });
    assert.equal(updatedStats.items[0].tripCount, 1);
    assert.equal(updatedStats.items[0].mealCount, 1);
    assert.ok(updatedStats.items[0].reviewIssues.includes('ACTUAL_DISTANCE_MISSING'));
    const adminStats = await request(statisticsPath, { token });
    assert.equal(adminStats.branches.length, 2);
    assert.deepEqual(adminStats.items.map(row => row.id).sort(), [driver.id, otherDriver.id].sort());
    const filteredBranch = await request(`${statisticsPath}&branchId=${otherBranch.id}`, { token });
    assert.deepEqual(filteredBranch.items.map(row => [row.id, row.tripCount]), [[otherDriver.id, 0]]);
    await request(ownPath, { status: 401 });
    await request(ownPath, { token, status: 403 });
    const live = (await request(ownPath, { token: driverToken })).payroll;
    assert.equal(live.isEstimate, true);
    assert.equal(live.status, 'DRAFT');
    assert.equal(live.reviewIssueCount, 2);
    assert.deepEqual(live.amounts, { ...updatedStats.items[0].amounts, deductions: '0', net: '10150000' });
    assert.equal(await db.payrollItem.count(), 0);
    const body = { branchId: branch.id, month: '2026-06' };
    await request(path, { body, status: 401 });
    const key = randomUUID();
    const [first, retry] = await Promise.all([request(path, { token, body, key, status: 201 }), request(path, { token, body, key, status: 201 })]);
    assert.equal(first.id, retry.id);
    assert.equal(first.status, 'DRAFT');
    assert.equal(first.driversNeedingReview, 1);
    assert.equal(first.grossAmount, '10150000');
    const estimate = (await request(ownPath, { token: driverToken })).payroll;
    assert.equal(estimate.isEstimate, true);
    assert.equal(estimate.reviewIssueCount, 2);
    assert.equal(estimate.amounts.meals, '40000');
    assert.equal(estimate.amounts.net, '10150000');
    const other = (await request(ownPath, { token: otherDriverToken })).payroll;
    assert.deepEqual(other.amounts, { ...filteredBranch.items[0].amounts, deductions: '0', net: filteredBranch.items[0].amounts.gross });
    assert.equal(other.amounts.trip, '0');
    await request(`${ownPath}&driverId=${driver.id}`, { token: otherDriverToken, status: 400 });
    await request('/hub/driver/payroll/summary?month=2026-13', { token: driverToken, status: 400 });
    const reconciled = { ...body, verifiedDistances: [{ assignmentId: assignment.id, meters: 120_500, evidence: 'QA odometer' }],
      verifiedHourlyRates: [{ driverId: driver.id, hourlyVnd: 50_000, evidence: 'QA hourly rate' }] };
    await request(path, { token, body: reconciled, key, status: 409 });
    const revisions = await Promise.all([request(path, { token, body: reconciled, status: 201 }),
      request(path, { token, body: reconciled, status: 201 })]);
    assert.deepEqual(revisions.map(run => run.runNumber).sort(), [2, 3]);
    const second = revisions.find(run => run.runNumber === 2);
    assert.equal(second.grossAmount, '10293000');
    const detail = await request(`${path}/${second.id}?pageSize=1`, { token });
    assert.equal(detail.items[0].calculationSnapshot.input.meals, 1);
    assert.deepEqual(detail.items[0].calculationSnapshot.issues, []);
    assert.equal(detail.items[0].calculationSnapshot.sources[0].assignmentId, assignment.id);
    const reconciledStats = await request(`${statisticsPath}&review=READY`, { token: leadToken });
    assert.equal(reconciledStats.items[0].amounts.gross, '10293000');
    assert.deepEqual(reconciledStats.items[0].reviewIssues, []);
    await request(path, { token, body: { ...reconciled, branchId: otherBranch.id }, status: 400 });
    await db.payrollRun.update({ where: { id: second.id }, data: { status: 'APPROVED' } });
    const approved = (await request(ownPath, { token: driverToken })).payroll;
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.isEstimate, false);
    assert.equal(approved.amounts.net, '10293000');
    await request(path, { token, body, status: 409 });
    assert.equal(await db.payrollRun.count(), 3);
  } finally {
    await app.close();
  }
});
