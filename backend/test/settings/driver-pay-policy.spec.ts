import { previewDriverPay } from '../../src/settings/driver-pay-policy';

const policy = { id: 'company', version: 1, updatedAt: new Date('2026-12-17'),
  fixedSalaryMonthly: 10_000_000, tripBasePay: 100_000, perKmPay: 1000,
  lateShiftPayPerHour: 20_000, nightPayPercent: 30, mealAllowance: 40_000 };

it('calculates the agreed monthly example and returns each component in whole VND', () => {
  expect(previewDriverPay(policy, { tripCount: 20, distanceMeters: 2_400_000,
    lateShiftMinutes: 480, nightMinutes: 960, regularHourlyPayVnd: 50_000, mealCount: 20 })).toEqual({
    policyVersion: 1, salaryVnd: '10000000', tripPayVnd: '2000000', distancePayVnd: '2400000',
    lateShiftPayVnd: '160000', nightPayVnd: '240000', mealAllowanceVnd: '800000', totalVnd: '15600000',
  });
});

it('rounds each amount to the nearest dong without rounding the minutes or distance first', () => {
  expect(previewDriverPay({ ...policy, perKmPay: 1001 }, { tripCount: 0, distanceMeters: 500,
    lateShiftMinutes: 1, nightMinutes: 1, regularHourlyPayVnd: 50_000, mealCount: 0 })).toMatchObject({
    distancePayVnd: '501', lateShiftPayVnd: '333', nightPayVnd: '250', totalVnd: '10001084',
  });
});
