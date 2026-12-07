import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';

export class DriverPageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000)
  offset = 0;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit = 25;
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
