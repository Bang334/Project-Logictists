const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {PrismaClient}=require('@prisma/client');
const {catalog,state,lockTables,verify}=require('./hub-setup-state.cjs');
const {makePlan,hash}=require('./hub-setup-plan.cjs');
const {seedDemo}=require('./hub-setup-demo.cjs');
const {migrationStatements}=require('./sql-migration-statements.cjs');
const migrations=['20261201030000_hub_runtime_dependencies_repair','20261201040000_hub_driver_shift_guard_repair'].map(name=>{
 const sql=fs.readFileSync(path.resolve(__dirname,'../prisma/migrations',name,'migration.sql'),'utf8');
 return {name,sql,checksum:createHash('sha256').update(sql).digest('hex')};
});
const sourceHash=hash(['hub-setup.cjs','hub-setup-state.cjs','hub-setup-plan.cjs','hub-setup-demo.cjs','../src/hub/hub-geography-data.json'].map(name=>fs.readFileSync(path.join(__dirname,name),'utf8')));
class PreviewRollback extends Error {constructor(report){super('PREVIEW_ROLLBACK');this.report=report;}}
function group(rows,key){return [...new Set(rows.map(r=>r[key]))].map(value=>[value,rows.filter(r=>r[key]===value)]);}
async function actor(db,username){
 const user=await db.user.findFirst({where:{username,active:true,roleScopes:{some:{active:true,scopeType:'COMPANY',role:{code:'ADMIN',active:true}}}},select:{id:true,username:true}});
 if(!user)throw new Error('ACTIVE_COMPANY_ADMIN_REQUIRED');return user;
}
async function repair(tx,initialSchema,actorId){
 const applied=[];
 for(const migration of migrations){
 const previous=await tx.$queryRaw`SELECT checksum,finished_at,rolled_back_at FROM _prisma_migrations WHERE migration_name=${migration.name} ORDER BY started_at DESC LIMIT 1`;
 if(previous.length){
  if(!previous[0].finished_at||previous[0].rolled_back_at||previous[0].checksum!==migration.checksum)throw new Error('REPAIR_MIGRATION_LEDGER_REVIEW_REQUIRED');
  if(initialSchema.missingTables.length)throw new Error('SCHEMA_DRIFT_AFTER_APPLIED_REPAIR');
  continue;
 }
 for(const statement of migrationStatements(migration.sql)){
  const control=statement.replace(/^\s*(?:--[^\n]*(?:\n|$)\s*)*/,'').trim();
  if(/^(BEGIN|COMMIT)\s*;?$/i.test(control))continue;
  await tx.$executeRawUnsafe(statement);
 }
 await tx.$executeRaw`INSERT INTO _prisma_migrations(id,checksum,migration_name,started_at,finished_at,applied_steps_count) VALUES(${randomUUID()},${migration.checksum},${migration.name},CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,1)`;
 await tx.auditLog.create({data:{entityType:'DatabaseMigration',entityId:migration.name,action:'HUB_DEPENDENCIES_REPAIRED',actorUserId:actorId,performedBy:actorId,changeSummary:{checksum:migration.checksum,missingTablesBefore:initialSchema.missingTables}}});
 applied.push(migration.name);
 }
 return applied;
}
async function applyChanges(tx,before,plan,actorId){
 const audit=[];
 const append=(entityType,rows,action)=>{for(const row of rows)audit.push({entityType,entityId:row.id,action,actorUserId:actorId,performedBy:actorId,changeSummary:{beforeBranchId:row.beforeBranchId??null,branchId:row.branchId}});};
 for(const branch of plan.branchTargets){
  const prior=before.branches.find(b=>b.id===branch.id);
  if(prior.regionId!==branch.regionId){await tx.branch.update({where:{id:branch.id},data:{regionId:branch.regionId}});audit.push({entityType:'Branch',entityId:branch.id,action:'HUB_REGION_CONFIGURED',actorUserId:actorId,performedBy:actorId,changeSummary:{regionId:branch.regionId,previousRegionId:prior.regionId}});}
 }
 for(const [branchId,rows] of group(plan.warehouseMoves,'branchId'))await tx.location.updateMany({where:{id:{in:rows.map(r=>r.id)}},data:{managingBranchId:branchId}});
 for(const [branchId,rows] of group(plan.vehicleMoves,'branchId'))await tx.vehicle.updateMany({where:{id:{in:rows.map(r=>r.id)}},data:{homeBranchId:branchId}});
 for(const [branchId,rows] of group(plan.driverMoves,'branchId'))await tx.driver.updateMany({where:{id:{in:rows.map(r=>r.id)}},data:{homeBranchId:branchId}});
 if(before.employees.length){await tx.employee.updateMany({where:{id:{in:before.employees.map(e=>e.id)}},data:{branchId:plan.centralId,version:{increment:1}}});append('Employee',before.employees.map(e=>({id:e.id,beforeBranchId:e.branchId,branchId:plan.centralId})),'HUB_EMPLOYEE_BRANCH_MERGED');}
 for(const [branchId,rows] of group(plan.orderMoves,'branchId')){
  await tx.order.updateMany({where:{id:{in:rows.map(r=>r.id)},status:{in:['DRAFT','CONFIRMED']}},data:{branchId,version:{increment:1}}});
  await tx.orderEvent.createMany({data:rows.map(r=>({orderId:r.id,eventType:'HUB_BRANCH_REASSIGNED',actorUserId:actorId,payload:{source:'HUB_THREE_BRANCH_SETUP',beforeBranchId:r.beforeBranchId,branchId:r.branchId,auditBranchIds:[r.beforeBranchId,r.branchId]}}))});
  await tx.customerBranch.createMany({data:rows.map(r=>({customerId:r.customerId,branchId})),skipDuplicates:true});
 }
 // Preserve old customer links and finished order/trip branch ids for history.
 if(plan.retiringId){
  const links=await tx.customerBranch.findMany({where:{branchId:plan.retiringId},select:{customerId:true}});
  if(links.length)await tx.customerBranch.createMany({data:links.map(l=>({customerId:l.customerId,branchId:plan.centralId})),skipDuplicates:true});
  if(before.branches.find(b=>b.id===plan.retiringId)?.active){await tx.branch.update({where:{id:plan.retiringId},data:{active:false}});audit.push({entityType:'Branch',entityId:plan.retiringId,action:'HUB_BRANCH_RETIRED_AFTER_MERGE',actorUserId:actorId,performedBy:actorId,changeSummary:{targetBranchId:plan.centralId,historyPreserved:true}});}
 }
 append('Location',plan.warehouseMoves,'HUB_WAREHOUSE_BRANCH_MERGED');append('Vehicle',plan.vehicleMoves,'HUB_VEHICLE_BRANCH_MERGED');append('Driver',plan.driverMoves,'HUB_DRIVER_BRANCH_MERGED');append('Order',plan.orderMoves,'HUB_ORDER_BRANCH_MERGED');
 if(audit.length)await tx.auditLog.createMany({data:audit});
 return {warehouses:plan.warehouseMoves.length,vehicles:plan.vehicleMoves.length,drivers:plan.driverMoves.length,employees:before.employees.length,orders:plan.orderMoves.length,auditRows:audit.length};
}
function summary(before,plan){return {schema:{missingTables:before.schema.missingTables,missingColumns:before.schema.missingColumns},blockers:plan.blockers,
 targetBranches:plan.branchTargets.map(b=>b.code),warehousesToMove:plan.warehouseMoves.map(w=>w.code),ordersToMove:plan.orderMoves.length,vehiclesToMove:plan.vehicleMoves.length,driversToMove:plan.driverMoves.length,employeesToMove:before.employees.length};}
