import { Prisma } from '@prisma/client';
import { activeHubTask, executableHubStop } from './hub-order-cancellation';

export function groupWarehouseVisits<T extends { locationId: string | null; actualDepartureTime: Date | null; stopType: string }>(stops: T[]): T[][] {
  const visits: T[][] = [];
  for (const stop of stops) {
    const visit = visits.at(-1);
    const previous = visit?.at(-1);
    const endsAtOrigin = stop.stopType === 'DEPOT_END' && visit?.[0].stopType === 'DEPOT_START';
    if (!endsAtOrigin && visit && previous && stop.locationId && previous.locationId === stop.locationId &&
        previous.actualDepartureTime?.getTime() === stop.actualDepartureTime?.getTime()) {
      visit.push(stop);
    } else {
      visits.push([stop]);
    }
  }
  return visits;
}

export function visitRoute(tx: Prisma.TransactionClient, tripId: string) {
  return tx.tripStop.findMany({
    where: { ...executableHubStop, tripId }, orderBy: { sequence: 'asc' },
    include: { tasks: { where: activeHubTask } },
  });
}
