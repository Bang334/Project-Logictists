-- Read-only configuration inventory. Does not return passwords, contact details or GPS history.
SELECT jsonb_build_object(
  'regions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'code', code, 'name', name, 'active', active) ORDER BY code), '[]') FROM regions),
  'branches', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'active', b.active, 'regionCode', r.code) ORDER BY b.code), '[]') FROM branches b LEFT JOIN regions r ON r.id=b."regionId"),
  'warehouses', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', l.id, 'code', l.code, 'name', l.name, 'active', l.active, 'provinceCode', l."provinceCode", 'branchCode', b.code, 'regionCode', r.code) ORDER BY l.code), '[]') FROM locations l LEFT JOIN branches b ON b.id=l."managingBranchId" LEFT JOIN regions r ON r.id=b."regionId" WHERE l.type='CENTRAL_WAREHOUSE'),
  'serviceRoutes', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', sr.id, 'sourceCode', s.code, 'destinationCode', d.code, 'active', sr.active, 'effectiveFrom', sr."effectiveFrom", 'effectiveTo', sr."effectiveTo") ORDER BY s.code, d.code, sr."effectiveFrom"), '[]') FROM warehouse_service_routes sr JOIN locations s ON s.id=sr."sourceLocationId" JOIN locations d ON d.id=sr."destinationLocationId")
) AS hub_network_inventory;
