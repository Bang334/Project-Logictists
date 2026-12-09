const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { migrationStatements } = require('./sql-migration-statements.cjs');

const root = path.resolve(__dirname, '..');
const name = '20261201010000_hub_operational_permissions';
const source = fs.readFileSync(path.join(root, 'prisma/migrations', name, 'migration.sql'), 'utf8');
const checksum = createHash('sha256').update(source).digest('hex');
const foundationChecksum = '036c384284bb6d58a1c73a09f68a4c25e35f20d98f796b5c1f5cdaddce727203';
// The splitter removes terminators; restore each one before composing an executable script.
const body = migrationStatements(source).filter(sql => !/^(BEGIN|COMMIT)\s*;?$/i.test(sql.trim())).map(sql => sql + ';').join('\n');
const before = `-- Generated from the canonical migration. Target Supabase project: oojcsdufmnmlnkwdbweg.
-- Stop the old API/workers before COMMIT. Only the named permission migration is applied.
-- Existing sessions of the affected roles are revoked; no user gains a new scope.
BEGIN;
SELECT pg_advisory_xact_lock(4270, hashtext('hub-operational-permission-migration'));
LOCK TABLE _prisma_migrations IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name='20261130150000_hub_to_hub_foundation'
    AND checksum='${foundationChecksum}' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
  THEN RAISE EXCEPTION 'HUB_FOUNDATION_LEDGER_MISMATCH'; END IF;
  IF EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name='${name}' AND rolled_back_at IS NULL)
  THEN RAISE EXCEPTION 'HUB_PERMISSIONS_ALREADY_APPLIED_OR_UNRESOLVED'; END IF;
  IF (SELECT count(*) FROM roles WHERE active AND code IN ('ADMIN','TRANSPORT_DISPATCHER','BRANCH_DISPATCH_LEAD')) <> 3
  THEN RAISE EXCEPTION 'HUB_ACTIVE_OPERATIONAL_ROLES_REQUIRED'; END IF;
END $$;
LOCK TABLE orders, packages, trips, warehouse_receipts IN SHARE MODE;
SELECT set_config('hub.permissions_before', jsonb_build_object(
 'orders', (SELECT count(*) FROM orders), 'packages', (SELECT count(*) FROM packages),
 'trips', (SELECT count(*) FROM trips), 'receipts', (SELECT count(*) FROM warehouse_receipts),
 'scopes', (SELECT md5(COALESCE(string_agg(row_to_json(s)::text, '' ORDER BY s.id),'')) FROM user_role_scopes s)
)::text, true);
`;
const after = `
DO $$ BEGIN
  IF current_setting('hub.permissions_before')::jsonb <> jsonb_build_object(
    'orders', (SELECT count(*) FROM orders), 'packages', (SELECT count(*) FROM packages),
    'trips', (SELECT count(*) FROM trips), 'receipts', (SELECT count(*) FROM warehouse_receipts),
    'scopes', (SELECT md5(COALESCE(string_agg(row_to_json(s)::text, '' ORDER BY s.id),'')) FROM user_role_scopes s)
  ) THEN RAISE EXCEPTION 'HUB_PERMISSIONS_UNEXPECTED_DOMAIN_OR_SCOPE_CHANGE'; END IF;
  IF EXISTS (SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp."roleId" JOIN permissions p ON p.id=rp."permissionId"
    WHERE r.code='BRANCH_DISPATCH_LEAD' AND p.code='trips.plan') THEN RAISE EXCEPTION 'HUB_LEAD_STILL_HAS_PLANNING'; END IF;
  IF NOT EXISTS (SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp."roleId" JOIN permissions p ON p.id=rp."permissionId"
    WHERE r.code='TRANSPORT_DISPATCHER' AND p.code='trips.plan') THEN RAISE EXCEPTION 'HUB_DISPATCHER_PLANNING_MISSING'; END IF;
END $$;
`;
const ledger = `INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
VALUES (gen_random_uuid()::text, '${checksum}', '${name}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1);
`;
const folder = path.resolve(root, '../docs/sql');
fs.mkdirSync(folder, { recursive: true });
for (const [file, ending] of [['hub-permissions-verify.sql', 'ROLLBACK;'], ['hub-permissions-apply.sql', ledger + 'COMMIT;']]) {
  fs.writeFileSync(path.join(folder, file), before + body + after + ending + '\n', 'utf8');
}
console.log('Prepared reviewable SQL: docs/sql/hub-permissions-verify.sql and hub-permissions-apply.sql');
console.log('Canonical migration SHA256:', checksum);
