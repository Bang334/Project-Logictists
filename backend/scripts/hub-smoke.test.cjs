const {test}=require('node:test');const assert=require('node:assert/strict');
const {commandKey,validateCandidate,checkLocalApi}=require('./hub-smoke.cjs');
test('command retries have stable valid UUID keys and separate stages',()=>{
 const key=commandKey('fixture-run','create');assert.match(key,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/);
 assert.equal(key,commandKey('fixture-run','create'));assert.notEqual(key,commandKey('fixture-run','confirm'));
});
function candidate(){return {result:{status:'SUCCESS',unassigned_orders:[],routes:[{route_id:'r',stops:[{order_id:'o',stop_type:'PICKUP'},{order_id:'o',stop_type:'DELIVERY'}],spatial_validation:{is_valid:true,demo_stacking:{max_tiers:3},step_states:[{}]}}]}};}
test('job success does not pass smoke when the demo order is unserved',()=>{
 const result=candidate();result.result.unassigned_orders=[{order_id:'o'}];assert.throws(()=>validateCandidate(result,'o'),/DEMO_ORDER_NOT_SERVED/);
 assert.throws(()=>validateCandidate(candidate(),'another-order'),/DEMO_ORDER_NOT_SERVED/);
});
test('requires a valid spatial proof and explicitly enabled 3D policy',()=>{
 const result=candidate();assert.equal(validateCandidate(result,'o').stackingEnabled,true);
 result.result.routes[0].spatial_validation.is_valid=false;assert.throws(()=>validateCandidate(result,'o'),/SPATIAL_VALIDATION/);
 result.result.routes[0].spatial_validation.is_valid=true;result.result.routes[0].spatial_validation.demo_stacking=null;assert.throws(()=>validateCandidate(result,'o'),/THREE_DIMENSIONAL/);
});
test('health diagnostics distinguish refused local ports without leaking raw errors',async()=>{
 const failure=Object.assign(new Error('private provider details'),{cause:{errors:[{code:'ECONNREFUSED'},{code:'ECONNREFUSED'}]}});
 await assert.rejects(checkLocalApi(new URL('http://localhost:4000'),async()=>{throw failure;}),error=>{
  assert.equal(error.message,'LOCAL_API_CONNECTION_FAILED');assert.equal(error.stage,'API_HEALTH');
  assert.equal(error.apiOrigin,'http://localhost:4000');assert.deepEqual(error.networkCodes,['ECONNREFUSED']);
  assert.ok(!JSON.stringify(error).includes('private provider'));return true;
 });
});
test('health diagnostics distinguish database readiness from a missing API path',async()=>{
 for(const [status,message] of [[503,'BACKEND_DATABASE_NOT_READY'],[404,'BACKEND_HEALTH_HTTP_ERROR']]){
  await assert.rejects(checkLocalApi(new URL('http://127.0.0.1:4000'),async()=>({ok:false,status})),error=>error.message===message&&error.httpStatus===status);
 }
 await checkLocalApi(new URL('http://127.0.0.1:4000'),async()=>({ok:true,status:200}));
});
