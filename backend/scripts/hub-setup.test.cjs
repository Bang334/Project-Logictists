const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {branchForProvince,makePlan,hash}=require('./hub-setup-plan.cjs');
const {migrationStatements}=require('./sql-migration-statements.cjs');
const {Prisma}=require('@prisma/client');
const {state:readState}=require('./hub-setup-state.cjs');
const {repair}=require('./hub-setup.cjs');

function fixture(){return {
 branches:['HAN','DAD','SGN','NTR'].map(code=>({id:code,code:'BRANCH-'+code,active:true,regionId:null,updatedAt:'2026-12-01T00:00:00Z'})),
 regions:['NORTH','CENTRAL','SOUTH'].map(code=>({id:code,code,active:true})),
 warehouses:[{id:'hn',code:'WH-HN-01',provinceCode:'HN',managingBranchId:'HAN'},{id:'ld',code:'WH-LDG-01',provinceCode:'LD',managingBranchId:'NTR'},{id:'na',code:'WH-NAN-01',provinceCode:'NA',managingBranchId:'HAN'},{id:'sg',code:'WH-SGN-01',provinceCode:'SG',managingBranchId:'SGN'}],
 vehicles:[{id:'v1',homeBranchId:'NTR',homeDepotLocationId:'ld'},{id:'v2',homeBranchId:'HAN',homeDepotLocationId:'na'}],
 drivers:[{id:'d1',homeBranchId:'NTR'}],employees:[],
 orders:[{id:'o1',branchId:'NTR',customerId:'c',version:1,status:'CONFIRMED',stops:[{type:'PICKUP',locationId:'ld'}],hasAllocation:false,hasTask:false,hasPhysicalEvidence:false},
 {id:'done',branchId:'NTR',customerId:'c',version:1,status:'COMPLETED',stops:[]}],guards:{},schema:{missingTables:['customer_branches','driver_shifts'],missingColumns:{}}};}

test('internal province mapping puts Lam Dong and North Central provinces in DAD; unknown codes stay unresolved',()=>{
 for(const code of ['LD','TH','NA','HT'])assert.equal(branchForProvince(code),'BRANCH-DAD');
 assert.equal(branchForProvince('HN'),'BRANCH-HAN');assert.equal(branchForProvince('SG'),'BRANCH-SGN');assert.equal(branchForProvince('NEW_CODE'),null);
});
test('merges current ownership without rewriting finished orders or creating a fourth active target',()=>{
 const plan=makePlan(fixture());assert.deepEqual(plan.blockers,[]);assert.deepEqual(plan.branchTargets.map(b=>b.code),['BRANCH-HAN','BRANCH-DAD','BRANCH-SGN']);
 assert.deepEqual(plan.warehouseMoves.map(w=>w.id),['ld','na']);assert.deepEqual(plan.vehicleMoves.map(v=>v.branchId),['DAD','DAD']);
 assert.deepEqual(plan.driverMoves,[{id:'d1',beforeBranchId:'NTR',branchId:'DAD'}]);assert.deepEqual(plan.orderMoves.map(o=>o.id),['o1']);
});
test('rejects assigned orders, any allocation/task history or physical handling instead of clearing it',()=>{
 for(const change of [{status:'ASSIGNED'},{hasAllocation:true},{hasTask:true},{hasPhysicalEvidence:true}]){
  const input=fixture();Object.assign(input.orders[0],change);const plan=makePlan(input);
  assert.ok(plan.blockers.includes('ORDER_ALREADY_ASSIGNED_OR_HANDLED:o1'));assert.equal(plan.orderMoves.length,0);
 }
});
test('warehouse destination alone does not change the origin branch of an open order',()=>{
 const input=fixture();input.orders=[{...input.orders[0],branchId:'SGN',stops:[{type:'PICKUP',locationId:'sg'},{type:'DELIVERY',locationId:'ld'}]}];
 assert.equal(makePlan(input).orderMoves.length,0);
});
test('unresolved schemas, unknown provinces and active ownership/security dependencies block apply',()=>{
 const input=fixture();input.schema.missingTables.push('orders');input.schema.missingColumns={vehicles:['homeBranchId']};input.warehouses[0].provinceCode='UNKNOWN';input.guards.ACTIVE_ROLE_SCOPES_NEED_REVIEW=1;
 const plan=makePlan(input);assert.ok(plan.blockers.includes('UNEXPECTED_MISSING_TABLE:orders'));assert.ok(plan.blockers.includes('MISSING_COLUMNS_REQUIRE_REVIEW'));
 assert.ok(plan.blockers.includes('UNKNOWN_INTERNAL_PROVINCE:WH-HN-01'));assert.ok(plan.blockers.includes('ACTIVE_ROLE_SCOPES_NEED_REVIEW:1'));
});
test('hash is independent of object key order, but includes actual version changes',()=>{
 assert.equal(hash({a:1,b:2}),hash({b:2,a:1}));const state=fixture();const initial=hash(state);state.orders[0].version++;assert.notEqual(hash(state),initial);
});
test('additive dependency repair preserves CREATE bodies and never drops or truncates existing data',()=>{
 const sql=fs.readFileSync(path.resolve(__dirname,'../prisma/migrations/20261201030000_hub_runtime_dependencies_repair/migration.sql'),'utf8');
 assert.doesNotMatch(sql,/\b(DROP|TRUNCATE|DELETE)\s+(TABLE|FROM)/i);
 assert.match(sql,/to_regclass\('public.customer_branches'\) IS NULL/);assert.match(sql,/to_regclass\('public.driver_shifts'\) IS NULL/);
 assert.match(sql,/driver_shifts_overlap EXCLUDE/);assert.match(sql,/driver_shift_ready_location CHECK/);
 assert.match(sql,/fleet_shift_guard/);assert.match(sql,/fleet_reservation_guard/);
 assert.ok(migrationStatements(sql).filter(s=>s.includes('DO $repair$')).length>=10);
});

