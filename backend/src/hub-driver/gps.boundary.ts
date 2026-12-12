import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsISO8601, IsNumber, IsOptional, Matches, Max, Min, ValidateNested } from 'class-validator';

export const driverTimestampFutureToleranceMs = 5_000;
export const driverGpsFreshnessMs = 120_000;

export class GpsSampleDto {
  @Matches(/^(0|[1-9][0-9]{0,18})$/) sequence!: string;
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/) measuredAt!: string;
  @IsNumber({ maxDecimalPlaces: 7 }) @Min(-90) @Max(90) latitude!: number;
  @IsNumber({ maxDecimalPlaces: 7 }) @Min(-180) @Max(180) longitude!: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(999999.99) accuracyM?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(9999.99) speedKph?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(359.99) headingDegrees?: number;
}

export class GpsBatchDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20)
  @ValidateNested({ each: true }) @Type(() => GpsSampleDto)
  samples!: GpsSampleDto[];
}

export interface TrackingScope {
  ownerId: string;
  sessionId: string;
  assignmentId: string;
  tripId: string;
  executionId: string;
}

export interface TrackingAuthorization extends TrackingScope {
  startedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface GpsSample extends Omit<GpsSampleDto, 'sequence' | 'measuredAt'> {
  sequence: bigint;
  measuredAt: Date;
  receivedAt: Date;
}

export interface GpsRepository {
  // Recheck the active actor/session, unique assignment and execution lease atomically
  // with insert. A replay with a different sample payload must be rejected.
  persistAuthorized(scope: TrackingScope, samples: readonly GpsSample[]): Promise<readonly {
    sequence: string;
    outcome: 'STORED' | 'DUPLICATE';
    receivedAt?: Date;
  }[]>;
  // Scope and read must share a consistent snapshot.
  latestAuthorized(scope: TrackingScope): Promise<GpsSample | null>;
}

export class ScopedGpsService {
  constructor(private readonly repository: GpsRepository) {}

  ingest(scope: TrackingScope, lease: TrackingAuthorization, batch: GpsBatchDto, now: Date) {
    return this.repository.persistAuthorized(scope, normalizeGpsBatch(scope, lease, batch, now));
  }

  async latest(scope: TrackingScope, now: Date, freshnessMs: number) {
    const sample = await this.repository.latestAuthorized(scope);
    if (!sample) return null;
    const ageMs = Math.max(0, now.getTime() - sample.measuredAt.getTime());
    return { ...sample, sequence: sample.sequence.toString(), freshness: ageMs <= freshnessMs ? 'FRESH' : 'STALE' };
  }
}

export function normalizeGpsBatch(scope: TrackingScope, lease: TrackingAuthorization, batch: GpsBatchDto, now: Date): GpsSample[] {
  if (scope.ownerId !== lease.ownerId || scope.sessionId !== lease.sessionId ||
      scope.assignmentId !== lease.assignmentId || scope.tripId !== lease.tripId ||
      scope.executionId !== lease.executionId || lease.revokedAt || lease.expiresAt <= now) {
    throw new ForbiddenException({ code: 'TRACKING_SCOPE_DENIED' });
  }
  const seen = new Set<bigint>();
  const latestMeasuredAt = now.getTime() + driverTimestampFutureToleranceMs;
  return batch.samples.map(({ sequence: raw, measuredAt, ...sample }) => {
    if (!/^(0|[1-9][0-9]{0,18})$/.test(raw)) throw new BadRequestException({ code: 'INVALID_GPS_SAMPLE' });
    const sequence = BigInt(raw);
    const measured = new Date(measuredAt);
    if (sequence > 9223372036854775807n || seen.has(sequence) || !Number.isFinite(measured.getTime()) ||
        measured < lease.startedAt || measured.getTime() > latestMeasuredAt || now.getTime() - measured.getTime() > 86_400_000) {
      throw new BadRequestException({ code: 'INVALID_GPS_SAMPLE' });
    }
    seen.add(sequence);
    return { ...sample, sequence, measuredAt: measured, receivedAt: now };
  });
}
