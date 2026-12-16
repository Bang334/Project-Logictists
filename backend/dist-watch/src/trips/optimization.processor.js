"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var OptimizationProcessor_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.OptimizationProcessor = void 0;
const mapbox_service_1 = require("../mapbox/mapbox.service");
const auth_service_1 = require("../auth/auth.service");
const common_1 = require("@nestjs/common");
const bullmq_1 = require("@nestjs/bullmq");
const client_1 = require("@prisma/client");
const bullmq_2 = require("bullmq");
const crypto_1 = require("crypto");
const prisma_service_1 = require("../prisma/prisma.service");
const events_gateway_1 = require("../events/events.gateway");
const trips_service_1 = require("./trips.service");
const optimization_jobs_service_1 = require("./optimization-jobs.service");
const optimization_job_control_service_1 = require("./optimization-job-control.service");
const optimizer_contract_1 = require("./optimizer-contract");
const optimization_result_store_1 = require("./optimization-result-store");
const OPTIMIZATION_LEASE_DURATION_MS = 45_000;
const OPTIMIZATION_HEARTBEAT_INTERVAL_MS = 10_000;
let OptimizationProcessor = OptimizationProcessor_1 = class OptimizationProcessor extends bullmq_1.WorkerHost {
    constructor(auth, prisma, tripsService, events, jobControl) {
        super();
        this.auth = auth;
        this.prisma = prisma;
        this.tripsService = tripsService;
        this.events = events;
        this.jobControl = jobControl;
        this.logger = new common_1.Logger(OptimizationProcessor_1.name);
        this.workerId = `optimizer-${process.pid}-${(0, crypto_1.randomUUID)()}`;
    }
    async process(job) {
        if (job.name !== optimization_jobs_service_1.OPTIMIZATION_JOB_NAME) {
            throw new Error(`Unknown optimization queue job: ${job.name}`);
        }
        const optimizationJob = await this.prisma.optimizationJob.findUnique({
            where: { id: job.data.jobId },
            include: { createdBy: true },
        });
        if (!optimizationJob || ['CANCELLED', 'CANCEL_REQUESTED', 'APPLIED'].includes(optimizationJob.status))
            return;
        const request = (optimizationJob.parameters &&
            typeof optimizationJob.parameters === 'object' &&
            !Array.isArray(optimizationJob.parameters)
            ? optimizationJob.parameters
            : {});
        let latestProgressDetails = {};
        const progressParameters = (update) => ({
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
        if (claimed.count !== 1)
            return;
        const eventScope = request.companyWide === true ? 'ALL' : optimizationJob.branchId;
        this.emitStatus(eventScope, optimizationJob.id, 'RUNNING');
        const abortController = this.jobControl?.register(optimizationJob.id) ?? new AbortController();
        let heartbeatPending = false;
        const heartbeat = setInterval(async () => {
            if (heartbeatPending)
                return;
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
            }
            catch (error) {
                this.logger.warn(`Lease heartbeat failed for ${optimizationJob.id}: ${this.errorMessage(error)}`);
            }
            finally {
                heartbeatPending = false;
            }
        }, OPTIMIZATION_HEARTBEAT_INTERVAL_MS);
        heartbeat.unref();
        const reportProgress = async (update) => {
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
            }
            catch (error) {
                this.logger.warn(`Không thể cập nhật tiến độ job ${optimizationJob.id}: ${this.errorMessage(error)}`);
            }
        };
        const dto = {
            ...(request.rollingDispatch === true ? { rollingDispatch: true } : {}),
            ...(request.reoptimizeRemaining === true ? { reoptimizeRemaining: true } : {}),
            idempotencyKey: optimizationJob.id,
            branchId: optimizationJob.branchId,
            ...(request.companyWide === true ? { companyWide: true } : {}),
            ...(typeof request.scheduleMode === 'string'
                ? { scheduleMode: request.scheduleMode }
                : {}),
            ...(typeof request.customStartTime === 'string'
                ? { customStartTime: request.customStartTime }
                : {}),
            ...(typeof request.searchBudgetSeconds === 'number'
                ? { searchBudgetSeconds: request.searchBudgetSeconds }
                : {}),
        };
        try {
            const candidateBatch = await this.tripsService.executeAutomaticOptimization(await this.auth.principalForWorker(optimizationJob.createdById), dto, optimizationJob.id, reportProgress);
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
            const status = solverStatus === 'SUCCESS'
                ? 'SUCCEEDED'
                : solverStatus === 'ERROR'
                    ? 'FAILED'
                    : solverStatus;
            const persistenceStarted = performance.now();
            const candidateRows = await Promise.all(candidateBatch.candidates.map(async (candidate, index) => {
                const result = candidate.proposal.result;
                const planningObjective = result.planning_objective;
                const costBreakdown = (0, optimizer_contract_1.extractCandidateCostBreakdown)(result);
                return {
                    id: (0, crypto_1.randomUUID)(),
                    candidateNumber: index + 1,
                    resultSnapshot: await (0, optimization_result_store_1.encodeCandidateSnapshot)(candidate),
                    feasibilityStatus: this.feasibilityStatus(result.status),
                    objectiveBreakdown: {
                        rank: candidate.rank ?? index + 1,
                        searchStrategy: candidate.searchStrategy,
                        improvementSequence: candidate.improvementSequence ?? candidate.rank ?? index + 1,
                        solverObjective: candidate.solverObjective,
                        planningSpanDays: planningObjective?.planning_span_days ?? 0,
                        driverCalendarSalaryVnd: planningObjective?.driver_calendar_salary_vnd ?? 0,
                        driverIdleSalaryAllocationVnd: planningObjective?.driver_idle_salary_allocation_vnd ?? 0,
                        operationalLatePenaltyVnd: planningObjective?.operational_late_penalty_vnd ?? 0,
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
                        activeRouteCount: planningObjective?.active_route_count ?? result.routes.length,
                        physicalVehicleCount: planningObjective?.physical_vehicle_count ??
                            new Set(result.routes.map((route) => route.vehicle_id)).size,
                        deliveryVisitCount: planningObjective?.delivery_visit_count ?? 0,
                        ...(costBreakdown ?? {}),
                    },
                    diagnostics: {
                        source: 'HYBRID_FIRST',
                        messages: result.diagnostics,
                    },
                };
            }));
            const bestIndex = candidateBatch.candidates.indexOf(storedResult);
            const bestCandidateNumber = bestIndex >= 0 ? bestIndex + 1 : 1;
            const bestSnapshot = storedResult === candidateBatch.candidates[0]
                ? null
                : JSON.stringify(storedResult);
            const completedAt = new Date();
            const canStageCandidates = typeof this.prisma.optimizationResult?.upsert === 'function';
            let stored;
            if (canStageCandidates) {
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
                stored = await this.prisma.$queryRaw `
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
            }
            else {
                stored = await this.prisma.$queryRaw `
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
            this.logger.log(JSON.stringify({
                event: 'optimization_job_finished',
                jobId: optimizationJob.id,
                status,
                persistenceDurationMs: Math.round(performance.now() - persistenceStarted),
                queueLagSeconds: Math.round((startedAt.getTime() - optimizationJob.createdAt.getTime()) / 1000),
                attempt: optimizationJob.attemptCount + 1,
            }));
            this.emitStatus(eventScope, optimizationJob.id, status);
        }
        catch (error) {
            if ((0, optimization_job_control_service_1.isOptimizationAbortError)(error, abortController.signal) &&
                await this.finalizeCancellation(optimizationJob.id, eventScope))
                return;
            const isHttpTimeout = error instanceof common_1.GatewayTimeoutException;
            const isNonRetryable = isHttpTimeout || error instanceof common_1.BadRequestException
                || error instanceof mapbox_service_1.MapboxMatrixRateLimitException
                || error instanceof optimization_job_control_service_1.OptimizerCompatibilityException;
            const finalAttempt = isNonRetryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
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
                throw new bullmq_2.UnrecoverableError(this.errorMessage(error));
            }
            throw error;
        }
        finally {
            clearInterval(heartbeat);
            this.jobControl?.unregister(optimizationJob.id, abortController);
        }
    }
    async finalizeCancellation(id, branchId) {
        const updated = await this.prisma.optimizationJob.updateMany({
            where: { id, status: 'CANCEL_REQUESTED', leaseOwner: this.workerId },
            data: {
                status: 'CANCELLED',
                completedAt: new Date(),
                leaseUntil: null,
                leaseOwner: null,
                result: client_1.Prisma.JsonNull,
            },
        });
        if (updated.count !== 1)
            return false;
        this.emitStatus(branchId, id, 'CANCELLED');
        return true;
    }
    emitStatus(branchId, jobId, status) {
        this.events.emitOptimizationJobUpdate(branchId, { jobId, status });
    }
    feasibilityStatus(status) {
        if (status === 'SUCCESS')
            return 'FEASIBLE';
        if (status === 'PARTIAL')
            return 'PARTIAL';
        if (status === 'INFEASIBLE')
            return 'INFEASIBLE';
        return 'UNKNOWN';
    }
    errorCode(error) {
        if (error instanceof optimization_job_control_service_1.OptimizerCompatibilityException)
            return 'OPTIMIZER_VERSION_MISMATCH';
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError)
            return error.code;
        if (error instanceof common_1.GatewayTimeoutException) {
            return 'OPTIMIZER_HTTP_TIMEOUT';
        }
        const candidate = error;
        const status = candidate?.response?.status ?? candidate?.getStatus?.();
        return status ? `HTTP_${status}` : 'OPTIMIZATION_FAILED';
    }
    errorMessage(error) {
        return error instanceof Error ? error.message.slice(0, 1000) : 'Optimization worker failed';
    }
};
exports.OptimizationProcessor = OptimizationProcessor;
exports.OptimizationProcessor = OptimizationProcessor = OptimizationProcessor_1 = __decorate([
    (0, bullmq_1.Processor)(optimization_jobs_service_1.OPTIMIZATION_QUEUE, { concurrency: 1, lockDuration: 120_000 }),
    __param(4, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [auth_service_1.AuthService,
        prisma_service_1.PrismaService,
        trips_service_1.TripsService,
        events_gateway_1.EventsGateway,
        optimization_job_control_service_1.OptimizationJobControlService])
], OptimizationProcessor);
//# sourceMappingURL=optimization.processor.js.map