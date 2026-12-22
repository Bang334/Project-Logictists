import { betweenHubs, deviceGap, guidance, readGpsHealth } from "../features/hub-live/gps-gap";

const now = Date.parse("2026-12-18T10:30:00Z");
const ago = (s: number) => new Date(now - s*1000).toISOString();
const s = { measured: now, confirmed: now-300000, received: now, pending: 3, rejected: 0 };
test("local reminder uses ACKed measurement, never receipt time or pending fixes",()=>{
  expect(deviceGap(now-600000,now,s)).toContain("5 phút");
  expect(deviceGap(now-600000,now,s,ago(10))).toBeUndefined();
  expect(deviceGap(now-299000,now,s)).toBeUndefined();
  expect(deviceGap(undefined,now,s)).toBeUndefined();
  expect(deviceGap(now-600000,now,undefined)).toBeUndefined();
});
test("only advise for a verified leg, reset when principal changes",()=>{
  const a = {sequence:1,status:"COMPLETED",locationId:"a",arrivedAt:ago(900),departedAt:ago(700)};
  const b = {sequence:2,status:"PENDING",locationId:"b",arrivedAt:null,departedAt:null};
  expect(betweenHubs([b,a],ago(60))).toBe(now-60000);
  expect(betweenHubs([a,b],null,ago(850))).toBe(now-700000);
  expect(betweenHubs([a,b],ago(60),ago(850))).toBe(now-60000);
  expect(betweenHubs([{...a,departedAt:null},b],null,ago(850))).toBeUndefined();
  expect(betweenHubs([a,{...b,arrivedAt:ago(1)}],ago(800))).toBeUndefined();
  expect(betweenHubs([a,{...b,locationId:"a"}],ago(800))).toBeUndefined();
});
test("older servers and invalid payloads cannot generate server alerts",()=>{
  const h={level:"WARNING",ageSec:300,asOf:ago(0),lastMeasuredAt:null};
  expect(readGpsHealth(h)?.message).toContain("5 phút");
  expect(readGpsHealth({...h,ageSec:600,level:"HIGH"})?.high).toBe(true);
  for(const input of [undefined,{}, {...h,ageSec:299},{...h,level:"OK"},{...h,lastMeasuredAt:ago(-10)}])
    expect(readGpsHealth(input)?.message).toBeUndefined();
});
test("guidance distinguishes permission, expiration, pending and stationary",()=>{
  expect(guidance(true,"DENIED",0,false)).toContain("phiên");
  expect(guidance(false,"DENIED",0,false)).toContain("quyền");
  expect(guidance(false,"SERVICES_DISABLED",0,false)).toContain("dịch vụ");
  expect(guidance(false,"FOREGROUND",1,true)).toContain("mạng");
  expect(guidance(false,"FOREGROUND",0,true)).toContain("đứng yên");
});

test("an open HIGH survives delayed backfill, actual rest disables alerts",()=>{
  const asOf=ago(0);
  expect(readGpsHealth({asOf,alertId:"a",version:3,level:"HIGH",ageSec:180,lastMeasuredAt:ago(180)})?.high).toBe(true);
  expect(readGpsHealth({asOf,level:"INACTIVE"})?.disabled).toBe(true);
});
