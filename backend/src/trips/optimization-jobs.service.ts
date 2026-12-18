import { Principal, assertCompanyPermission, hasPermission } from '../auth/access';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { belongsToQueue, optimizationQueueId } from './optimization-queue-scope';
import { resolveBranchScope } from '../auth/branch-scope';
import { RunAutomaticOptimizationDto } from './dto/run-automatic-optimization.dto';
import { TripsService } from './trips.service';
import { OutboxService } from '../common/services/outbox.service';
import { SettingsService } from '../settings/settings.service';
import { EventsGateway } from '../events/events.gateway';
import { OptimizationJobControlService } from './optimization-job-control.service';
import * as ExcelJS from 'exceljs';
import { OPTIMIZATION_PROGRESS_STAGES } from './optimization-progress';
import {
  CandidateCostBreakdown,
  extractCandidateCostBreakdown,
  FleetOptimizationResult,
  parseCandidateCostBreakdown,
} from './optimizer-contract';
import {
  decodeCompressedJson,
  encodeCompressedJson,
  getQueueRedisClient,
  readCandidateSnapshot,
} from './optimization-result-store';

export const OPTIMIZATION_QUEUE = 'optimization';
export const OPTIMIZATION_JOB_NAME = 'run-automatic-optimization';
const PUBLIC_JOB_CACHE_PREFIX = 'optim:public-job:v1:';
const PUBLIC_JOB_CACHE_TTL_SECONDS = 86_400;
const MAX_MEMORY_PUBLIC_JOB_CACHE = 2;
const TERMINAL_CACHED_JOB_STATUSES = new Set(['SUCCEEDED', 'APPLIED', 'FAILED', 'CANCELLED']);

type JobUser = Principal;
type StoredJobResult = {
  proposal: Record<string, unknown>;
  signature: string;
};
type CachedPublicJobPayload = {
  result: unknown;
  candidates: CandidateSummary[];
  error: { code: string; message: string | null } | null;
};

function isCompleteStoredResult(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const plan = result as { status?: unknown; unassigned_orders?: unknown };
  return plan.status === 'SUCCESS' && Array.isArray(plan.unassigned_orders) && plan.unassigned_orders.length === 0;
}

type CandidateSummary = {
  candidateNumber: number;
  rank?: number;
  searchStrategy?: string;
  improvementSequence: number;
  solverObjective: number;
  planningSpanDays: number;
  driverCalendarSalaryVnd: number;
  driverIdleSalaryAllocationVnd: number;
  operationalLatePenaltyVnd: number;
  departureDayWorkSec?: number;
  departureDayDriverCount?: number;
  departureDayDeliveries?: number;
  estimatedLateOrderCount?: number;
  estimatedLatePenaltyVnd?: number;
  isBestFound: boolean;
  feasibilityStatus: string;
  totalCostVnd: number;
  totalDistanceKm: number;
  totalDurationMinutes: number;
  routeCount: number;
  unassignedOrderCount: number;
  deferredOrderCount?: number;
  extraOrderTrips: number;
  splitOrderCount: number;
  maxTripsPerOrder: number;
  extraRequestTrips: number;
  activeRouteCount: number;
  physicalVehicleCount: number;
  deliveryVisitCount: number;
  costBreakdown?: CandidateCostBreakdown;
};

type ExportRoute = {
  service_day_index?: unknown;
  plate_number?: unknown;
  driver_name?: unknown;
  total_distance_km?: unknown;
  total_duration_minutes?: unknown;
  cost?: {
    total_cost_vnd?: unknown;
    toll_cost_vnd?: number;
    overnight_allowance_vnd?: number;
    weight_balance_penalty_vnd?: number;
  };
  end_location?: { name?: string } | null;
  province_hops?: string[];
  rest_breaks?: { start_time_sec: number; end_time_sec: number }[];
  stops?: Array<Record<string, unknown>>;
};

function buildDirectResultDatasourceUrl(rawUrl: string): string {
  const sep = rawUrl.includes('?') ? '&' : '?';
  let next = rawUrl;
  if (!/([?&])connection_limit=/.test(next)) next += `${next.includes('?') ? '&' : '?'}connection_limit=1`;
  else next = next.replace(/([?&])connection_limit=\d+/, '$1connection_limit=1');
  if (!/([?&])pool_timeout=/.test(next)) next += `${sep.startsWith('?') && !next.includes('?') ? '?' : '&'}pool_timeout=15`;
  return next;
}

