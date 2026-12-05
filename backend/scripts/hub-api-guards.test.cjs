const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('./hub-api-guards.cjs');
const geography = require('../src/hub/hub-geography-data.json');
function fixture() {
  const executed = [], audits = [];
  const tx = {
    $executeRawUnsafe: async statement => { executed.push(statement); }, $executeRaw: async () => 1,
    $queryRaw: async () => [],
    user: { findFirst: async () => ({ id: 'admin' }) }, branch: { findMany: async () => [] }, region: { findMany: async () => [] },
    location: { findMany: async () => [], count: async () => 1 }, auditLog: { create: async data => { audits.push(data); } },
  };
  return { tx, executed, audits, db: { $transaction: async callback => callback(tx) } };
}
test('migration province rows match the shared API contract and never backfill or delete ownership', () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '../prisma/migrations/20261201050000_hub_geography_guards/migration.sql'), 'utf8');
  for (const [region, data] of Object.entries(geography)) for (const code of data.provinces) assert.ok(sql.includes(`('${code}','${region}','${data.branchCode}')`));
  assert.doesNotMatch(sql, /\b(?:DELETE FROM|TRUNCATE|DROP TABLE|UPDATE locations SET|UPDATE branches SET)\b/i);
  assert.match(sql, /FOR SHARE OF b,r/); assert.match(sql, /hub_active_region_branch_key/);
});
test('preview rolls back the migration with four guard probes and apply requires the same reviewed hash', async () => {
  const { db, executed, audits } = fixture();
  const preview = await run(db, { mode: 'preview', username: 'admin' });
  assert.equal(preview.rolledBack, true); assert.equal(preview.databaseGuardChecks, 4);
  assert.equal(executed.filter(s => s.startsWith('DO $negative$')).length, 4);
  for (const sql of executed) assert.doesNotMatch(sql.replace(/--[^\n]*/g, '').trim(), /^(BEGIN|COMMIT)\s*;?$/i);
  await assert.rejects(run(db, { mode: 'apply', username: 'admin', expectedHash: 'changed' }), /PLAN_CHANGED_RUN_PREVIEW_AGAIN/);
  const applied = await run(db, { mode: 'apply', username: 'admin', expectedHash: preview.planHash });
  assert.equal(applied.committed, true); assert.equal(audits.length, 2);
});
test('refuses unprivileged actors before running migration statements', async () => {
  const { db, tx, executed } = fixture(); tx.user.findFirst = async () => null;
  await assert.rejects(run(db, { mode: 'preview', username: 'staff' }), /ACTIVE_COMPANY_ADMIN_REQUIRED/);
  assert.ok(!executed.some(s => s.includes('CREATE FUNCTION')));
});
