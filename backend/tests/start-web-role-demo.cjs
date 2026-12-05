const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const bcrypt = require('bcryptjs');
const { configure, executeSql, fixtures, installFleetGuards, PrismaClient, roleMigration, start } = require('./three-roles-app.cjs');

async function run() {
  configure();
  const db = new PrismaClient();
  const password = randomBytes(24).toString('base64url');
  const hash = await bcrypt.hash(password, 12);
  try {
    const { branches, locations } = await fixtures(db);
    await executeSql(db, roleMigration());
    await installFleetGuards(db);
    await executeSql(db, readFileSync(resolve(__dirname, '../prisma/migrations/20261201010000_hub_operational_permissions/migration.sql'), 'utf8'));
    const branchId = branches[0].id;
    const locationId = locations[0].id;
    await db.$transaction(async tx => {
      await tx.branch.update({ where: { id: branchId }, data: { name: 'Chi nhánh miền Nam (demo)' } });
      await tx.location.update({ where: { id: locationId }, data: { name: 'Kho demo TP.HCM' } });
      for (const account of [
        { username: 'demo_admin', fullName: 'Quản trị viên demo', code: 'ADMIN', type: 'ADMIN', scopeType: 'COMPANY' },
        { username: 'demo_branch_lead', fullName: 'Trưởng chi nhánh demo', code: 'BRANCH_DISPATCH_LEAD', type: 'DISPATCHER', scopeType: 'BRANCH' },
        { username: 'demo_dispatcher', fullName: 'Điều phối viên demo', code: 'TRANSPORT_DISPATCHER', type: 'DISPATCHER', scopeType: 'BRANCH' },
        { username: 'demo_warehouse', fullName: 'Nhân viên kho demo', code: 'WAREHOUSE_OPERATOR', type: 'STAFF', scopeType: 'LOCATION' },
      ]) {
        const role = await tx.accessRole.findUniqueOrThrow({ where: { code: account.code } });
        const data = {
          fullName: account.fullName, password: hash, role: account.type, active: true,
          branchId: account.scopeType === 'COMPANY' ? null : branchId,
          locationId: account.scopeType === 'LOCATION' ? locationId : null,
        };
        const user = await tx.user.upsert({ where: { username: account.username }, update: data, create: { username: account.username, ...data } });
        await tx.authSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await tx.userRoleScope.deleteMany({ where: { userId: user.id } });
        await tx.userRoleScope.create({
          data: { userId: user.id, roleId: role.id, scopeType: account.scopeType, branchId: data.branchId, locationId: data.locationId },
        });
      }
    });
  } finally {
    await db.$disconnect();
  }

  const { app } = await start(4022, true);
  const frontend = resolve(__dirname, '../../frontend');
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5182', '--strictPort'], {
    cwd: frontend, stdio: 'inherit',
    env: { ...process.env, VITE_API_URL: 'http://127.0.0.1:4022', VITE_SOCKET_URL: 'http://127.0.0.1:4022', VITE_TMS_DEMO_PASSWORD: password },
  });
  const stop = () => vite.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const [code] = await once(vite, 'exit');
    process.exitCode = code ?? 0;
  } finally {
    await app.close();
  }
}

run().catch(error => {
  console.error('Không khởi động được trang demo bốn vai trò.', error.code ?? error.name);
  process.exitCode = 1;
});
