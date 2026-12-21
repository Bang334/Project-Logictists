import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

const DEMO_ORDER_IDS = [
  'MOI-01', 'MOI-02', 'MOI-03', 'MOI-04', 'MOI-05',
  'DEMO-01', 'DEMO-02', 'DEMO-03', 'DEMO-04', 'DEMO-05',
  'DEMO-06', 'DEMO-07', 'DEMO-08', 'DEMO-09', 'DEMO-10',
] as const;
export const DEMO_DATASET_IDS = ['500', '200', 'rolling_500_20_30', 'lk200'] as const;
export const DB_SNAPSHOT_DATASET_IDS = ['rolling_100_10_8'] as const;
export const ALL_DEMO_DATASET_IDS = [...DEMO_DATASET_IDS, ...DB_SNAPSHOT_DATASET_IDS] as const;
export type DemoDatasetId = (typeof ALL_DEMO_DATASET_IDS)[number];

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
  @IsIn(ALL_DEMO_DATASET_IDS)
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
  datasetId?: (typeof DEMO_DATASET_IDS)[number];
}

export class ApplyDriverScheduleDemoDto {
  @IsInt()
  @Min(1)
  @Max(3)
  candidateNumber!: number;

  @IsOptional()
  @IsIn(ALL_DEMO_DATASET_IDS)
  datasetId?: DemoDatasetId;
}

export class ApplyDriverScheduleDemoDayDto {
  @IsOptional()
  @IsUUID()
  sourceJobId?: string;

  @IsOptional()
  @IsIn(ALL_DEMO_DATASET_IDS)
  datasetId?: DemoDatasetId;
}

export class CancelDriverScheduleReplanDto {
  @IsOptional()
  @IsUUID()
  sourceJobId?: string;
}
