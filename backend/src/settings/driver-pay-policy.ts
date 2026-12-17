import type { DriverPayPolicy, Prisma } from '@prisma/client';

export const driverPayPolicyId = 'company';

export const readDriverPayPolicy = (db: Prisma.TransactionClient) =>
  db.driverPayPolicy.findUniqueOrThrow({ where: { id: driverPayPolicyId } });

export interface DriverPayPreviewInput {
  tripCount: number;
  distanceMeters: number;
  lateShiftMinutes: number;
  nightMinutes: number;
  regularHourlyPayVnd: number;
  mealCount: number;
}

export function previewDriverPay(policy: DriverPayPolicy, input: DriverPayPreviewInput) {
  const { fixedSalaryMonthly, tripBasePay, perKmPay, lateShiftPayPerHour, nightPayPercent, mealAllowance } = policy;
  const rounded = (value: bigint, divisor: bigint) => (value + divisor / 2n) / divisor;
  const amounts = {
    salaryVnd: BigInt(fixedSalaryMonthly),
    tripPayVnd: BigInt(tripBasePay) * BigInt(input.tripCount),
    distancePayVnd: rounded(BigInt(perKmPay) * BigInt(input.distanceMeters), 1_000n),
    lateShiftPayVnd: rounded(BigInt(lateShiftPayPerHour) * BigInt(input.lateShiftMinutes), 60n),
    nightPayVnd: rounded(BigInt(input.regularHourlyPayVnd) * BigInt(input.nightMinutes) * BigInt(nightPayPercent), 6_000n),
    mealAllowanceVnd: BigInt(mealAllowance) * BigInt(input.mealCount),
  };
  return {
    policyVersion: policy.version,
    salaryVnd: amounts.salaryVnd.toString(),
    tripPayVnd: amounts.tripPayVnd.toString(),
    distancePayVnd: amounts.distancePayVnd.toString(),
    lateShiftPayVnd: amounts.lateShiftPayVnd.toString(),
    nightPayVnd: amounts.nightPayVnd.toString(),
    mealAllowanceVnd: amounts.mealAllowanceVnd.toString(),
    totalVnd: Object.values(amounts).reduce((sum, value) => sum + value, 0n).toString(),
  };
}
