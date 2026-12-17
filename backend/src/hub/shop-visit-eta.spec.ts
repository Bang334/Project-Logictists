import axios from 'axios';
import { Prisma } from '@prisma/client';
import { readShopLiveTrips, predictShopArrivals, presentShopLiveTrips, estimatedLegRestSeconds } from './shop-live-tracking';
import { acceptedReceipt, remainingService, visitWork } from './shop-visit-eta';
import { groupWarehouseVisits } from './warehouse-visits';
import { driverRestEventTypes } from '../trips/trip-timeline';

jest.mock('../hub-driver/published-plan', () => ({
  readDriverPublishedPlan: async (tx: { plan: unknown }) => tx.plan,
}));
const now = new Date('2026-01-01T07:50:00Z');
const at = (sec: number) => new Date(+now + sec * 1000);
const original = process.env.VALHALLA_URL;
beforeEach(() => { process.env.VALHALLA_URL = 'http://localhost:18021'; });
afterEach(() => {
  jest.restoreAllMocks();
  if (original === undefined) delete process.env.VALHALLA_URL;
  else process.env.VALHALLA_URL = original;
});
function fixture(names: string[], id = 'test') {
  const stops = names.map((locationId, i) => {
    const packageId = id + i;
    return { id: packageId, sequence: i + 1, stopType:'DELIVERY', locationId,
      latitude: 10 + locationId.charCodeAt(0) / 100, longitude:106, status:'PENDING',
      actualArrivalTime: null as Date | null, actualDepartureTime: null as Date | null,
      plannedArrivalTime:at(600+i*300), plannedDepartureTime:at(900+i*300),
      tasks: [{id:packageId, action:'UNLOAD',orderId:'o',packageId, actualQuantity:null as number | null, plannedQuantity:1,
        allocation:{id:packageId,tripId:id,packageId,releasedAt:null as Date | null},
        orderStop:{id:packageId, locationId, serviceDurationMinutes:5, windowBasis:'SERVICE_START', windowStart:null as Date | null}}] };
  });
  const timeline = stops.map(s => ({type:'SERVICE',sequence:s.sequence,legAfterSequence:s.sequence-1,stopSequence:s.sequence,
    startAt:s.plannedArrivalTime.toISOString(),endAt:s.plannedDepartureTime.toISOString(),durationSec:300}));
  const planningSnapshot = {timelineRevision:2,timeline,restBreaks:[] as {startAt:string;endAt:string;durationSec:number;reason:string;legAfterSequence:number}[]};
  const trip = {id,version:1,approvedPlanVersion:1,plannedStartTime:now,planningSnapshot,
    currentPackages:stops.map(s=>({id:s.id})),stops};
  const gps = {id:'gps',executionSessionId:'ex',accuracyM:new Prisma.Decimal(8) as Prisma.Decimal | null,latitude:10,longitude:106,measuredAt:at(-10),receivedAt:at(-1),executionSession:{assignmentId:'a'}};
  const events: {id:string;payload:{plannedStartAt:string};occurredAt:Date;eventType:string}[] = [];
  const plan = {id:'plan',revision:1,route:true,steps:stops.map(s=>({taskIds:[s.id]}))};
  const tx = {trip:{findMany: async()=>[trip]},gpsEvent:{findFirst:async()=>gps},executionEvent:{findMany:async()=>events},plan};
  return { trip, gps, plan, events, stops, read:()=>readShopLiveTrips(tx as never,'o',now) };
}
function travel(...seconds:number[]) {
  return jest.spyOn(axios,'post').mockResolvedValue({data:{trip:{legs:seconds.map(time=>({summary:{time}}))}}});
}
async function last(f:ReturnType<typeof fixture>) {
  const trips=await f.read();
  return presentShopLiveTrips(trips,now,await predictShopArrivals(trips,now)).trips[0].arrivals.at(-1)!;
}

