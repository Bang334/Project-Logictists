import axios from 'axios';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { GpsBatchDto } from '../hub-driver/gps.boundary';
import { HubDriverService } from '../hub-driver/driver.service';
import { predictShopArrivals, presentShopLiveTrips, readShopLiveTrips, type ShopLiveTrip } from './shop-live-tracking';

const now = new Date('2026-12-15T01:00:00Z');
const base = process.env.VALHALLA_URL;
let testIndex = 0;
beforeEach(() => {
  process.env.VALHALLA_URL = 'http://localhost:' + (8000 + ++testIndex);
});
afterEach(() => {
  jest.restoreAllMocks();
  if (base === undefined) delete process.env.VALHALLA_URL;
  else process.env.VALHALLA_URL = base;
});
function fixture(): ShopLiveTrip {
  return { tripId: 't', version: 'v1', packageIds: ['p'], etaAccuracyM: 8, position: { latitude: 10, longitude: 106, measuredAt: now },
    arrivals: [{ stopId: 's', sequence: 3, packageIds: ['p'], actualAt: null, plannedAt: null, legs: [
      { point: [106.1, 10.1], windowStart: null, serviceMinutes: 5 },
      { point: [107, 11], windowStart: null, serviceMinutes: 15 },
    ] }] };
}
const response = { data: { trip: { legs: [{ summary: { time: 11 } }, { summary: { time: 12 } }] } } };
async function project(trip: ShopLiveTrip) {
  return presentShopLiveTrips([trip], now, await predictShopArrivals([trip], now)).trips[0];
}

it('coalesces identical routes without sharing service, milestones or plan state', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue(response);
  const trip = fixture();
  const second = structuredClone(trip);
  second.arrivals[0].legs![0].serviceMinutes = 2;
  const original = structuredClone(trip);
  const [first, other] = await Promise.all([project(trip), project(second)]);
  expect(first.arrivals[0].predictedAt).toEqual(new Date(+now + 323000));
  expect(other.arrivals[0].predictedAt).toEqual(new Date(+now + 143000));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toEqual({ locations: [{lat:10,lon:106},{lat:10.1,lon:106.1},{lat:11,lon:107}],
    costing: 'auto', costing_options: {auto: {top_speed:100}}, units: 'kilometers' });
  expect(trip).toEqual(original);
});

it.each([[181, 10], [106, -91], [NaN, 10]])('rejects invalid warehouse %s,%s before I/O', async (lon, lat) => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue(response);
  const trip = fixture();
  trip.arrivals[0].legs![0].point = [lon, lat];
  expect((await project(trip)).arrivals[0]).toMatchObject({ predictedAt: null, predictionUnavailableReason: 'INVALID_ROUTING_LOCATION' });
  expect(post).not.toHaveBeenCalled();
});

it.each([[171, 'NO_SUITABLE_EDGE'], [442, 'ROUTE_NOT_FOUND'], [100, 'ROUTING_REQUEST_REJECTED']] as const)(
  'preserves GPS on 400/%i, suppresses identical retries and invalidates on point change or expiry', async (code, reason) => {
    const post = jest.spyOn(axios, 'post').mockRejectedValue({ isAxiosError: true, response: {status: 400, data: {error_code: code}} });
    const trip = fixture();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(+now);
    const predictions = await predictShopArrivals([trip], now);
    expect(await project(trip)).toMatchObject({ freshness: 'FRESH', position: trip.position,
      arrivals: [{ predictedAt: null, predictionSource: null, predictionUnavailableReason: reason }] });
    expect(post).toHaveBeenCalledTimes(1);
    const changed = presentShopLiveTrips([{ ...trip, version: 'v2' }], now, predictions);
    expect(changed.trips[0].arrivals[0]).not.toHaveProperty('predictionUnavailableReason');
    clock.mockReturnValue(+now + 120001);
    await project(trip);
    trip.position!.longitude += 0.001;
    await project(trip);
    expect(post).toHaveBeenCalledTimes(3);
  });

it.each([{code:'ECONNABORTED'}, {isAxiosError:true,response:{status:503}}])('does not cache transient errors %j', async error => {
  const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(error).mockResolvedValue(response);
  expect((await project(fixture())).arrivals[0]).toMatchObject({ predictionUnavailableReason: 'ROUTING_UNAVAILABLE', predictedAt: null });
  expect((await project(fixture())).arrivals[0].predictedAt).not.toBeNull();
  expect(post).toHaveBeenCalledTimes(2);
});

