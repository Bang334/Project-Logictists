import type { Queue } from 'bullmq';

export const OPTIMIZATION_RESULT_REDIS_TTL_SECONDS = 24 * 3600;

export type RedisCandidateRef = {
  storedInRedis: true;
  redisKey: string;
  candidateNumber?: number;
};

export function candidateRedisKey(jobId: string, candidateNumber: number): string {
  return `tms:opt-job:${jobId}:candidate:${candidateNumber}`;
}

export function isRedisResultRef(value: unknown): value is RedisCandidateRef {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as { storedInRedis?: unknown }).storedInRedis === true &&
      typeof (value as { redisKey?: unknown }).redisKey === 'string',
  );
}

export async function writeCandidateToRedis(
  queue: Queue | undefined,
  jobId: string,
  candidateNumber: number,
  payload: unknown,
): Promise<string | null> {
  if (!queue) return null;
  try {
    const client = await queue.client;
    if (!client || typeof client.set !== 'function') return null;
    const key = candidateRedisKey(jobId, candidateNumber);
    const serialized = JSON.stringify(payload);
    await (client.set as unknown as (k: string, v: string, mode: string, ttl: number) => Promise<unknown>)(
      key,
      serialized,
      'EX',
      OPTIMIZATION_RESULT_REDIS_TTL_SECONDS,
    );
    return key;
  } catch {
    return null;
  }
}

export async function readCandidateSnapshot<T = unknown>(
  queue: Queue | undefined,
  dbSnapshot: unknown,
): Promise<T | null> {
  if (!isRedisResultRef(dbSnapshot)) {
    return (dbSnapshot as T) ?? null;
  }
  if (!queue) return null;
  try {
    const client = await queue.client;
    if (!client || typeof client.get !== 'function') return null;
    const raw = await client.get(dbSnapshot.redisKey);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
