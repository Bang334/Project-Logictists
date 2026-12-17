import { Prisma } from '@prisma/client';
import { payrollAmounts, tripMealCount, tripPremiumTime } from './driver-payroll-calculation';

const hour = 3_600_000;

describe('driver payroll calculation', () => {
  it.each([[9, 1], [9 + 1 / 60, 2], [16, 2], [16 + 1 / 60, 2], [27, 3], [28, 4]])(
    'assigns meals for a trip lasting %s hours', (hours, meals) => expect(tripMealCount(hours * hour)).toBe(meals),
  );

  it('counts multiple Vietnamese evening and night windows across midnight and a month boundary', () => {
    const start = new Date('2026-07-31T21:30:00+07:00');
    expect(tripPremiumTime(start, new Date('2026-08-02T05:00:00+07:00'))).toEqual({ eveningMs: 2.5 * hour, nightMs: 15 * hour });
  });

  it('rounds each amount to whole VND and leaves a missing hourly rate unresolved', () => {
    const amounts = payrollAmounts({ base: new Prisma.Decimal(10_000_000), trip: new Prisma.Decimal(100_000),
      km: new Prisma.Decimal('1000.25'), evening: 20_000, nightPercent: 30, meal: 40_000 },
    { trips: 1, meters: 1_500, eveningMs: hour / 2, nightMs: 1.5 * hour, meals: 1 });
    expect(amounts.distance.toString()).toBe('1500');
    expect(amounts.evening.toString()).toBe('10000');
    expect(amounts.night).toBeNull();
  });
});