it('retains missing vs stale and excludes expired execution GPS before prediction', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue(response);
  const findFirst = jest.fn().mockResolvedValue(null);
  const tx = {trip:{findMany: async () => [{ id:'t', currentPackages:[], stops:[] }]}, gpsEvent:{findFirst}};
  const [missing] = await readShopLiveTrips(tx as never, null, now, 't');
  expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
    executionSession:expect.objectContaining({ revokedAt:null, expiresAt:{gt:now} }) }),
    orderBy:[{measuredAt:'desc'},{sequence:'desc'},{id:'desc'}] }));
  expect(findFirst.mock.calls[0][0].where).toEqual({ tripId: 't', executionSession: {
    tripId: 't', revokedAt: null, expiresAt: { gt: now },
    authSession: { revokedAt: null, expiresAt: { gt: now }, user: { active: true, role: 'DRIVER' } },
    assignment: { tripId: 't', status: 'ACCEPTED', role: 'PRIMARY', actualEndTime: null },
  } });
  expect(findFirst.mock.calls[0][0].select.accuracyM).toBe(true);
  expect((await project(missing)).freshness).toBe('MISSING');
  const stale = fixture();
  stale.position!.measuredAt = new Date(+now - 120001);
  expect((await project(stale)).freshness).toBe('STALE');
  expect(post).not.toHaveBeenCalled();
});

it('stores a historical sample but guards the vehicle projection against regression', async () => {
  const updateMany = jest.fn();
  const createMany = jest.fn();
  const tx = { vehicle:{updateMany}, trip:{findUniqueOrThrow: async () => ({vehicleId:'v'})},
    gpsEvent:{createMany, findMany: async () => []} };
  const driver = new HubDriverService({$transaction: (fn: (arg: typeof tx) => unknown) => fn(tx)} as never,
    null as never, null as never, null as never, null as never, {observeGpsDeparture:jest.fn()} as never);
  const measuredAt = new Date(+now - 180000);
  Object.assign(driver, {activeLease:async () => ({now,data:{driver:{id:'d'},assignment:{id:'a'}},
    lease:{ startedAt:new Date(+now-200000), expiresAt:new Date(+now+5000), revokedAt:null }})});
  await driver.ingest({id:'u',sessionId:'s'} as never,'t','x',{samples:[
    {sequence:'1',measuredAt:measuredAt.toISOString(),latitude:10,longitude:106}]});
  expect(createMany).toHaveBeenCalled();
  expect(updateMany.mock.calls[0][0].where.OR).toEqual([{lastLocationAt:null},{lastLocationAt:{lt:measuredAt}}]);
});

