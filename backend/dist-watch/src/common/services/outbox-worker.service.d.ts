import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { OutboxEventPublisher } from './outbox-event.publisher';
export declare class OutboxWorkerService implements OnModuleInit, OnModuleDestroy {
    private readonly prisma;
    private readonly config;
    private readonly publisher;
    private readonly logger;
    private readonly workerId;
    private timer?;
    private processing;
    constructor(prisma: PrismaService, config: ConfigService, publisher: OutboxEventPublisher);
    onModuleInit(): void;
    onModuleDestroy(): void;
    processBatch(): Promise<number>;
    private scheduleBatch;
    private claimBatch;
    private processEvent;
    private numberConfig;
}
