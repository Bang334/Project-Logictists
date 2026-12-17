const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { AppModule } = require('../dist/src/app.module');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const { AuthService } = require('../dist/src/auth/auth.service');

test('Admin provisions staff and drivers atomically', async (t) => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/tms_shop_signup_test');
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  t.after(() => app.close());
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  await app.listen(0, '127.0.0.1');
  const db = app.get(PrismaService),
    base = await app.getUrl();
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', active: true } });
  const { accessToken } = await app.get(AuthService).createSession(admin);
  const request = async (path, body, key = randomUUID(), token = accessToken) => {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const loc = await db.location.findFirstOrThrow({
    where: { type: 'CENTRAL_WAREHOUSE', active: true, managingBranch: { active: true } },
  });
  const branchId = loc.managingBranchId;
  const roleCode = 'DRIVER',
    fullName = 'Trần Minh Đức',
    id = randomUUID();
  const input = {
    mode: 'new',
    branchId,
    roleCode,
    fullName,
    phone: '0900000000',
    citizenId: String(Date.now()).slice(-12),
    licenseNumber: id,
    licenseClass: 'C',
    licenseExpiry: '2099-12-31',
  };
  const path = '/users/staff';
  const k = randomUUID();
  const [a, b] = await Promise.all([request(path, input, k), request(path, input, k)]);
  assert.equal(a.status, 201, JSON.stringify(a.data));
  assert.deepEqual(a, b);
  assert.match(a.data.username, /^driver_tranminhduc(_\d+)?$/);
  assert.equal((await request(path, { ...input, fullName: 'Changed' }, k)).status, 409);
  const login = await request('/auth/login', {
    username: a.data.username,
    password: process.env.TMS_STAFF_INITIAL_PASSWORD,
  });
  assert.equal(login.data.user.role, 'DRIVER');
  assert.equal((await request(path, input, randomUUID(), login.data.accessToken)).status, 403);
  const account = await db.driver.findUniqueOrThrow({ where: { userId: a.data.id }, include: { employee: true } });
  assert.equal(account.employee.userId, a.data.id);
  const before = await db.user.count(),
    emps = await db.employee.count();
  assert.equal((await request(path, { ...input, citizenId: String(Date.now()).slice(-12) })).status, 409);
  assert.equal(await db.user.count(), before);
  assert.equal(await db.employee.count(), emps);
  const employee = await db.employee.create({ data: { fullName, branchId, employeeCode: id, joinedOn: new Date() } });
  const d = await db.driver.create({
    data: {
      employeeId: employee.id,
      homeBranchId: branchId,
      fullName,
      citizenId: id,
      phone: input.phone,
      licenseNumber: randomUUID(),
      licenseClass: 'C',
      licenseExpiry: new Date(input.licenseExpiry),
    },
  });
  const query = path + '/profiles?roleCode=DRIVER&search=' + id;
  assert.equal((await request(query)).data.items[0].driverId, d.id);
  const body = {
    mode: 'existing',
    roleCode,
    branchId,
    fullName,
    employeeId: employee.id,
    employeeVersion: 1,
    driverId: d.id,
  };
  const res = await Promise.all([request(path, body), request(path, body)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [201, 409]);
  assert.notEqual(res.find((r) => r.status === 201).data.username, a.data.username);
  assert.equal((await request(query)).data.items.length, 0);
  for (const roleCode of ['TRANSPORT_DISPATCHER', 'BRANCH_DISPATCH_LEAD', 'WAREHOUSE_OPERATOR']) {
    const staff = {
      mode: 'new',
      branchId,
      roleCode,
      fullName,
      ...(roleCode === 'WAREHOUSE_OPERATOR' ? { locationId: loc.id } : {}),
    };
    const r = await request(path, staff);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal((await db.employee.findUniqueOrThrow({ where: { id: r.data.employeeId } })).userId, r.data.id);
  }
  assert.equal((await request(path, { ...body, roleCode: 'ADMIN' })).status, 400);
});
