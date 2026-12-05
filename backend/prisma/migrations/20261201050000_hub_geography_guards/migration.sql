-- Requires the reviewed three-branch setup first; aborts on inconsistent data.
-- This migration changes no warehouse, branch, package or historical order ownership.
BEGIN;
LOCK TABLE regions, branches, locations IN SHARE ROW EXCLUSIVE MODE;
CREATE FUNCTION public.hub_province_contract(province text) RETURNS TABLE(region_code text, branch_code text)
LANGUAGE sql IMMUTABLE AS $contract$
 SELECT region_code,branch_code FROM (VALUES
('HN','NORTH','BRANCH-HAN'),
('BG','NORTH','BRANCH-HAN'),
('BK','NORTH','BRANCH-HAN'),
('BN','NORTH','BRANCH-HAN'),
('CB','NORTH','BRANCH-HAN'),
('DB','NORTH','BRANCH-HAN'),
('HB','NORTH','BRANCH-HAN'),
('HD','NORTH','BRANCH-HAN'),
('HG','NORTH','BRANCH-HAN'),
('HM','NORTH','BRANCH-HAN'),
('HP','NORTH','BRANCH-HAN'),
('HY','NORTH','BRANCH-HAN'),
('LC','NORTH','BRANCH-HAN'),
('LI','NORTH','BRANCH-HAN'),
('LS','NORTH','BRANCH-HAN'),
('NB','NORTH','BRANCH-HAN'),
('ND','NORTH','BRANCH-HAN'),
('PT','NORTH','BRANCH-HAN'),
('QN','NORTH','BRANCH-HAN'),
('SL','NORTH','BRANCH-HAN'),
('TB','NORTH','BRANCH-HAN'),
('TN','NORTH','BRANCH-HAN'),
('TQ','NORTH','BRANCH-HAN'),
('VP','NORTH','BRANCH-HAN'),
('YB','NORTH','BRANCH-HAN'),
('TH','CENTRAL','BRANCH-DAD'),
('NA','CENTRAL','BRANCH-DAD'),
('HT','CENTRAL','BRANCH-DAD'),
('QB','CENTRAL','BRANCH-DAD'),
('QT','CENTRAL','BRANCH-DAD'),
('TT','CENTRAL','BRANCH-DAD'),
('DD','CENTRAL','BRANCH-DAD'),
('QM','CENTRAL','BRANCH-DAD'),
('QG','CENTRAL','BRANCH-DAD'),
('BI','CENTRAL','BRANCH-DAD'),
('PY','CENTRAL','BRANCH-DAD'),
('KH','CENTRAL','BRANCH-DAD'),
('NT','CENTRAL','BRANCH-DAD'),
('BT','CENTRAL','BRANCH-DAD'),
('KT','CENTRAL','BRANCH-DAD'),
('GL','CENTRAL','BRANCH-DAD'),
('DL','CENTRAL','BRANCH-DAD'),
('DO','CENTRAL','BRANCH-DAD'),
('LD','CENTRAL','BRANCH-DAD'),
('SG','SOUTH','BRANCH-SGN'),
('BD','SOUTH','BRANCH-SGN'),
('BP','SOUTH','BRANCH-SGN'),
('DN','SOUTH','BRANCH-SGN'),
('BV','SOUTH','BRANCH-SGN'),
('TY','SOUTH','BRANCH-SGN'),
('LA','SOUTH','BRANCH-SGN'),
('TG','SOUTH','BRANCH-SGN'),
('BR','SOUTH','BRANCH-SGN'),
('TV','SOUTH','BRANCH-SGN'),
('VL','SOUTH','BRANCH-SGN'),
('DT','SOUTH','BRANCH-SGN'),
('AG','SOUTH','BRANCH-SGN'),
('KG','SOUTH','BRANCH-SGN'),
('CT','SOUTH','BRANCH-SGN'),
('HG2','SOUTH','BRANCH-SGN'),
('ST','SOUTH','BRANCH-SGN'),
('BL','SOUTH','BRANCH-SGN'),
('CM','SOUTH','BRANCH-SGN')
 ) AS codes(province_code,region_code,branch_code) WHERE province_code=province;
