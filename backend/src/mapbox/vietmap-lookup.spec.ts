import { Test } from '@nestjs/testing';
import { RoutingController } from './routing.controller';
import { MapboxService } from './mapbox.service';
import { VietmapLookup } from './vietmap-lookup';

const query = {action:'suggest',query:'Chợ Bến Thành',consent:true};
const example = {display:'Chợ Bến Thành, TP.HCM',lat:10.772,lng:106.698,ref_id:'auto:synthetic'};
const env = process.env;
const realFetch = global.fetch;
const lookup = () => new VietmapLookup();
beforeEach(()=>{
  process.env = {...env,TMS_VIETMAP_ENABLED:'true',TMS_VIETMAP_DATA_APPROVED:'true',VIETMAP_API_KEY:'synthetic'};
});
afterEach(()=>{process.env=env;global.fetch=realFetch;jest.useRealTimers();});
test('HTTP customer scope, isolated handles, consent and reverse pin precision',async()=>{
  const module = await Test.createTestingModule({controllers:[RoutingController],providers:[{provide:MapboxService,useValue:{}}]}).compile();
  const app=module.createNestApplication({logger:false});
  app.use((req:any,_res:any,next:any)=>{req.user={id:req.headers.actor,role:req.headers.role};next();});
  await app.listen(0,'127.0.0.1');
  try {
    const url=await app.getUrl()+'/routing/shop-address';
    const post=(body:object,actor='qa',role='CUSTOMER')=>realFetch(url,{method:'POST',headers:{actor,role,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const upstream=jest.fn(async (path:any)=>new Response(JSON.stringify(String(path).includes('/place/') ? example:[example])));
    global.fetch=upstream;
    expect((await post(query,'qa','DRIVER')).status).toBe(403);
    expect((await post({...query,consent:false})).status).toBe(400);
    expect((await post({...query,phone:'not allowed'})).status).toBe(400);
    process.env.TMS_VIETMAP_DATA_APPROVED='false';
    expect((await post(query)).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
    process.env.TMS_VIETMAP_DATA_APPROVED='true';
    const response=await post(query);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const [row]=await response.json();
    expect(row).toEqual({label:example.display,handle:expect.any(String)});
    const place={action:'place',handle:row.handle,consent:true};
    expect((await post(place,'other')).status).toBe(400);
    expect(await (await post(place)).json()).toEqual([{label:example.display,latitude:example.lat,longitude:example.lng}]);
    const pin={latitude:10.772134,longitude:106.69832};
    expect(await (await post({action:'reverse',...pin,consent:true})).json()).toEqual([{label:example.display,...pin}]);
    expect(upstream.mock.calls.map(([path])=>new URL(path).pathname)).toEqual(['/api/autocomplete/v4','/api/place/v4','/api/reverse/v4']);
  } finally {await app.close();}
});
test('redacts upstream errors, rate limits, rejects invalid coordinates',async()=>{
  global.fetch=jest.fn().mockRejectedValue(new Error('secret'));
  const v=lookup();
  await expect(v.lookup('qa',{action:'reverse',latitude:100,longitude:106,consent:true})).rejects.toMatchObject({status:400});
  for(let n=0;n<20;n++) await expect(v.lookup('qa',query)).rejects.toThrow('LOOKUP_UNAVAILABLE');
  await expect(v.lookup('qa',query)).rejects.toMatchObject({status:429});
});
test('timeout aborts provider',async()=>{
  jest.useFakeTimers();
  global.fetch=jest.fn((_url,init)=>new Promise<Response>((_,reject)=>init!.signal!.addEventListener('abort',()=>reject(Error()))));
  const result=expect(lookup().lookup('qa',query)).rejects.toMatchObject({status:503});
  await jest.advanceTimersByTimeAsync(4500);
  await result;
});
