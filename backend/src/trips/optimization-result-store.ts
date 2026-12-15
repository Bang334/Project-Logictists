import type { Queue } from 'bullmq';
import type { Prisma } from '@prisma/client';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';

const gzipSnapshot = promisify(gzip);
const gunzipSnapshot = promisify(gunzip);
const COMPRESSED_ENCODING = 'gzip-base64-v1';
const COMPRESSION_THRESHOLD_BYTES = 128 * 1024;

export type RedisCandidateRef = {
  storedInRedis: true;
  redisKey: string;
  candidateNumber?: number;
};

function isRedisResultRef(value: unknown): value is RedisCandidateRef {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as { storedInRedis?: unknown }).storedInRedis === true &&
      typeof (value as { redisKey?: unknown }).redisKey === 'string',
  );
}

export type QueueRedisClient = {
  get: (key: string) => Promise<string | null>;
  set?: (key: string, value: string, expiryMode?: 'EX', time?: number) => Promise<unknown>;
};

export async function getQueueRedisClient(queue: Queue | undefined): Promise<QueueRedisClient | null> {
  if (!queue) return null;
  try {
    const client = await queue.client;
    if (!client || typeof client.get !== 'function') return null;
    return client as unknown as QueueRedisClient;
  } catch {
    return null;
  }
}

export async function encodeCompressedJson(payload: unknown): Promise<string> {
  const compressed = await gzipSnapshot(JSON.stringify(payload));
  return `${COMPRESSED_ENCODING}:${compressed.toString('base64')}`;
}

export async function decodeCompressedJson<T = unknown>(raw: string): Promise<T | null> {
  const prefix = `${COMPRESSED_ENCODING}:`;
  if (!raw.startsWith(prefix)) return null;
  try {
    const decoded = await gunzipSnapshot(Buffer.from(raw.slice(prefix.length), 'base64'));
    return JSON.parse(decoded.toString('utf8')) as T;
  } catch {
    return null;
  }
}

export async function encodeCandidateSnapshot(payload: Prisma.InputJsonValue): Promise<Prisma.InputJsonValue> {
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized) < COMPRESSION_THRESHOLD_BYTES) return payload;
  const compressed = await gzipSnapshot(serialized);
  return { encoding: COMPRESSED_ENCODING, data: compressed.toString('base64') };
}

export async function readCandidateSnapshot<T = unknown>(
  queue: Queue | undefined,
  dbSnapshot: unknown,
): Promise<T | null> {
  if (dbSnapshot && typeof dbSnapshot === 'object' && 'encoding' in dbSnapshot
    && dbSnapshot.encoding === COMPRESSED_ENCODING) {
    if (!('data' in dbSnapshot) || typeof dbSnapshot.data !== 'string') return null;
    try {
      const decoded = await gunzipSnapshot(Buffer.from(dbSnapshot.data, 'base64'));
      return JSON.parse(decoded.toString('utf8')) as T;
    } catch {
      return null;
    }
  }
  if (!isRedisResultRef(dbSnapshot)) {
    return (dbSnapshot as T) ?? null;
  }
  const client = await getQueueRedisClient(queue);
  if (!client) return null;
  try {
    const raw = await client.get(dbSnapshot.redisKey);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
