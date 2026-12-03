import type { Queue } from 'bullmq';
import { simplifyLegCoordinates } from '../../src/mapbox/valhalla-routing';
import {
  encodeCandidateSnapshot,
  readCandidateSnapshot,
} from '../../src/trips/optimization-result-store';

describe('OptimizationResultStore & Valhalla geometry simplification', () => {
  it('still reads legacy Redis snapshots while the key exists', async () => {
    const payload = { rank: 1, proposal: { result: { routes: [{ id: 'r1' }] } } };
    const get = jest.fn().mockResolvedValue(JSON.stringify(payload));
    const fakeQueue = {
      client: Promise.resolve({ get }),
    } as unknown as Queue;
    const ref = { storedInRedis: true, redisKey: 'legacy-result' };
    await expect(readCandidateSnapshot(fakeQueue, ref)).resolves.toEqual(payload);
    get.mockResolvedValue(null);
    await expect(readCandidateSnapshot(fakeQueue, ref)).resolves.toBeNull();
  });

  it('round-trips large signed proposals from their PostgreSQL JSON alone', async () => {
    const payload = {
      signature: 'signed',
      proposal: { diagnostic: 'Dữ liệu hành trình '.repeat(20_000) },
    };
    const snapshot = await encodeCandidateSnapshot(payload);
    expect(snapshot).toMatchObject({ encoding: 'gzip-base64-v1' });
    expect(JSON.stringify(snapshot).length).toBeLessThan(JSON.stringify(payload).length);
    await expect(readCandidateSnapshot(undefined, JSON.parse(JSON.stringify(snapshot)))).resolves.toEqual(payload);
  });

  it('falls back to inline DB snapshot when not stored in Redis', async () => {
    const inline = { rank: 1, proposal: { result: { routes: [] } } };
    const loaded = await readCandidateSnapshot<typeof inline>(undefined, inline);
    expect(loaded).toEqual(inline);
    await expect(encodeCandidateSnapshot(inline)).resolves.toEqual(inline);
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
