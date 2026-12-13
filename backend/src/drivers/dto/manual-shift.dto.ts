import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsISO8601, IsNotEmpty, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { trim } from '../../fleet/fleet.dto';

export class RequestManualShiftDto {
  @IsUUID() branchId!: string;
  @IsUUID() warehouseId!: string;
  @IsUUID() driverId!: string;
  @IsISO8601({ strict: true }) @Matches(/T.*(Z|[+-]\d{2}:\d{2})$/) startsAt!: string;
  @IsISO8601({ strict: true }) @Matches(/T.*(Z|[+-]\d{2}:\d{2})$/) endsAt!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) reason!: string;
}

export class DecideManualShiftDto {
  @IsUUID() branchId!: string;
  @IsIn(['APPROVED', 'REJECTED']) decision!: 'APPROVED' | 'REJECTED';
  @IsBoolean() readyAtWarehouse!: boolean;
}
