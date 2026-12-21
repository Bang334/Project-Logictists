import 'dotenv/config';
import { randomBytes, randomUUID } from 'crypto';
import { OptimizationProcessor } from '../../src/trips/optimization.processor';
import { OptimizationJobsService } from '../../src/trips/optimization-jobs.service';
import { OptimizationCancelledError, OptimizationJobControlService } from '../../src/trips/optimization-job-control.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { readCandidateSnapshot } from '../../src/trips/optimization-result-store';
import {
  signOptimizationProposal,
  verifyOptimizationProposalSignature,
  type OptimizationProposal,
} from '../../src/trips/optimization-proposal';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describePostgres = testDatabaseUrl ? describe : describe.skip;

describePostgres('Optimization job concurrency (PostgreSQL)', () => {
  let prisma: PrismaService;
  const suffix = randomUUID();
  let branchId: string;
  let userId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    prisma = new PrismaService();
    await prisma.$connect();
    const branch = await prisma.branch.create({
      data: {
        code: `IT-OPT-${suffix}`,
        name: 'Optimization integration test',
        address: 'Integration test only',
        latitude: 0,
        longitude: 0,
      },
    });
    branchId = branch.id;
    const user = await prisma.user.create({
      data: {
        username: `it-opt-${suffix}`,
        password: 'integration-test-not-a-real-credential',
        fullName: 'Optimization integration test',
        branchId,
      },
    });
    userId = user.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.optimizationResult.deleteMany({ where: { optimizationJob: { branchId } } });
    await prisma.optimizationJob.deleteMany({ where: { branchId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.branch.deleteMany({ where: { id: branchId } });
    await prisma.$disconnect();
  });

  const createJob = (idempotencyKey: string) =>
    prisma.optimizationJob.create({
      data: {
        branchId,
        createdById: userId,
        idempotencyKey,
        requestHash: 'same-request',
        requestSnapshot: { branchId },
      },
    });

  it('keeps company jobs out of branch history and denies retired roles access by a known job ID', async () => {
    const branchJob = await createJob(`branch-scope-${suffix}`);
    const companyJob = await prisma.optimizationJob.create({ data: {
      branchId, createdById: userId, idempotencyKey: `company-scope-${suffix}`,
      requestHash: 'company', requestSnapshot: { companyWide: true },
      parameters: { companyWide: true },
    } });
    const jobs = new OptimizationJobsService(prisma, {} as never, {} as never, {} as never);
    const dispatcher: Parameters<OptimizationJobsService['get']>[0] = {
      id: userId, username: 'dispatcher', fullName: 'Dispatcher', sessionId: 'session',
      grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId, permissions: ['trips.plan'] }],
    };
    const admin: typeof dispatcher = { ...dispatcher, grants: [
      { role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] },
    ] };
    await expect(jobs.get(dispatcher, companyJob.id)).rejects.toMatchObject({ status: 403 });
    await expect(jobs.cancel(dispatcher, companyJob.id)).rejects.toMatchObject({ status: 403 });
    await expect(jobs.getLatestRestorable(dispatcher, 'ALL')).rejects.toMatchObject({ status: 403 });
    await expect(jobs.getLatestRestorable(dispatcher, branchId)).rejects.toMatchObject({ status: 403 });
    const scopedAdmin = { ...admin, selectedBranchId: branchId };
    await expect(jobs.getLatestRestorable(scopedAdmin, branchId)).resolves.toMatchObject({ id: branchJob.id });
    await expect(jobs.list(scopedAdmin, branchId)).resolves.toEqual([expect.objectContaining({ id: branchJob.id })]);
    await expect(jobs.getLatestRestorable(admin, 'ALL')).resolves.toMatchObject({ id: companyJob.id, branchId: 'ALL' });
  });

  it('allows only one concurrent job for the same actor and idempotency key', async () => {
    const key = `it-key-${suffix}`;
    const outcomes = await Promise.allSettled([createJob(key), createJob(key)]);

    expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((item) => item.status === 'rejected')).toHaveLength(1);
    expect(await prisma.optimizationJob.count({ where: { createdById: userId, idempotencyKey: key } })).toBe(1);
  });

  it('allows only one worker to claim a pending job through compare-and-set', async () => {
    const job = await createJob(`claim-${suffix}`);
    const leaseUntil = new Date(Date.now() + 60_000);
    const claim = (worker: string) =>
      prisma.optimizationJob.updateMany({
        where: { id: job.id, status: 'PENDING', leaseOwner: null },
        data: { status: 'RUNNING', leaseOwner: worker, leaseUntil },
      });

    const [first, second] = await Promise.all([claim('worker-a'), claim('worker-b')]);
    expect(first.count + second.count).toBe(1);
    const stored = await prisma.optimizationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(['worker-a', 'worker-b']).toContain(stored.leaseOwner);
  });

  const candidate = (packingTrace: string) => ({
    proposal: { result: {
      status: 'SUCCESS', total_cost_vnd: 10, total_distance_km: 1,
      total_duration_minutes: 1, routes: [], unassigned_orders: [], diagnostics: [],
      packingTrace,
    } },
    signature: 'test-signature',
    isBestFound: true,
  });

  const runJob = (jobId: string, solve: () => unknown, control?: OptimizationJobControlService) => {
    const processor = new OptimizationProcessor(
      { principalForWorker: jest.fn().mockResolvedValue({ id: userId }) } as never,
      prisma,
      { executeAutomaticOptimization: solve } as never,
      { emitOptimizationJobUpdate: jest.fn() } as never,
      control,
    );
    return processor.process({
      name: 'run-automatic-optimization', data: { jobId }, attemptsMade: 0, opts: { attempts: 3 },
    } as never);
  };

  const seedPreviousResult = (optimizationJobId: string, candidateNumber: number) =>
    prisma.optimizationResult.create({ data: {
      optimizationJobId, candidateNumber, resultSnapshot: { previous: true },
      feasibilityStatus: 'FEASIBLE', objectiveBreakdown: {},
    } });

  it('stops the claimed job before declaring cancellation and can process a new job', async () => {
    const job = await createJob(`cancel-${suffix}`);
    const control = new OptimizationJobControlService();
    jest.spyOn(control, 'notifyPythonCancel').mockResolvedValue(undefined);
    const jobs = new OptimizationJobsService(prisma, {} as never, {} as never, {} as never, undefined, control);
    const user: Parameters<OptimizationJobsService['cancel']>[0] = {
      id: userId, username: 'admin', fullName: 'Admin', sessionId: 'session', branchId,
      grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }],
    };
    let entered = () => {};
    const solverStarted = new Promise<void>(resolve => { entered = resolve; });
    let stopSolver = () => {};
    const stopping = new Promise<void>(resolve => { stopSolver = resolve; });
    const processing = runJob(job.id, async () => {
      entered();
      await stopping;
      throw new OptimizationCancelledError();
    }, control);

    try {
      await solverStarted;
      const signal = control.getSignal(job.id);
      expect(signal?.aborted).toBe(false);
      await expect(jobs.cancel(user, job.id)).resolves.toMatchObject({ status: 'CANCEL_REQUESTED' });
      expect(signal?.aborted).toBe(true);
      await expect(jobs.cancel(user, job.id)).resolves.toMatchObject({ status: 'CANCEL_REQUESTED' });
    } finally {
      stopSolver();
      await processing;
    }
    const stored = await prisma.optimizationJob.findUniqueOrThrow({
      where: { id: job.id }, include: { results: true },
    });
    expect(stored).toMatchObject({ status: 'CANCELLED', leaseOwner: null, leaseUntil: null, results: [] });
    expect(control.getSignal(job.id)).toBeUndefined();

    const next = await createJob(`after-cancel-${suffix}`);
    const best = candidate('new result');
    await runJob(next.id, () => ({ best, candidates: [best] }), control);
    await expect(prisma.optimizationJob.findUniqueOrThrow({ where: { id: next.id } }))
      .resolves.toMatchObject({ status: 'SUCCEEDED' });
  }, 20_000);

  it('atomically replaces ranked snapshots and stores the same best snapshot on the job', async () => {
    const job = await createJob(`write-${suffix}`);
    await seedPreviousResult(job.id, 1);
    await seedPreviousResult(job.id, 20);
    const candidates = Array.from({ length: 8 }, () => candidate(randomBytes(256 * 1024).toString('hex')));

    await runJob(job.id, () => ({ best: candidates[0], candidates }));

    const saved = await prisma.optimizationJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { results: { orderBy: { candidateNumber: 'asc' } } },
    });
    expect(saved.status).toBe('SUCCEEDED');
    expect(saved.leaseOwner).toBeNull();
    expect(saved.results.map(row => row.candidateNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(saved.result).toEqual(saved.results[0].resultSnapshot);
    expect(saved.result).toMatchObject({ encoding: 'gzip-base64-v1' });
    await expect(Promise.all(saved.results.map(row => readCandidateSnapshot(undefined, row.resultSnapshot))))
      .resolves.toEqual(candidates);

    const jobs = new OptimizationJobsService(prisma, {} as never, {} as never, {} as never);
    const dispatcher: Parameters<OptimizationJobsService['get']>[0] = {
      id: userId, username: 'admin', fullName: 'Admin', sessionId: 'session',
      grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }],
    };
    await expect(jobs.get(dispatcher, job.id)).resolves.toMatchObject({
      status: 'SUCCEEDED', error: null, result: candidates[0].proposal.result,
    });
    await expect(jobs.getCandidate(dispatcher, job.id, 2))
      .resolves.toMatchObject({ result: candidates[1].proposal.result });
  }, 20_000);

  it.each(['inline', 'gzip'] as const)('persists signed %s candidates without changing decimal values', async encoding => {
    const job = await createJob(`decimal-${encoding}-${suffix}`);
    const previous = await seedPreviousResult(job.id, 1);
    const signingKey = randomBytes(32).toString('hex');
    const proposal: OptimizationProposal = {
      branchId,
      planningEpochIso: '2026-12-12T00:00:00.000Z',
      expiresAt: '2026-12-13T00:00:00.000Z',
      resources: { orders: [], vehicles: [], drivers: [] },
      result: {
        job_id: job.id, status: 'SUCCESS', routes: [], unassigned_orders: [],
        diagnostics: encoding === 'gzip' ? ['x'.repeat(140_000)] : [],
        total_cost_vnd: 0, total_distance_km: 0.10000000000000002,
        total_duration_minutes: 1.0000000000000002,
      },
    };
    const candidateProposal = {
      ...proposal,
      result: {
        ...proposal.result,
        benchmarks: {
          direct_dedicated: {
            routes: [{ total_duration_minutes: 122.78333333333333, total_distance_km: 3.3333333333333335 }],
          },
        },
      },
    } as OptimizationProposal;
    const signed = { proposal: candidateProposal, signature: signOptimizationProposal(candidateProposal, signingKey) };
    const verify = (entry: typeof signed, key = signingKey) =>
      verifyOptimizationProposalSignature(entry.proposal, entry.signature, key);

    await runJob(job.id, () => ({ best: signed, candidates: [signed, signed] }));
    const rows = await prisma.optimizationResult.findMany({ where: { optimizationJobId: job.id }, orderBy: { candidateNumber: 'asc' } });
    const sqlRows = await prisma.$queryRaw<Array<{ snapshot: string }>>`
      SELECT "resultSnapshot"::text AS snapshot FROM optimization_results
      WHERE "optimizationJobId" = ${job.id} ORDER BY "candidateNumber"
    `;
    expect(rows).toHaveLength(2);
    expect(rows[0].id).toBe(previous.id);
    expect(rows[0].createdAt).toEqual(previous.createdAt);
    expect(rows[1].id).not.toBe(previous.id);
    expect(sqlRows).toHaveLength(2);
    const storedJob = await prisma.optimizationJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(storedJob.status).toBe('SUCCEEDED');
    expect(storedJob.result).toEqual(rows[0].resultSnapshot);
    for (const [i, row] of rows.entries()) {
      const expectedEncoding = encoding === 'gzip' ? 'gzip-base64-v1' : undefined;
      expect(row.resultSnapshot).toHaveProperty(encoding === 'gzip' ? 'encoding' : 'proposal');
      if (expectedEncoding) expect(row.resultSnapshot).toHaveProperty('encoding', expectedEncoding);
      const prismaRead = await readCandidateSnapshot<typeof signed>(undefined, row.resultSnapshot);
      const sqlRead = await readCandidateSnapshot<typeof signed>(undefined, JSON.parse(sqlRows[i].snapshot));
      expect(prismaRead).toEqual(signed);
      expect(sqlRead).toEqual(signed);
      if (!prismaRead || !sqlRead) throw new Error('Missing persisted candidate');
      expect(verify(prismaRead)).toBe(true);
      expect(verify(sqlRead)).toBe(true);
      expect(verify(sqlRead, 'wrong-key')).toBe(false);
      expect(verify({ ...signed, proposal: { ...candidateProposal, result: {
        ...candidateProposal.result, total_duration_minutes: 1,
      } } })).toBe(false);
    }
  }, 20_000);

  it('leaves existing results and the current owner intact when a worker loses the lease', async () => {
    const job = await createJob(`lease-${suffix}`);
    await seedPreviousResult(job.id, 1);
    const best = candidate('new snapshot');
    await runJob(job.id, async () => {
      await prisma.optimizationJob.update({
        where: { id: job.id }, data: { leaseOwner: 'replacement-worker' },
      });
      return { best, candidates: [best] };
    });

    const saved = await prisma.optimizationJob.findUniqueOrThrow({
      where: { id: job.id }, include: { results: true },
    });
    expect(saved.status).toBe('RUNNING');
    expect(saved.leaseOwner).toBe('replacement-worker');
    expect(saved.result).toBeNull();
    expect(saved.results.map(row => row.resultSnapshot)).toEqual([{ previous: true }]);
  });

  it('preserves the previous candidate and rolls back completion when PostgreSQL rejects a snapshot', async () => {
    const job = await createJob(`rollback-${suffix}`);
    await seedPreviousResult(job.id, 1);
    const best = candidate('invalid PostgreSQL jsonb text\u0000');

    await expect(runJob(job.id, () => ({ best, candidates: [best] }))).rejects.toThrow(/22P05/);

    const saved = await prisma.optimizationJob.findUniqueOrThrow({
      where: { id: job.id }, include: { results: true },
    });
    expect(saved.status).toBe('RETRYING');
    expect(saved.completedAt).toBeNull();
    expect(saved.result).toBeNull();
    expect(saved.results.map(row => row.resultSnapshot)).toEqual([{ previous: true }]);
  });
});
