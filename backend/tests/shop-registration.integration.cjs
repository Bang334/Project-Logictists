const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { validationException } = require('../dist/src/orders/validation-errors');
const { AppModule } = require('../dist/src/app.module');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const { UsersService } = require('../dist/src/users/users.service');

test('Shop signup, retries, isolation and account lifecycle', {timeout:60000}, async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname) && url.pathname === '/tms_shop_signup_test');
  const app = await NestFactory.create(AppModule, {logger:false, abortOnError:false});
  t.after(() => app.close());
  app.useGlobalPipes(new ValidationPipe({ exceptionFactory:validationException, whitelist:true, transform:true, forbidNonWhitelisted:true }));
  await app.listen(0, '127.0.0.1');
  const db = app.get(PrismaService);
  const base = await app.getUrl();
  const post = async (path, body, key) => {
    const r = await fetch(base + path, {method:'POST',headers:{'Content-Type':'application/json',
      ...(key ? {'Idempotency-Key':key} : {})},body:JSON.stringify(body)});
    return {status:r.status,body:await r.json()};
  };
  const username = 'shop_' + randomUUID(), password = randomUUID(), key = randomUUID();
  const payload = {username,password,fullName:'Cửa hàng QA',phone:'0900000000'};
  const register = (body, id) => post('/auth/register/customer',body,id);
  for (const extra of [{role:'ADMIN'}, {customerId:randomUUID()}, {branchIds:[]}, {phone:'bad'}, {password:'x'}, {password:'á'.repeat(37)}]) {
    assert.equal((await register({...payload,...extra},randomUUID())).status,400);
  }
  assert.equal((await register(payload)).status,400);
  const count = await db.customer.count();
  const responses = await Promise.all([register(payload,key),register(payload,key)]);
  for (const r of responses) assert.deepEqual(r,{status:201,body:{username,loginRequired:true}});
  assert.equal((await register({...payload,username:'other'},key)).body.code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await register({...payload,password:randomUUID()},key)).body.code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await register(payload,randomUUID())).body.code,'USERNAME_EXISTS');
  assert.equal(await db.customer.count(),count+1);
  const login = () => post('/auth/login',{username,password});
  const {body,status} = await login();
  assert.equal(status,200);
  assert.equal(body.user.role,'CUSTOMER');
  assert.deepEqual(body.user.grants,[]);
  assert.equal(body.user.customers.length,1);
  const customerId = body.user.customers[0].id;
  const branches = await db.branch.findMany({where:{active:true},select:{id:true}});
  assert.ok(branches.length);
  assert.deepEqual((await db.customerBranch.findMany({where:{customerId}})).map(x=>x.branchId).sort(),branches.map(x=>x.id).sort());
  const other = username + '_2';
  const attempts = await Promise.all([randomUUID(), randomUUID()].map(id=>register({...payload,username:other},id)));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  assert.equal(await db.customer.count(), count+2);
  const second = await post('/auth/login',{username:other,password});
  assert.notEqual(second.body.user.customers[0].id,customerId);
  const users = app.get(UsersService);
  const admin = await db.user.findFirstOrThrow({where:{role:'ADMIN',active:true}});
  const user = await db.user.findUniqueOrThrow({where:{username}});
  const locked = await users.lock(user.id,admin.id,user.updatedAt.toISOString());
  assert.equal((await login()).body.code,'ACCOUNT_DISABLED');
  assert.equal((await fetch(base+'/auth/profile',{headers:{Authorization:'Bearer '+body.accessToken}})).status,401);
  await users.edit(user.id,{expectedUpdatedAt:locked.updatedAt.toISOString()},admin.id,true);
  assert.equal((await login()).status,200);
});