describe('latest GPS accuracy for ETA only', () => {
  const sample = { sequence: '1', measuredAt: now.toISOString(), latitude: 10, longitude: 106 };
  const validate = (accuracyM: unknown) => validateSync(plainToInstance(GpsBatchDto, {
    samples: [{ ...sample, accuracyM }],
  }), { whitelist: true, forbidNonWhitelisted: true });

  it.each([8, 50])('Q01–03 routes at %s m without speed', async etaAccuracyM => {
    const post = jest.spyOn(axios, 'post').mockResolvedValue(response);
    const trip = await project({ ...fixture(), etaAccuracyM });
    expect(post).toHaveBeenCalledTimes(1);
    expect(trip.arrivals[0].predictedAt).toEqual(new Date(+now + 323000));
    expect(trip).not.toHaveProperty('etaAccuracyM');
    expect(trip.position).not.toHaveProperty('accuracyM');
  });

  it.each([0, 50.01, 100, 200, 999999.99, null, undefined])(
    'Q03–06/Q12 accepts DTO %s but preserves only marker and history', async accuracy => {
      expect(validate(accuracy)).toHaveLength(0);
      const post = jest.spyOn(axios, 'post').mockResolvedValue(response);
      const trip = fixture();
      if (accuracy === undefined) Reflect.deleteProperty(trip, 'etaAccuracyM');
      else trip.etaAccuracyM = accuracy;
      trip.arrivals[0].plannedAt = now;
      const live = await project(trip);
      expect(live).toMatchObject({ freshness: 'FRESH', position: trip.position, packageIds: ['p'],
        arrivals: [{ plannedAt: now, predictedAt: null, predictedWarehouseArrivalAt: null,
          predictedHandlingAt: null, predictionCalculatedAt: null, predictionSource: null,
          includedRestSec: null, restBasis: null, serviceBasis: null, risk: 'UNKNOWN' }] });
      expect(live.arrivals[0]).not.toHaveProperty('predictionUnavailableReason');
      expect(post).not.toHaveBeenCalled();
      expect((await project(fixture())).arrivals[0].predictedAt).not.toBeNull();
      expect(post).toHaveBeenCalledTimes(1);
    });

  it.each([-1, NaN, Infinity, -Infinity, 1000000, 1.123, '8'])('Q07 invalid DTO %s', async value => {
    expect(validate(value).length).toBeGreaterThan(0);
    if (value === 1.123) return; // decimal precision belongs to ingestion
    const post = jest.spyOn(axios, 'post').mockResolvedValue(response);
    expect((await project({ ...fixture(), etaAccuracyM: value as number })).arrivals[0].predictedAt).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('Q10 drops in-flight A for poor B even on matching version, keeps actual arrival', async () => {
    let finish!: (value: typeof response) => void;
    const pending = new Promise<typeof response>(resolve => { finish = resolve; });
    const post = jest.spyOn(axios, 'post').mockReturnValue(pending);
    const a = fixture();
    const prediction = predictShopArrivals([a], now);
    expect(post).toHaveBeenCalledTimes(1);
    const b = { ...a, etaAccuracyM: 100, position: { ...a.position!, measuredAt: new Date(+now + 1) } };
    expect((await project(b)).arrivals[0].predictedAt).toBeNull();
    finish(response);
    const result = await prediction;
    expect(result.get('t')?.times.size).toBe(1);
    const render = () => presentShopLiveTrips([b], new Date(+now + 1), result).trips[0].arrivals[0];
    expect(render()).toMatchObject({ predictedAt: null, predictedWarehouseArrivalAt: null, predictedHandlingAt: null });
    Object.assign(b.arrivals[0], { actualWarehouseArrivalAt: now, actualAt: now });
    expect(render()).toMatchObject({ actualWarehouseArrivalAt: now, actualAt: now, predictedAt: null });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('Q15 keeps mixed-batch ACKs, replay and sequence conflicts independent of ETA', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const createMany = jest.fn();
    const tx = { vehicle: { updateMany: jest.fn() }, trip: { findUniqueOrThrow: async () => ({ vehicleId: 'v' }) },
      gpsEvent: { createMany, findMany } };
    const driver = new HubDriverService({ $transaction: (fn: (arg: typeof tx) => unknown) => fn(tx) } as never,
      null as never, null as never, null as never, null as never, { observeGpsDeparture: jest.fn() } as never);
    Object.assign(driver, { activeLease: async () => ({ now, data: { driver: { id: 'd' }, assignment: { id: 'a' } },
      lease: { startedAt: new Date(+now - 5000), expiresAt: new Date(+now + 5000), revokedAt: null } }) });
    const samples = [8, 999999.99].map((accuracyM, i) => ({ ...sample, sequence: String(i + 1), accuracyM }));
    const ingest = () => driver.ingest({ id: 'u', sessionId: 's' } as never, 't', 'x', { samples });
    expect((await ingest()).samples.map(s => s.outcome)).toEqual(['STORED', 'STORED']);
    expect(createMany.mock.calls[0][0].data[1].accuracyM).toBe(999999.99);
    findMany.mockResolvedValue(samples.map(s => ({ sequence: BigInt(s.sequence), measuredAt: now, receivedAt: now,
      latitude: new Prisma.Decimal(10), longitude: new Prisma.Decimal(106), accuracyM: new Prisma.Decimal(s.accuracyM) })));
    expect((await ingest()).samples.map(s => s.outcome)).toEqual(['DUPLICATE', 'DUPLICATE']);
    expect(createMany.mock.calls[1][0].data).toEqual([]);
    samples[1].accuracyM = 8;
    await expect(ingest()).rejects.toMatchObject({ status: 409, response: { code: 'GPS_SEQUENCE_CONFLICT' } });
  });
});
