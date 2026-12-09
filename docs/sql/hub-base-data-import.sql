-- VERSION 2: ONE DO STATEMENT. No temporary tables, functions, or session result variables.
-- Keep dry_run := true for preview: expected PZ001 / HUB_IMPORT_PREVIEW_ONLY_NO_DATA_SAVED.
-- That specific exception returns counts in DETAIL and rolls back ALL changes in this run.
-- Other errors are actual failures, not successful previews.
-- To save reviewed input, change only dry_run := true to dry_run := false and rerun.
-- Verify committed counts using hub-base-data-import-result.sql.
-- Existing rows are not overwritten. No branch merger or old-order transfer is performed.
-- Stop API/workers during import. Keep filled input and password hashes private.
DO $import$
DECLARE dry_run boolean := true;
        cfg jsonb := $hub_input$
{
  "actorUsername": "admin",
  "batchKey": "master-data-20261201-001",
  "regions": [
    {"code":"NORTH","name":"Miền Bắc"},
    {"code":"CENTRAL","name":"Miền Trung"},
    {"code":"SOUTH","name":"Miền Nam"}
  ],
  "branches": [],
  "warehouses": [],
  "serviceRoutes": [],
  "employees": [],
  "vehicleTypes": [],
  "vehicles": [],
  "drivers": [],
  "accounts": []
}
$hub_input$::jsonb;
        import_result jsonb; row_data jsonb; actor_id text; fingerprint text; old_command record;
        new_command_id text := gen_random_uuid()::text; entity_id text; branch_id text;
        region_id text; location_id text; type_id text; employee_row record; target_role record;
        legacy_role text; new_user_id text; item_count integer; section text;
        counts jsonb := '{}'::jsonb;
