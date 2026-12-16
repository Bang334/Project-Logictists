import { PrismaService } from '../prisma/prisma.service';
export interface OptimizationJobMetricsSnapshot {
    generatedAt: string;
    statusCounts: Record<string, number>;
    oldestWaitingJobAgeSeconds: number | null;
    expiredLeaseRunningJobs: number;
    recentJobs: {
        sampleSize: number;
        averageQueueLagSeconds: number | null;
        averageDurationSeconds: number | null;
        timedOutCount: number;
        partialCount: number;
        infeasibleCount: number;
        failedCount: number;
    };
}
export declare class OptimizationJobMetricsService {
    private readonly prisma;
    constructor(prisma: PrismaService);
    getSnapshot(now?: Date): Promise<OptimizationJobMetricsSnapshot>;
}
