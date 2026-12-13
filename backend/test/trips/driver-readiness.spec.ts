import { driverArrivalEvidence, assertDriverArrivalCurrent, parseDriverArrivalEvidence } from '../../src/trips/driver-readiness';
import { coversInterval, uncoveredIntervals } from '../../src/fleet/availability';

describe('driver readiness', () => {
  const departure = new Date('2031-01-01T16:00:00Z');
  const shift = { id: 'shift', version: 2, status: 'ACTIVE', readyAt: new Date(+departure - 60000), readyAddress: 'Independent driver point', readyLatitude: 0, readyLongitude: 0 };
  const depot = { latitude: 1, longitude: 2 };
  it('accepts zero coordinates and exact arrival boundary using provider duration', async () => {
    const map = { routingSource: { provider: 'VALHALLA' }, getRoute: jest.fn().mockResolvedValue({ durationMinutes: 1 }) };
    const db = { driverShift: { findFirst: jest.fn().mockResolvedValue(shift), findUnique: jest.fn().mockResolvedValue(shift) } };
    const evidence = await driverArrivalEvidence(db as never, map as never, 'driver', departure, depot);
    expect(map.getRoute).toHaveBeenCalledWith([[0, 0], [2, 1]]);
    expect(evidence.travelSeconds).toBe(60);
    expect(evidence.provider).toBe('VALHALLA');
    expect(parseDriverArrivalEvidence(evidence).provider).toBe('VALHALLA');
    expect(parseDriverArrivalEvidence({ ...evidence, provider: 'MAPBOX' }).provider).toBe('MAPBOX');
    await expect(assertDriverArrivalCurrent(db as never, evidence)).resolves.toBeUndefined();
    db.driverShift.findUnique.mockResolvedValue({ ...shift, version: 3 });
    await expect(assertDriverArrivalCurrent(db as never, evidence)).rejects.toThrow('đã thay đổi');
  });
  it('rejects arrival one second late without rounding to a minute', async () => {
    await expect(driverArrivalEvidence({ driverShift: { findFirst: async () => shift } } as never,
      { getRoute: async () => ({ durationMinutes: 61 / 60 }) } as never,
      'driver', departure, depot)).rejects.toThrow('không đủ thời gian');
  });
  it('does not request a road route when the driver is already at the exact depot coordinates', async () => {
    const map = { getRoute: jest.fn() };
    const db = { driverShift: { findFirst: async () => shift } };
    await expect(driverArrivalEvidence(db as never, map as never, 'driver', departure,
      { latitude: shift.readyLatitude, longitude: shift.readyLongitude })).resolves.toMatchObject({ travelSeconds: 0 });
    expect(map.getRoute).not.toHaveBeenCalled();
  });
  it('preserves Valhalla as the source when saving and rechecking driver readiness', async () => {
    const map = { routingSource: { provider: 'VALHALLA', profile: 'auto' }, getRoute: async () => ({ durationMinutes: 1 }) };
    const db = { driverShift: { findFirst: async () => shift } };
    const evidence = await driverArrivalEvidence(db as never, map as never, 'driver', departure, depot);
    expect(parseDriverArrivalEvidence(evidence).provider).toBe('VALHALLA');
  });
  it('never substitutes depot coordinates for an unknown driver position', async () => {
    const map = { getRoute: jest.fn() };
    await expect(driverArrivalEvidence({ driverShift: { findFirst: async () => ({ ...shift, readyLatitude: null }) } } as never,
      map as never, 'driver', departure, depot)).rejects.toThrow('chưa có điểm');
    expect(map.getRoute).not.toHaveBeenCalled();
  });
  it('rejects a ready point outside the manual planning radius before requesting a road route', async () => {
    const map = { getRoute: jest.fn() };
    const db = { driverShift: { findFirst: async () => shift } };
    await expect(driverArrivalEvidence(db as never, map as never, 'driver', departure, depot, true))
      .rejects.toThrow('quá 50 km');
    expect(map.getRoute).not.toHaveBeenCalled();
  });
  it('fills only missing parts of the shift window without overlapping an existing shift', () => {
    const at = (hour: number) => new Date(Date.UTC(2031, 0, 1, hour));
    const shifts = [{ startsAt: at(11), endsAt: at(15) }, { startsAt: at(7), endsAt: at(9) }];
    const gaps = uncoveredIntervals(shifts, at(8), at(16));
    expect(gaps).toEqual([{ startsAt: at(9), endsAt: at(11) }, { startsAt: at(15), endsAt: at(16) }]);
    expect(coversInterval(shifts, at(8), at(16))).toBe(false);
    expect(coversInterval([...shifts, ...gaps], at(8), at(16))).toBe(true);
  });
});
