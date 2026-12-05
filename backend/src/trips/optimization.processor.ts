import { MapboxMatrixRateLimitException } from '../mapbox/mapbox.service';
import { AuthService } from '../auth/auth.service';
import {
  BadRequestException,
  GatewayTimeoutException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Prisma } from '@prisma/client';
import { Job, UnrecoverableError } from 'bullmq';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { TripsService } from './trips.service';
import {
  OPTIMIZATION_JOB_NAME,
  OPTIMIZATION_QUEUE,
} from './optimization-jobs.service';
import { RunAutomaticOptimizationDto } from './dto/run-automatic-optimization.dto';
import {
  OptimizationProgressDetails,
  OptimizationProgressUpdate,
} from './optimization-progress';
import {
  isOptimizationAbortError,
  OptimizationJobControlService,
  OptimizerCompatibilityException,
} from './optimization-job-control.service';
import { extractCandidateCostBreakdown } from './optimizer-contract';
import { encodeCandidateSnapshot } from './optimization-result-store';

type QueuePayload = { jobId: string };
const OPTIMIZATION_LEASE_DURATION_MS = 45_000;
const OPTIMIZATION_HEARTBEAT_INTERVAL_MS = 10_000;

@Processor(OPTIMIZATION_QUEUE, { concurrency: 1, lockDuration: 120_000 })
export class OptimizationProcessor extends WorkerHost {
  private readonly logger = new Logger(OptimizationProcessor.name);
  private readonly workerId = `optimizer-${process.pid}-${randomUUID()}`;

  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly tripsService: TripsService,
    private readonly events: EventsGateway,
    @Optional() private readonly jobControl?: OptimizationJobControlService,
  ) {
    super();
  }

  async process(job: Job<QueuePayload, unknown, string>): Promise<void> {
    if (job.name !== OPTIMIZATION_JOB_NAME) {
      throw new Error(`Unknown optimization queue job: ${job.name}`);
    }
    const optimizationJob = await this.prisma.optimizationJob.findUnique({
      where: { id: job.data.jobId },
      include: { createdBy: true },
    });
    if (!optimizationJob || ['CANCELLED', 'CANCEL_REQUESTED', 'APPLIED'].includes(optimizationJob.status)) return;

    const snapshot = optimizationJob.requestSnapshot;
    const input = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot : {};
    const request: Prisma.JsonObject = {
      ...Object.fromEntries(['transportMode', 'deliveryBatchId', 'replanWithFleet', 'scheduleMode', 'customStartTime', 'searchBudgetSeconds']
        .filter(field => input[field] !== undefined).map(field => [field, input[field]])),
      ...(
      optimizationJob.parameters &&
      typeof optimizationJob.parameters === 'object' &&
      !Array.isArray(optimizationJob.parameters)
        ? optimizationJob.parameters
        : {}
      ),
    };
    let latestProgressDetails: OptimizationProgressDetails = {};
    const progressParameters = (
      update: OptimizationProgressUpdate,
    ): Prisma.InputJsonValue => ({
      ...request,
      progress: {
        stage: update.stage,
        details: latestProgressDetails,
        updatedAt: new Date().toISOString(),
      },
    });

    const startedAt = optimizationJob.startedAt ?? new Date();
    const leaseUntil = new Date(Date.now() + OPTIMIZATION_LEASE_DURATION_MS);
    const claimed = await this.prisma.optimizationJob.updateMany({
      where: {
        id: optimizationJob.id,
        OR: [
          { status: { in: ['PENDING', 'RETRYING'] } },
          { status: 'RUNNING', leaseUntil: { lt: new Date() } },
        ],
      },
      data: {
        status: 'RUNNING',
        parameters: progressParameters({ stage: 'LOADING_INPUT' }),
        startedAt,
        attemptCount: { increment: 1 },
        leaseUntil,
        leaseOwner: this.workerId,
        errorCode: null,
        errorMessage: null,
      },
    });
    if (claimed.count !== 1) return;
    const eventScope = request.companyWide === true ? 'ALL' : optimizationJob.branchId;
    this.emitStatus(eventScope, optimizationJob.id, 'RUNNING');

    const abortController =
      this.jobControl?.register(optimizationJob.id) ?? new AbortController();
    let heartbeatPending = false;
    const heartbeat = setInterval(async () => {
      if (heartbeatPending) return;
      heartbeatPending = true;
      try {
        const renewed = await this.prisma.optimizationJob.updateMany({
          where: {
            id: optimizationJob.id,
            status: 'RUNNING',
            leaseOwner: this.workerId,
          },
          data: { leaseUntil: new Date(Date.now() + OPTIMIZATION_LEASE_DURATION_MS) },
        });
        if (renewed.count === 0) {
          abortController.abort();
        }
      } catch (error) {
        this.logger.warn(`Lease heartbeat failed for ${optimizationJob.id}: ${this.errorMessage(error)}`);
      } finally {
        heartbeatPending = false;
      }
    }, OPTIMIZATION_HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();

    const reportProgress = async (update: OptimizationProgressUpdate) => {
      latestProgressDetails = {
        ...latestProgressDetails,
        ...(update.details ?? {}),
      };
      try {
        const changed = await this.prisma.optimizationJob.updateMany({
          where: {
            id: optimizationJob.id,
            status: 'RUNNING',
            leaseOwner: this.workerId,
          },
          data: {
            parameters: progressParameters(update),
          },
        });
        if (changed.count === 1) {
          this.emitStatus(eventScope, optimizationJob.id, 'RUNNING');
        }
      } catch (error) {
        this.logger.warn(
          `Không thể cập nhật tiến độ job ${optimizationJob.id}: ${this.errorMessage(error)}`,
        );
      }
    };

    const dto: RunAutomaticOptimizationDto = {
      ...(request.transportMode === 'HUB_TO_HUB' ? { transportMode: 'HUB_TO_HUB' as const } : {}),
      ...(typeof request.deliveryBatchId === 'string' ? { deliveryBatchId: request.deliveryBatchId } : {}),
      ...(request.replanWithFleet === true ? { replanWithFleet: true } : {}),
      ...(request.rollingDispatch === true ? { rollingDispatch: true } : {}),
      ...(request.reoptimizeRemaining === true ? { reoptimizeRemaining: true } : {}),
      idempotencyKey: optimizationJob.id,
      branchId: optimizationJob.branchId,
      ...(request.companyWide === true ? { companyWide: true } : {}),
      ...(typeof request.scheduleMode === 'string'
        ? { scheduleMode: request.scheduleMode as RunAutomaticOptimizationDto['scheduleMode'] }
        : {}),
      ...(typeof request.customStartTime === 'string'
        ? { customStartTime: request.customStartTime }
        : {}),
      ...(typeof request.searchBudgetSeconds === 'number'
        ? { searchBudgetSeconds: request.searchBudgetSeconds }
        : {}),
    };

    try {
      const candidateBatch = await this.tripsService.executeAutomaticOptimization(
        await this.auth.principalForWorker(optimizationJob.createdById),
        dto,
        optimizationJob.id,
        reportProgress,
      );
      await reportProgress({
        stage: 'SAVING_RESULTS',
        details: latestProgressDetails,
      });
      const latest = await this.prisma.optimizationJob.findUnique({
        where: { id: optimizationJob.id },
        select: { status: true },
      });
      if (latest?.status === 'CANCEL_REQUESTED') {
        await this.finalizeCancellation(optimizationJob.id, eventScope);
        return;
      }

      const storedResult = candidateBatch.best;
      const solverStatus = storedResult.proposal.result.status;
      const status =
        solverStatus === 'SUCCESS'
          ? 'SUCCEEDED'
          : solverStatus === 'ERROR'
            ? 'FAILED'
            : solverStatus;
      const persistenceStarted = performance.now();
      const candidateRows = await Promise.all(candidateBatch.candidates.map(
        async (candidate, index): Promise<Omit<Prisma.OptimizationResultCreateManyInput, 'optimizationJobId'>> => {
          const result = candidate.proposal.result;
          const planningObjective = result.planning_objective;
          const costBreakdown = extractCandidateCostBreakdown(result);
          return {
            id: randomUUID(),
            candidateNumber: index + 1,
            resultSnapshot: await encodeCandidateSnapshot(candidate as unknown as Prisma.InputJsonValue),
            feasibilityStatus: this.feasibilityStatus(result.status),
            objectiveBreakdown: {
              rank: candidate.rank ?? index + 1,
              searchStrategy: candidate.searchStrategy,
              improvementSequence: candidate.improvementSequence ?? candidate.rank ?? index + 1,
              solverObjective: candidate.solverObjective,
              planningSpanDays: planningObjective?.planning_span_days ?? 0,
              driverCalendarSalaryVnd:
                planningObjective?.driver_calendar_salary_vnd ?? 0,
              driverIdleSalaryAllocationVnd:
                planningObjective?.driver_idle_salary_allocation_vnd ?? 0,
              operationalLatePenaltyVnd:
                planningObjective?.operational_late_penalty_vnd ?? 0,
              isBestFound: candidate.isBestFound,
              totalCostVnd: result.total_cost_vnd,
              totalDistanceKm: result.total_distance_km,
              totalDurationMinutes: result.total_duration_minutes,
              routeCount: result.routes.length,
              unassignedOrderCount: result.unassigned_orders.length,
              ...(result.rolling_dispatch ? {
                deferredOrderCount: result.rolling_dispatch.deferredOrders.length,
              } : {}),
              extraOrderTrips: planningObjective?.extra_order_trips ?? 0,
              splitOrderCount: planningObjective?.split_order_count ?? 0,
              maxTripsPerOrder: planningObjective?.max_trips_per_order ?? 0,
              extraRequestTrips: planningObjective?.extra_request_trips ?? 0,
              activeRouteCount:
                planningObjective?.active_route_count ?? result.routes.length,
              physicalVehicleCount:
                planningObjective?.physical_vehicle_count ??
                new Set(result.routes.map((route) => route.vehicle_id)).size,
              deliveryVisitCount:
                planningObjective?.delivery_visit_count ?? 0,
              ...(costBreakdown ?? {}),
            },
            diagnostics: {
              source: 'HYBRID_FIRST',
              messages: result.diagnostics,
            },
          };
        },
      ));
      const bestIndex = candidateBatch.candidates.indexOf(storedResult);
      const bestCandidateNumber = bestIndex >= 0 ? bestIndex + 1 : 1;
      const bestSnapshot = storedResult === candidateBatch.candidates[0]
        ? null
        : JSON.stringify(storedResult);
      const completedAt = new Date();
      const canStageCandidates = typeof this.prisma.optimizationResult?.upsert === 'function';
      let stored: Array<{ stored: boolean }>;

      if (canStageCandidates) {
        // Lưu tuần tự từng phương án để tránh gửi 1 payload JSONB quá lớn qua pooler Supabase,
        // sau đó chốt atomically trên optimization_jobs bằng 1 câu SQL kiểm tra lease.
        for (const row of candidateRows) {
          const stillOwned = await this.prisma.optimizationJob.findFirst({
            where: {
              id: optimizationJob.id,
              status: 'RUNNING',
              leaseOwner: this.workerId,
            },
            select: { id: true },
          });
          if (!stillOwned) {
            await this.finalizeCancellation(optimizationJob.id, eventScope);
            return;
          }
          await this.prisma.optimizationResult.upsert({
            where: {
              optimizationJobId_candidateNumber: {
                optimizationJobId: optimizationJob.id,
                candidateNumber: row.candidateNumber,
              },
            },
            create: {
              id: row.id,
              optimizationJobId: optimizationJob.id,
              candidateNumber: row.candidateNumber,
              resultSnapshot: row.resultSnapshot,
              feasibilityStatus: row.feasibilityStatus,
              objectiveBreakdown: row.objectiveBreakdown,
              diagnostics: row.diagnostics,
            },
            update: {
              resultSnapshot: row.resultSnapshot,
              feasibilityStatus: row.feasibilityStatus,
              objectiveBreakdown: row.objectiveBreakdown,
              diagnostics: row.diagnostics,
            },
          });
        }
        stored = await this.prisma.$queryRaw<{ stored: boolean }[]>`
          WITH finalized AS (
            UPDATE optimization_jobs
            SET status = ${status},
                parameters = ${JSON.stringify(progressParameters({ stage: 'COMPLETED' }))}::jsonb,
                result = (
                  SELECT "resultSnapshot"
                  FROM optimization_results
                  WHERE "optimizationJobId" = ${optimizationJob.id}
                    AND "candidateNumber" = ${bestCandidateNumber}
                ),
                "completedAt" = ${completedAt},
                "updatedAt" = ${completedAt},
                "leaseUntil" = NULL,
                "leaseOwner" = NULL,
                "solverVersion" = 'hybrid-first-fastapi-v1'
            WHERE id = ${optimizationJob.id} AND status = 'RUNNING' AND "leaseOwner" = ${this.workerId}
            RETURNING id
          ), pruned AS (
            DELETE FROM optimization_results AS previous USING finalized
            WHERE previous."optimizationJobId" = finalized.id
              AND previous."candidateNumber" > ${candidateRows.length}
          )
          SELECT EXISTS (SELECT 1 FROM finalized) AS stored
        `;
      } else {
        // Fallback giữ tương thích khi unit test mock PrismaClient không có optimizationResult.upsert
        stored = await this.prisma.$queryRaw<{ stored: boolean }[]>`
          WITH incoming AS (
            SELECT * FROM jsonb_to_recordset(${JSON.stringify(candidateRows)}::jsonb) AS payload(
              id text, "candidateNumber" integer, "resultSnapshot" jsonb,
              "feasibilityStatus" "FeasibilityStatus", "objectiveBreakdown" jsonb, diagnostics jsonb
            )
          ), finalized AS (
            UPDATE optimization_jobs
            SET status = ${status},
                parameters = ${JSON.stringify(progressParameters({ stage: 'COMPLETED' }))}::jsonb,
                result = COALESCE(${bestSnapshot}::jsonb,
                  (SELECT "resultSnapshot" FROM incoming WHERE "candidateNumber" = 1)),
                "completedAt" = ${completedAt},
                "updatedAt" = ${completedAt},
                "leaseUntil" = NULL,
                "leaseOwner" = NULL,
                "solverVersion" = 'hybrid-first-fastapi-v1'
            WHERE id = ${optimizationJob.id} AND status = 'RUNNING' AND "leaseOwner" = ${this.workerId}
            RETURNING id
          ), written AS (
            INSERT INTO optimization_results (
              id, "optimizationJobId", "candidateNumber", "resultSnapshot",
              "feasibilityStatus", "objectiveBreakdown", diagnostics
            )
            SELECT incoming.id, finalized.id, incoming."candidateNumber", incoming."resultSnapshot",
                   incoming."feasibilityStatus", incoming."objectiveBreakdown", incoming.diagnostics
            FROM finalized CROSS JOIN incoming
            ON CONFLICT ("optimizationJobId", "candidateNumber") DO UPDATE
            SET "resultSnapshot" = EXCLUDED."resultSnapshot",
                "feasibilityStatus" = EXCLUDED."feasibilityStatus",
                "objectiveBreakdown" = EXCLUDED."objectiveBreakdown",
                diagnostics = EXCLUDED.diagnostics
          ), pruned AS (
            DELETE FROM optimization_results AS previous USING finalized
            WHERE previous."optimizationJobId" = finalized.id
              AND NOT EXISTS (
                SELECT 1 FROM incoming WHERE incoming."candidateNumber" = previous."candidateNumber"
              )
          )
          SELECT EXISTS (SELECT 1 FROM finalized) AS stored
        `;
      }
      if (!stored[0]?.stored) {
        await this.finalizeCancellation(optimizationJob.id, eventScope);
        return;
      }
      this.logger.log(
        JSON.stringify({
          event: 'optimization_job_finished',
          jobId: optimizationJob.id,
          status,
          persistenceDurationMs: Math.round(performance.now() - persistenceStarted),
          queueLagSeconds: Math.round(
            (startedAt.getTime() - optimizationJob.createdAt.getTime()) / 1000,
          ),
          attempt: optimizationJob.attemptCount + 1,
        }),
      );
      this.emitStatus(eventScope, optimizationJob.id, status);
    } catch (error) {
      if (isOptimizationAbortError(error, abortController.signal) &&
        await this.finalizeCancellation(optimizationJob.id, eventScope)) return;
      const isHttpTimeout = error instanceof GatewayTimeoutException;
      const isNonRetryable = isHttpTimeout || error instanceof BadRequestException
        || error instanceof MapboxMatrixRateLimitException
        || error instanceof OptimizerCompatibilityException;
      const finalAttempt =
        isNonRetryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const status = isHttpTimeout
        ? 'TIMEOUT'
        : finalAttempt
          ? 'FAILED'
          : 'RETRYING';
      await this.prisma.optimizationJob.updateMany({
        where: {
          id: optimizationJob.id,
          status: 'RUNNING',
          leaseOwner: this.workerId,
        },
        data: {
          status,
          errorCode: this.errorCode(error),
          errorMessage: this.errorMessage(error),
          ...(finalAttempt ? { completedAt: new Date() } : {}),
          leaseUntil: null,
          leaseOwner: null,
        },
      });
      this.emitStatus(eventScope, optimizationJob.id, status);
      this.logger.error(`Optimization job ${optimizationJob.id} failed`, error);
      if (isNonRetryable) {
        throw new UnrecoverableError(this.errorMessage(error));
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
      this.jobControl?.unregister(optimizationJob.id, abortController);
    }
  }

  private async finalizeCancellation(id: string, branchId: string): Promise<boolean> {
    const updated = await this.prisma.optimizationJob.updateMany({
      where: { id, status: 'CANCEL_REQUESTED', leaseOwner: this.workerId },
      data: {
        status: 'CANCELLED',
        completedAt: new Date(),
        leaseUntil: null,
        leaseOwner: null,
        result: Prisma.JsonNull,
      },
    });
    if (updated.count !== 1) return false;
    this.emitStatus(branchId, id, 'CANCELLED');
    return true;
  }

  private emitStatus(branchId: string, jobId: string, status: string) {
    this.events.emitOptimizationJobUpdate(branchId, { jobId, status });
  }

  private feasibilityStatus(status: string) {
    if (status === 'SUCCESS') return 'FEASIBLE' as const;
    if (status === 'PARTIAL') return 'PARTIAL' as const;
    if (status === 'INFEASIBLE') return 'INFEASIBLE' as const;
    return 'UNKNOWN' as const;
  }

  private errorCode(error: unknown) {
    if (error instanceof OptimizerCompatibilityException) return 'OPTIMIZER_VERSION_MISMATCH';
    if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
    if (error instanceof GatewayTimeoutException) {
      return 'OPTIMIZER_HTTP_TIMEOUT';
    }
    const candidate = error as { response?: { status?: number }; getStatus?: () => number };
    const status = candidate?.response?.status ?? candidate?.getStatus?.();
    return status ? `HTTP_${status}` : 'OPTIMIZATION_FAILED';
  }

  private errorMessage(error: unknown) {
    return error instanceof Error ? error.message.slice(0, 1000) : 'Optimization worker failed';
  }
}
