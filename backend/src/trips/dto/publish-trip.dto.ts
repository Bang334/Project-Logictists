import { IsInt, IsOptional, IsUUID, Min } from 'class-validator';

export class PublishTripDto {
  @IsInt()
  @Min(1)
  expectedVersion: number;

  @IsOptional()
  @IsUUID()
  expectedCostRevision?: string;
}
