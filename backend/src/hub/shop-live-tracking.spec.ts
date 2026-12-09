import { arrivalTime, presentShopLiveTrips, shopDelayRisk, type ShopLiveTrip } from './shop-live-tracking';

const asOf = new Date('2026-12-09T03:00:00Z');
const at = (seconds: number) => new Date(+asOf + seconds * 1000);

describe('Shop live arrival projection', () => {
  it('uses the departure reference, per-leg seconds and recalculated wait, excluding destination service', () => {
    expect(arrivalTime(asOf, [120, 180], [
      { point: [106, 10], windowStart: at(300), serviceMinutes: 2 },
      { point: [107, 11], windowStart: at(1200), serviceMinutes: 30 },
    ])).toEqual(at(600));
    expect(arrivalTime(asOf, [500, 180], [
      { point: [106, 10], windowStart: at(300), serviceMinutes: 2 },
      { point: [107, 11], windowStart: null, serviceMinutes: 0 },
    ])).toEqual(at(800));
    expect(arrivalTime(asOf, [120], [])).toBeNull();
  });

  it('checks the GPS clock and suppresses superseded predictions and completed milestones', () => {
    const trip: ShopLiveTrip = { tripId: 'trip', version: 'published-2', packageIds: ['package'],
      position: { latitude: 10, longitude: 106, measuredAt: at(-120) },
      arrivals: [{ stopId: 'stop', sequence: 2, packageIds: ['package'], plannedAt: at(720), actualAt: null, legs: null }] };
    const receipt = new Map([['trip', { version: 'published-2', times: new Map([['stop', at(600)]]) }]]);
    expect(presentShopLiveTrips([trip], asOf, receipt).trips[0]).toMatchObject({ freshness: 'FRESH',
      arrivals: [{ predictedAt: at(600), risk: 'UNKNOWN' }] });
    expect(presentShopLiveTrips([trip], new Date(+asOf + 1), receipt).trips[0]).toMatchObject({ freshness: 'STALE',
      arrivals: [{ predictedAt: null }] });
    expect(presentShopLiveTrips([{ ...trip, version: 'published-3' }], asOf, receipt).trips[0].arrivals[0].predictedAt).toBeNull();
    expect(presentShopLiveTrips([{ ...trip, arrivals: [{ ...trip.arrivals[0], actualAt: at(-9) }] }], asOf, receipt)
      .trips[0].arrivals[0]).toMatchObject({ actualAt: at(-9), predictedAt: null });
    expect(presentShopLiveTrips([{ ...trip, position: null }], asOf).trips[0]).toMatchObject({ freshness: 'MISSING' });
  });

  it('classifies a confirmed matching deadline including equality, without substituting the plan', () => {
    expect(shopDelayRisk({ actualAt: null, predictedAt: at(600), deadlineAt: at(600) })).toBe('ON_TRACK');
    expect(shopDelayRisk({ actualAt: null, predictedAt: at(601), deadlineAt: at(600) })).toBe('AT_RISK');
    expect(shopDelayRisk({ actualAt: at(601), predictedAt: null, deadlineAt: at(600) })).toBe('LATE');
    expect(shopDelayRisk({ actualAt: at(601), predictedAt: null, deadlineAt: null })).toBe('UNKNOWN');
  });
});
