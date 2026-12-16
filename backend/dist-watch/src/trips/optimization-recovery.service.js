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
var OptimizationRecoveryService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.OptimizationRecoveryService = void 0;
const common_1 = require("@nestjs/common");
const bullmq_1 = require("@nestjs/bullmq");
const bullmq_2 = require("bullmq");
const events_gateway_1 = require("../events/events.gateway");
const prisma_service_1 = require("../prisma/prisma.service");
const optimization_jobs_service_1 = require("./optimization-jobs.service");
const RECOVERY_POLL_INTERVAL_MS = 15_000;
const PENDING_OUTBOX_GRACE_MS = 20_000;
const ACTIVE_QUEUE_STATES = new Set([
    'waiting',
    'active',
    'delayed',
    'prioritized',
    'waiting-children',
]);
let OptimizationRecoveryService = OptimizationRecoveryService_1 = class OptimizationRecoveryService {
    constructor(prisma, queue, events) {
        this.prisma = prisma;
        this.queue = queue;
        this.events = events;
        this.logger = new common_1.Logger(OptimizationRecoveryService_1.name);
        this.recovering = false;
    }
    async onApplicationBootstrap() {
        await this.recover(true);
        this.timer = setInterval(() => {
            void this.recover(false).catch((error) => this.logger.error('Optimization job recovery failed', error));
        }, RECOVERY_POLL_INTERVAL_MS);
        this.timer.unref();
    }
    onModuleDestroy() {
        if (this.timer)
            clearInterval(this.timer);
    }
    async recover(isBootstrap = false) {
        if (this.recovering)
            return;
        this.recovering = true;
        try {
            const now = new Date();
            const pendingBefore = isBootstrap
                ? now
                : new Date(now.getTime() - PENDING_OUTBOX_GRACE_MS);
            const abandonedCancels = await this.prisma.optimizationJob.findMany({
                where: {
                    status: 'CANCEL_REQUESTED',
                    OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
                },
                select: { id: true, branchId: true, parameters: true },
                take: 100,
            });
            let finalizedCancelCount = 0;
            for (const cancelledJob of abandonedCancels) {
                const queuedJob = await this.queue.getJob(cancelledJob.id).catch(() => undefined);
                const state = queuedJob ? await queuedJob.getState().catch(() => null) : null;
                if (state === 'active' && !isBootstrap) {
                    continue;
                }
                if (queuedJob && state !== 'active') {
                    await queuedJob.remove().catch(() => undefined);
                }
                const updated = await this.prisma.optimizationJob.updateMany({
                    where: { id: cancelledJob.id, status: 'CANCEL_REQUESTED' },
                    data: {
                        status: 'CANCELLED',
                        completedAt: now,
                        leaseUntil: null,
                        leaseOwner: null,
                    },
                });
                if (updated.count === 1) {
                    finalizedCancelCount += 1;
                    const params = cancelledJob.parameters;
                    const companyWide = params && typeof params === 'object' && !Array.isArray(params)
                        && params.companyWide === true;
                    this.events?.emitOptimizationJobUpdate(companyWide ? 'ALL' : cancelledJob.branchId, {
                        jobId: cancelledJob.id,
                        status: 'CANCELLED',
                    });
                }
            }
            const recoverable = await this.prisma.optimizationJob.findMany({
                where: {
                    OR: [
                        { status: 'RETRYING' },
                        { status: 'PENDING', updatedAt: { lt: pendingBefore } },
                        { status: 'RUNNING', leaseUntil: { lt: now } },
                    ],
                },
                select: { id: true, status: true },
                take: 100,
                orderBy: { createdAt: 'asc' },
            });
            let recoveredCount = 0;
            for (const job of recoverable) {
                if (job.status === 'RUNNING') {
                    await this.prisma.optimizationJob.updateMany({
                        where: { id: job.id, status: 'RUNNING', leaseUntil: { lt: now } },
                        data: { status: 'RETRYING', leaseUntil: null, leaseOwner: null },
                    });
                }
                const existing = await this.queue.getJob(job.id).catch(() => undefined);
                if (existing) {
                    const state = await existing.getState().catch(() => null);
                    if (state && ACTIVE_QUEUE_STATES.has(state)) {
                        continue;
                    }
                    await existing.remove().catch(() => undefined);
                }
                await this.queue
                    .add(optimization_jobs_service_1.OPTIMIZATION_JOB_NAME, { jobId: job.id }, {
                    jobId: job.id,
                    attempts: 3,
                    backoff: { type: 'exponential', delay: 2_000 },
                    removeOnComplete: 100,
                    removeOnFail: 500,
                })
                    .catch((error) => {
                    if (!error.message.toLowerCase().includes('jobid'))
                        throw error;
                });
                recoveredCount += 1;
            }
            if (recoveredCount > 0 || finalizedCancelCount > 0) {
                this.logger.debug(`Recovered ${recoveredCount} optimization job(s); finalized ${finalizedCancelCount} cancelled job(s)`);
            }
        }
        finally {
            this.recovering = false;
        }
    }
};
exports.OptimizationRecoveryService = OptimizationRecoveryService;
exports.OptimizationRecoveryService = OptimizationRecoveryService = OptimizationRecoveryService_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(1, (0, bullmq_1.InjectQueue)(optimization_jobs_service_1.OPTIMIZATION_QUEUE)),
    __param(2, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        bullmq_2.Queue,
        events_gateway_1.EventsGateway])
], OptimizationRecoveryService);
//# sourceMappingURL=optimization-recovery.service.js.map