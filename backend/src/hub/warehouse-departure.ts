import type { Prisma } from '@prisma/client';
import { manualPlanningDistanceKm } from '../trips/manual-planning-radius';
import { groupWarehouseVisits, visitRoute } from './warehouse-visits';
import { activeHubTask } from './hub-order-cancellation';

export const warehouseDepartureReadyEvent = 'warehouse.hub.departure_ready';
export const gpsWarehouseDepartureEnabled = () => process.env.TMS_HUB_GPS_DEPARTURE === 'true';

export async function readyWarehouseVisit(tx: Prisma.TransactionClient, tripId: string, now: Date) {
  const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
  if (!['DISPATCHED', 'IN_PROGRESS'].includes(trip.status) || (!trip.actualStartTime && now < trip.plannedStartTime)) return null;
  const route = await visitRoute(tx, tripId);
  const stops = groupWarehouseVisits(route).find(visit => visit.some(stop => !stop.actualDepartureTime));
  const first = stops?.[0];
  if (!stops || !first?.locationId || stops.some(stop => stop.stopType === 'DEPOT_END' ||
      stop.status !== 'COMPLETED' || !stop.actualArrivalTime || stop.actualDepartureTime ||
      stop.tasks.some(task => task.actualQuantity !== task.plannedQuantity))) return null;
  const assignment = await tx.driverAssignment.findFirst({ where: {
    tripId, role: 'PRIMARY', status: 'ACCEPTED', actualEndTime: null,
  } });
  if (!assignment) return null;
  if (await tx.stopTask.count({ where: { tripStop: { tripId }, ...activeHubTask, order: { hubCancelReason: { not: null } } } })) return null;
  if (await tx.trip.count({ where: { id: { not: tripId }, status: 'IN_PROGRESS', OR: [
    { vehicleId: trip.vehicleId }, { assignments: { some: {
      driverId: assignment.driverId, role: 'PRIMARY', status: { in: ['ACCEPTED', 'ASSIGNED'] }, actualEndTime: null,
    } } },
  ] } })) return null;
  return { trip, stops, first, assignment };
}

export async function recordWarehouseDepartureReady(
  tx: Prisma.TransactionClient, tripId: string, commandId: string, actorUserId: string, now: Date,
  eventSequence = 1,
) {
  if (!gpsWarehouseDepartureEnabled()) return null;
  const visit = await readyWarehouseVisit(tx, tripId, now);
  if (!visit) return null;
  const evidence = await findWarehouseDepartureReady(tx, visit);
  if (evidence) return { visit, readyAt: evidence.occurredAt };
  await tx.executionEvent.create({ data: {
    tripId, tripStopId: visit.first.id, eventType: warehouseDepartureReadyEvent, actorUserId, commandId,
    eventSequence, occurredAt: now, payload: { version: visit.trip.version, assignmentId: visit.assignment.id },
  } });
  return { visit, readyAt: now };
}

export function findWarehouseDepartureReady(tx: Prisma.TransactionClient,
  visit: NonNullable<Awaited<ReturnType<typeof readyWarehouseVisit>>>) {
  return tx.executionEvent.findFirst({ where: {
    tripStopId: visit.first.id, eventType: warehouseDepartureReadyEvent,
    payload: { equals: { version: visit.trip.version, assignmentId: visit.assignment.id } },
  }, select: { occurredAt: true } });
}

export function warehouseDepartureEvidence(
  depot: { latitude: number; longitude: number },
  samples: readonly { measuredAt: Date; latitude: number; longitude: number; accuracyM: number | null }[],
  readyAt: Date,
) {
  // Keep a margin for noisy fixes on both sides of the 150 m operational geofence.
  const radiusM = 150;
  let seenInside = false;
  let firstOutside: Date | undefined;
  for (const sample of samples) {
    if (sample.accuracyM === null || sample.accuracyM > 35) continue;
    const distanceM = manualPlanningDistanceKm(depot, sample) * 1000;
    if (distanceM + sample.accuracyM <= radiusM) {
      seenInside = true;
      firstOutside = undefined;
    } else if (seenInside && sample.measuredAt >= readyAt && distanceM - sample.accuracyM > radiusM) {
      if (firstOutside && +sample.measuredAt - +firstOutside >= 5000) return firstOutside;
      firstOutside ??= sample.measuredAt;
    } else {
      firstOutside = undefined;
    }
  }
}
