import { Prisma } from '@prisma/client';

export const STOP_EN_ROUTE = 'STOP_EN_ROUTE';

export async function findActiveTripStop(tx: Prisma.TransactionClient, tripId: string) {
  const latest = await tx.executionEvent.findFirst({
    where: { tripId, eventType: STOP_EN_ROUTE },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    select: { tripStop: { select: { id: true, status: true, sequence: true } } },
  });
  const stop = latest?.tripStop;
  return stop && ['PENDING', 'ARRIVED'].includes(stop.status) ? stop : null;
}