$contract$;
DO $preflight$ BEGIN
 IF EXISTS(SELECT 1 FROM locations l LEFT JOIN branches b ON b.id=l."managingBranchId"
 LEFT JOIN regions r ON r.id=b."regionId" LEFT JOIN LATERAL hub_province_contract(l."provinceCode") c ON true
 WHERE l.type::text='CENTRAL_WAREHOUSE' AND (c.region_code IS NULL OR b.id IS NULL OR NOT b.active OR NOT r.active OR r.id IS NULL OR b.code<>c.branch_code OR r.code<>c.region_code))
 THEN RAISE EXCEPTION 'HUB_GEOGRAPHY_BACKFILL_REQUIRED' USING ERRCODE='23514'; END IF;
END $preflight$;
CREATE UNIQUE INDEX hub_active_region_branch_key ON branches("regionId") WHERE active AND "regionId" IS NOT NULL;
CREATE FUNCTION public.hub_warehouse_geography_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
DECLARE expected record; actual record;
BEGIN
 IF NEW.type::text<>'CENTRAL_WAREHOUSE' THEN RETURN NEW; END IF;
 SELECT * INTO expected FROM public.hub_province_contract(NEW."provinceCode");
 IF expected.region_code IS NULL THEN RAISE EXCEPTION 'HUB_PROVINCE_UNKNOWN' USING ERRCODE='23514'; END IF;
 SELECT b.code,b.active AS branch_active,r.code AS region_code,r.active AS region_active INTO actual
 FROM branches b JOIN regions r ON r.id=b."regionId" WHERE b.id=NEW."managingBranchId" FOR SHARE OF b,r;
 IF actual.code IS NULL OR NOT actual.branch_active OR NOT actual.region_active OR actual.code<>expected.branch_code OR actual.region_code<>expected.region_code
 THEN RAISE EXCEPTION 'HUB_PROVINCE_BRANCH_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $guard$;
CREATE TRIGGER hub_warehouse_geography BEFORE INSERT OR UPDATE OF type,"provinceCode","managingBranchId",active ON locations FOR EACH ROW EXECUTE FUNCTION public.hub_warehouse_geography_guard();
CREATE FUNCTION public.hub_branch_geography_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
DECLARE target record;
BEGIN
 SELECT code,active INTO target FROM regions WHERE id=NEW."regionId" FOR SHARE;
 IF EXISTS(SELECT 1 FROM locations l LEFT JOIN LATERAL public.hub_province_contract(l."provinceCode") c ON true
 WHERE l.type::text='CENTRAL_WAREHOUSE' AND l."managingBranchId"=NEW.id
 AND (NOT NEW.active OR NOT COALESCE(target.active,false) OR c.region_code IS NULL OR c.region_code IS DISTINCT FROM target.code OR c.branch_code IS DISTINCT FROM NEW.code))
 THEN RAISE EXCEPTION 'HUB_BRANCH_WAREHOUSE_REGION_CONFLICT' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $guard$;
CREATE TRIGGER hub_branch_geography BEFORE UPDATE OF code,"regionId",active ON branches FOR EACH ROW EXECUTE FUNCTION public.hub_branch_geography_guard();
CREATE FUNCTION public.hub_region_geography_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
 IF (NOT NEW.active OR NEW.code<>OLD.code) AND EXISTS(SELECT 1 FROM branches b JOIN locations l ON l."managingBranchId"=b.id WHERE b."regionId"=NEW.id AND l.type::text='CENTRAL_WAREHOUSE')
 THEN RAISE EXCEPTION 'HUB_REGION_HAS_WAREHOUSES' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $guard$;
CREATE TRIGGER hub_region_geography BEFORE UPDATE OF code,active ON regions FOR EACH ROW EXECUTE FUNCTION public.hub_region_geography_guard();
COMMIT;
