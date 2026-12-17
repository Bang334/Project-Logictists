import { Prisma } from '@prisma/client';

const hourMs = 3_600_000;
export const vietnamOffsetMs = 7 * hourMs;

export function tripMealCount(durationMs: number) {
  if (durationMs <= 9 * hourMs) return 1;
  if (durationMs <= 16 * hourMs) return 2;
  return Math.round(durationMs / (8 * hourMs));
}

export function tripPremiumTime(start: Date, end: Date) {
  const overlap = (from: number, to: number) => {
    const cumulative = (date: Date) => {
      const hours = (date.getTime() + vietnamOffsetMs) / hourMs;
      const days = Math.floor(hours / 24);
      return days * (to - from) + Math.min(to - from, Math.max(0, hours - days * 24 - from));
    };
    return Math.round((cumulative(end) - cumulative(start)) * hourMs);
  };
  return { eveningMs: overlap(20, 22), nightMs: overlap(22, 24) + overlap(0, 6) };
}

export function payrollAmounts(rates: {
  base: Prisma.Decimal; trip: Prisma.Decimal; km: Prisma.Decimal;
  evening: number; nightPercent: number; meal: number;
}, input: { trips: number; meters: number; eveningMs: number; nightMs: number; hourlyVnd?: number; meals: number }) {
  const vnd = (value: Prisma.Decimal) => value.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  return {
    base: vnd(rates.base),
    trip: vnd(rates.trip.mul(input.trips)),
    distance: vnd(rates.km.mul(input.meters).div(1_000)),
    evening: vnd(new Prisma.Decimal(rates.evening).mul(input.eveningMs).div(hourMs)),
    night: input.hourlyVnd === undefined ? null : vnd(new Prisma.Decimal(input.hourlyVnd)
      .mul(rates.nightPercent).mul(input.nightMs).div(100 * hourMs)),
    meals: new Prisma.Decimal(rates.meal).mul(input.meals),
  };
}