async function run(db,{mode='preview',username='admin',demoDate,expectedHash}){
 let stage='PREFLIGHT';
 try{return await db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET LOCAL search_path TO public, extensions');await tx.$executeRawUnsafe("SET LOCAL lock_timeout='5s'");
  const schema=await catalog(tx);
  if(mode!=='plan'){await tx.$executeRaw`SELECT pg_advisory_xact_lock(4270,hashtext('hub-three-branch-setup'))`;await lockTables(tx,schema);}
  const who=await actor(tx,username),before=await state(tx,schema),plan=makePlan(before);
  const planHash=hash({before,actorId:who.id,demoDate,sourceHash,migrations:migrations.map(({name,checksum})=>({name,checksum}))});
  const preview={mode,planHash,demoDate,...summary(before,plan)};
  if(mode==='plan')return preview;
  if(plan.blockers.length)throw Object.assign(new Error('SETUP_BLOCKED_NO_CHANGES'),{report:preview});
  if(mode==='apply'&&expectedHash!==planHash)throw Object.assign(new Error('PLAN_CHANGED_RUN_PREVIEW_AGAIN'),{report:preview});
  stage='DEPENDENCY_REPAIR';const repaired=await repair(tx,schema,who.id);
  const afterSchema=await catalog(tx);
  if(afterSchema.missingTables.length||Object.keys(afterSchema.missingColumns).length)throw new Error('SCHEMA_STILL_INCOMPLETE_AFTER_REPAIR');
  stage='BRANCH_MERGE';const changed=await applyChanges(tx,before,plan,who.id);
  stage='DEMO_FIXTURES';const demo=await seedDemo(tx,who.id,demoDate);
  stage='POSTCHECK';const checked=await verify(tx);
  await tx.auditLog.create({data:{entityType:'HubSetup',entityId:randomUUID(),action:'HUB_THREE_BRANCH_DEMO_SETUP',actorUserId:who.id,performedBy:who.id,changeSummary:{planHash,changed,demoOnly:true,fixtureDate:demoDate}}});
  const report={...preview,changed,repaired,checked,demo};
  if(mode==='preview')throw new PreviewRollback({...report,rolledBack:true});
  return {...report,committed:true};
 },{timeout:120000,maxWait:10000,isolationLevel:mode==='plan'?'RepeatableRead':'ReadCommitted'});}
 catch(error){if(error instanceof PreviewRollback)return error.report;error.stage??=stage;throw error;}
}
async function main(){
 require('dotenv').config({path:path.resolve(__dirname,'../.env'),quiet:true});
 const args=process.argv.slice(2), allowed=new Set(['--plan','--preview','--apply','--actor','--demo-date','--expected-hash']);
 for(let i=0;i<args.length;i++){if(!allowed.has(args[i]))throw new Error('UNKNOWN_ARGUMENT');if(['--actor','--demo-date','--expected-hash'].includes(args[i]))i++;}
 const value=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
 const selected=['--plan','--preview','--apply'].filter(flag=>args.includes(flag));if(selected.length>1)throw new Error('SELECT_ONE_MODE');
 const mode=args.includes('--apply')?'apply':args.includes('--plan')?'plan':'preview';
 const demoDate=value('--demo-date')??new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 if(!/^\d{4}-\d{2}-\d{2}$/.test(demoDate)||!Number.isFinite(new Date(demoDate+'T00:00:00+07:00').getTime()))throw new Error('INVALID_DEMO_DATE');
 const expectedHash=value('--expected-hash');if(mode==='apply'&&!/^[a-f0-9]{64}$/.test(expectedHash??''))throw new Error('APPLY_REQUIRES_PREVIEW_HASH');
 let url;try{url=new URL(process.env.DATABASE_URL??'');}catch{throw new Error('DATABASE_URL_REQUIRED');}
 const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&url.pathname.endsWith('_test');
 const project=url.hostname==='db.oojcsdufmnmlnkwdbweg.supabase.co'||(url.hostname.endsWith('.pooler.supabase.com')&&url.username.endsWith('.oojcsdufmnmlnkwdbweg'));
 if(!local&&!project)throw new Error('UNEXPECTED_DATABASE_TARGET');
 url.searchParams.set('connect_timeout','8');url.searchParams.set('pool_timeout','10');
 const db=new PrismaClient({datasources:{db:{url:url.toString()}},log:[]});
 try{console.log(JSON.stringify(await run(db,{mode,username:value('--actor')??'admin',demoDate,expectedHash}),null,2));}
 catch(error){const safeName=value=>typeof value==='string'&&/^[A-Za-z0-9_." ()]+$/.test(value)?value:undefined;const guard=String(error.meta?.message??'').match(/\b(?:HUB|FLEET)_[A-Z_]+\b/)?.[0];console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(error.message)?error.message:'DATABASE_OPERATION_FAILED',stage:error.stage,code:error.code??error.errorCode,sqlState:error.meta?.code,guard,model:safeName(error.meta?.modelName),table:safeName(error.meta?.table),column:safeName(error.meta?.column),report:error.report},null,2));process.exitCode=1;}
 finally{await db.$disconnect();}
}
if(require.main===module)main().catch(error=>{console.error(/^[A-Z0-9_]+$/.test(error.message)?error.message:'SETUP_CONFIGURATION_ERROR');process.exitCode=1;});
module.exports={run,applyChanges,repair,summary};
