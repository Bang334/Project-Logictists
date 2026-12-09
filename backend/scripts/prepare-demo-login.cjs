// Explicit local demo setup; never runs during application startup.
const { randomBytes } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { ConfigService } = require('@nestjs/config');
const { UsersService } = require('../dist/src/users/users.service');

async function prepare() {
  const db = new PrismaClient();
  try {
    const admin = await db.user.findFirstOrThrow({ where: { username: 'admin', active: true,
      roleScopes: { some: { active: true, scopeType: 'COMPANY', branchId: null, role: { code: 'ADMIN', active: true } } } } });
    const scope = await db.userRoleScope.findFirstOrThrow({ where: { user: { username: 'hcm_lead', active: true },
      active: true, role: { code: 'BRANCH_DISPATCH_LEAD', active: true }, branch: { active: true } } });
    const warehouse = await db.location.findFirstOrThrow({ where: { code: 'WH-SGN-01', active: true,
      type: 'CENTRAL_WAREHOUSE', managingBranchId: scope.branchId } });
    let account = await db.user.findUnique({ where: { username: 'hcm_warehouse' }, include: { roleScopes: { include: { role: true } } } });
    if (!account) {
      const users = new UsersService(db, null, new ConfigService(process.env));
      await users.create({ username: 'hcm_warehouse', fullName: 'Nhân viên kho HCM',
        password: randomBytes(32).toString('base64url'), roleCode: 'WAREHOUSE_OPERATOR',
        branchIds: [scope.branchId], locationId: warehouse.id }, admin.id, 'demo-warehouse-20261205');
      account = await db.user.findUniqueOrThrow({ where: { username: 'hcm_warehouse' }, include: { roleScopes: { include: { role: true } } } });
    }
    if (!account.active || !account.roleScopes.some(s => s.active && s.role.active &&
      s.role.code === 'WAREHOUSE_OPERATOR' && s.scopeType === 'LOCATION' &&
      s.locationId === warehouse.id && s.branchId === scope.branchId)) throw new Error('Existing warehouse account has a different scope');
    console.log(JSON.stringify({ username: account.username, warehouse: warehouse.code, ready: true }));
  } finally { await db.$disconnect(); }
}
prepare().catch(error => { console.error('Demo account setup failed:', error.code || error.name); process.exitCode = 1; });
