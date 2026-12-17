import {readReadiness,visitCommand} from "../features/hub-live/visit-readiness";
import {directionsUrl} from "../shared/directions";
import {searchController,vietnamLookup} from "../features/shop/create-order/address-provider";

function sample(final=false,arrived=false) {
  const visit = {stopId:"s/1",stopIds:["s/1"],locationId:"hub",isFinal:final};
  const stops = [{id:visit.stopId,locationId:"hub",sequence:1,arrivedAt:arrived?"time":null,
    departedAt:null,stopType:final?"DEPOT_END":"DELIVERY"}];
  const base = {reasonCode:null,message:null};
  const dto = {arrivalReadiness:{visit,canArrive:!arrived,...base},departureReadiness:{visit,canDepart:arrived&&!final,...base},
    finishReadiness:{canFinish:arrived&&final,...base}};
  return {dto,stops};
}
test.each([[false,false,"arrive"],[true,false,"arrive"],[false,true,"depart"],[true,true,null]] as const)(
  "final=%s arrived=%s gives %s", (final, arrived, expected)=>{
    const {dto,stops} = sample(final,arrived);
    const gate = readReadiness(dto,stops);
    expect(gate.canFinish).toBe(final&&arrived);
    expect(gate.action).toBe(expected);
    if(expected) expect(visitCommand("trip",9,gate,"key")).toEqual({key:"key",method:"POST",body:'{"version":9}',
      path:"/hub/driver/assignments/trip/visits/s%2F1/"+expected});
    else expect(()=>visitCommand("trip",9,gate,"key")).toThrow();
  });
test("rejects missing readiness, forged anchors, final depart and incompatible snapshots",()=>{
  const {dto,stops}=sample(true,true);
  for(const invalid of [{}, {...dto,arrivalReadiness:null},{...dto,departureReadiness:{...dto.departureReadiness,canDepart:true}}]){
    expect(readReadiness(invalid,stops)).toMatchObject({action:null,canFinish:false});
  }
  expect(readReadiness(dto,[]).canFinish).toBe(false);
  expect(readReadiness({...dto,finishReadiness:{canFinish:false,message:"Chưa bàn giao",reasonCode:"WAIT"}},stops).reason).toBe("Chưa bàn giao");
});
test("directions only encode coordinates",()=>{
  expect(directionsUrl({latitude:10,longitude:106})).toContain("destination=10%2C106&travelmode=driving");
  for(const latitude of [91,NaN,Infinity]) expect(directionsUrl({latitude,longitude:106})).toBeUndefined();
});
test("private lookup is isolated per side, debounced and late results ignored",async()=>{
  jest.useFakeTimers();
  try {
    const sender=searchController(),buyer=searchController();
    const point={latitude:10,longitude:106,label:"QA"};
    const provider=vietnamLookup(async()=>[point,{latitude:99,longitude:1,label:"invalid"}]);
    const apply=jest.fn(), fail=jest.fn();
    let resolve!:(rows:typeof point[])=>void;
    sender.schedule(()=>new Promise(done=>{resolve=done;}),apply,fail);
    await jest.advanceTimersByTimeAsync(400);
    buyer.schedule(signal=>provider.forward("buyer",signal),apply,fail);
    sender.schedule(signal=>provider.reverse(point,signal),apply,fail);
    resolve([]);
    await jest.advanceTimersByTimeAsync(399);
    expect(apply).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(apply.mock.calls).toEqual([[[point]],[[point]]]);
    expect(fail).not.toHaveBeenCalled();
  } finally {jest.useRealTimers();}
});
