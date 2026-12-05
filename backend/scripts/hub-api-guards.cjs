const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { PrismaClient } = require('@prisma/client');
const { migrationStatements } = require('./sql-migration-statements.cjs');
const { hash } = require('./hub-setup-plan.cjs');
const name = '20261201050000_hub_geography_guards';
const sql = fs.readFileSync(path.resolve(__dirname, '../prisma/migrations', name, 'migration.sql'), 'utf8');
const checksum = createHash('sha256').update(sql).digest('hex');
class Rollback extends Error { constructor(report) { super('PREVIEW_ROLLBACK'); this.report = report; } }
async function run(db, { mode, username, expectedHash }) {
  try { return await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='5s'");
    await tx.$executeRawUnsafe('SET LOCAL search_path TO public, extensions');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(4270,hashtext('hub-api-geography-guards'))`;
    await tx.$executeRawUnsafe('LOCK TABLE regions, branches, locations IN SHARE ROW EXCLUSIVE MODE');
    const actor = await tx.user.findFirst({ where: { username, active: true, roleScopes: { some: { active: true, scopeType: 'COMPANY', role: { code: 'ADMIN', active: true } } } }, select: { id: true } });
    if (!actor) throw new Error('ACTIVE_COMPANY_ADMIN_REQUIRED');
    const branches = await tx.branch.findMany({ select: { id: true, code: true, regionId: true, active: true, updatedAt: true }, orderBy: { id: 'asc' } });
    const regions = await tx.region.findMany({ select: { id: true, code: true, active: true, updatedAt: true }, orderBy: { id: 'asc' } });
    const warehouses = await tx.location.findMany({ where: { type: 'CENTRAL_WAREHOUSE' }, select: { id: true, provinceCode: true, managingBranchId: true, active: true, updatedAt: true }, orderBy: { id: 'asc' } });
    const planHash = hash({ branches, regions, warehouses, checksum, actorId: actor.id });
    if (mode === 'apply' && expectedHash !== planHash) throw new Error('PLAN_CHANGED_RUN_PREVIEW_AGAIN');
    const ledger = await tx.$queryRaw`SELECT checksum,finished_at,rolled_back_at FROM _prisma_migrations WHERE migration_name=${name} ORDER BY started_at DESC LIMIT 1`;
    if (ledger.length && (ledger[0].checksum !== checksum || !ledger[0].finished_at || ledger[0].rolled_back_at)) throw new Error('MIGRATION_LEDGER_REVIEW_REQUIRED');
    if (!ledger.length) {
      for (const statement of migrationStatements(sql)) {
        const control = statement.replace(/^\s*(?:--[^\n]*(?:\n|$)\s*)*/, '').trim();
        if (!/^(BEGIN|COMMIT)\s*;?$/i.test(control)) await tx.$executeRawUnsafe(statement);
      }
      await tx.$executeRaw`INSERT INTO _prisma_migrations(id,checksum,migration_name,started_at,finished_at,applied_steps_count) VALUES(${randomUUID()},${checksum},${name},CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,1)`;
      await tx.auditLog.create({ data: { entityType: 'DatabaseMigration', entityId: name, action: 'HUB_API_GEOGRAPHY_GUARDS', actorUserId: actor.id, performedBy: actor.id, changeSummary: { checksum, planHash } } });
    }
    if (!await tx.location.count({ where: { code: 'WH-SGN-01', type: 'CENTRAL_WAREHOUSE', provinceCode: 'SG' } })) throw new Error('RUN_THREE_BRANCH_SETUP_FIRST');
    // Each expected failure uses a PostgreSQL subtransaction; no bad write survives.
    for (const [statement, expected] of [
      ["UPDATE locations SET \"provinceCode\"='LD' WHERE code='WH-SGN-01'", 'HUB_PROVINCE_BRANCH_MISMATCH'],
      ["UPDATE locations SET \"provinceCode\"='UNKNOWN' WHERE code='WH-SGN-01'", 'HUB_PROVINCE_UNKNOWN'],
      ["UPDATE branches SET \"regionId\"=(SELECT id FROM regions WHERE code='CENTRAL') WHERE code='BRANCH-SGN'", 'HUB_BRANCH_WAREHOUSE_REGION_CONFLICT'],
      ["UPDATE regions SET active=false WHERE code='SOUTH'", 'HUB_REGION_HAS_WAREHOUSES'],
    ]) await tx.$executeRawUnsafe(`DO $negative$ BEGIN BEGIN ${statement}; RAISE EXCEPTION 'HUB_EXPECTED_GUARD_DID_NOT_FIRE'; EXCEPTION WHEN check_violation THEN IF SQLERRM<>'${expected}' THEN RAISE; END IF; END; END $negative$;`);
    const report = { mode, migration: name, planHash, alreadyApplied: !!ledger.length, warehousesChecked: warehouses.length, databaseGuardChecks: 4 };
    if (mode === 'preview') throw new Rollback({ ...report, rolledBack: true });
    return { ...report, committed: true };
  }, { timeout: 60000, maxWait: 10000 }); }
  catch (error) { if (error instanceof Rollback) return error.report; throw error; }
}
async function main() {
  require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
  const args = process.argv.slice(2), value = flag => { const index = args.indexOf(flag); return index < 0 ? undefined : args[index + 1]; };
  if (args.includes('--apply') && args.includes('--preview')) throw new Error('SELECT_ONE_MODE');
  const mode = args.includes('--apply') ? 'apply' : 'preview', expectedHash = value('--expected-hash');
  if (mode === 'apply' && !/^[a-f0-9]{64}$/.test(expectedHash ?? '')) throw new Error('APPLY_REQUIRES_PREVIEW_HASH');
  const target = new URL(process.env.DATABASE_URL ?? '');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) && target.pathname.endsWith('_test');
  const project = target.hostname === 'db.oojcsdufmnmlnkwdbweg.supabase.co' || (target.hostname.endsWith('.pooler.supabase.com') && target.username.endsWith('.oojcsdufmnmlnkwdbweg'));
  if (!local && !project) throw new Error('UNEXPECTED_DATABASE_TARGET');
  target.searchParams.set('connect_timeout', '8');
  const db = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
  try { console.log(JSON.stringify(await run(db, { mode, username: value('--actor') ?? 'admin', expectedHash }), null, 2)); }
  catch (error) {
    const guard = String(error.meta?.message ?? error.message).match(/\bHUB_[A-Z_]+\b/)?.[0];
    console.error(JSON.stringify({ error: /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'DATABASE_OPERATION_FAILED', code: error.code, guard }, null, 2)); process.exitCode = 1;
  } finally { await db.$disconnect(); }
}
if (require.main === module) main().catch(error => { console.error(/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'GUARD_SETUP_CONFIGURATION_ERROR'); process.exitCode = 1; });
module.exports = { run };
