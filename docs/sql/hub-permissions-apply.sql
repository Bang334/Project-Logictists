-- Generated from the canonical migration. Target Supabase project: oojcsdufmnmlnkwdbweg.
-- Stop the old API/workers before COMMIT. Only the named permission migration is applied.
-- Existing sessions of the affected roles are revoked; no user gains a new scope.
BEGIN;
SELECT pg_advisory_xact_lock(4270, hashtext('hub-operational-permission-migration'));
LOCK TABLE _prisma_migrations IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name='20261130150000_hub_to_hub_foundation'
    AND checksum='036c384284bb6d58a1c73a09f68a4c25e35f20d98f796b5c1f5cdaddce727203' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
  THEN RAISE EXCEPTION 'HUB_FOUNDATION_LEDGER_MISMATCH'; END IF;
  IF EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name='20261201010000_hub_operational_permissions' AND rolled_back_at IS NULL)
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
LOCK TABLE users, roles, permissions, role_permissions, user_role_scopes, auth_sessions IN SHARE ROW EXCLUSIVE MODE;
-- Permission changes only; never assign a warehouse/branch or activate a revoked scope.
INSERT INTO roles (id, code, name, "updatedAt") VALUES
  (gen_random_uuid()::text, 'WAREHOUSE_OPERATOR', 'Nhân viên kho', CURRENT_TIMESTAMP)
ON CONFLICT (code) DO NOTHING;
INSERT INTO permissions (id, code, description)
SELECT gen_random_uuid()::text, code, code FROM unnest(ARRAY[
  'trips.plan', 'warehouses.read', 'warehouses.receive', 'warehouses.release', 'warehouses.manage'
]) code ON CONFLICT (code) DO NOTHING;
DELETE FROM role_permissions rp USING roles r, permissions p
WHERE rp."roleId"=r.id AND rp."permissionId"=p.id
  AND r.code='BRANCH_DISPATCH_LEAD' AND p.code='trips.plan';
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM (VALUES
 ('TRANSPORT_DISPATCHER','trips.plan'),
 ('TRANSPORT_DISPATCHER','settings.read'),
 ('TRANSPORT_DISPATCHER','warehouses.read'),
 ('BRANCH_DISPATCH_LEAD','warehouses.read'),
 ('WAREHOUSE_OPERATOR','warehouses.read'),
 ('WAREHOUSE_OPERATOR','warehouses.receive'),
 ('WAREHOUSE_OPERATOR','warehouses.release'),
 ('ADMIN','warehouses.read'),
 ('ADMIN','warehouses.receive'),
 ('ADMIN','warehouses.release'),
 ('ADMIN','warehouses.manage')
) policy(role_code, permission_code)
JOIN roles r ON r.code=policy.role_code JOIN permissions p ON p.code=policy.permission_code
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
INSERT INTO audit_logs (id, "entityType", "entityId", action, "performedBy", "changeSummary")
SELECT gen_random_uuid()::text, 'AccessRole', id, 'HUB_ROLE_POLICY_UPDATED', 'migration:20261201010000',
  jsonb_build_object('policy','dispatcher-plans-lead-approves', 'warehouseScope','LOCATION', 'globalReadyQueue',true)
FROM roles WHERE code IN ('TRANSPORT_DISPATCHER','BRANCH_DISPATCH_LEAD','WAREHOUSE_OPERATOR','ADMIN');
UPDATE auth_sessions SET "revokedAt"=CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL AND "userId" IN (
 SELECT s."userId" FROM user_role_scopes s JOIN roles r ON r.id=s."roleId"
 WHERE s.active AND r.code IN ('TRANSPORT_DISPATCHER','BRANCH_DISPATCH_LEAD','WAREHOUSE_OPERATOR','ADMIN')
);
UPDATE users SET "updatedAt"=GREATEST(CURRENT_TIMESTAMP,"updatedAt"+interval '1 millisecond') WHERE id IN (
 SELECT s."userId" FROM user_role_scopes s JOIN roles r ON r.id=s."roleId"
 WHERE s.active AND r.code IN ('TRANSPORT_DISPATCHER','BRANCH_DISPATCH_LEAD','WAREHOUSE_OPERATOR','ADMIN')
);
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
INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
VALUES (gen_random_uuid()::text, '47f2bf371eb49f3875f13a6cedecbba2d41a2155a6a1dceee07ae2a28c04b1dd', '20261201010000_hub_operational_permissions', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1);
COMMIT;
