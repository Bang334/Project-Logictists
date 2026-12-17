// One-off demo repair. No password, payroll or trip updates.
const { PrismaClient } = require('@prisma/client');
const { randomUUID } = require('node:crypto');
const { strict: assert } = require('node:assert');
require('dotenv').config({ quiet: true });
const db = new PrismaClient();
async function repair(tx, expected) {
  const batch = randomUUID();
  const drivers = await tx.$queryRaw`
    SELECT d.id,d."userId",d."homeBranchId",d."fullName",d.phone,d."citizenId",d."fixedSalaryMonthly",
      (d."createdAt" AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS joined
    FROM drivers d JOIN users u ON u.id=d."userId" AND u.role='DRIVER'
    JOIN branches b ON b.id=d."homeBranchId" AND b.active
    WHERE d."employeeId" IS NULL ORDER BY d.id FOR UPDATE OF d,u`;
  assert.equal(drivers.length, expected, 'Unexpected number of missing employees');
  for (const d of drivers) {
    const emp = await tx.employee.create({
      data: {
        employeeCode: 'NV-TX-' + d.id.slice(0, 8).toUpperCase(),
        userId: d.userId,
        branchId: d.homeBranchId,
        fullName: d.fullName,
        phone: d.phone,
        citizenId: d.citizenId,
        joinedOn: d.joined,
        positionName: 'Tài xế',
        baseSalary: d.fixedSalaryMonthly,
      },
      select: { id: true },
    });
    await tx.driver.update({ where: { id: d.id }, data: { employeeId: emp.id } });
    await tx.auditLog.create({
      data: {
        entityType: 'Driver',
        entityId: d.id,
        action: 'UPDATE',
        performedBy: 'demo-driver-employee-repair',
        correlationId: batch,
        changeSummary: {
          employeeId: emp.id,
          previousEmployeeId: null,
          joinedOnSource: 'driver.createdAt',
          auditBranchIds: [d.homeBranchId],
        },
      },
    });
  }
  return { batch, linked: drivers.length };
}
async function main() {
  const url = new URL(process.env.DATABASE_URL);
  const qa = ['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/tms_shop_signup_test';
  const apply = process.argv.includes('--apply-demo');
  if (!qa) assert(/\.supabase\.(com|co)$/.test(url.hostname) && apply);
  const result = await db.$transaction((tx) => repair(tx, qa ? 1 : 17), {
    timeout: 60000,
    isolationLevel: 'Serializable',
  });
  console.log(result);
}
if (require.main === module)
  main()
    .catch((e) => {
      console.error(e.code || e.name);
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
module.exports = { repair };
