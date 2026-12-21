BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE users, roles, permissions, role_permissions, user_role_scopes, auth_sessions IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO permissions (id, code, description)
SELECT gen_random_uuid()::text, code, code FROM unnest(ARRAY[
  'orders.write', 'trips.plan', 'trips.approve', 'trips.publish'
]) AS permission(code)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT roles.id, permissions.id FROM roles CROSS JOIN permissions
WHERE roles.code = 'ADMIN' AND permissions.code IN ('orders.write', 'trips.plan', 'trips.approve', 'trips.publish')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

UPDATE auth_sessions SET "revokedAt" = CURRENT_TIMESTAMP
WHERE "revokedAt" IS NULL AND "userId" IN (
  SELECT scope."userId" FROM user_role_scopes scope JOIN roles role ON role.id = scope."roleId"
  WHERE scope.active AND role.code IN ('TRANSPORT_DISPATCHER', 'BRANCH_DISPATCH_LEAD')
);

UPDATE user_role_scopes scope SET active = false, "updatedAt" = CURRENT_TIMESTAMP
FROM roles role WHERE scope."roleId" = role.id AND scope.active
  AND role.code IN ('TRANSPORT_DISPATCHER', 'BRANCH_DISPATCH_LEAD');

UPDATE roles SET active = false, "updatedAt" = CURRENT_TIMESTAMP
WHERE active AND code IN ('TRANSPORT_DISPATCHER', 'BRANCH_DISPATCH_LEAD');

COMMIT;