it('T01 T23 T24 one destination retains the legacy stop shape and UNKNOWN without a deadline',async()=>{
  travel(600);
  expect(await last(fixture(['A']))).toMatchObject({plannedAt:at(600),actualAt:null,predictedAt:at(600),
    predictedWarehouseArrivalAt:at(600),predictedHandlingAt:at(600),deadlineAt:null,risk:'UNKNOWN',predictionSource:'VALHALLA_PUBLISHED_PLAN'});
});
it('T02 T04 A-B-A is three visits and charges each intermediate service once',async()=>{
  travel(60,120,180);
  const f=fixture(['A','B','A']);
  expect(groupWarehouseVisits(f.stops)).toHaveLength(3);
  expect((await last(f)).predictedWarehouseArrivalAt).toEqual(at(960));
});
it('T03 T27 T28 one route leg, different stop and visit times, no receipt from an estimate',async()=>{
  const post=travel(600);
  const f=fixture(['A','A','A','A','A']);
  const row=await last(f);
  expect(post).toHaveBeenCalledTimes(1);
  expect(row).toMatchObject({predictedWarehouseArrivalAt:at(600),predictedHandlingAt:at(1800),predictedAt:at(1800),
    plannedWarehouseArrivalAt:at(600),actualWarehouseArrivalAt:null,actualAt:null});
  expect(row).not.toHaveProperty('acceptedAt');
  const item={packageId:'p',result:'RECEIVED',receipt:{status:'CONFIRMED',receiptType:'FROM_TRIP',locationId:'A',receivedAt:at(2100),tripStopId:'s'}};
  expect(acceptedReceipt('p','t','A',item)?.acceptedAt).toEqual(at(2100));
  expect(acceptedReceipt('other','t','A',item)).toBeNull();
  expect(acceptedReceipt('p','t','A',{...item,result:'REJECTED'})).toBeNull();
});
it('uses the published duration rather than minutes per package, and rejects ambiguous work',async()=>{
  travel(600);
  const f=fixture(['A','A']);
  f.stops[0].tasks[0].orderStop.serviceDurationMinutes=15;
  expect((await last(f)).predictedHandlingAt).toEqual(at(900));
  f.stops[0].tasks[0].action='LOAD';
  expect(await last(f)).toMatchObject({predictedWarehouseArrivalAt:at(600),predictedHandlingAt:null,
    predictedAt:null,handlingUnavailableReason:'SERVICE_ORDER_UNVERIFIED'});
  expect(visitWork(f.stops,null)).toBeNull();
});
it('T05 T06 T07 excludes departed work and does not infer partial service or departure',async()=>{
  travel(600);
  const f=fixture(['A','B']);
  const s=f.stops[0];
  s.actualArrivalTime=at(-200);s.status='ARRIVED';
  expect(remainingService(s,null)).toBeNull();
  s.tasks[0].actualQuantity=0;
  expect(await last(f)).toMatchObject({predictedWarehouseArrivalAt:null,predictionUnavailableReason:'EXECUTION_PROGRESS_UNCERTAIN'});
  s.status='COMPLETED';s.tasks[0].actualQuantity=1;
  expect(remainingService(s,null)?.seconds).toBe(0);
  expect((await last(f)).predictedWarehouseArrivalAt).toBeNull();
  s.actualDepartureTime=at(-20);
  expect((await last(f)).predictedWarehouseArrivalAt).toEqual(at(600));
});
it('T08 T09 partial arrival resolves the visit without predicting arrival again',async()=>{
  const post=travel(60);
  const f=fixture(['A','A']);
  f.stops[0].actualArrivalTime=at(-12);f.stops[0].status='ARRIVED';
  expect(await last(f)).toMatchObject({actualWarehouseArrivalAt:at(-12),actualAt:null,predictedAt:null,
    predictedWarehouseArrivalAt:null,predictedHandlingAt:null,handlingUnavailableReason:'SERVICE_PROGRESS_UNKNOWN'});
  expect(post).not.toHaveBeenCalled();
});
it('T10 window waits only up to its start, not before warehouse arrival',async()=>{
  travel(60,60);
  const f=fixture(['A','B']);
  f.stops[0].tasks[0].orderStop.windowStart=at(180);
  f.stops[1].tasks[0].orderStop.windowStart=at(1200);
  expect(await last(f)).toMatchObject({predictedWarehouseArrivalAt:at(540),predictedAt:at(540),predictedHandlingAt:at(1200)});
});
it('T11 T12 T13 delay shifts the active leg, observed rest is not added twice',async()=>{
  travel(120);
  const f=fixture(['A','B']);
  const s=f.stops[0];
  s.status='COMPLETED'; s.actualDepartureTime=at(-300); s.plannedDepartureTime=at(-11100);
  const rest={legAfterSequence:1,reason:'DAILY_LIMIT' as const,startAt:at(-11000).toISOString(),endAt:at(-10700).toISOString(),durationSec:300};
  f.trip.planningSnapshot.restBreaks.push(rest);
  expect((await last(f)).predictedAt).toEqual(at(220));
  f.events.push(...driverRestEventTypes.map((eventType,i)=>({id:String(i),eventType,occurredAt:at(i?0:-300),payload:{plannedStartAt:rest.startAt}})));
  expect((await last(f)).predictedAt).toEqual(at(120));
  expect(estimatedLegRestSeconds([rest],at(-11100),now,now,null)).toBe(300);
  expect(estimatedLegRestSeconds([rest],at(-11100),now,now,null,
    new Map([[rest.startAt,{startAt:at(-100),endAt:at(-10)}]]))).toBe(0);
  expect(estimatedLegRestSeconds([rest],at(-11100),now,now,null,
    new Map([[rest.startAt,{startAt:at(-100)}]]))).toBe(200);
});
it('T21 ignores forecasts after revision, allocation or execution changes',async()=>{
  travel(600);
  const f=fixture(['A']);
  const predictions=await predictShopArrivals(await f.read(),now);
  expect(predictions.get('test')?.warehouse?.size).toBe(1);
  for(const change of [()=>f.plan.revision++,()=>f.stops[0].tasks[0].allocation.id='new',()=>f.gps.executionSessionId='other']){
    change();
    expect(presentShopLiveTrips(await f.read(),now,predictions).trips[0].arrivals[0]).toMatchObject({
      predictedWarehouseArrivalAt:null,predictedHandlingAt:null,predictedAt:null});
    f.plan.revision=1;f.stops[0].tasks[0].allocation.id=f.stops[0].id;
  }
});
it('T22 keeps split destinations scoped and ignores released, foreign and unrelated tasks',async()=>{
  travel(600);
  const a=fixture(['A'],'one'),b=fixture(['B'],'two');
  const trips=[...await a.read(),...await b.read()];
  const live=presentShopLiveTrips(trips,now,await predictShopArrivals(trips,now));
  expect(live.trips.map(t=>t.arrivals[0].packageIds)).toEqual([['one0'],['two0']]);
  const task=a.stops[0].tasks[0];
  task.allocation.releasedAt=now;
  expect((await a.read())[0].arrivals).toHaveLength(0);
  task.allocation.releasedAt=null;task.allocation.tripId='other';
  expect((await a.read())[0].arrivals).toHaveLength(0);
  task.allocation.tripId='one';task.orderId='foreign';
  expect((await a.read())[0].arrivals).toHaveLength(0);
});
it('T26 arrival crosses midnight in UTC+7',async()=>{
  travel(33060);
  expect((await last(fixture(['A']))).predictedWarehouseArrivalAt?.toISOString()).toBe('2026-01-01T17:01:00.000Z');
});
it('projects a stationary fresh sample after late departure with 2060s of published work before the target', async () => {
  const post = travel(600);
  const f = fixture(['S', 'A', 'A', 'A', 'A', 'A'], 'stationary');
  Object.assign(f.gps, { speedKph: 0 });
  const source = f.stops[0];
  Object.assign(source, { status: 'COMPLETED', plannedDepartureTime: at(-42000), actualDepartureTime: at(-90) });
  let cursor = -36000;
  for (const [i, durationSec] of [300, 944, 344, 343, 429, 364].entries()) {
    const start = at(cursor);
    cursor += durationSec;
    Object.assign(f.trip.planningSnapshot.timeline[i], {
      startAt: start.toISOString(), endAt: at(cursor).toISOString(), durationSec,
    });
    Object.assign(f.stops[i], { plannedArrivalTime: start, plannedDepartureTime: at(cursor) });
  }
  const row = await last(f);
  expect(post).toHaveBeenCalledTimes(1);
  expect(row).toMatchObject({ predictedWarehouseArrivalAt: at(600), predictedHandlingAt: at(2660),
    predictedAt: at(2660), actualAt: null, deadlineAt: null, risk: 'UNKNOWN' });
});

