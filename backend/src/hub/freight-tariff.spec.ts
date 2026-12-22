import { calculateFreight, networkFreightLeg, readFreightSnapshot } from './freight-tariff';

const rule = {
  operatingCostVnd: 100000, referenceLoadKg: 100, referenceDistanceMeters: 50000,
  volumetricKgPerM3: 250, minimumVnd: 0, marginPercent: 0,
  distanceByRoute: { priced: 50000 },
};
const defaultRate = { rateVndPerKg: 1154, referenceRouteId: 'reference' };

describe('default network freight', () => {
  it('uses the existing route rate before considering the default', () => {
    expect(networkFreightLeg({ version: 4, rule: { ...rule, defaultRate } }, 'priced'))
      .toMatchObject({ kind: 'NETWORK_DISTANCE', rateVndPerKg: 1000, distanceMeters: 50000 });
  });

  it('uses the configured rate for missing route distances and can charge against the saved snapshot', () => {
    const leg = networkFreightLeg({ version: 4, rule: { ...rule, defaultRate } }, 'unpriced');
    expect(leg).toEqual({
      kind: 'NETWORK_DEFAULT', routeId: 'unpriced', policyVersion: 4, referenceRouteId: 'reference',
      rateVndPerKg: 1154, minimumVnd: 0, volumetricKgPerM3: 250,
    });
    const saved = readFreightSnapshot([leg]);
    expect(saved).toEqual([leg]);
    expect(calculateFreight(saved ?? [], [{ lengthMm: 400, widthMm: 500, heightMm: 200, weightG: 3000n }], 0))
      .toBe(11540);
  });

  it('preserves old policy behavior and rejects malformed defaults', () => {
    expect(networkFreightLeg({ version: 3, rule }, 'unpriced')).toBeNull();
    expect(() => networkFreightLeg({ version: 4, rule: { ...rule, defaultRate: { ...defaultRate, rateVndPerKg: 0 } } }, 'unpriced'))
      .toThrow('Biểu cước mặc định không hợp lệ');
  });
});