@Injectable()
export class OptimizationJobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OptimizationJobsService.name);
  private readonly memoryJobCache = new Map<string, CachedPublicJobPayload>();
  private readonly inFlightPublicJobLoads = new Map<
    string,
    Promise<ReturnType<OptimizationJobsService['toPublicJob']>>
  >();
  private directResultPrisma?: PrismaClient;
  private warmupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(OPTIMIZATION_QUEUE) private readonly queue: Queue,
    private readonly tripsService: TripsService,
    private readonly outbox: OutboxService,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly jobControl?: OptimizationJobControlService,
    @Optional() private readonly events?: EventsGateway,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID !== undefined) return;
    this.warmupTimer = setTimeout(() => {
      void this.warmLatestHubJob();
    }, 1500);
    this.warmupTimer.unref();
  }

  async onModuleDestroy() {
    if (this.warmupTimer) clearTimeout(this.warmupTimer);
    if (this.directResultPrisma) {
      await this.directResultPrisma.$disconnect().catch(() => undefined);
      this.directResultPrisma = undefined;
    }
  }

  private getDirectResultPrisma(): PrismaClient | null {
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID !== undefined) return null;
    const directUrl = process.env.DIRECT_URL?.trim();
    if (!directUrl) return null;
    if (!this.directResultPrisma) {
      this.directResultPrisma = new PrismaClient({
        datasources: { db: { url: buildDirectResultDatasourceUrl(directUrl) } },
      });
    }
    return this.directResultPrisma;
  }

  private async warmLatestHubJob(): Promise<void> {
    try {
      const redis = await getQueueRedisClient(this.queue);
      if (!redis) return;
      const [meta] = await this.prisma.$queryRaw<
        Array<Omit<Parameters<OptimizationJobsService['toPublicJob']>[0], 'result'>>
      >`
        SELECT j.id, j."branchId", j.status, j."schemaVersion", j.parameters,
          j."errorCode", j."errorMessage", j."attemptCount", j."startedAt", j."completedAt",
          j."createdAt", j."updatedAt",
          jsonb_build_object(
            'transportMode', j."requestSnapshot"->'transportMode',
            'planningEpochIso', j."requestSnapshot"->'planningEpochIso',
            'earliestDepartureAt', j."requestSnapshot"->'earliestDepartureAt',
            'scheduleMode', j."requestSnapshot"->'scheduleMode',
            'searchBudgetSeconds', j."requestSnapshot"->'searchBudgetSeconds'
          ) AS "requestSnapshot"
        FROM optimization_jobs j
        WHERE COALESCE(j."requestSnapshot"->>'transportMode', j.parameters->>'transportMode') = 'HUB_TO_HUB'
          AND j.status IN ('SUCCEEDED', 'APPLIED')
        ORDER BY j."createdAt" DESC, j.id DESC
        LIMIT 1`;
      if (!meta) return;
      await this.resolveMetaWithCache(meta, redis);
      this.logger.log(`Đã làm ấm cache Redis cho optimization job ${meta.id}`);
    } catch (error) {
      this.logger.warn(
        `Không thể pre-warm optimization job cache: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async create(user: JobUser, dto: RunAutomaticOptimizationDto) {
    const companyWide = dto.companyWide === true;
    if (companyWide) {
      assertCompanyPermission(user, 'trips.plan');
      if (dto.branchId) {
        throw new BadRequestException('Lượt tối ưu toàn công ty cần phạm vi riêng');
      }
    }
    const anchor = companyWide
      ? await this.prisma.branch.findFirst({ where: { active: true }, orderBy: { id: 'asc' }, select: { id: true } })
      : null;
    if (companyWide && !anchor) throw new NotFoundException('Không có chi nhánh đang hoạt động');
    const branchId = anchor?.id ?? resolveBranchScope(user, dto.branchId);
    const effectiveSettings = this.settingsService
      ? await this.settingsService.resolveEffectiveSettings(companyWide ? null : branchId)
      : null;
    const request = {
      ...(dto.transportMode ? { transportMode: dto.transportMode } : {}),
      ...(dto.rollingDispatch ? { rollingDispatch: true } : {}),
      ...(dto.reoptimizeRemaining ? { reoptimizeRemaining: true } : {}),
      ...(companyWide ? { companyWide: true } : {}),
      branchId,
      scheduleMode: dto.scheduleMode ?? null,
      customStartTime: dto.customStartTime ?? null,
      searchBudgetSeconds: dto.searchBudgetSeconds ?? null,
    };
    const requestHash = createHash('sha256')
      .update(JSON.stringify(companyWide ? { ...request, branchId: null } : request))
      .digest('hex');

    const existing = await this.prisma.optimizationJob.findUnique({
      where: {
        createdById_idempotencyKey: {
          createdById: user.id,
          idempotencyKey: dto.idempotencyKey,
        },
      },
    });
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new ConflictException(
          'Cùng idempotency key nhưng nội dung yêu cầu tối ưu khác lần gửi trước',
        );
      }
      return existing.status === 'SUCCEEDED' ? this.get(user, existing.id) : this.toPublicJob(existing);
    }

    let job;
    const queueId = await optimizationQueueId(this.queue);
    let supersededQueuedIds: string[] = [];
    let supersededRunningIds: string[] = [];
    try {
      job = await this.prisma.$transaction(async (tx) => {
        // Cancel older branch-wide queued/running jobs so the latest request never stalls behind abandoned runs.
        const staleCandidates =
          typeof tx.optimizationJob.findMany === 'function'
            ? ((await tx.optimizationJob.findMany({
                where: {
                  ...(companyWide ? { parameters: { path: ['companyWide'], equals: true } } : { branchId }),
                  status: { in: ['PENDING', 'RETRYING', 'RUNNING', 'CANCEL_REQUESTED'] },
                },
                select: { id: true, status: true, parameters: true },
              })) ?? [])
            : [];
        const branchWideStale = staleCandidates.filter((row) => {
          if (!belongsToQueue(row.parameters, queueId)) return false;
          const params =
            row.parameters && typeof row.parameters === 'object' && !Array.isArray(row.parameters)
              ? (row.parameters as Record<string, unknown>)
              : {};
          return (params.companyWide === true) === companyWide;
        });
        supersededQueuedIds = branchWideStale
          .filter((row) => row.status === 'PENDING' || row.status === 'RETRYING')
          .map((row) => row.id);
        supersededRunningIds = branchWideStale
          .filter((row) => row.status === 'RUNNING' || row.status === 'CANCEL_REQUESTED')
          .map((row) => row.id);
        const cancelledAt = new Date();
        if (supersededQueuedIds.length > 0 && typeof tx.optimizationJob.updateMany === 'function') {
          await tx.optimizationJob.updateMany({
            where: {
              id: { in: supersededQueuedIds },
              status: { in: ['PENDING', 'RETRYING'] },
            },
            data: {
              status: 'CANCELLED',
              cancelledAt,
              completedAt: cancelledAt,
              leaseUntil: null,
              leaseOwner: null,
            },
          });
        }
        const activeToRequestCancel = branchWideStale
          .filter((row) => row.status === 'RUNNING')
          .map((row) => row.id);
        if (activeToRequestCancel.length > 0 && typeof tx.optimizationJob.updateMany === 'function') {
          await tx.optimizationJob.updateMany({
            where: {
              id: { in: activeToRequestCancel },
              status: 'RUNNING',
            },
            data: {
              status: 'CANCEL_REQUESTED',
              cancelledAt,
            },
          });
        }
        const created = await tx.optimizationJob.create({
          data: {
            status: 'PENDING',
            branchId,
            createdById: user.id,
            idempotencyKey: dto.idempotencyKey,
            requestHash,
            requestSnapshot: request,
            schemaVersion: '2',
            policyVersion: effectiveSettings?.policyVersion ?? null,
            parameters: {
              ...request,
              ...(queueId ? { optimizationQueueId: queueId } : {}),
              policyVersion: effectiveSettings?.policyVersion ?? null,
              progress: {
                stage: 'QUEUED',
                details: {},
                updatedAt: new Date().toISOString(),
              },
            },
          },
        });
        const directLocalDispatch = Boolean(process.env.TMS_OUTBOX_INSTANCE_ID?.trim());
        await this.outbox.enqueue(
          {
            aggregateType: 'OptimizationJob',
            aggregateId: created.id,
            eventType: 'OPTIMIZATION_JOB_CREATED',
            payload: { jobId: created.id, branchId },
          },
          tx,
          directLocalDispatch ? { publishedAt: new Date() } : undefined,
        );
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const concurrent = await this.prisma.optimizationJob.findUnique({
          where: {
            createdById_idempotencyKey: {
              createdById: user.id,
              idempotencyKey: dto.idempotencyKey,
            },
          },
        });
        if (concurrent?.requestHash === requestHash) {
          return concurrent.status === 'SUCCEEDED' ? this.get(user, concurrent.id) : this.toPublicJob(concurrent);
        }
        throw new ConflictException(
          'Cùng idempotency key nhưng nội dung yêu cầu tối ưu khác lần gửi trước',
        );
      }
      throw error;
    }

    for (const oldId of supersededQueuedIds) {
      if (typeof this.queue?.getJob === 'function') {
        const queuedJob = await this.queue.getJob(oldId).catch(() => undefined);
        if (queuedJob) {
          await queuedJob.remove().catch(() => undefined);
        }
      }
      this.events?.emitOptimizationJobUpdate(companyWide ? 'ALL' : branchId, {
        jobId: oldId,
        status: 'CANCELLED',
      });
    }
    for (const runningId of supersededRunningIds) {
      this.jobControl?.abort(runningId);
      void this.jobControl?.notifyPythonCancel(runningId);
      this.events?.emitOptimizationJobUpdate(companyWide ? 'ALL' : branchId, {
        jobId: runningId,
        status: 'CANCEL_REQUESTED',
      });
    }

    if (process.env.TMS_OUTBOX_INSTANCE_ID?.trim() && typeof this.queue?.add === 'function') {
      await this.queue.add(
        OPTIMIZATION_JOB_NAME,
        { jobId: job.id },
        {
          jobId: job.id,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      );
    }

    return this.toPublicJob(job);
  }

  async list(user: JobUser, branchId?: string) {
    const companyWide = branchId === 'ALL';
    if (companyWide) assertCompanyPermission(user, 'trips.plan');
    const scope: Prisma.OptimizationJobWhereInput = companyWide
      ? { parameters: { path: ['companyWide'], equals: true } }
      : { branchId: resolveBranchScope(user, branchId),
          OR: [
            { parameters: { path: ['companyWide'], equals: Prisma.AnyNull } },
            { parameters: { path: ['companyWide'], equals: false } },
          ] };
    const jobs = await this.prisma.optimizationJob.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return jobs.map((job) => this.toPublicJob(job));
  }

  async get(user: JobUser, id: string) {
    const job = await this.readPublicJob(user, Prisma.sql`WHERE j.id = ${id}`);
    if (!job) throw new NotFoundException(`Không tìm thấy optimization job ${id}`);
    return job;
  }

  async getLatestRestorable(user: JobUser, branchId?: string, transportMode?: 'HUB_TO_HUB') {
    const companyWide = branchId === 'ALL';
    if (companyWide) assertCompanyPermission(user, 'trips.plan');
    const scope = companyWide
      ? Prisma.sql`j.parameters->'companyWide' = 'true'::jsonb`
      : Prisma.sql`j."branchId" = ${resolveBranchScope(user, branchId)} AND j.parameters->'companyWide' IS DISTINCT FROM 'true'::jsonb`;
    return this.readPublicJob(user, Prisma.sql`
      WHERE ${scope}
        ${transportMode ? Prisma.sql`AND COALESCE(j."requestSnapshot"->>'transportMode', j.parameters->>'transportMode') = ${transportMode}` : Prisma.empty}
        AND j.status IN ('PENDING','RUNNING','RETRYING','CANCEL_REQUESTED','SUCCEEDED','APPLIED')
      ORDER BY j."createdAt" DESC, j.id DESC LIMIT 1
    `);
  }

  private setMemoryCachedPublicJob(cacheKey: string, payload: CachedPublicJobPayload) {
    if (this.memoryJobCache.has(cacheKey)) {
      this.memoryJobCache.delete(cacheKey);
    } else if (this.memoryJobCache.size >= MAX_MEMORY_PUBLIC_JOB_CACHE) {
      const oldestKey = this.memoryJobCache.keys().next().value;
      if (oldestKey !== undefined) this.memoryJobCache.delete(oldestKey);
    }
    this.memoryJobCache.set(cacheKey, payload);
  }

  private getMemoryCachedPublicJob(cacheKey: string): CachedPublicJobPayload | undefined {
    const cached = this.memoryJobCache.get(cacheKey);
    if (!cached) return undefined;
    this.memoryJobCache.delete(cacheKey);
    this.memoryJobCache.set(cacheKey, cached);
    return cached;
  }

  private authorizePublicJob(
    user: JobUser,
    job: { branchId: string; parameters: Prisma.JsonValue | null },
  ) {
    if (this.isCompanyJob(job.parameters)) assertCompanyPermission(user, 'trips.plan');
    if (!hasPermission(user, 'trips.plan', job.branchId)) {
      throw new ForbiddenException('Không có quyền truy cập job ngoài chi nhánh');
    }
  }

  private mergeCachedPublicJob(
    meta: Omit<Parameters<OptimizationJobsService['toPublicJob']>[0], 'result'>,
    cached: CachedPublicJobPayload,
  ) {
    return {
      ...this.toPublicJob({ ...meta, result: null }, cached.candidates),
      result: cached.result,
      ...(cached.error ? { error: cached.error } : {}),
    };
  }

  private async hydrateFullPublicJob(
    job: Parameters<OptimizationJobsService['toPublicJob']>[0] & {
      summaries: Parameters<OptimizationJobsService['toCandidateSummary']>[0][];
    },
  ) {
    job.result = await readCandidateSnapshot<Prisma.JsonValue>(this.queue, job.result);
    const snapshot = this.toPublicJob(
      job,
      job.summaries.map((result) => this.toCandidateSummary(result)),
    );
    if ((snapshot.status === 'SUCCEEDED' || snapshot.status === 'APPLIED') && !snapshot.result) {
      return {
        ...snapshot,
        error: {
          code: 'OPTIMIZATION_RESULT_UNAVAILABLE',
          message:
            'Không đọc được chi tiết phương án đã lưu của lượt này. Hãy tải lại trang hoặc chạy tối ưu mới.',
        },
      };
    }
    return snapshot;
  }

  private async queryFullPublicJobRows(filter: Prisma.Sql) {
    type Row = Parameters<OptimizationJobsService['toPublicJob']>[0] & {
      summaries: Parameters<OptimizationJobsService['toCandidateSummary']>[0][];
    };
    return this.prisma.$queryRaw<Row[]>`
      SELECT j.id, j."branchId", j.status, j."schemaVersion", j.parameters,
        CASE WHEN j.status = 'APPLIED' AND jsonb_typeof(j.parameters->'appliedCandidateNumber') = 'number'
          THEN (SELECT r."resultSnapshot" FROM optimization_results r
            WHERE r."optimizationJobId" = j.id
              AND r."candidateNumber" = (j.parameters->>'appliedCandidateNumber')::numeric)
          ELSE j.result
        END AS result,
        j."errorCode", j."errorMessage", j."attemptCount", j."startedAt", j."completedAt",
        j."createdAt", j."updatedAt",
        jsonb_build_object(
          'transportMode', j."requestSnapshot"->'transportMode',
          'planningEpochIso', j."requestSnapshot"->'planningEpochIso',
          'earliestDepartureAt', j."requestSnapshot"->'earliestDepartureAt',
          'scheduleMode', j."requestSnapshot"->'scheduleMode',
          'searchBudgetSeconds', j."requestSnapshot"->'searchBudgetSeconds'
        ) AS "requestSnapshot",
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'candidateNumber', r."candidateNumber", 'feasibilityStatus', r."feasibilityStatus",
          'objectiveBreakdown', r."objectiveBreakdown",
          'costBreakdown', jsonb_build_object(
            'fuelCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'fuel_cost_vnd',
            'vehicleFixedCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'vehicle_fixed_cost_vnd',
            'driverCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'driver_cost_vnd',
            'cargoHoldingCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'cargo_holding_cost_vnd',
            'lateDeliveryPenaltyVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'late_delivery_penalty_vnd',
            'tollCostVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."tollCostVnd"
              ELSE NULL
            END,
            'overnightAllowanceVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."overnightAllowanceVnd"
              ELSE NULL
            END,
            'weightBalancePenaltyVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."weightBalancePenaltyVnd"
              ELSE NULL
            END,
            'transferFeeVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."transferFeeVnd"
              ELSE NULL
            END,
            'splitFeeVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."splitFeeVnd"
              ELSE NULL
            END
          )) ORDER BY r."candidateNumber")
          FROM optimization_results r
          LEFT JOIN LATERAL (
            SELECT
              COALESCE(SUM(COALESCE((rt->'cost'->>'toll_cost_vnd')::bigint, 0)), 0) AS "tollCostVnd",
              COALESCE(SUM(COALESCE((rt->'cost'->>'overnight_allowance_vnd')::bigint, 0)), 0) AS "overnightAllowanceVnd",
              COALESCE(SUM(COALESCE((rt->'cost'->>'weight_balance_penalty_vnd')::bigint, 0)), 0) AS "weightBalancePenaltyVnd",
              COALESCE(SUM(COALESCE((rt->'cost'->>'transfer_fee_vnd')::bigint, 0)), 0) AS "transferFeeVnd",
              COALESCE(SUM(COALESCE((rt->'cost'->>'split_fee_vnd')::bigint, 0)), 0) AS "splitFeeVnd"
            FROM jsonb_array_elements(
              CASE
                WHEN NOT (r."objectiveBreakdown" ? 'fuelCostVnd')
                  AND jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array'
                  THEN r."resultSnapshot"->'proposal'->'result'->'routes'
                ELSE '[]'::jsonb
              END
            ) rt
          ) rt_agg ON TRUE
          WHERE r."optimizationJobId" = j.id), '[]'::jsonb) AS summaries
      FROM optimization_jobs j ${filter}`;
  }

  private async queryJobSummariesOnly(jobId: string) {
    type SummaryRow = Parameters<OptimizationJobsService['toCandidateSummary']>[0];
    return this.prisma.$queryRaw<SummaryRow[]>`
      SELECT
        r."candidateNumber",
        r."feasibilityStatus",
        r."objectiveBreakdown",
        CASE
          WHEN r."objectiveBreakdown" ? 'fuelCostVnd' THEN NULL
          ELSE jsonb_build_object(
            'fuelCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'fuel_cost_vnd',
            'vehicleFixedCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'vehicle_fixed_cost_vnd',
            'driverCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'driver_cost_vnd',
            'cargoHoldingCostVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'cargo_holding_cost_vnd',
            'lateDeliveryPenaltyVnd', r."resultSnapshot"->'proposal'->'result'->'benchmarks'->'or_tools'->'late_delivery_penalty_vnd',
            'tollCostVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."tollCostVnd"
              ELSE NULL
            END,
            'overnightAllowanceVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."overnightAllowanceVnd"
              ELSE NULL
            END,
            'weightBalancePenaltyVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."weightBalancePenaltyVnd"
              ELSE NULL
            END,
            'transferFeeVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."transferFeeVnd"
              ELSE NULL
            END,
            'splitFeeVnd', CASE
              WHEN jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array' THEN rt_agg."splitFeeVnd"
              ELSE NULL
            END
          )
        END AS "costBreakdown"
      FROM optimization_results r
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(SUM(COALESCE((rt->'cost'->>'toll_cost_vnd')::bigint, 0)), 0) AS "tollCostVnd",
          COALESCE(SUM(COALESCE((rt->'cost'->>'overnight_allowance_vnd')::bigint, 0)), 0) AS "overnightAllowanceVnd",
          COALESCE(SUM(COALESCE((rt->'cost'->>'weight_balance_penalty_vnd')::bigint, 0)), 0) AS "weightBalancePenaltyVnd",
          COALESCE(SUM(COALESCE((rt->'cost'->>'transfer_fee_vnd')::bigint, 0)), 0) AS "transferFeeVnd",
          COALESCE(SUM(COALESCE((rt->'cost'->>'split_fee_vnd')::bigint, 0)), 0) AS "splitFeeVnd"
        FROM jsonb_array_elements(
          CASE
            WHEN NOT (r."objectiveBreakdown" ? 'fuelCostVnd')
              AND jsonb_typeof(r."resultSnapshot"->'proposal'->'result'->'routes') = 'array'
              THEN r."resultSnapshot"->'proposal'->'result'->'routes'
            ELSE '[]'::jsonb
          END
        ) rt
      ) rt_agg ON TRUE
      WHERE r."optimizationJobId" = ${jobId}
      ORDER BY r."candidateNumber"`;
  }

  private async readPublicJob(user: JobUser, filter: Prisma.Sql) {
    type MetaRow = Omit<Parameters<OptimizationJobsService['toPublicJob']>[0], 'result'>;
    const redis = await getQueueRedisClient(this.queue);
    if (!redis) {
      const [job] = await this.queryFullPublicJobRows(filter);
      if (!job) return null;
      this.authorizePublicJob(user, job);
      return this.hydrateFullPublicJob(job);
    }

    // Metadata-only lookup avoids pulling multi-megabyte JSONB over WAN/pooler when cached in Redis.
    const [meta] = await this.prisma.$queryRaw<MetaRow[]>`
      SELECT j.id, j."branchId", j.status, j."schemaVersion", j.parameters,
        j."errorCode", j."errorMessage", j."attemptCount", j."startedAt", j."completedAt",
        j."createdAt", j."updatedAt",
        jsonb_build_object(
          'transportMode', j."requestSnapshot"->'transportMode',
          'planningEpochIso', j."requestSnapshot"->'planningEpochIso',
          'earliestDepartureAt', j."requestSnapshot"->'earliestDepartureAt',
          'scheduleMode', j."requestSnapshot"->'scheduleMode',
          'searchBudgetSeconds', j."requestSnapshot"->'searchBudgetSeconds'
        ) AS "requestSnapshot"
      FROM optimization_jobs j ${filter}`;
    if (!meta) return null;
    this.authorizePublicJob(user, meta);
    return this.resolveMetaWithCache(meta, redis);
  }

  private async resolveMetaWithCache(
    meta: Omit<Parameters<OptimizationJobsService['toPublicJob']>[0], 'result'>,
    redis: NonNullable<Awaited<ReturnType<typeof getQueueRedisClient>>>,
  ) {
    const updatedAtIso = meta.updatedAt instanceof Date
      ? meta.updatedAt.toISOString()
      : new Date(meta.updatedAt).toISOString();
    const isCacheableStatus = TERMINAL_CACHED_JOB_STATUSES.has(meta.status);
    const cacheKey = `${PUBLIC_JOB_CACHE_PREFIX}${meta.id}:${updatedAtIso}`;

    if (isCacheableStatus) {
      const memCached = this.getMemoryCachedPublicJob(cacheKey);
      if (memCached) return this.mergeCachedPublicJob(meta, memCached);
      try {
        const raw = await redis.get(cacheKey);
        if (raw) {
          const decoded = await decodeCompressedJson<CachedPublicJobPayload>(raw);
          if (decoded && Array.isArray(decoded.candidates)) {
            this.setMemoryCachedPublicJob(cacheKey, decoded);
            return this.mergeCachedPublicJob(meta, decoded);
          }
        }
      } catch {
        // Fall through to DB query if Redis cache read/decode fails.
      }
    }

    const flightKey = `${cacheKey}:${meta.status}`;
    let inFlight = this.inFlightPublicJobLoads.get(flightKey);
    if (!inFlight) {
      inFlight = (async () => {
        const direct = this.getDirectResultPrisma();
        let fullRow:
          | (Parameters<OptimizationJobsService['toPublicJob']>[0] & {
              summaries: Parameters<OptimizationJobsService['toCandidateSummary']>[0][];
            })
          | undefined;
        if (direct) {
          try {
            // Session pooler (5432) streams multi-megabyte JSONB ~5x faster than transaction pooler (6543).
            const [resultRows, summaries] = await Promise.all([
              direct.$queryRaw<Array<{ result: Prisma.JsonValue | null }>>`
                SELECT result FROM optimization_jobs WHERE id = ${meta.id}`,
              this.queryJobSummariesOnly(meta.id),
            ]);
            if (resultRows[0]) {
              fullRow = { ...meta, result: resultRows[0].result, summaries };
            }
          } catch (error) {
            this.logger.warn(
              `Direct result lookup failed for job ${meta.id}, falling back to default pooler: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        if (!fullRow) {
          const [fallbackRow] = await this.queryFullPublicJobRows(Prisma.sql`WHERE j.id = ${meta.id}`);
          fullRow = fallbackRow;
        }
        if (!fullRow) {
          return this.toPublicJob({ ...meta, result: null });
        }
        const snapshot = await this.hydrateFullPublicJob(fullRow);
        if (TERMINAL_CACHED_JOB_STATUSES.has(snapshot.status) && snapshot.error?.code !== 'OPTIMIZATION_RESULT_UNAVAILABLE') {
          const payload: CachedPublicJobPayload = {
            result: snapshot.result,
            candidates: snapshot.candidates,
            error: snapshot.error,
          };
          this.setMemoryCachedPublicJob(cacheKey, payload);
          if (typeof redis.set === 'function') {
            try {
              const encoded = await encodeCompressedJson(payload);
              await redis.set(cacheKey, encoded, 'EX', PUBLIC_JOB_CACHE_TTL_SECONDS);
            } catch {
              // Ignore Redis cache write error so API response still succeeds.
            }
          }
        }
        return snapshot;
      })().finally(() => {
        if (this.inFlightPublicJobLoads.get(flightKey) === inFlight) {
          this.inFlightPublicJobLoads.delete(flightKey);
        }
      });
      this.inFlightPublicJobLoads.set(flightKey, inFlight);
    }
    return inFlight;
  }

  async getCandidate(user: JobUser, id: string, candidateNumber: number) {
    if (!Number.isInteger(candidateNumber) || candidateNumber < 1 || candidateNumber > 10) {
      throw new NotFoundException(`Số thứ tự phương án ${candidateNumber} không hợp lệ`);
    }
    await this.getAuthorizedJob(user, id);
    const candidate = await this.prisma.optimizationResult.findUnique({
      where: {
        optimizationJobId_candidateNumber: {
          optimizationJobId: id,
          candidateNumber,
        },
      },
    });
    if (!candidate || candidate.feasibilityStatus !== 'FEASIBLE') {
      throw new NotFoundException(
        `Không tìm thấy phương án ${candidateNumber} của optimization job ${id}`,
      );
    }
    const stored = await readCandidateSnapshot<StoredJobResult>(
      this.queue,
      candidate.resultSnapshot,
    );
    const proposal = stored?.proposal as { result?: unknown } | undefined;
    if (!proposal || !isCompleteStoredResult(proposal.result)) {
      throw new ConflictException(`Phương án ${candidateNumber} có dữ liệu không hợp lệ`);
    }
    return {
      candidateNumber,
      result: proposal.result,
      summary: this.toCandidateSummary({
        ...candidate,
        costBreakdown: extractCandidateCostBreakdown(
          proposal.result as FleetOptimizationResult,
        ),
      }),
    };
  }

  async authorizeRollingScheduleDemo(user: JobUser, id: string) {
    const job = await this.getAuthorizedJob(user, id);
    const seed = (job.requestSnapshot as { scheduleDemoSeed?: unknown } | null)?.scheduleDemoSeed;
    if ((job.status !== 'SUCCEEDED' && job.status !== 'APPLIED') || !seed) {
      throw new ConflictException('Hãy chạy một đợt tối ưu mới để tạo lịch mô phỏng từ ngày 1.');
    }
    return seed;
  }

  async openRollingScheduleDemo(user: JobUser, id: string, candidateNumber: number) {
    const seed = await this.authorizeRollingScheduleDemo(user, id);
    const candidate = await this.getCandidate(user, id, candidateNumber);
    const result = candidate.result as FleetOptimizationResult;
    if (!result.rolling_dispatch || !result.routes.length || result.active_trip_suffixes?.plans.length) {
      throw new ConflictException('Phương án này không có lịch cuốn chiếu đầy đủ để tiếp tục mô phỏng.');
    }
    return this.tripsService.openRollingScheduleDemo(user.id, id, candidateNumber, seed, result);
  }

  async stopAndTakeBest(user: JobUser, id: string) {
    const job = await this.getAuthorizedJob(user, id);
    if (['SUCCEEDED', 'PARTIAL'].includes(job.status)) {
      return this.get(user, id);
    }
    if (job.status !== 'RUNNING') {
      throw new ConflictException(`Không thể dừng lấy phương án ở trạng thái ${job.status}`);
    }
    const params =
      job.parameters && typeof job.parameters === 'object' && !Array.isArray(job.parameters)
        ? (job.parameters as Record<string, unknown>)
        : {};
    const storedProgress =
      params.progress && typeof params.progress === 'object' && !Array.isArray(params.progress)
        ? (params.progress as Record<string, unknown>)
        : {};
    const storedDetails =
      storedProgress.details && typeof storedProgress.details === 'object' && !Array.isArray(storedProgress.details)
        ? (storedProgress.details as Record<string, unknown>)
        : {};
    if (storedDetails.stopRequested === true) {
      return this.toPublicJob(job);
    }
    if (storedDetails.hasVerifiedSolution !== true) {
      throw new ConflictException('Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.');
    }

    await this.jobControl?.notifyPythonStop(id);
    this.jobControl?.requestStop(id);

    const nextParams: Prisma.InputJsonValue = {
      ...params,
      progress: {
        ...storedProgress,
        details: {
          ...storedDetails,
          stopRequested: true,
        },
      },
    };
    await this.prisma.optimizationJob.updateMany({
      where: { id, status: 'RUNNING', attemptCount: job.attemptCount, updatedAt: job.updatedAt },
      data: { parameters: nextParams },
    });
    const updated = await this.getAuthorizedJob(user, id);
    this.events?.emitOptimizationJobUpdate(this.isCompanyJob(job.parameters) ? 'ALL' : job.branchId, {
      jobId: id,
      status: this.toPublicJob(updated).status,
    });
    return this.toPublicJob(updated);
  }

  async cancel(user: JobUser, id: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const job = await this.getAuthorizedJob(user, id);
      if (job.status === 'CANCELLED') return this.toPublicJob(job);
      if (job.status === 'CANCEL_REQUESTED') {
        this.jobControl?.abort(id);
        void this.jobControl?.notifyPythonCancel(id);
        return this.toPublicJob(job);
      }
      if (!['RUNNING', 'PENDING', 'RETRYING'].includes(job.status)) {
        throw new ConflictException(`Không thể hủy job ở trạng thái ${job.status}`);
      }

      const now = new Date();
      const nextStatus = job.status === 'RUNNING' ? 'CANCEL_REQUESTED' : 'CANCELLED';
      const changed = await this.prisma.optimizationJob.updateMany({
        where: { id, status: job.status },
        data: {
          status: nextStatus,
          cancelledAt: now,
          ...(nextStatus === 'CANCELLED' ? { completedAt: now, leaseUntil: null, leaseOwner: null } : {}),
        },
      });
      if (changed.count !== 1) continue;
      if (nextStatus === 'CANCELLED') {
        const queuedJob = await this.queue.getJob(id).catch(() => undefined);
        if (queuedJob) await queuedJob.remove().catch(() => undefined);
      } else {
        this.jobControl?.abort(id);
        void this.jobControl?.notifyPythonCancel(id);
      }
      const updated = await this.getAuthorizedJob(user, id);
      this.events?.emitOptimizationJobUpdate(this.isCompanyJob(job.parameters) ? 'ALL' : job.branchId, { jobId: id, status: updated.status });
      return this.toPublicJob(updated);
    }
    throw new ConflictException('Trạng thái job vừa thay đổi. Vui lòng thử hủy lại.');
  }

  async apply(user: JobUser, id: string, candidateNumber = 1, costSelectionReason?: string) {
    const job = await this.getAuthorizedJob(user, id);
    if (job.status !== 'SUCCEEDED') {
      throw new ConflictException(`Job ${id} chưa sẵn sàng để áp dụng`);
    }
    // Parse PostgreSQL JSON text directly so Prisma cannot round signed decimal values.
    const [row] = await this.prisma.$queryRaw<Array<{ snapshot: string | null }>>`
      SELECT COALESCE(r."resultSnapshot", CASE WHEN ${candidateNumber} = 1 THEN j.result END)::text AS snapshot
      FROM optimization_jobs j
      LEFT JOIN optimization_results r ON r."optimizationJobId" = j.id AND r."candidateNumber" = ${candidateNumber}
      WHERE j.id = ${id}`;
    if (!row?.snapshot && candidateNumber !== 1) {
      throw new NotFoundException(`Không tìm thấy phương án ${candidateNumber} của job ${id}`);
    }
    const stored = await readCandidateSnapshot<StoredJobResult>(
      this.queue,
      row?.snapshot ? JSON.parse(row.snapshot) : null,
    );
    if (!stored?.proposal || !stored.signature) {
      throw new ConflictException(`Job ${id} thiếu kết quả đã lưu`);
    }

    const applied = await this.tripsService.applyAutomaticOptimization(
      {
        proposal: stored.proposal,
        signature: stored.signature,
      },
      { ...user, branchId: user.branchId ?? undefined },
      id,
      candidateNumber,
      costSelectionReason,
    );
    return { jobId: id, status: 'APPLIED', ...applied };
  }

  async exportCandidates(user: JobUser, id: string) {
    const job = await this.getAuthorizedJob(user, id);
    const candidates = await this.prisma.optimizationResult.findMany({
      where: { optimizationJobId: id, feasibilityStatus: 'FEASIBLE' },
      orderBy: { candidateNumber: 'asc' },
    });
    if (candidates.length === 0) {
      throw new ConflictException(`Job ${id} chưa có phương án để xuất`);
    }

    const hydratedByCandidate = new Map<number, StoredJobResult | null>();
    await Promise.all(
      candidates.map(async (row) => {
        const stored = await readCandidateSnapshot<StoredJobResult>(
          this.queue,
          row.resultSnapshot,
        );
        hydratedByCandidate.set(row.candidateNumber, stored);
      }),
    );

    if (candidates.some(row => {
      const stored = hydratedByCandidate.get(row.candidateNumber);
      return !isCompleteStoredResult(stored?.proposal?.result);
    })) throw new ConflictException('Không thể xuất phương án chưa giao đủ.');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TMS Logistics';
    workbook.created = new Date();
    const comparison = workbook.addWorksheet('Chuỗi nghiệm cải thiện', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    comparison.columns = [
      { header: 'Hạng', key: 'rank', width: 10 },
      { header: 'Chiến lược tìm kiếm', key: 'searchStrategy', width: 32 },
      { header: 'Objective solver', key: 'solverObjective', width: 22 },
      { header: 'Tổng chi phí (VND)', key: 'cost', width: 22 },
      { header: 'Chênh lệch với hạng 1 (VND)', key: 'gap', width: 30 },
      { header: 'Quãng đường (km)', key: 'distance', width: 20 },
      { header: 'Thời gian (phút)', key: 'duration', width: 20 },
      { header: 'Số lượt chuyến', key: 'routes', width: 18 },
      { header: 'Đơn chưa xếp', key: 'unassigned', width: 18 },
      { header: 'Trạng thái', key: 'status', width: 18 },
    ];
    const summaries = candidates.map((candidate) => this.toCandidateSummary(candidate));
    const bestCost = summaries[0].totalCostVnd;
    for (const summary of summaries) {
      comparison.addRow({
        rank: summary.candidateNumber,
        searchStrategy: summary.searchStrategy ?? 'Khởi tạo',
        solverObjective: summary.solverObjective,
        cost: summary.totalCostVnd,
        gap: summary.totalCostVnd - bestCost,
        distance: summary.totalDistanceKm,
        duration: summary.totalDurationMinutes,
        routes: summary.routeCount,
        unassigned: summary.unassignedOrderCount,
        status: summary.feasibilityStatus,
      });
    }
    comparison.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    comparison.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF155E75' },
    };
    comparison.getColumn('cost').numFmt = '#,##0';
    comparison.getColumn('gap').numFmt = '#,##0';
    comparison.getColumn('distance').numFmt = '#,##0.00';
    comparison.getColumn('duration').numFmt = '#,##0.0';
    comparison.autoFilter = 'A1:J1';

    const details = workbook.addWorksheet('Chi tiết tuyến', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    details.columns = [
      { header: 'Hạng nghiệm', key: 'rank', width: 18 },
      { header: 'Tuyến', key: 'route', width: 10 },
      { header: 'Ngày phục vụ', key: 'day', width: 16 },
      { header: 'Biển số xe', key: 'plate', width: 18 },
      { header: 'Tài xế', key: 'driver', width: 24 },
      { header: 'Chi phí tuyến (VND)', key: 'cost', width: 24 },
      { header: 'Quãng đường (km)', key: 'distance', width: 20 },
      { header: 'Thời gian (phút)', key: 'duration', width: 20 },
      { header: 'Thứ tự điểm dừng', key: 'stops', width: 60 },
      { header: 'Điểm kết thúc', key: 'end', width: 28 },
      { header: 'Tỉnh đi qua', key: 'provinces', width: 30 },
      { header: 'Phí đường (VND)', key: 'toll', width: 20 },
      { header: 'Phụ cấp qua đêm (VND)', key: 'overnight', width: 24 },
      { header: 'Phạt lệch tải (VND)', key: 'balance', width: 22 },
      { header: 'Giờ nghỉ bắt buộc', key: 'rest', width: 54 },
    ];
    for (const candidate of candidates) {
      const stored = hydratedByCandidate.get(candidate.candidateNumber)!;
      const result = (stored.proposal as { result?: { routes?: ExportRoute[] } })
        ?.result;
      const epoch = typeof stored.proposal?.planningEpochIso === 'string'
        ? Date.parse(stored.proposal.planningEpochIso)
        : Number.NaN;
      const clock = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
      });
      const formatRestTime = (seconds: number) => Number.isFinite(epoch)
        ? clock.format(new Date(epoch + seconds * 1000))
        : `+${seconds}s`;
      for (const [routeIndex, route] of (result?.routes ?? []).entries()) {
        const stops = Array.isArray(route.stops) ? route.stops : [];
        details.addRow({
          rank: candidate.candidateNumber,
          route: routeIndex + 1,
          day: Number(route.service_day_index ?? 0) + 1,
          plate: String(route.plate_number ?? ''),
          driver: String(route.driver_name ?? ''),
          cost: Number(route.cost?.total_cost_vnd ?? 0),
          distance: Number(route.total_distance_km ?? 0),
          duration: Number(route.total_duration_minutes ?? 0),
          end: route.end_location?.name,
          provinces: route.province_hops?.join(' → '),
          toll: route.cost?.toll_cost_vnd,
          overnight: route.cost?.overnight_allowance_vnd,
          balance: route.cost?.weight_balance_penalty_vnd,
          rest: route.rest_breaks?.map(breakEntry =>
            `${formatRestTime(breakEntry.start_time_sec)}–${formatRestTime(breakEntry.end_time_sec)}`,
          ).join('\n'),
          stops: stops
            .map((stop: Record<string, unknown>) => {
              const isHub = typeof stop.hub_location_id === 'string' && stop.hub_location_id.length > 0;
              const verb =
                stop.stop_type === 'PICKUP'
                  ? isHub
                    ? 'Nhận Hub'
                    : 'Lấy'
                  : isHub
                    ? 'Giao Hub'
                    : 'Giao';
              return `${verb} ${String(stop.order_id ?? '')}`;
            })
            .join(' → '),
        });
      }
    }
    details.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    details.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF155E75' },
    };
    details.getColumn('cost').numFmt = '#,##0';
    details.getColumn('distance').numFmt = '#,##0.00';
    details.getColumn('duration').numFmt = '#,##0.0';
    for (const column of ['toll', 'overnight', 'balance']) details.getColumn(column).numFmt = '#,##0';
    details.getColumn('rest').alignment = { wrapText: true, vertical: 'top' };
    details.autoFilter = 'A1:O1';

    const note = comparison.addRow([]);
    note.getCell(1).value =
      'Các phương án được trích xuất từ các lượt chạy Hybrid ALNS độc lập song song. Hạng 1 là phương án tối ưu chi phí nhất giao đủ 100% đơn.';
    comparison.mergeCells(note.number, 1, note.number, 10);
    note.getCell(1).font = { italic: true, color: { argb: 'FF475569' } };

    return {
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename: `chuoi-nghiem-toi-uu-${job.branchId}-${id}.xlsx`,
    };
  }

  private isCompanyJob(parameters: Prisma.JsonValue) {
    return !!parameters && typeof parameters === 'object' && !Array.isArray(parameters)
      && parameters.companyWide === true;
  }

  private async getAuthorizedJob(user: JobUser, id: string) {
    const job = await this.prisma.optimizationJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException(`Không tìm thấy optimization job ${id}`);
    if (this.isCompanyJob(job.parameters)) assertCompanyPermission(user, 'trips.plan');
    if (!hasPermission(user, 'trips.plan', job.branchId)) {
      throw new ForbiddenException('Không có quyền truy cập job ngoài chi nhánh');
    }
    return job;
  }

  private toPublicJob(job: {
    id: string;
    branchId: string;
    status: string;
    schemaVersion: string;
    requestSnapshot: Prisma.JsonValue;
    parameters: Prisma.JsonValue | null;
    result: Prisma.JsonValue | null;
    errorCode: string | null;
    errorMessage: string | null;
    attemptCount: number;
    startedAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }, candidates: CandidateSummary[] = []) {
    const stored = job.result as unknown as StoredJobResult | null;
    const proposal = stored?.proposal as { result?: unknown } | undefined;
    const snapshot = job.requestSnapshot as {
      transportMode?: unknown;
      planningEpochIso?: unknown;
      earliestDepartureAt?: unknown;
      scheduleMode?: unknown;
      searchBudgetSeconds?: unknown;
    };
    const parameters =
      job.parameters &&
      typeof job.parameters === 'object' &&
      !Array.isArray(job.parameters)
        ? job.parameters as Record<string, unknown>
        : {};
    const storedProgress =
      parameters.progress &&
      typeof parameters.progress === 'object' &&
      !Array.isArray(parameters.progress)
        ? parameters.progress as Record<string, unknown>
        : {};
    const progressDetailsRecord =
      storedProgress.details &&
      typeof storedProgress.details === 'object' &&
      !Array.isArray(storedProgress.details)
        ? (storedProgress.details as Record<string, unknown>)
        : {};
    const progressDetails = progressDetailsRecord;
    const effectiveStatus =
      job.status === 'RUNNING' && progressDetailsRecord.stopRequested === true
        ? 'STOP_REQUESTED'
        : job.status;
    const progressStage = OPTIMIZATION_PROGRESS_STAGES.includes(
      storedProgress.stage as (typeof OPTIMIZATION_PROGRESS_STAGES)[number],
    )
      ? storedProgress.stage
      : 'QUEUED';
    return {
      id: job.id,
      rollingDispatch: parameters.rollingDispatch === true,
      transportMode: snapshot.transportMode === 'HUB_TO_HUB' || parameters.transportMode === 'HUB_TO_HUB' ? 'HUB_TO_HUB' : null,
      branchId: this.isCompanyJob(job.parameters) ? 'ALL' : job.branchId,
      status: effectiveStatus,
      appliedCandidateNumber: job.status === 'APPLIED' && typeof parameters.appliedCandidateNumber === 'number'
        && Number.isInteger(parameters.appliedCandidateNumber) && parameters.appliedCandidateNumber > 0
        ? parameters.appliedCandidateNumber : null,
      schemaVersion: job.schemaVersion,
      planningEpochIso:
        typeof snapshot.planningEpochIso === 'string'
          ? snapshot.planningEpochIso
          : null,
      earliestDepartureAt: typeof snapshot.earliestDepartureAt === 'string' ? snapshot.earliestDepartureAt : null,
      scheduleMode:
        typeof snapshot.scheduleMode === 'string' ? snapshot.scheduleMode : null,
      searchBudgetSeconds:
        typeof snapshot.searchBudgetSeconds === 'number'
          ? snapshot.searchBudgetSeconds
          : null,
      progress: {
        stage: progressStage,
        details: progressDetails,
        updatedAt:
          typeof storedProgress.updatedAt === 'string'
            ? storedProgress.updatedAt
            : null,
      },
      result: isCompleteStoredResult(proposal?.result) ? proposal?.result : null,
      candidates: candidates.filter(candidate => candidate.feasibilityStatus === 'FEASIBLE' && !candidate.unassignedOrderCount),
      error: job.errorCode
        ? { code: job.errorCode, message: job.errorMessage }
        : null,
      attemptCount: job.attemptCount,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  private toCandidateSummary(result: {
    candidateNumber: number;
    feasibilityStatus: string;
    objectiveBreakdown: Prisma.JsonValue;
    costBreakdown?: unknown;
  }): CandidateSummary {
    const objective =
      result.objectiveBreakdown &&
      typeof result.objectiveBreakdown === 'object' &&
      !Array.isArray(result.objectiveBreakdown)
        ? result.objectiveBreakdown as Record<string, unknown>
        : {};
    const costBreakdown =
      parseCandidateCostBreakdown(objective) ??
      parseCandidateCostBreakdown(result.costBreakdown);
    return {
      candidateNumber: result.candidateNumber,
      rank: Number(objective.rank ?? result.candidateNumber),
      searchStrategy: typeof objective.searchStrategy === 'string' ? objective.searchStrategy : 'Nghiệm trung gian (cũ)',
      improvementSequence: Number(objective.improvementSequence ?? result.candidateNumber),
      solverObjective: Number(objective.solverObjective ?? 0),
      planningSpanDays: Number(objective.planningSpanDays ?? 0),
      driverCalendarSalaryVnd: Number(objective.driverCalendarSalaryVnd ?? 0),
      driverIdleSalaryAllocationVnd: Number(
        objective.driverIdleSalaryAllocationVnd ?? 0,
      ),
      operationalLatePenaltyVnd: Number(
        objective.operationalLatePenaltyVnd ?? 0,
      ),
      ...(typeof objective.departureDayWorkSec === 'number' ? { departureDayWorkSec: objective.departureDayWorkSec } : {}),
      ...(typeof objective.departureDayDriverCount === 'number' ? { departureDayDriverCount: objective.departureDayDriverCount } : {}),
      ...(typeof objective.departureDayDeliveries === 'number' ? { departureDayDeliveries: objective.departureDayDeliveries } : {}),
      ...(typeof objective.estimatedLateOrderCount === 'number' &&
          typeof objective.estimatedLatePenaltyVnd === 'number' ? {
        estimatedLateOrderCount: objective.estimatedLateOrderCount,
        estimatedLatePenaltyVnd: objective.estimatedLatePenaltyVnd,
      } : {}),
      isBestFound: objective.isBestFound === true,
      feasibilityStatus: result.feasibilityStatus,
      totalCostVnd: Number(objective.totalCostVnd ?? 0),
      totalDistanceKm: Number(objective.totalDistanceKm ?? 0),
      totalDurationMinutes: Number(objective.totalDurationMinutes ?? 0),
      routeCount: Number(objective.routeCount ?? 0),
      unassignedOrderCount: Number(objective.unassignedOrderCount ?? 0),
      ...(typeof objective.deferredOrderCount === 'number'
        ? { deferredOrderCount: objective.deferredOrderCount }
        : {}),
      extraOrderTrips: Number(objective.extraOrderTrips ?? 0),
      splitOrderCount: Number(objective.splitOrderCount ?? 0),
      maxTripsPerOrder: Number(objective.maxTripsPerOrder ?? 0),
      extraRequestTrips: Number(objective.extraRequestTrips ?? 0),
      activeRouteCount: Number(
        objective.activeRouteCount ?? objective.routeCount ?? 0,
      ),
      physicalVehicleCount: Number(
        objective.physicalVehicleCount ?? objective.routeCount ?? 0,
      ),
      deliveryVisitCount: Number(objective.deliveryVisitCount ?? 0),
      ...(costBreakdown ? { costBreakdown } : {}),
    };
  }
}