it('Q14 keeps a relay receipt on its original trip when the next leg has a poor fix', async () => {
  const post = travel(600);
  const prior = fixture(['A'], 'previous');
  const next = fixture(['B'], 'current');
  const packageId = prior.trip.currentPackages[0].id;
  next.trip.currentPackages[0].id = packageId;
  next.stops[0].tasks[0].packageId = packageId;
  next.stops[0].tasks[0].allocation.packageId = packageId;
  next.gps.accuracyM = new Prisma.Decimal(100);
  const item = { packageId, result: 'RECEIVED', receipt: { status: 'CONFIRMED', receiptType: 'FROM_TRIP',
    locationId: 'A', receivedAt: at(-90), tripStopId: prior.stops[0].id } };
  expect(acceptedReceipt(packageId, prior.trip.id, 'A', item)).toEqual({
    tripId: 'previous', stopId: prior.stops[0].id, acceptedAt: at(-90),
  });
  expect(acceptedReceipt(packageId, next.trip.id, 'B', item)).toBeNull();
  const trips = await next.read();
  const live = presentShopLiveTrips(trips, now, await predictShopArrivals(trips, now));
  expect(live.trips).toMatchObject([{ tripId: 'current', packageIds: [packageId], freshness: 'FRESH',
    arrivals: [{ packageIds: [packageId], actualAt: null, predictedAt: null }] }]);
  expect(post).not.toHaveBeenCalled();
});

it('Q10–11 binds accuracy to the latest row and recovers on a newer good fix', async () => {
  const post = travel(600);
  const f = fixture(['A']);
  const [initial] = await f.read();
  expect(initial.etaAccuracyM).toBe(8);
  const result = await predictShopArrivals([initial], now);
  expect(result.get(initial.tripId)?.times.size).toBe(1);
  f.gps.accuracyM = new Prisma.Decimal('50.01');
  const [changed] = await f.read();
  expect(changed.version).not.toBe(initial.version);
  Object.assign(f.gps, { id: 'new', measuredAt: at(-5) });
  const latest = await f.read();
  expect(presentShopLiveTrips(latest, now, result).trips[0].arrivals[0].predictedAt).toBeNull();
  expect((await last(f)).predictedWarehouseArrivalAt).toBeNull();
  f.gps.accuracyM = null;
  expect((await f.read())[0].etaAccuracyM).toBeNull();
  expect((await last(f)).predictedAt).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
  Object.assign(f.gps, { id: 'recovered', measuredAt: at(-1), accuracyM: new Prisma.Decimal(8) });
  expect((await last(f)).predictedAt).toEqual(at(600));
  expect(post).toHaveBeenCalledTimes(2);
});
