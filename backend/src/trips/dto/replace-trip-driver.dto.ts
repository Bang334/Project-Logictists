import { IsInt, IsUUID, Min } from 'class-validator';

export class ReplaceTripDriverDto {
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @IsUUID()
  driverId: string;
}
