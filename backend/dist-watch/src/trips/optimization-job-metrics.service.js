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
Object.defineProperty(exports, "__esModule", { value: true });
exports.OptimizationJobMetricsService = void 0;
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
const WAITING_STATUSES = ['PENDING', 'RETRYING'];
const RECENT_SAMPLE_SIZE = 100;
function secondsBetween(later, earlier) {
    return Math.max(0, (later.getTime() - earlier.getTime()) / 1000);
}
function averageOrNull(values) {
    if (values.length === 0)
        return null;
    return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000;
}
let OptimizationJobMetricsService = class OptimizationJobMetricsService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async getSnapshot(now = new Date()) {
        const [statusGroups, oldestWaiting, expiredLeaseRunningJobs, recentJobs] = await Promise.all([
            this.prisma.optimizationJob.groupBy({ by: ['status'], _count: { _all: true } }),
            this.prisma.optimizationJob.findFirst({
                where: { status: { in: WAITING_STATUSES } },
                orderBy: { createdAt: 'asc' },
                select: { createdAt: true },
            }),
            this.prisma.optimizationJob.count({
                where: { status: 'RUNNING', leaseUntil: { lt: now } },
            }),
            this.prisma.optimizationJob.findMany({
                where: { completedAt: { not: null } },
                orderBy: { completedAt: 'desc' },
                take: RECENT_SAMPLE_SIZE,
                select: { status: true, createdAt: true, startedAt: true, completedAt: true },
            }),
        ]);
        const queueLags = [];
        const durations = [];
        for (const job of recentJobs) {
            if (!job.startedAt || !job.completedAt)
                continue;
            queueLags.push(secondsBetween(job.startedAt, job.createdAt));
            durations.push(secondsBetween(job.completedAt, job.startedAt));
        }
        const countStatus = (status) => recentJobs.filter((job) => job.status === status).length;
        return {
            generatedAt: now.toISOString(),
            statusCounts: Object.fromEntries(statusGroups.map((group) => [group.status, group._count._all])),
            oldestWaitingJobAgeSeconds: oldestWaiting
                ? Math.round(secondsBetween(now, oldestWaiting.createdAt))
                : null,
            expiredLeaseRunningJobs,
            recentJobs: {
                sampleSize: recentJobs.length,
                averageQueueLagSeconds: averageOrNull(queueLags),
                averageDurationSeconds: averageOrNull(durations),
                timedOutCount: countStatus('TIMED_OUT'),
                partialCount: countStatus('PARTIAL'),
                infeasibleCount: countStatus('INFEASIBLE'),
                failedCount: countStatus('FAILED'),
            },
        };
    }
};
exports.OptimizationJobMetricsService = OptimizationJobMetricsService;
exports.OptimizationJobMetricsService = OptimizationJobMetricsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], OptimizationJobMetricsService);
//# sourceMappingURL=optimization-job-metrics.service.js.map