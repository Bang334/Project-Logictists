import {
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export enum AutomaticDispatchScheduleMode {
  CURRENT_TIME = 'CURRENT_TIME',
  NEXT_DAY = 'NEXT_DAY',
}

export class RunAutomaticOptimizationDto {
  @IsOptional()
  @IsIn(['HUB_TO_HUB'])
  transportMode?: 'HUB_TO_HUB';
  @IsUUID()
  idempotencyKey!: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  @IsOptional()
  @IsBoolean()
  companyWide?: boolean;

  @IsOptional()
  @IsBoolean()
  rollingDispatch?: boolean;

  @IsOptional()
  @IsBoolean()
  reoptimizeRemaining?: boolean;

  @IsOptional()
  @IsEnum(AutomaticDispatchScheduleMode)
  scheduleMode?: AutomaticDispatchScheduleMode;

  @IsOptional()
  @IsISO8601()
  customStartTime?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3600)
  searchBudgetSeconds?: number;
}
