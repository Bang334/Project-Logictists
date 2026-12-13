import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export const ACTUAL_COST_CATEGORIES = [
  'FUEL', 'TOLL', 'VEHICLE', 'DRIVER', 'OVERNIGHT', 'TRANSFER', 'WAREHOUSE', 'OTHER',
] as const;

export class TripCostAmountDto {
  @Matches(/^\d{1,16}(?:\.\d{1,4})?$/)
  amountVnd: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  sourceReference: string;
}

export class SaveTripEstimateDto extends TripCostAmountDto {
  @IsInt()
  @Min(1)
  planVersion: number;

  @IsOptional()
  @IsUUID()
  expectedRevision?: string;
}

export class RecordTripCostDto extends TripCostAmountDto {
  @IsUUID()
  commandId: string;

  @IsIn(ACTUAL_COST_CATEGORIES)
  category: typeof ACTUAL_COST_CATEGORIES[number];

  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  occurredAt: string;
}

export class ReviewTripCostDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ConfirmTripActualCostsDto {
  @Matches(/^[0-9a-f]{64}$/)
  confirmationToken!: string;
}

export class SelectCostOptionDto {
  @IsInt()
  @Min(1)
  @Max(10)
  candidateNumber: number;

  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  costSelectionReason?: string;
}
