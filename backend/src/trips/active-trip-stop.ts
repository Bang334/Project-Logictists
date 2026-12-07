import { Prisma, TripStatus } from '@prisma/client';

export const STOP_EN_ROUTE = 'STOP_EN_ROUTE';

export const DRIVER_VISIBLE_TRIP_STATUSES: readonly TripStatus[] = [
  TripStatus.DISPATCHED,
  TripStatus.IN_PROGRESS,
  TripStatus.COMPLETED,
];

export const ACTIVE_DRIVER_ASSIGNMENT_STATUSES = [
  'ASSIGNED',
  'OFFERED',
  'ACCEPTED',
] as const;

export async function findActiveTripStop(tx: Prisma.TransactionClient, tripId: string) {
  const latest = await tx.executionEvent.findFirst({
    where: { tripId, eventType: STOP_EN_ROUTE },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    select: { tripStop: { select: { id: true, status: true, sequence: true } } },
  });
  const stop = latest?.tripStop;
  return stop && ['PENDING', 'ARRIVED'].includes(stop.status) ? stop : null;
}
