import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

const DEMO_ORDER_IDS = ['MOI-01', 'MOI-02', 'MOI-03', 'MOI-04', 'MOI-05'] as const;
export const DEMO_DATASET_IDS = ['500', '200', 'rolling_500_20_30'] as const;
export type DemoDatasetId = (typeof DEMO_DATASET_IDS)[number];

export class ReplanDriverScheduleDemoDto {
  @IsOptional()
  @IsUUID()
  sourceJobId?: string;

  @IsInt()
  @Min(2)
  @Max(7)
  day!: number;

  @IsUUID()
  previousSnapshotId!: string;

  @IsArray()
  @ArrayMaxSize(DEMO_ORDER_IDS.length)
  @ArrayUnique()
  @IsIn(DEMO_ORDER_IDS, { each: true })
  addedOrderIds!: (typeof DEMO_ORDER_IDS)[number][];

  @IsOptional()
  @IsIn(DEMO_DATASET_IDS)
  datasetId?: DemoDatasetId;
}

export class StartDriverScheduleDemoDto {
  @IsOptional()
  @IsBoolean()
  optimizeAll?: boolean;

  @IsUUID()
  requestId!: string;

  @IsOptional()
  @IsIn(DEMO_DATASET_IDS)
  datasetId?: DemoDatasetId;
}

export class ApplyDriverScheduleDemoDto {
  @IsInt()
  @Min(1)
  @Max(3)
  candidateNumber!: number;

  @IsOptional()
  @IsIn(DEMO_DATASET_IDS)
  datasetId?: DemoDatasetId;
}

export class ApplyDriverScheduleDemoDayDto {
  @IsOptional()
  @IsUUID()
  sourceJobId?: string;

  @IsOptional()
  @IsIn(DEMO_DATASET_IDS)
  datasetId?: DemoDatasetId;
}

export class CancelDriverScheduleReplanDto {
  @IsOptional()
  @IsUUID()
  sourceJobId?: string;
}
