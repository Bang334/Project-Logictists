import { warehouseDepartureEvidence } from './warehouse-departure';

describe('warehouse GPS departure', () => {
  const depot = { latitude: 10, longitude: 106 };
  const point = (sec: number, offset: number, accuracyM = 10) => ({
    measuredAt: new Date(sec * 1000), latitude: depot.latitude + offset, longitude: depot.longitude, accuracyM,
  });
  const ready = new Date(10_000);
  it('uses the first outside fix after a second fix confirms departure', () => {
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003), point(18, 0.004)], ready))
      .toEqual(new Date(12_000));
  });
  it('requires inside evidence, two accurate outside fixes and readiness', () => {
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(12, 0.003), point(18, 0.004)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(2, 0), point(3, 0.003), point(9, 0.004)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003, 90), point(18, 0.004)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003), point(15, 0), point(18, 0.004)], ready)).toBeUndefined();
  });
});