BEGIN
 PERFORM set_config('search_path','pg_catalog,public,extensions',true);
 PERFORM set_config('lock_timeout','5s',true);
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(cfg) k WHERE k NOT IN ('actorUsername','batchKey','regions','branches','warehouses','serviceRoutes','employees','vehicleTypes','vehicles','drivers','accounts'))
 THEN RAISE EXCEPTION 'HUB_IMPORT_UNKNOWN_INPUT_SECTION'; END IF;
 IF cfg->>'actorUsername' IS NULL OR cfg->>'actorUsername' LIKE 'DIEN_%'
 THEN RAISE EXCEPTION 'HUB_IMPORT_FILL_ACTOR_USERNAME'; END IF;
 IF cfg::text ~ '"(DIEN_|NHAP_|TAO_HASH)' THEN RAISE EXCEPTION 'HUB_IMPORT_REPLACE_TEMPLATE_VALUES_WITH_ACTUAL_DATA'; END IF;
 IF COALESCE(cfg->>'batchKey','') !~ '^[A-Za-z0-9_-]{16,100}$'
 THEN RAISE EXCEPTION 'HUB_IMPORT_INVALID_BATCH_KEY'; END IF;
 FOREACH section IN ARRAY ARRAY['regions','branches','warehouses','serviceRoutes','employees','vehicleTypes','vehicles','drivers','accounts'] LOOP
  IF jsonb_typeof(cfg->section) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'HUB_IMPORT_ARRAY_REQUIRED: %',section; END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(4270,hashtext('hub-master-data-import'));
 LOCK TABLE users,user_role_scopes,roles,branches,regions,locations,warehouse_service_routes,employees,vehicle_types,vehicles,drivers IN SHARE ROW EXCLUSIVE MODE;
 SELECT u.id INTO actor_id FROM users u WHERE u.username=cfg->>'actorUsername' AND u.active FOR SHARE;
 IF actor_id IS NULL OR NOT EXISTS (SELECT 1 FROM user_role_scopes s JOIN roles r ON r.id=s."roleId"
   WHERE s."userId"=actor_id AND s.active AND s."scopeType"='COMPANY' AND r.code='ADMIN' AND r.active)
 THEN RAISE EXCEPTION 'HUB_IMPORT_ACTIVE_COMPANY_ADMIN_REQUIRED'; END IF;
 IF EXISTS (SELECT 1 FROM (VALUES ('regions','branches.manage'),('branches','branches.manage'),('warehouses','warehouses.manage'),('serviceRoutes','warehouses.manage'),
   ('employees','drivers.manage'),('vehicleTypes','vehicles.manage'),('vehicles','vehicles.manage'),('drivers','drivers.manage'),('accounts','users.create')) AS requirement(section,permission)
   WHERE jsonb_array_length(cfg->requirement.section)>0 AND NOT EXISTS (
    SELECT 1 FROM user_role_scopes s JOIN roles r ON r.id=s."roleId" JOIN role_permissions rp ON rp."roleId"=r.id JOIN permissions p ON p.id=rp."permissionId"
    WHERE s."userId"=actor_id AND s.active AND s."scopeType"='COMPANY' AND r.active AND r.code='ADMIN' AND p.code=requirement.permission))
 THEN RAISE EXCEPTION 'HUB_IMPORT_ADMIN_PERMISSION_REQUIRED_FOR_SELECTED_SECTIONS'; END IF;
 fingerprint := encode(sha256(convert_to(cfg::text,'UTF8')),'hex');
 SELECT * INTO old_command FROM processed_commands WHERE "actorUserId"=actor_id AND "commandType"='HUB_MASTER_DATA_IMPORT' AND "idempotencyKey"=cfg->>'batchKey';
 IF FOUND THEN
  IF old_command."requestHash"<>fingerprint THEN RAISE EXCEPTION 'HUB_IMPORT_BATCH_KEY_PAYLOAD_CONFLICT'; END IF;
  IF old_command.status<>'COMPLETED' THEN RAISE EXCEPTION 'HUB_IMPORT_PREVIOUS_COMMAND_NOT_COMPLETED'; END IF;
  IF dry_run THEN
   RAISE EXCEPTION USING ERRCODE='PZ001', MESSAGE='HUB_IMPORT_PREVIEW_ONLY_NO_DATA_SAVED', DETAIL=jsonb_build_object('replayed',true,'previousResult',old_command.result)::text, HINT='This is the dry-run result. No data was saved by this run.';
  END IF;
  RETURN;
 END IF;
 -- These are seeded by reviewed auth migrations, not redefined by a data import.
 IF EXISTS (SELECT 1 FROM unnest(ARRAY['ADMIN','BRANCH_DISPATCH_LEAD','TRANSPORT_DISPATCHER','WAREHOUSE_OPERATOR']) AS required(code)
   WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.code=required.code AND r.active))
 THEN RAISE EXCEPTION 'HUB_IMPORT_APPLY_ROLE_MIGRATIONS_FIRST'; END IF;
 INSERT INTO processed_commands(id,"actorUserId","commandType","idempotencyKey","requestHash",status,"updatedAt")
 VALUES(new_command_id,actor_id,'HUB_MASTER_DATA_IMPORT',cfg->>'batchKey',fingerprint,'PROCESSING',CURRENT_TIMESTAMP);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'regions') LOOP
  IF row_data->>'code' IS NULL OR row_data->>'code' NOT IN ('NORTH','CENTRAL','SOUTH') OR COALESCE(trim(row_data->>'name'),'')=''
  THEN RAISE EXCEPTION 'HUB_IMPORT_INVALID_REGION'; END IF;
  INSERT INTO regions(id,code,name,"updatedAt") VALUES(gen_random_uuid()::text,row_data->>'code',trim(row_data->>'name'),CURRENT_TIMESTAMP)
  ON CONFLICT(code) DO NOTHING;
  IF FOUND THEN item_count := item_count+1; END IF;
 END LOOP;
 counts := counts || jsonb_build_object('regionsInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'branches') LOOP
  IF row_data->>'code' IS NULL OR row_data->>'code' NOT IN ('BRANCH-HAN','BRANCH-DAD','BRANCH-SGN')
  THEN RAISE EXCEPTION 'HUB_IMPORT_ONLY_THREE_APPROVED_BRANCH_CODES'; END IF;
  SELECT id INTO region_id FROM regions WHERE code=CASE row_data->>'code' WHEN 'BRANCH-HAN' THEN 'NORTH' WHEN 'BRANCH-DAD' THEN 'CENTRAL' ELSE 'SOUTH' END AND active FOR SHARE;
  IF region_id IS NULL THEN RAISE EXCEPTION 'HUB_IMPORT_ACTIVE_REGION_REQUIRED'; END IF;
  IF EXISTS(SELECT 1 FROM branches WHERE code=row_data->>'code')
  THEN RAISE EXCEPTION 'HUB_IMPORT_BRANCH_EXISTS_USE_NETWORK_CONFIGURATION: %',row_data->>'code'; END IF;
  IF EXISTS(SELECT 1 FROM branches WHERE active AND "regionId"=region_id)
  THEN RAISE EXCEPTION 'HUB_IMPORT_REGION_ALREADY_HAS_ACTIVE_BRANCH'; END IF;
  IF COALESCE(trim(row_data->>'name'),'')='' OR COALESCE(trim(row_data->>'address'),'')=''
    OR (row_data->>'latitude')::numeric NOT BETWEEN -90 AND 90 OR (row_data->>'longitude')::numeric NOT BETWEEN -180 AND 180
    OR row_data->>'latitude' IS NULL OR row_data->>'longitude' IS NULL
    OR length(trim(row_data->>'name'))>200 OR length(trim(row_data->>'address'))>1000
  THEN RAISE EXCEPTION 'HUB_IMPORT_BRANCH_ACTUAL_NAME_ADDRESS_COORDINATES_REQUIRED'; END IF;
  INSERT INTO branches(id,code,name,address,latitude,longitude,"regionId","updatedAt")
  VALUES(gen_random_uuid()::text,row_data->>'code',trim(row_data->>'name'),trim(row_data->>'address'),(row_data->>'latitude')::double precision,(row_data->>'longitude')::double precision,region_id,CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('branchesInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'warehouses') LOOP
  SELECT id INTO branch_id FROM branches WHERE code=row_data->>'branchCode' AND code IN ('BRANCH-HAN','BRANCH-DAD','BRANCH-SGN') AND active FOR SHARE;
  IF branch_id IS NULL THEN RAISE EXCEPTION 'HUB_IMPORT_ACTIVE_WAREHOUSE_BRANCH_REQUIRED'; END IF;
  IF COALESCE(row_data->>'code','') !~ '^[A-Z0-9_-]{2,40}$' OR COALESCE(trim(row_data->>'name'),'')='' OR COALESCE(trim(row_data->>'address'),'')=''
    OR COALESCE(trim(row_data->>'provinceCode'),'')='' OR length(trim(row_data->>'provinceCode'))>20
    OR row_data->>'latitude' IS NULL OR row_data->>'longitude' IS NULL
    OR (row_data->>'latitude')::numeric NOT BETWEEN -90 AND 90 OR (row_data->>'longitude')::numeric NOT BETWEEN -180 AND 180
    OR COALESCE(row_data->>'workStartTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    OR COALESCE(row_data->>'workEndTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR row_data->>'workStartTime'=row_data->>'workEndTime'
  THEN RAISE EXCEPTION 'HUB_IMPORT_WAREHOUSE_ACTUAL_INFORMATION_REQUIRED'; END IF;
  INSERT INTO locations(id,code,name,type,"managingBranchId",address,"provinceCode",latitude,longitude,timezone,"workStartTime","workEndTime","updatedAt")
  SELECT gen_random_uuid()::text,row_data->>'code',trim(row_data->>'name'),'CENTRAL_WAREHOUSE',b.id,trim(row_data->>'address'),trim(row_data->>'provinceCode'),
    (row_data->>'latitude')::double precision,(row_data->>'longitude')::double precision,b.timezone,row_data->>'workStartTime',row_data->>'workEndTime',CURRENT_TIMESTAMP FROM branches b WHERE b.id=branch_id;
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('warehousesInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'serviceRoutes') LOOP
  SELECT l.id INTO location_id FROM locations l JOIN branches b ON b.id=l."managingBranchId" WHERE l.code=row_data->>'sourceCode' AND l.type='CENTRAL_WAREHOUSE' AND l.active AND b.active FOR SHARE OF l,b;
  SELECT l.id INTO entity_id FROM locations l JOIN branches b ON b.id=l."managingBranchId" WHERE l.code=row_data->>'destinationCode' AND l.type='CENTRAL_WAREHOUSE' AND l.active AND b.active FOR SHARE OF l,b;
  IF location_id IS NULL OR entity_id IS NULL OR location_id=entity_id OR COALESCE(row_data->>'effectiveFrom','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR (row_data->>'effectiveTo' IS NOT NULL AND (COALESCE(row_data->>'effectiveTo','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' OR (row_data->>'effectiveTo')::timestamptz<=(row_data->>'effectiveFrom')::timestamptz))
  THEN RAISE EXCEPTION 'HUB_IMPORT_ROUTE_ENDPOINTS_AND_EFFECTIVE_DATES_REQUIRED'; END IF;
  INSERT INTO warehouse_service_routes(id,"sourceLocationId","destinationLocationId","effectiveFrom","effectiveTo","updatedAt")
  VALUES(gen_random_uuid()::text,location_id,entity_id,(row_data->>'effectiveFrom')::timestamptz,(row_data->>'effectiveTo')::timestamptz,CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('serviceRoutesInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'employees') LOOP
  SELECT id INTO branch_id FROM branches WHERE code=row_data->>'branchCode' AND code IN ('BRANCH-HAN','BRANCH-DAD','BRANCH-SGN') AND active FOR SHARE;
  IF branch_id IS NULL OR COALESCE(trim(row_data->>'employeeCode'),'')='' OR COALESCE(trim(row_data->>'fullName'),'')=''
    OR row_data->>'joinedOn' IS NULL OR row_data->>'baseSalary' IS NULL OR (row_data->>'baseSalary')::numeric<0 OR (row_data->>'baseSalary')::numeric::text IN ('NaN','Infinity','-Infinity')
  THEN RAISE EXCEPTION 'HUB_IMPORT_EMPLOYEE_INFORMATION_REQUIRED'; END IF;
  INSERT INTO employees(id,"employeeCode","branchId","fullName",phone,"citizenId","joinedOn","baseSalary","updatedAt")
  VALUES(gen_random_uuid()::text,row_data->>'employeeCode',branch_id,trim(row_data->>'fullName'),NULLIF(trim(row_data->>'phone'),''),NULLIF(trim(row_data->>'citizenId'),''),(row_data->>'joinedOn')::date,(row_data->>'baseSalary')::numeric,CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('employeesInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'vehicleTypes') LOOP
  IF COALESCE(trim(row_data->>'code'),'')='' OR COALESCE(trim(row_data->>'name'),'')='' THEN RAISE EXCEPTION 'HUB_IMPORT_VEHICLE_TYPE_CODE_AND_NAME_REQUIRED'; END IF;
  FOREACH section IN ARRAY ARRAY['payloadCapacityKg','volumeCapacityM3','lengthCm','widthCm','heightCm','rearDoorWidthMm','rearDoorHeightMm','fuelConsumptionLitersPer100Km'] LOOP
   IF row_data->>section IS NULL OR (row_data->>section)::numeric<=0 OR (row_data->>section)::numeric::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'HUB_IMPORT_POSITIVE_VEHICLE_MEASUREMENT_REQUIRED: %',section; END IF;
  END LOOP;
  FOREACH section IN ARRAY ARRAY['fixedOperatingCostPerTrip','loadFuelSurchargePercentAtFullPayload'] LOOP
   IF row_data->>section IS NULL OR (row_data->>section)::numeric<0 OR (row_data->>section)::numeric::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'HUB_IMPORT_EXPLICIT_VEHICLE_COST_REQUIRED: %',section; END IF;
  END LOOP;
  IF (row_data->>'rearDoorWidthMm')::integer>(row_data->>'widthCm')::numeric*10 OR (row_data->>'rearDoorHeightMm')::integer>(row_data->>'heightCm')::numeric*10
  THEN RAISE EXCEPTION 'HUB_IMPORT_DOOR_EXCEEDS_INTERIOR'; END IF;
  INSERT INTO vehicle_types(id,code,name,"payloadCapacityKg","volumeCapacityM3","lengthCm","widthCm","heightCm","rearDoorWidthMm","rearDoorHeightMm","fuelConsumptionLitersPer100Km","fixedOperatingCostPerTrip","loadFuelSurchargePercentAtFullPayload","updatedAt")
  VALUES(gen_random_uuid()::text,row_data->>'code',row_data->>'name',(row_data->>'payloadCapacityKg')::double precision,(row_data->>'volumeCapacityM3')::double precision,
   (row_data->>'lengthCm')::double precision,(row_data->>'widthCm')::double precision,(row_data->>'heightCm')::double precision,(row_data->>'rearDoorWidthMm')::integer,(row_data->>'rearDoorHeightMm')::integer,
   (row_data->>'fuelConsumptionLitersPer100Km')::numeric,(row_data->>'fixedOperatingCostPerTrip')::numeric,(row_data->>'loadFuelSurchargePercentAtFullPayload')::numeric,CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('vehicleTypesInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'vehicles') LOOP
  SELECT id INTO branch_id FROM branches WHERE code=row_data->>'branchCode' AND code IN ('BRANCH-HAN','BRANCH-DAD','BRANCH-SGN') AND active FOR SHARE;
  SELECT id INTO location_id FROM locations WHERE code=row_data->>'homeDepotCode' AND type='CENTRAL_WAREHOUSE' AND active AND "managingBranchId"=branch_id FOR SHARE;
  SELECT id INTO type_id FROM vehicle_types WHERE code=row_data->>'vehicleTypeCode' AND active FOR SHARE;
  IF branch_id IS NULL OR location_id IS NULL OR type_id IS NULL OR COALESCE(trim(row_data->>'plateNumber'),'')='' OR COALESCE(trim(row_data->>'model'),'')='' OR row_data->>'status' IS NULL
  THEN RAISE EXCEPTION 'HUB_IMPORT_VEHICLE_BRANCH_DEPOT_TYPE_AND_STATUS_REQUIRED'; END IF;
  IF EXISTS(SELECT 1 FROM vehicles WHERE regexp_replace(upper("plateNumber"),'[[:space:].-]','','g')=regexp_replace(upper(row_data->>'plateNumber'),'[[:space:].-]','','g'))
  THEN RAISE EXCEPTION 'HUB_IMPORT_VEHICLE_PLATE_ALREADY_EXISTS'; END IF;
  INSERT INTO vehicles(id,"plateNumber",model,"homeBranchId","homeDepotLocationId","vehicleTypeId",status,"updatedAt")
  VALUES(gen_random_uuid()::text,upper(trim(row_data->>'plateNumber')),trim(row_data->>'model'),branch_id,location_id,type_id,(row_data->>'status')::"VehicleStatus",CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('vehiclesInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'drivers') LOOP
  SELECT e.* INTO employee_row FROM employees e JOIN branches b ON b.id=e."branchId" WHERE e."employeeCode"=row_data->>'employeeCode' AND e."employmentStatus"='ACTIVE' AND b.active AND b.code IN ('BRANCH-HAN','BRANCH-DAD','BRANCH-SGN') FOR SHARE OF e,b;
  IF NOT FOUND OR employee_row."citizenId" IS NULL OR employee_row.phone IS NULL OR COALESCE(trim(row_data->>'licenseNumber'),'')='' OR COALESCE(trim(row_data->>'licenseClass'),'')=''
   OR row_data->>'licenseExpiry' IS NULL OR (row_data->>'licenseExpiry')::date<(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date OR row_data->>'status' IS NULL
  THEN RAISE EXCEPTION 'HUB_IMPORT_DRIVER_ACTIVE_EMPLOYEE_AND_LICENSE_REQUIRED'; END IF;
  FOREACH section IN ARRAY ARRAY['fixedSalaryMonthly','tripBasePay','perKmPay'] LOOP
   IF row_data->>section IS NULL OR (row_data->>section)::numeric<0 OR (row_data->>section)::numeric::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'HUB_IMPORT_EXPLICIT_DRIVER_COST_REQUIRED: %',section; END IF;
  END LOOP;
  INSERT INTO drivers(id,"employeeId","fullName","citizenId",phone,"licenseNumber","licenseClass","licenseExpiry","homeBranchId",status,"fixedSalaryMonthly","tripBasePay","perKmPay","updatedAt")
  VALUES(gen_random_uuid()::text,employee_row.id,employee_row."fullName",employee_row."citizenId",employee_row.phone,trim(row_data->>'licenseNumber'),trim(row_data->>'licenseClass'),(row_data->>'licenseExpiry')::date,
   employee_row."branchId",(row_data->>'status')::"DriverStatus",(row_data->>'fixedSalaryMonthly')::numeric,(row_data->>'tripBasePay')::numeric,(row_data->>'perKmPay')::numeric,CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('driversInserted',item_count);

 item_count := 0;
 FOR row_data IN SELECT value FROM jsonb_array_elements(cfg->'accounts') LOOP
  IF row_data->>'roleCode' IS NULL OR row_data->>'roleCode' NOT IN ('BRANCH_DISPATCH_LEAD','TRANSPORT_DISPATCHER','RESOURCE_MANAGER','WAREHOUSE_OPERATOR')
   OR COALESCE(row_data->>'username','') !~ '^[a-z0-9_.-]{3,64}$' OR COALESCE(trim(row_data->>'fullName'),'')=''
   OR COALESCE(row_data->>'passwordHash','') !~ '^\$2[ab]\$12\$[./A-Za-z0-9]{53}$'
  THEN RAISE EXCEPTION 'HUB_IMPORT_WEB_ACCOUNT_AND_BCRYPT12_HASH_REQUIRED'; END IF;
  SELECT id INTO branch_id FROM branches WHERE code=row_data->>'branchCode' AND code IN ('BRANCH-HAN','BRANCH-DAD','BRANCH-SGN') AND active FOR SHARE;
  SELECT * INTO target_role FROM roles WHERE code=row_data->>'roleCode' AND active FOR SHARE;
  IF branch_id IS NULL OR target_role.id IS NULL THEN RAISE EXCEPTION 'HUB_IMPORT_ACCOUNT_BRANCH_AND_ROLE_REQUIRED'; END IF;
  location_id := NULL;
  IF row_data->>'roleCode'='WAREHOUSE_OPERATOR' THEN
   SELECT id INTO location_id FROM locations WHERE code=row_data->>'warehouseCode' AND "managingBranchId"=branch_id AND type='CENTRAL_WAREHOUSE' AND active FOR SHARE;
   IF location_id IS NULL THEN RAISE EXCEPTION 'HUB_IMPORT_ACCOUNT_WAREHOUSE_SCOPE_REQUIRED'; END IF;
  ELSIF row_data->>'warehouseCode' IS NOT NULL THEN RAISE EXCEPTION 'HUB_IMPORT_WAREHOUSE_SCOPE_ONLY_FOR_WAREHOUSE_OPERATOR'; END IF;
  legacy_role := CASE WHEN row_data->>'roleCode'='WAREHOUSE_OPERATOR' THEN 'STAFF' ELSE 'DISPATCHER' END;
  new_user_id := gen_random_uuid()::text;
  -- No update/upsert of existing accounts: cannot reset passwords, reactivate or expand an existing user's scope.
  INSERT INTO users(id,username,password,"fullName",role,"branchId","locationId","updatedAt")
  VALUES(new_user_id,row_data->>'username',row_data->>'passwordHash',trim(row_data->>'fullName'),legacy_role::"Role",branch_id,location_id,CURRENT_TIMESTAMP);
  INSERT INTO user_role_scopes(id,"userId","roleId","scopeType","branchId","locationId","updatedAt")
  VALUES(gen_random_uuid()::text,new_user_id,target_role.id,CASE WHEN location_id IS NULL THEN 'BRANCH'::"ScopeType" ELSE 'LOCATION'::"ScopeType" END,branch_id,location_id,CURRENT_TIMESTAMP);
  item_count := item_count+1;
 END LOOP;
 counts := counts || jsonb_build_object('accountsInserted',item_count);

 INSERT INTO audit_logs(id,"entityType","entityId",action,"actorUserId","performedBy","changeSummary")
 VALUES(gen_random_uuid()::text,'MasterDataImport',new_command_id,'HUB_MASTER_DATA_IMPORTED',actor_id,actor_id,counts);
 UPDATE processed_commands SET status='COMPLETED',result=counts,"updatedAt"=CURRENT_TIMESTAMP WHERE id=new_command_id;
 import_result := jsonb_build_object('replayed',false,'inserted',counts,
   'activeBranchCount',(SELECT count(*) FROM branches WHERE active),
   'activeWarehousesWithoutActiveBranch',(SELECT count(*) FROM locations l LEFT JOIN branches b ON b.id=l."managingBranchId" WHERE l.type='CENTRAL_WAREHOUSE' AND l.active AND (b.id IS NULL OR NOT b.active)));
 IF dry_run THEN
  -- An exception rolls back ALL writes in this statement, including audit and command rows.
  -- Only this exact marker means a completed preview; other errors must be corrected.
  RAISE EXCEPTION USING ERRCODE='PZ001', MESSAGE='HUB_IMPORT_PREVIEW_ONLY_NO_DATA_SAVED', DETAIL=import_result::text, HINT='Review DETAIL counts. To save this input, change dry_run to false and rerun the whole DO block.';
 END IF;
END $import$;
