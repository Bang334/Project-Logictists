import { MapboxMatrixRateLimitException } from '../mapbox/mapbox.service';
import { AuthService } from '../auth/auth.service';
import {
  BadRequestException,
  GatewayTimeoutException,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Prisma } from '@prisma/client';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { belongsToQueue, optimizationQueueId } from './optimization-queue-scope';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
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
  InvalidOptimizerResultException,
  OptimizerExecutionFailedException,
  OptimizerTrackingLostException,
  OptimizerCompatibilityException,
} from './optimization-job-control.service';
import { extractCandidateCostBreakdown } from './optimizer-contract';
import { encodeCandidateSnapshot } from './optimization-result-store';

type QueuePayload = { jobId: string };
const OPTIMIZATION_LEASE_DURATION_MS = 90_000;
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
    @InjectQueue(OPTIMIZATION_QUEUE) private readonly queue?: Queue,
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
    if (!belongsToQueue(optimizationJob.parameters, this.queue && await optimizationQueueId(this.queue))) return;

    const snapshot = optimizationJob.requestSnapshot;
    const input = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot : {};
    const request: Prisma.JsonObject = {
      ...Object.fromEntries(['transportMode', 'scheduleMode', 'customStartTime', 'searchBudgetSeconds']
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
          // A stalled BullMQ delivery may reclaim preparation, never an in-flight search.
          {
            status: 'RUNNING', leaseUntil: { lt: new Date() },
            OR: ['LOADING_INPUT', 'BUILDING_MATRIX'].map(stage => ({
              parameters: { path: ['progress', 'stage'], equals: stage },
            })),
          },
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
        ...(this.jobControl?.isStopRequested(optimizationJob.id) ? { stopRequested: true } : {}),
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
            leaseUntil: new Date(Date.now() + OPTIMIZATION_LEASE_DURATION_MS),
          },
        });
        if (changed.count === 1) {
          this.emitStatus(
            eventScope,
            optimizationJob.id,
            latestProgressDetails.stopRequested === true ? 'STOP_REQUESTED' : 'RUNNING',
          );
        }
      } catch (error) {
        this.logger.warn(
          `Không thể cập nhật tiến độ job ${optimizationJob.id}: ${this.errorMessage(error)}`,
        );
      }
    };

    const dto: RunAutomaticOptimizationDto = {
      ...(request.transportMode === 'HUB_TO_HUB' ? { transportMode: 'HUB_TO_HUB' as const } : {}),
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
              departureDayWorkSec: planningObjective?.departure_day_work_sec ?? null,
              departureDayDriverCount: planningObjective?.departure_day_driver_count ?? null,
              departureDayDeliveries: planningObjective?.departure_day_deliveries ?? null,
              estimatedLateOrderCount: planningObjective?.estimated_late_order_count ?? null,
              estimatedLatePenaltyVnd: planningObjective?.estimated_late_penalty_vnd ?? null,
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
      const bestIndex = candidateBatch.candidates.findIndex((c) => c === storedResult);
      const bestCandidateNumber = bestIndex >= 0 ? bestIndex + 1 : 1;
      const bestSnapshot = storedResult === candidateBatch.candidates[0]
        ? null
        : JSON.stringify(storedResult);
      const completedAt = new Date();
      const canStageCandidates = typeof this.prisma.$executeRaw === 'function';
      let stored: Array<{ stored: boolean }>;

      if (canStageCandidates) {
        // Lưu tuần tự từng phương án để tránh gửi 1 payload JSONB quá lớn qua pooler Supabase,
        // sau đó chốt atomically trên optimization_jobs bằng 1 câu SQL kiểm tra lease.
        for (const row of candidateRows) {
          // Bind JSON text so signed numbers reach PostgreSQL without Prisma reserializing them.
          const written = await this.prisma.$executeRaw`
            WITH owned_job AS (
              SELECT id FROM optimization_jobs
              WHERE id = ${optimizationJob.id} AND status = 'RUNNING' AND "leaseOwner" = ${this.workerId}
              FOR UPDATE
            )
            INSERT INTO optimization_results (
              id, "optimizationJobId", "candidateNumber", "resultSnapshot",
              "feasibilityStatus", "objectiveBreakdown", diagnostics
            )
            SELECT ${row.id}, id, ${row.candidateNumber}, ${JSON.stringify(row.resultSnapshot)}::jsonb,
                   ${row.feasibilityStatus}::"FeasibilityStatus",
                   ${JSON.stringify(row.objectiveBreakdown)}::jsonb, ${JSON.stringify(row.diagnostics)}::jsonb
            FROM owned_job
            ON CONFLICT ("optimizationJobId", "candidateNumber") DO UPDATE
            SET "resultSnapshot" = EXCLUDED."resultSnapshot",
                "feasibilityStatus" = EXCLUDED."feasibilityStatus",
                "objectiveBreakdown" = EXCLUDED."objectiveBreakdown",
                diagnostics = EXCLUDED.diagnostics
          `;
          if (written === 0) {
            await this.finalizeCancellation(optimizationJob.id, eventScope);
            return;
          }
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
        // Fallback giữ tương thích khi unit test mock PrismaClient không có $executeRaw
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
      if (process.env.NODE_ENV !== 'test') {
        try {
          const logsDir = path.resolve(process.cwd(), '..', 'logs');
          fs.mkdirSync(logsDir, { recursive: true });
          const exportPath = path.join(logsDir, `driver-assignments-${optimizationJob.id}.json`);
          const epochMs = Date.parse(storedResult.proposal.planningEpochIso);
          const toIso = (sec: number) =>
            Number.isFinite(epochMs) ? new Date(epochMs + sec * 1000).toISOString() : null;
          const driverAssignments = storedResult.proposal.result.routes.map((route) => ({
            driver_id: route.driver_id ?? null,
            driver_name: route.driver_name ?? null,
            driver_license_class: route.driver_license_class ?? null,
            vehicle_id: route.vehicle_id,
            plate_number: route.plate_number,
            route_id: route.route_id,
            service_day_index: route.service_day_index,
            start_time_sec: route.start_time_sec,
            end_time_sec: route.end_time_sec,
            start_time_iso: toIso(route.start_time_sec),
            end_time_iso: toIso(route.end_time_sec),
            total_driving_sec: route.total_driving_sec ?? null,
            mandatory_rest_sec: route.mandatory_rest_sec ?? 0,
            total_distance_km: route.total_distance_km,
            total_duration_minutes: route.total_duration_minutes,
            rest_breaks: route.rest_breaks ?? [],
            timeline: route.timeline ?? null,
            return_travel_time_sec: route.return_travel_time_sec,
            return_waiting_time_sec: route.return_waiting_time_sec,
            stops: route.stops.map((stop) => ({
              sequence: stop.sequence,
              stop_type: stop.stop_type,
              order_id: stop.order_id,
              location_name: stop.location_name,
              arrival_time_sec: stop.arrival_time_sec,
              departure_time_sec: stop.departure_time_sec,
              travel_time_sec: stop.travel_time_sec,
              waiting_time_sec: stop.waiting_time_sec,
              service_time_sec: stop.service_time_sec,
              items_loaded: stop.items_loaded,
              items_unloaded: stop.items_unloaded,
              current_weight_kg: stop.current_weight_kg,
            })),
          }));
          fs.writeFileSync(
            exportPath,
            JSON.stringify(
              {
                jobId: optimizationJob.id,
                branchId: optimizationJob.branchId,
                status,
                planningEpochIso: storedResult.proposal.planningEpochIso,
                completedAt: completedAt.toISOString(),
                totalRoutes: driverAssignments.length,
                totalDrivers: new Set(driverAssignments.map((r) => r.driver_id).filter(Boolean)).size,
                driverAssignments,
              },
              null,
              2,
            ),
            'utf8',
          );
        } catch (exportErr) {
          this.logger.warn(`Không thể ghi file JSON phân công tài xế cho job ${optimizationJob.id}`, exportErr);
        }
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
        || error instanceof InvalidOptimizerResultException
        || error instanceof OptimizerExecutionFailedException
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
    if (error instanceof OptimizerTrackingLostException) return 'OPTIMIZER_TRACKING_LOST';
    if (error instanceof OptimizerExecutionFailedException) return 'OPTIMIZER_EXECUTION_FAILED';
    if (error instanceof InvalidOptimizerResultException) return 'OPTIMIZER_INVALID_RESULT';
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
