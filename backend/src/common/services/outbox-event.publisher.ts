import { Injectable } from '@nestjs/common';
import { OutboxEvent, Prisma } from '@prisma/client';
import { EventsGateway } from '../../events/events.gateway';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

type PublishableOutboxEvent = Pick<
  OutboxEvent,
  'eventId' | 'eventType' | 'aggregateType' | 'aggregateId' | 'aggregateVersion' | 'payload' | 'createdAt'
>;

@Injectable()
export class OutboxEventPublisher {
  constructor(
    private readonly eventsGateway: EventsGateway,
    @InjectQueue('optimization') private readonly optimizationQueue: Queue,
  ) {}

  async publish(event: PublishableOutboxEvent): Promise<void> {
    if (event.eventType === 'HUB_ORDER_UPDATED') {
      await this.eventsGateway.emitHubOrderUpdate(event.aggregateId, event.aggregateVersion);
      return;
    }
    if (event.eventType === 'WAREHOUSE_UPDATED') {
      const payload = this.asObject(event.payload);
      if (!Array.isArray(payload.locationIds) || payload.locationIds.some(id => typeof id !== 'string')) throw new Error('Warehouse event thiếu scope');
      await this.eventsGateway.emitToLocations(payload.locationIds.filter((id): id is string => typeof id === 'string'), 'warehouse:updated', { id: event.aggregateId, version: event.aggregateVersion });
      return;
    }
    if (event.eventType === 'HUB_INCIDENT_UPDATED') {
      const tripId = this.asObject(event.payload).tripId;
      if (typeof tripId !== 'string') throw new Error('Sự kiện sự cố thiếu mã chuyến.');
      await this.eventsGateway.emitTripUpdate({ id: tripId });
      return;
    }
    if (event.eventType === 'HUB_TRIP_UPDATED') {
      await this.eventsGateway.emitTripUpdate({ id: event.aggregateId });
      return;
    }
    if (event.eventType === 'DRIVER_PAYROLL_UPDATED') {
      const branchId = this.asObject(event.payload).branchId;
      if (typeof branchId !== 'string') throw new Error('Sự kiện bảng lương thiếu chi nhánh.');
      await this.eventsGateway.emitDriverPayrollUpdate(branchId);
      return;
    }
    if (event.eventType === 'DELIVERY_APPOINTMENT_UPDATED') {
      const payload = this.asObject(event.payload);
      if (typeof payload.customerId !== 'string' || typeof payload.appointmentId !== 'string') throw new Error('Delivery event thiếu scope');
      await this.eventsGateway.emitDeliveryAppointment(payload.customerId, payload.appointmentId, event.aggregateVersion);
      return;
    }
    if (['driver.assignment.accepted', 'driver.assignment.rejected'].includes(event.eventType)) {
      const payload = this.asObject(event.payload);
      if (typeof payload.tripId !== 'string') throw new Error('Driver assignment event thiếu tripId');
      // Existing gateway reauthorizes each dispatcher before snapshot invalidation.
      await this.eventsGateway.emitTripUpdate({ id: payload.tripId });
      return;
    }
    if (['TRIP_CREATED', 'TRIP_PUBLISHED', 'TRIP_PLAN_UPDATED', 'TRIP_PLAN_APPROVED', 'TRIP_DELIVERY_FAILED', 'OPTIMIZATION_TRIP_APPLIED', 'driver.trip.started', 'driver.stop.arrived', 'driver.package.loaded', 'driver.pickup.completed', 'driver.delivery.updated'].includes(event.eventType)) {
      await this.eventsGateway.emitTripUpdate({ id: event.aggregateId });
      return;
    }
    if (event.eventType === 'OPTIMIZATION_JOB_CREATED') {
      await this.publishOptimizationJob(event);
      return;
    }
    throw new Error('Không có transport cho event type ' + event.eventType);
  }

  private async publishOptimizationJob(event: PublishableOutboxEvent) {
    const payload = this.asObject(event.payload);
    const jobId = payload.jobId;
    if (typeof jobId !== 'string' || jobId !== event.aggregateId) {
      throw new Error('Optimization outbox event có jobId không hợp lệ');
    }
    await this.optimizationQueue.add(
      'run-automatic-optimization',
      { jobId },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2_000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );
  }

  private asObject(payload: Prisma.JsonValue): Record<string, Prisma.JsonValue> {
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
      throw new Error('Outbox payload phải là JSON object');
    }
    return payload as Record<string, Prisma.JsonValue>;
  }
}
