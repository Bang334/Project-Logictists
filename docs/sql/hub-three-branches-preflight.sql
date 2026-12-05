-- Read-only. Approved target: HAN=NORTH, DAD=CENTRAL, SGN=SOUTH; retire NTR after reconciliation.
-- Legacy province codes are kept. TH/NA/HT warehouses currently managed by HAN need CENTRAL ownership.
WITH retiring AS (SELECT id FROM branches WHERE code='BRANCH-NTR'),
moving AS (
  SELECT l.id, l.code, l."managingBranchId", l."provinceCode"
  FROM locations l JOIN branches b ON b.id=l."managingBranchId"
  WHERE l.type='CENTRAL_WAREHOUSE' AND (b.code='BRANCH-NTR' OR (b.code='BRANCH-HAN' AND l."provinceCode" IN ('TH','NA','HT')))
)
SELECT jsonb_build_object(
 'movingWarehouses', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id,'code',code,'provinceCode',"provinceCode") ORDER BY code),'[]') FROM moving),
 'impactCounts', jsonb_build_object(
  'openOrdersAtMovingWarehouses', (SELECT count(*) FROM orders o WHERE o.status NOT IN ('COMPLETED','CANCELLED') AND EXISTS (SELECT 1 FROM order_stops s WHERE s."orderId"=o.id AND s."locationId" IN (SELECT id FROM moving))),
  'openOrdersRetiringBranch', (SELECT count(*) FROM orders WHERE "branchId" IN (SELECT id FROM retiring) AND status NOT IN ('COMPLETED','CANCELLED')),
  'openTrips', (SELECT count(*) FROM trips t WHERE t.status NOT IN ('COMPLETED','CANCELLED') AND (t."managingBranchId" IN (SELECT id FROM retiring) OR EXISTS (SELECT 1 FROM trip_stops s WHERE s."tripId"=t.id AND s."locationId" IN (SELECT id FROM moving)))),
  'packagesAtMovingWarehouses', (SELECT count(*) FROM packages WHERE "currentLocationId" IN (SELECT id FROM moving)),
  'vehiclesAtMovingDepots', (SELECT count(*) FROM vehicles WHERE "homeDepotLocationId" IN (SELECT id FROM moving)),
  'vehiclesRetiringBranch', (SELECT count(*) FROM vehicles WHERE "homeBranchId" IN (SELECT id FROM retiring)),
  'driversRetiringBranch', (SELECT count(*) FROM drivers WHERE "homeBranchId" IN (SELECT id FROM retiring)),
  'usersRetiringBranch', (SELECT count(*) FROM users WHERE "branchId" IN (SELECT id FROM retiring)),
  'activeRoleScopesRetiringBranch', (SELECT count(*) FROM user_role_scopes WHERE active AND "branchId" IN (SELECT id FROM retiring)),
  'activeRoleScopesMovingWarehouses', (SELECT count(*) FROM user_role_scopes WHERE active AND "locationId" IN (SELECT id FROM moving)),
  'customerBranchTablePresent', to_regclass('public.customer_branches') IS NOT NULL,
  'employeesRetiringBranch', (SELECT count(*) FROM employees WHERE "branchId" IN (SELECT id FROM retiring)),
  'activeOtherLocationsRetiringBranch', (SELECT count(*) FROM locations WHERE active AND type<>'CENTRAL_WAREHOUSE' AND "managingBranchId" IN (SELECT id FROM retiring)),
  'runningOptimizationJobs', (SELECT count(*) FROM optimization_jobs WHERE "branchId" IN (SELECT id FROM retiring) AND status IN ('PENDING','RUNNING','RETRYING','CANCEL_REQUESTED'))
 ),
 'pilotWarehouses', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',l.id,'code',l.code,'active',l.active,'provinceCode',l."provinceCode",'branchCode',b.code,'latitude',l.latitude,'longitude',l.longitude,'workStartTime',l."workStartTime",'workEndTime',l."workEndTime") ORDER BY l.code),'[]') FROM locations l LEFT JOIN branches b ON b.id=l."managingBranchId" WHERE l.code IN ('WH-SGN-01','WH-LDG-01'))
) AS hub_three_branches_preflight;
