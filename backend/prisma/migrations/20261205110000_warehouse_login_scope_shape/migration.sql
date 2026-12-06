-- Preserve existing company/branch scopes and admit the warehouse scope
-- introduced by the hub foundation. No users, grants or history are removed.
BEGIN;
ALTER TABLE user_role_scopes DROP CONSTRAINT IF EXISTS user_role_scopes_shape_check;
ALTER TABLE user_role_scopes ADD CONSTRAINT user_role_scopes_shape_check CHECK (
  ("scopeType" = 'COMPANY' AND "branchId" IS NULL)
  OR ("scopeType" = 'BRANCH' AND "branchId" IS NOT NULL)
  OR ("scopeType" = 'LOCATION' AND "branchId" IS NOT NULL AND "locationId" IS NOT NULL)
);
COMMIT;
