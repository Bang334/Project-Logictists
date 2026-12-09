BEGIN;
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
COMMIT;
