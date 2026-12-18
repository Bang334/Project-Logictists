import { OptimizationRecoveryService } from '../../src/trips/optimization-recovery.service';

describe('OptimizationRecoveryService', () => {
  const prisma = {
    optimizationJob: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const queue = {
    getJob: jest.fn(),
    add: jest.fn(),
    toKey: (name: string) => 'bull:optimization:' + name,
    client: Promise.resolve({ get: jest.fn().mockResolvedValue('local') }),
  };
  const events = {
    emitOptimizationJobUpdate: jest.fn(),
  };
  let service: OptimizationRecoveryService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.optimizationJob.findMany.mockResolvedValue([]);
    prisma.optimizationJob.updateMany.mockResolvedValue({ count: 1 });
    queue.add.mockResolvedValue({});
    service = new OptimizationRecoveryService(
      prisma as never,
      queue as never,
      events as never,
    );
  });

  it('finalizes abandoned CANCEL_REQUESTED jobs to CANCELLED and removes them from queue', async () => {
    const remove = jest.fn().mockResolvedValue(undefined);
    prisma.optimizationJob.findMany
      .mockResolvedValueOnce([{ id: 'job-cancel', branchId: 'branch-1' }])
      .mockResolvedValueOnce([]);
    queue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue('waiting'),
      remove,
    });

    await service.recover(false);

    expect(remove).toHaveBeenCalledTimes(1);
    expect(prisma.optimizationJob.updateMany).toHaveBeenCalledWith({
      where: { id: 'job-cancel', status: 'CANCEL_REQUESTED' },
      data: expect.objectContaining({
        status: 'CANCELLED',
        leaseUntil: null,
        leaseOwner: null,
      }),
    });
    expect(events.emitOptimizationJobUpdate).toHaveBeenCalledWith('branch-1', {
      jobId: 'job-cancel',
      status: 'CANCELLED',
    });
  });

  it('only recovers jobs from its own Redis when multiple installations share PostgreSQL', async () => {
    const previous = process.env.TMS_OUTBOX_INSTANCE_ID;
    process.env.TMS_OUTBOX_INSTANCE_ID = 'local-compose';
    try {
      const foreign = { parameters: { optimizationQueueId: 'other' }, id: 'foreign' };
      prisma.optimizationJob.findMany.mockResolvedValueOnce([foreign]).mockResolvedValueOnce([
        ...['PENDING', 'RUNNING', 'RETRYING'].map(status => ({ ...foreign, status })),
        { id: 'owned', status: 'RETRYING', parameters: { optimizationQueueId: 'local' } },
      ]);
      queue.getJob.mockResolvedValue(undefined);
      await service.recover(true);
      expect(prisma.optimizationJob.updateMany).not.toHaveBeenCalled();
      expect(queue.getJob).toHaveBeenCalledTimes(1);
      expect(queue.getJob).toHaveBeenCalledWith('owned');
      expect(queue.add).toHaveBeenCalledTimes(1);
    } finally {
      if (previous === undefined) delete process.env.TMS_OUTBOX_INSTANCE_ID;
      else process.env.TMS_OUTBOX_INSTANCE_ID = previous;
    }
  });

  it('skips jobs already active or waiting in BullMQ without re-adding them', async () => {
    prisma.optimizationJob.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'job-waiting', status: 'PENDING' }]);
    queue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue('waiting'),
      remove: jest.fn(),
    });

    await service.recover(false);

    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each(['SEARCHING_SOLUTIONS', 'BUILDING_ROUTE_GEOMETRY', 'SAVING_RESULTS'])(
    'does not restart an interrupted job during %s', async stage => {
      const updatedAt = new Date(0);
      prisma.optimizationJob.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{
        id: 'lost', status: 'RUNNING', updatedAt, branchId: 'branch',
        parameters: { companyWide: true, progress: { stage, details: { phase: 'ALNS' } } },
      }]);
      await service.recover();
      expect(prisma.optimizationJob.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: 'lost', updatedAt, leaseUntil: { lt: expect.any(Date) } }),
        data: expect.objectContaining({ status: 'FAILED', errorCode: 'OPTIMIZER_TRACKING_LOST' }),
      });
      expect(queue.add).not.toHaveBeenCalled();
      expect(events.emitOptimizationJobUpdate).toHaveBeenCalledWith('ALL', { jobId: 'lost', status: 'FAILED' });
    },
  );

  it('leaves a renewed lease alone when recovery loses the update race', async () => {
    prisma.optimizationJob.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 'renewed', status: 'RUNNING', updatedAt: new Date(0) },
    ]);
    prisma.optimizationJob.updateMany.mockResolvedValueOnce({ count: 0 });
    await service.recover();
    expect(queue.add).not.toHaveBeenCalled();
    expect(events.emitOptimizationJobUpdate).not.toHaveBeenCalled();
  });

  it('removes stale failed/completed BullMQ remnant before re-enqueueing an expired RUNNING job', async () => {
    const remove = jest.fn().mockResolvedValue(undefined);
    prisma.optimizationJob.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'job-stale', status: 'RUNNING' }]);
    queue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue('failed'),
      remove,
    });

    await service.recover(false);

    expect(prisma.optimizationJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'job-stale', status: 'RUNNING' }),
      data: expect.objectContaining({ status: 'RETRYING', leaseUntil: null, leaseOwner: null }),
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'run-automatic-optimization',
      { jobId: 'job-stale' },
      expect.objectContaining({ jobId: 'job-stale' }),
    );
  });
});
