import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';

export class DriverPageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000)
  offset = 0;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 25;
}

export class DriverPresenceQueryDto {
  @IsOptional() @IsString() @MaxLength(100)
  search?: string;
}

export class ConfirmDriverPresenceDto {
  @IsUUID()
  shiftId!: string;

  @IsUUID()
  warehouseId!: string;
}

export class DriverVersionDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedAssignmentVersion!: number;

  @IsInt() @Min(1) @Max(2147483647)
  expectedTripVersion!: number;
}

export class AssignmentResponseDto extends DriverVersionDto {
  @IsIn(['ACCEPT', 'REJECT'])
  decision!: 'ACCEPT' | 'REJECT';

  @ValidateIf((body: AssignmentResponseDto, value) => body.decision === 'REJECT' || value !== undefined)
  @IsString() @MaxLength(1000)
  reason?: string;
}

export class DriverRestDto extends DriverVersionDto {
  @IsIn(['START', 'END'])
  action!: 'START' | 'END';

  @IsISO8601({ strict: true })
  plannedStartAt!: string;
}

export const maxDriverPhotoBytes = 5 * 1024 * 1024;

export class DriverPackageTargetDto extends DriverVersionDto {
  @IsUUID() stopId!: string;
  @IsUUID() taskId!: string;
  @IsUUID() packageId!: string;
  @IsUUID() allocationId!: string;
}

export class DriverPackagePhotoDto extends DriverPackageTargetDto {
  @IsOptional() @IsIn(['HANDOVER', 'INCIDENT']) purpose?: 'HANDOVER' | 'INCIDENT';
  @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) declare expectedTripVersion: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) declare expectedAssignmentVersion: number;
  @IsIn(['image/jpeg', 'image/png']) mime!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(maxDriverPhotoBytes) size!: number;
  @Matches(/^[a-f0-9]{64}$/) sha256!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) @Matches(/(?:Z|[+-]\d{2}:\d{2})$/) capturedAt!: string;
  @IsOptional() @IsUUID() replacesId?: string;
}

export class DriverPackageIncidentDto extends DriverPackageTargetDto {
  @IsIn(['DAMAGED']) kind!: 'DAMAGED';
  @IsString() @MaxLength(2000) note!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) @Matches(/(?:Z|[+-]\d{2}:\d{2})$/) observedAt!: string;
  @IsInt() @Min(0) @Max(2147483647) expectedIncidentVersion!: number;
  @IsOptional() @IsUUID() proofId?: string;
}
