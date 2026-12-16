import { OutboxEvent } from '@prisma/client';
import { EventsGateway } from '../../events/events.gateway';
import { Queue } from 'bullmq';
type PublishableOutboxEvent = Pick<OutboxEvent, 'eventId' | 'eventType' | 'aggregateType' | 'aggregateId' | 'aggregateVersion' | 'payload' | 'createdAt'>;
export declare class OutboxEventPublisher {
    private readonly eventsGateway;
    private readonly optimizationQueue;
    constructor(eventsGateway: EventsGateway, optimizationQueue: Queue);
    publish(event: PublishableOutboxEvent): Promise<void>;
    private publishOptimizationJob;
    private asObject;
}
export {};
