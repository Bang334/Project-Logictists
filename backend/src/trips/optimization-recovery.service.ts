import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { EventsGateway } from '../events/events.gateway';
import { PrismaService } from '../prisma/prisma.service';
import { belongsToQueue, optimizationQueueId } from './optimization-queue-scope';
import {
  OPTIMIZATION_JOB_NAME,
  OPTIMIZATION_QUEUE,
} from './optimization-jobs.service';

const RECOVERY_POLL_INTERVAL_MS = 15_000;
const PENDING_OUTBOX_GRACE_MS = 20_000;
const ACTIVE_QUEUE_STATES = new Set([
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
]);

@Injectable()
export class OptimizationRecoveryService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OptimizationRecoveryService.name);
  private timer?: NodeJS.Timeout;
  private recovering = false;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(OPTIMIZATION_QUEUE) private readonly queue: Queue,
    @Optional() private readonly events?: EventsGateway,
  ) {}

  async onApplicationBootstrap() {
    await this.recover(true);
    this.timer = setInterval(() => {
      void this.recover(false).catch((error: Error) =>
        this.logger.error('Optimization job recovery failed', error),
      );
    }, RECOVERY_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async recover(isBootstrap = false) {
    if (this.recovering) return;
    this.recovering = true;
    try {
      const now = new Date();
      const queueId = await optimizationQueueId(this.queue);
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
        if (!belongsToQueue(cancelledJob.parameters, queueId)) continue;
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
        select: { id: true, status: true, parameters: true, branchId: true, updatedAt: true },
        take: 100,
        orderBy: { createdAt: 'asc' },
      });

      let recoveredCount = 0;
      for (const job of recoverable) {
        if (!belongsToQueue(job.parameters, queueId)) continue;
        if (job.status === 'RUNNING') {
          const params = job.parameters;
          const config = params && typeof params === 'object' && !Array.isArray(params) ? params : null;
          const progress = config?.progress;
          const stage = progress && typeof progress === 'object' && !Array.isArray(progress)
            ? progress.stage : null;
          // A lost worker cannot reconstruct the solver's in-memory search from progress metrics.
          const interrupted = stage === 'SEARCHING_SOLUTIONS' || stage === 'BUILDING_ROUTE_GEOMETRY'
            || stage === 'SAVING_RESULTS';
          const changed = await this.prisma.optimizationJob.updateMany({
            where: { id: job.id, status: 'RUNNING', updatedAt: job.updatedAt, leaseUntil: { lt: now } },
            data: interrupted ? {
              status: 'FAILED', leaseUntil: null, leaseOwner: null, completedAt: now,
              errorCode: 'OPTIMIZER_TRACKING_LOST',
              errorMessage: 'Tiến trình tối ưu đã ngừng cập nhật. Hệ thống không tự chạy lại.',
            } : { status: 'RETRYING', leaseUntil: null, leaseOwner: null },
          });
          if (changed.count !== 1) continue;
          if (interrupted) {
            this.events?.emitOptimizationJobUpdate(config?.companyWide === true ? 'ALL' : job.branchId, {
              jobId: job.id, status: 'FAILED',
            });
            continue;
          }
        }
        const existing = await this.queue.getJob(job.id).catch(() => undefined);
        if (existing) {
          const state = await existing.getState().catch(() => null);
          if (state && ACTIVE_QUEUE_STATES.has(state)) {
            continue;
          }
          // Completed/failed BullMQ remnants block queue.add with the same jobId.
          await existing.remove().catch(() => undefined);
        }
        await this.queue
          .add(
            OPTIMIZATION_JOB_NAME,
            { jobId: job.id },
            {
              jobId: job.id,
              attempts: 3,
              backoff: { type: 'exponential', delay: 2_000 },
              removeOnComplete: 100,
              removeOnFail: 500,
            },
          )
          .catch((error: Error) => {
            if (!error.message.toLowerCase().includes('jobid')) throw error;
          });
        recoveredCount += 1;
      }

      if (recoveredCount > 0 || finalizedCancelCount > 0) {
        this.logger.debug(
          `Recovered ${recoveredCount} optimization job(s); finalized ${finalizedCancelCount} cancelled job(s)`,
        );
      }
    } finally {
      this.recovering = false;
    }
  }
}
