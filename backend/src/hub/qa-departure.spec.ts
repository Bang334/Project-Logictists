import { qaAllowsEarlyDeparture } from './qa-departure';

describe('QA departure isolation', () => {
  const isolated = 'postgresql://demo-db:5432/tms_thesis_demo';
  it('requires the explicit switch and the dedicated QA database', () => {
    expect(qaAllowsEarlyDeparture({ DATABASE_URL: isolated })).toBe(false);
    expect(qaAllowsEarlyDeparture({ DATABASE_URL: isolated, TMS_QA_ALLOW_EARLY_DEPARTURE: 'true' })).toBe(true);
  });
  it.each(['', 'malformed', 'postgresql://shared.example:5432/tms_thesis_demo', 'postgresql://demo-db:5432/postgres'])(
    'leaves departure enforcement enabled for %s', DATABASE_URL => {
      expect(qaAllowsEarlyDeparture({ DATABASE_URL, TMS_QA_ALLOW_EARLY_DEPARTURE: 'true' })).toBe(false);
    },
  );
});