test('setup refuses legacy scope or capacity tables before reading or moving resources',async()=>{
 for(const table of ['user_location_scopes','delivery_capacity_holds']){
  const schema={map:new Map([[table,new Set()]]),missingTables:[],missingColumns:{}};
  await assert.rejects(readState({},schema),{message:'SCHEMA_REVIEW_REQUIRED',report:{legacyTables:[table]}});
 }
});

test('state query contracts match Prisma and avoid the absent legacy pickup_results relation',async()=>{
 const input=fixture(),queries=[];
 const lookup=new Map(Prisma.dmmf.datamodel.models.map(m=>[m.name,m]));
 const names=new Map(Prisma.dmmf.datamodel.models.map(m=>[m.name[0].toLowerCase()+m.name.slice(1),m]));
 function select(model,selection){for(const [key,value] of Object.entries(selection??{})){
  const field=model.fields.find(f=>f.name===key);assert.ok(field,model.name+'.'+key);
  if(field.kind==='object'&&value&&typeof value==='object'&&value.select)select(lookup.get(field.type),value.select);
 }}
 const values={branch:input.branches,region:input.regions,location:input.warehouses,vehicle:input.vehicles,driver:input.drivers,
  order:[{...input.orders[0],items:[{allocations:[{id:'a'}]}],StopTask:[],packages:[]}],employee:[]};
 const db=new Proxy({},{get:(_target,name)=>{
  const model=names.get(name);assert.ok(model,'Unknown Prisma model '+String(name));
  return {findMany:async args=>{select(model,args?.select);queries.push({name,args});return values[name]??[];},count:async()=>0};
 }});
 const result=await readState(db,{missingTables:['customer_branches','driver_shifts'],missingColumns:{}});
 assert.equal(result.orders[0].hasAllocation,true);
 assert.ok(!JSON.stringify(queries).includes('pickupResults'));
});

test('schedule repair accepts only known policies and restores driver-specific branches',()=>{
 const sql=fs.readFileSync(path.resolve(__dirname,'../prisma/migrations/20261201040000_hub_driver_shift_guard_repair/migration.sql'),'utf8');
 const statements=migrationStatements(sql);
 assert.equal(statements.filter(s=>s.startsWith('DO $guard_repair$')).length,3);
 assert.match(sql,/HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED/);
 assert.match(sql,/IF TG_TABLE_NAME='driver_shifts' THEN/);
 assert.match(sql,/resource_id:=NEW\."driverId"/);
 assert.match(sql,/range_agg\(tstzrange/);
 assert.match(sql,/pg_advisory_xact_lock\(4102/);
 assert.match(sql,/AND NOT fleet_driver_window_ok/);
 assert.doesNotMatch(sql,/\b(DROP|TRUNCATE|DELETE)\s+(TABLE|FROM)/i);
});

test('repair executes both migrations inside caller transaction without committing preview',async()=>{
 const statements=[],ledgers=[],audits=[];
 const tx={
  $queryRaw:async()=>[],
  $executeRawUnsafe:async sql=>{statements.push(sql);},
  $executeRaw:async(_parts,...values)=>{ledgers.push(values);},
  auditLog:{create:async data=>{audits.push(data);}},
 };
 const result=await repair(tx,{missingTables:['customer_branches','driver_shifts']},'actor');
 assert.deepEqual(result,['20261201030000_hub_runtime_dependencies_repair','20261201040000_hub_driver_shift_guard_repair']);
 assert.equal(ledgers.length,2);assert.equal(audits.length,2);
 for(const sql of statements)assert.doesNotMatch(sql.replace(/--[^\n]*/g,'').trim(),/^(BEGIN|COMMIT)\s*;?$/i);
 assert.ok(statements.some(sql=>sql.includes('HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED')));
});

test('repair refuses modified or unfinished migration ledger before executing DDL',async()=>{
 let executed=false;
 const tx={$queryRaw:async()=>[{checksum:'changed',finished_at:new Date(),rolled_back_at:null}],$executeRawUnsafe:async()=>{executed=true;}};
 await assert.rejects(repair(tx,{missingTables:[]},'actor'),/REPAIR_MIGRATION_LEDGER_REVIEW_REQUIRED/);
 assert.equal(executed,false);
});
