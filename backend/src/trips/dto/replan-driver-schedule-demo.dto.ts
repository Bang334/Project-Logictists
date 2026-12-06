import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsUUID, Max, Min } from 'class-validator';

const DEMO_ORDER_IDS = ['MOI-01', 'MOI-02', 'MOI-03', 'MOI-04', 'MOI-05'] as const;

export class ReplanDriverScheduleDemoDto {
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
}

export class StartDriverScheduleDemoDto {
  @IsUUID()
  requestId!: string;
}

export class ApplyDriverScheduleDemoDto {
  @IsInt()
  @Min(1)
  @Max(3)
  candidateNumber!: number;
}
