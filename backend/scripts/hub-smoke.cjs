const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createInterface}=require('node:readline');
const {Writable}=require('node:stream');
function commandKey(runKey,stage){const s=createHash('sha256').update(runKey+':'+stage).digest('hex').slice(0,32);return s.slice(0,8)+'-'+s.slice(8,12)+'-4'+s.slice(13,16)+'-8'+s.slice(17,20)+'-'+s.slice(20);}
function validateCandidate(candidate,orderId){
 const result=candidate?.result;
 if(!result||!['SUCCESS','PARTIAL'].includes(result.status)||!Array.isArray(result.routes))throw new Error('INVALID_OPTIMIZER_CANDIDATE');
 const route=result.routes.find(r=>Array.isArray(r.stops)&&r.stops.some(s=>s.order_id===orderId&&s.stop_type==='PICKUP')&&r.stops.some(s=>s.order_id===orderId&&s.stop_type==='DELIVERY'));
 if(!route||result.unassigned_orders?.some(o=>o.order_id===orderId))throw new Error('DEMO_ORDER_NOT_SERVED_BY_OPTIMIZER');
 if(!route.spatial_validation?.is_valid||!Array.isArray(route.spatial_validation.step_states)||!route.spatial_validation.step_states.length)throw new Error('SPATIAL_VALIDATION_PROOF_MISSING');
 if(!route.spatial_validation.demo_stacking)throw new Error('THREE_DIMENSIONAL_STACKING_NOT_ENABLED');
 return {routeId:route.route_id,spatialValidation:'VALID_SERVER_RESULT',stackingEnabled:true};
}
async function password(){
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw new Error('INTERACTIVE_TERMINAL_REQUIRED_FOR_PASSWORD');
 const output=new Writable({write(_chunk,_encoding,next){next();}}),rl=createInterface({input:process.stdin,output,terminal:true});
 process.stdout.write('Mat khau Admin TMS (an ky tu, khong gui vao chat): ');
 try{return await new Promise(resolve=>rl.question('',answer=>{process.stdout.write('\n');resolve(answer);}));}finally{rl.close();}
}
async function checkLocalApi(base,request=fetch){
 let response;
 try{response=await request(new URL('/health/ready',base),{signal:AbortSignal.timeout(10000)});}
 catch(error){
  const codes=new Set();
  function collect(value){
   if(!value||typeof value!=='object')return;
   if(typeof value.code==='string'&&/^[A-Z][A-Z0-9_]{1,60}$/.test(value.code))codes.add(value.code);
   if(Array.isArray(value.errors))for(const child of value.errors)collect(child);
  }
  collect(error.cause);if(error.name==='TimeoutError')codes.add('TIMEOUT');
  throw Object.assign(new Error('LOCAL_API_CONNECTION_FAILED'),{stage:'API_HEALTH',apiOrigin:base.origin,networkCodes:[...codes]});
 }
 if(!response.ok)throw Object.assign(new Error(response.status===503?'BACKEND_DATABASE_NOT_READY':'BACKEND_HEALTH_HTTP_ERROR'),{stage:'API_HEALTH',apiOrigin:base.origin,httpStatus:response.status});
}
async function smoke({base,username,secret,runKey,optimize=false,request=fetch,progress=console.log}){
 let token,stage='HEALTH';
 async function call(endpoint,{method='GET',body,key}={}){
  const response=await request(base+endpoint,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
  const data=await response.json();
  if(!response.ok)throw Object.assign(new Error('HTTP_REQUEST_FAILED'),{stage,httpStatus:response.status,apiCode:typeof data.code==='string'?data.code:undefined});
  return data;
 }
 const post=(endpoint,body,name)=>call(endpoint,{method:'POST',body,key:commandKey(runKey,name)});
 try{
  await call('/health/ready');stage='LOGIN';const login=await call('/auth/login',{method:'POST',body:{username,password:secret}});token=login.accessToken;
  if(typeof token!=='string')throw new Error('LOGIN_TOKEN_MISSING');
  stage='NETWORK';let source,destination;
  for(let page=1;page<=100;page++){
   const result=await call('/warehouses/network?page='+page+'&pageSize=100');
   if(!Array.isArray(result.items)||!Number.isSafeInteger(result.total))throw new Error('INVALID_NETWORK_RESPONSE');
   source??=result.items.find(w=>w.code==='WH-SGN-01');destination??=result.items.find(w=>w.code==='WH-LDG-01');
   if(source&&destination)break;if(page*100>=result.total)break;
  }
  if(!source||!destination)throw new Error('PILOT_WAREHOUSE_MISSING');
  // Customer lookup is branch-scoped, paginated, and uses a dedicated DEMO code.
  const choices=await call('/customers/lookup?branchId='+source.managingBranchId+'&search=DEMO-HUB-CUSTOMER&page=1&pageSize=25');
  const customer=choices.items?.find(c=>c.code==='DEMO-HUB-CUSTOMER');if(!customer)throw new Error('RUN_SETUP_BEFORE_SMOKE');
  stage='CREATE_DEMO_ORDER';let order=await post('/hub/orders',{
   customerId:customer.id,sourceLocationId:source.id,destinationLocationId:destination.id,
   sender:{name:'[DEMO] Kho gui',phone:'0000000000'},recipient:{name:'[DEMO] Kho nhan',phone:'0000000000'},
   pickupServiceDurationMinutes:10,deliveryServiceDurationMinutes:10,notes:'[DEMO ONLY] hub-smoke '+runKey,
   items:[{description:'[DEMO] Hai kien thu nghiem',packageType:'CARTON',packages:[0,1].map(()=>({lengthMm:400,widthMm:300,heightMm:200,weightG:'1000',cargoKind:'STANDARD',allowUpperTier:true,noTopLoadRequested:false}))}],
  },'create');
  stage='SUBMIT';order=await post('/hub/orders/'+order.id+'/submit',{version:order.version},'submit');
  stage='REVIEW';order=await post('/hub/orders/'+order.id+'/review',{version:order.version,decision:'APPROVED'},'review');
  stage='CONFIRM_SERVICE';order=await post('/hub/orders/'+order.id+'/confirm-service',{version:order.version,acceptedProtectionFeeVnd:0},'confirm');
  if(order.items.flatMap(i=>i.packages).some(p=>p.status!=='DRAFT'))throw new Error('SERVICE_CONFIRMATION_INCORRECTLY_CHANGED_PACKAGE_STATUS');
  stage='WAREHOUSE_RECEIPT';let receipt=await post('/warehouses/'+source.id+'/receipts',{
   receiptType:'FROM_SHIPPER',handedOverByName:'[DEMO] hub-smoke',notes:'[DEMO ONLY] Simulated measurements; not real cargo',
   items:order.items.flatMap(i=>i.packages).map(p=>({packageId:p.id,result:'RECEIVED',condition:'GOOD',measuredLengthMm:400,measuredWidthMm:300,measuredHeightMm:200,measuredWeightG:'1000'})),
  },'receipt');
  receipt=await post('/warehouses/'+source.id+'/receipts/'+receipt.id+'/confirm',{version:receipt.version},'receive');
  stage='RELOAD';const reloaded=await call('/hub/orders/'+order.id);
  if(reloaded.status!=='CONFIRMED'||reloaded.items.flatMap(i=>i.packages).some(p=>p.status!=='READY'))throw new Error('RELOAD_DID_NOT_PRESERVE_READY_PACKAGES');
  const report={runKey,orderId:order.id,orderNumber:order.orderNumber,receiptId:receipt.id,receiptStatus:receipt.status,packagesReady:reloaded.items.flatMap(i=>i.packages).length,basicWorkflow:'PASSED_REAL_HTTP_AND_DATABASE',optimizer:'NOT_REQUESTED'};
  progress('Don DEMO va phieu kho da luu, tai lai thay kien READY.');
  if(optimize){
   stage='OPTIMIZER_CREATE';const job=await call('/trips/automatic-optimization',{method:'POST',body:{idempotencyKey:commandKey(runKey,'optimizer'),branchId:source.managingBranchId,transportMode:'HUB_TO_HUB',searchBudgetSeconds:30}});
   if(typeof job.id!=='string')throw new Error('OPTIMIZER_JOB_ID_MISSING');progress('Optimization job: '+job.id);
   const deadline=Date.now()+6*60000;let current=job;
   while(Date.now()<deadline){
    if(['SUCCEEDED','APPLIED','FAILED','CANCELLED'].includes(current.status))break;
    await new Promise(resolve=>setTimeout(resolve,2000));stage='OPTIMIZER_POLL';current=await call('/trips/automatic-optimization/jobs/'+job.id);
   }
   report.optimizer=current.status;report.optimizationJobId=job.id;report.optimizerErrorCode=current.errorCode??null;
   report.candidateCount=Array.isArray(current.candidates)?current.candidates.length:0;
   if(!['SUCCEEDED','APPLIED'].includes(current.status))throw Object.assign(new Error('OPTIMIZER_NOT_SUCCESSFUL'),{report});
   const feasible=current.candidates?.find(c=>c.feasibilityStatus==='FEASIBLE');
   if(!feasible)throw Object.assign(new Error('NO_FEASIBLE_OPTIMIZER_CANDIDATE'),{report});
   stage='OPTIMIZER_CANDIDATE_VALIDATION';const detail=await call('/trips/automatic-optimization/jobs/'+job.id+'/candidates/'+feasible.candidateNumber);
   Object.assign(report,validateCandidate(detail,order.id));
   // No automatic apply, approve, publish or artificial execution of the trip.
   report.plannerReviewRequired=true;
  }
  return report;
 }catch(error){error.stage??=stage;error.runKey=runKey;throw error;}
 finally{if(token)try{await call('/auth/logout',{method:'POST'});}catch{progress('CANH BAO: khong dang xuat duoc phien kiem thu; ket qua nghiep vu da ghi nhan giu nguyen.');}}
}
async function main(){
 require('dotenv').config({path:path.resolve(__dirname,'../.env'),quiet:true});
 const args=process.argv.slice(2),value=flag=>{const i=args.indexOf(flag);return i<0?undefined:args[i+1];};
 const runKey=value('--run-key')??randomUUID();if(!/^[a-f0-9-]{36}$/i.test(runKey))throw new Error('INVALID_RUN_KEY');
 const base=new URL(process.env.HUB_SMOKE_API_URL??'http://127.0.0.1:4000');
 if(!['http:','https:'].includes(base.protocol)||!['localhost','127.0.0.1','[::1]'].includes(base.hostname)||base.username||base.password)throw new Error('LOCAL_API_URL_REQUIRED');
 console.log('Run key (giu lai de retry): '+runKey);
 try{await checkLocalApi(base);}catch(error){error.runKey=runKey;throw error;}
 const secret=await password();
 try{console.log(JSON.stringify(await smoke({base:base.origin,username:value('--actor')??'admin',secret,runKey,optimize:args.includes('--optimize')}),null,2));}
 catch(error){console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(error.message)?error.message:'SMOKE_OPERATION_FAILED',stage:error.stage,httpStatus:error.httpStatus,apiCode:error.apiCode,runKey:error.runKey,report:error.report},null,2));process.exitCode=1;}
}
if(require.main===module)main().catch(error=>{console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(error.message)?error.message:'SMOKE_CONFIGURATION_OR_CONNECTION_FAILED',stage:error.stage,apiOrigin:error.apiOrigin,httpStatus:error.httpStatus,networkCodes:error.networkCodes,runKey:error.runKey},null,2));process.exitCode=1;});
module.exports={smoke,commandKey,validateCandidate,checkLocalApi};
