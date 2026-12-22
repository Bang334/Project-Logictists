import { IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';

export class ReplaceTripDriverDto {
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @IsUUID()
  driverId: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(1000)
  reason?: string;
}
