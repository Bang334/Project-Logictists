import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

// A shared PostgreSQL database may serve several independent Redis installations.
// The key survives container recreation in the same Redis volume.
export async function optimizationQueueId(queue: Queue): Promise<string | undefined> {
  if (!process.env.TMS_OUTBOX_INSTANCE_ID?.trim()) return undefined;
  const client = await queue.client;
  const key = queue.toKey('installation-id');
  const current = await client.get(key);
  if (current) return current;
  client.defineCommand('initOptimizationQueueId', {
    numberOfKeys: 1,
    lua: "return redis.call('SETNX', KEYS[1], ARGV[1])",
  });
  await client.runCommand('initOptimizationQueueId', [key, randomUUID()]);
  const identity = await client.get(key);
  if (!identity) throw new Error('Không xác định được hàng đợi tối ưu.');
  return identity;
}

export function belongsToQueue(parameters: Prisma.JsonValue | undefined, identity?: string): boolean {
  const owner = parameters && typeof parameters === 'object' && !Array.isArray(parameters)
    ? parameters.optimizationQueueId : undefined;
  return owner === undefined || owner === identity;
}
