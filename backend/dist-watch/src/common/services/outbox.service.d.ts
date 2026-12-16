import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
export interface EnqueueOutboxEventParams {
    aggregateType: string;
    aggregateId: string;
    aggregateVersion?: number;
    eventType: string;
    payload: Record<string, any>;
}
export declare class OutboxService {
    private readonly prisma;
    private readonly logger;
    constructor(prisma: PrismaService);
    enqueue(params: EnqueueOutboxEventParams, tx?: Prisma.TransactionClient): Promise<void>;
    listFailures(page: number, limit: number): Promise<{
        data: {
            id: string;
            createdAt: Date;
            eventType: string;
            eventId: string;
            aggregateType: string;
            aggregateId: string;
            aggregateVersion: number;
            attempts: number;
            lastError: string | null;
            nextAttemptAt: Date | null;
            deadLetteredAt: Date | null;
        }[];
        page: number;
        limit: number;
        total: number;
    }>;
    retryDeadLetter(id: string, actorUserId: string): Promise<{
        id: string;
        eventId: string;
        status: string;
    }>;
}
