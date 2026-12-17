import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { HubPageDto } from '../../hub/hub.dto';

const payrollMonth = /^20\d{2}-(0[1-9]|1[0-2])$/;

export class DriverPayrollMonthDto {
  @IsString() @Matches(payrollMonth) month!: string;
}

export class DriverPayrollStatsDto extends HubPageDto {
  @IsString() @Matches(payrollMonth) month!: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(['REVIEW', 'READY']) review?: 'REVIEW' | 'READY';
}

class VerifiedDistanceDto {
  @IsUUID() assignmentId!: string;
  @IsInt() @Min(0) @Max(2_147_483_647) meters!: number;
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(500) evidence!: string;
}

class VerifiedHourlyRateDto {
  @IsUUID() driverId!: string;
  @IsInt() @Min(1) @Max(2_147_483_647) hourlyVnd!: number;
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(500) evidence!: string;
}

export class CreateDriverPayrollDraftDto extends DriverPayrollMonthDto {
  @IsUUID() branchId!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @ArrayUnique((entry: VerifiedDistanceDto) => entry?.assignmentId)
  @ValidateNested({ each: true }) @Type(() => VerifiedDistanceDto) verifiedDistances?: VerifiedDistanceDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ArrayUnique((entry: VerifiedHourlyRateDto) => entry?.driverId)
  @ValidateNested({ each: true }) @Type(() => VerifiedHourlyRateDto) verifiedHourlyRates?: VerifiedHourlyRateDto[];
}
