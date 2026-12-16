"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OutboxEventPublisher = void 0;
const common_1 = require("@nestjs/common");
const events_gateway_1 = require("../../events/events.gateway");
const bullmq_1 = require("@nestjs/bullmq");
const bullmq_2 = require("bullmq");
let OutboxEventPublisher = class OutboxEventPublisher {
    constructor(eventsGateway, optimizationQueue) {
        this.eventsGateway = eventsGateway;
        this.optimizationQueue = optimizationQueue;
    }
    async publish(event) {
        if (['driver.assignment.accepted', 'driver.assignment.rejected'].includes(event.eventType)) {
            const payload = this.asObject(event.payload);
            if (typeof payload.tripId !== 'string')
                throw new Error('Driver assignment event thiếu tripId');
            await this.eventsGateway.emitTripUpdate({ id: payload.tripId });
            return;
        }
        if ([
            'TRIP_CREATED',
            'TRIP_PUBLISHED',
            'TRIP_PLAN_UPDATED',
            'OPTIMIZATION_TRIP_APPLIED',
            'TRIP_DELIVERY_FAILED',
            'TRIP_PICKUP_CONFIRMED',
            'TRIP_DELIVERY_CONFIRMED',
            'TRIP_RETURNED_TO_HUB',
        ].includes(event.eventType)) {
            await this.eventsGateway.emitTripUpdate({ id: event.aggregateId });
            return;
        }
        if (event.eventType === 'OPTIMIZATION_JOB_CREATED') {
            await this.publishOptimizationJob(event);
            return;
        }
        throw new Error('Không có transport cho event type ' + event.eventType);
    }
    async publishOptimizationJob(event) {
        const payload = this.asObject(event.payload);
        const jobId = payload.jobId;
        if (typeof jobId !== 'string' || jobId !== event.aggregateId) {
            throw new Error('Optimization outbox event có jobId không hợp lệ');
        }
        await this.optimizationQueue.add('run-automatic-optimization', { jobId }, {
            jobId,
            attempts: 3,
            backoff: { type: 'exponential', delay: 2_000 },
            removeOnComplete: 100,
            removeOnFail: 500,
        });
    }
    asObject(payload) {
        if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
            throw new Error('Outbox payload phải là JSON object');
        }
        return payload;
    }
};
exports.OutboxEventPublisher = OutboxEventPublisher;
exports.OutboxEventPublisher = OutboxEventPublisher = __decorate([
    (0, common_1.Injectable)(),
    __param(1, (0, bullmq_1.InjectQueue)('optimization')),
    __metadata("design:paramtypes", [events_gateway_1.EventsGateway,
        bullmq_2.Queue])
], OutboxEventPublisher);
//# sourceMappingURL=outbox-event.publisher.js.map