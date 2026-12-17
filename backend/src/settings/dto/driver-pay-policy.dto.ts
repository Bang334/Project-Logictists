import { IsInt, Max, Min } from 'class-validator';
import type { DriverPayPreviewInput } from '../driver-pay-policy';

const maxInt = 2_147_483_647;

export class UpdateDriverPayPolicyDto {
  @IsInt() @Min(1) @Max(maxInt - 1) expectedVersion!: number;
  @IsInt() @Min(0) @Max(maxInt) fixedSalaryMonthly!: number;
  @IsInt() @Min(0) @Max(maxInt) tripBasePay!: number;
  @IsInt() @Min(0) @Max(maxInt) perKmPay!: number;
  @IsInt() @Min(0) @Max(maxInt) lateShiftPayPerHour!: number;
  @IsInt() @Min(30) @Max(maxInt) nightPayPercent!: number;
  @IsInt() @Min(0) @Max(maxInt) mealAllowance!: number;
}

export class DriverPayPreviewDto implements DriverPayPreviewInput {
  @IsInt() @Min(0) @Max(maxInt) tripCount!: number;
  @IsInt() @Min(0) @Max(maxInt) distanceMeters!: number;
  @IsInt() @Min(0) @Max(31 * 120) lateShiftMinutes!: number;
  @IsInt() @Min(0) @Max(31 * 480) nightMinutes!: number;
  @IsInt() @Min(0) @Max(maxInt) regularHourlyPayVnd!: number;
  @IsInt() @Min(0) @Max(maxInt) mealCount!: number;
}
