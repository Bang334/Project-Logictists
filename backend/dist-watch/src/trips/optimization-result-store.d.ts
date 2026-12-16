import type { Queue } from 'bullmq';
import type { Prisma } from '@prisma/client';
export type RedisCandidateRef = {
    storedInRedis: true;
    redisKey: string;
    candidateNumber?: number;
};
export declare function encodeCandidateSnapshot(payload: Prisma.InputJsonValue): Promise<Prisma.InputJsonValue>;
export declare function readCandidateSnapshot<T = unknown>(queue: Queue | undefined, dbSnapshot: unknown): Promise<T | null>;
