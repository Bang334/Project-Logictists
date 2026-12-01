import type { Queue } from 'bullmq';
import { simplifyLegCoordinates } from '../../src/mapbox/valhalla-routing';
import {
  candidateRedisKey,
  isRedisResultRef,
  OPTIMIZATION_RESULT_REDIS_TTL_SECONDS,
  readCandidateSnapshot,
  writeCandidateToRedis,
} from '../../src/trips/optimization-result-store';

describe('OptimizationResultStore & Valhalla geometry simplification', () => {
  it('stores candidate snapshot in Redis with TTL and hydrates it back', async () => {
    const store = new Map<string, string>();
    const fakeQueue = {
      client: Promise.resolve({
        set: jest.fn(async (key: string, val: string, mode: string, ttl: number) => {
          expect(mode).toBe('EX');
          expect(ttl).toBe(OPTIMIZATION_RESULT_REDIS_TTL_SECONDS);
          store.set(key, val);
          return 'OK';
        }),
        get: jest.fn(async (key: string) => store.get(key) ?? null),
      }),
    } as unknown as Queue;

    const payload = { rank: 1, proposal: { result: { routes: [{ id: 'r1' }] } } };
    const redisKey = await writeCandidateToRedis(fakeQueue, 'job-123', 1, payload);
    expect(redisKey).toBe(candidateRedisKey('job-123', 1));

    const ref = { storedInRedis: true as const, redisKey: redisKey! };
    expect(isRedisResultRef(ref)).toBe(true);

    const hydrated = await readCandidateSnapshot<typeof payload>(fakeQueue, ref);
    expect(hydrated).toEqual(payload);
  });

  it('falls back to inline DB snapshot when not stored in Redis', async () => {
    const inline = { rank: 1, proposal: { result: { routes: [] } } };
    const loaded = await readCandidateSnapshot<typeof inline>(undefined, inline);
    expect(loaded).toEqual(inline);
  });

  it('simplifies dense collinear points while preserving endpoints and curves', () => {
    const denseStraight: Array<[number, number]> = Array.from({ length: 100 }, (_, i) => [
      106.6 + i * 0.001,
      10.8 + i * 0.001,
    ]);
    const simplified = simplifyLegCoordinates(denseStraight);
    expect(simplified).toEqual([denseStraight[0], denseStraight[99]]);

    const withCurve: Array<[number, number]> = [
      [106.6, 10.8],
      [106.61, 10.82],
      [106.62, 10.8],
    ];
    expect(simplifyLegCoordinates(withCurve)).toEqual(withCurve);
  });
});
