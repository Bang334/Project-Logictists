import { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { EventsGateway } from '../events/events.gateway';
import { PrismaService } from '../prisma/prisma.service';
export declare class OptimizationRecoveryService implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly prisma;
    private readonly queue;
    private readonly events?;
    private readonly logger;
    private timer?;
    private recovering;
    constructor(prisma: PrismaService, queue: Queue, events?: EventsGateway | undefined);
    onApplicationBootstrap(): Promise<void>;
    onModuleDestroy(): void;
    recover(isBootstrap?: boolean): Promise<void>;
}
