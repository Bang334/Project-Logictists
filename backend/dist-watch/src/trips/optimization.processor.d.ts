import { AuthService } from '../auth/auth.service';
import { WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { TripsService } from './trips.service';
import { OptimizationJobControlService } from './optimization-job-control.service';
type QueuePayload = {
    jobId: string;
};
export declare class OptimizationProcessor extends WorkerHost {
    private readonly auth;
    private readonly prisma;
    private readonly tripsService;
    private readonly events;
    private readonly jobControl?;
    private readonly logger;
    private readonly workerId;
    constructor(auth: AuthService, prisma: PrismaService, tripsService: TripsService, events: EventsGateway, jobControl?: OptimizationJobControlService | undefined);
    process(job: Job<QueuePayload, unknown, string>): Promise<void>;
    private finalizeCancellation;
    private emitStatus;
    private feasibilityStatus;
    private errorCode;
    private errorMessage;
}
export {};
