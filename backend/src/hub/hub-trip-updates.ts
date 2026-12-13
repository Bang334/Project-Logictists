import { Prisma } from '@prisma/client';
import { OutboxService } from '../common/services/outbox.service';

export async function publishHubTripUpdate(outbox: OutboxService, tx: Prisma.TransactionClient,
  trip: { id: string; version: number }, notifyWarehouses: boolean) {
  const aggregate = { aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version };
  await outbox.enqueue({ ...aggregate, eventType: 'HUB_TRIP_UPDATED', payload: { tripId: trip.id } }, tx);
  if (notifyWarehouses) {
    const locations = await tx.tripStop.findMany({ where: { tripId: trip.id, locationId: { not: null } },
      select: { locationId: true }, distinct: ['locationId'] });
    await outbox.enqueue({ ...aggregate, eventType: 'WAREHOUSE_UPDATED',
      payload: { locationIds: locations.flatMap(stop => stop.locationId ? [stop.locationId] : []) } }, tx);
  }
}
