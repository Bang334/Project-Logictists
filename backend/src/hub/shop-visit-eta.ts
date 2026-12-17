import type { PublishedTripScheduleTimeline } from '../trips/trip-timeline';

export type Service = { seconds: number; earliest: Date | null };
export type VisitStop = {
  sequence: number; stopType: string; status: string; locationId: string | null;
  actualArrivalTime: Date | null; actualDepartureTime: Date | null;
  plannedArrivalTime: Date | null; plannedDepartureTime: Date | null;
  tasks: { action: string; actualQuantity: number | null; plannedQuantity: number;
    orderStop: { id: string; locationId: string | null; windowStart: Date | null;
      windowBasis: string | null; serviceDurationMinutes: number } | null }[];
};

export function remainingService(stop: VisitStop, schedule: PublishedTripScheduleTimeline | null): Service | null {
  if (stop.actualDepartureTime || stop.status === 'COMPLETED') return { seconds: 0, earliest: null };
  // Neither ARRIVED nor a package count is a start timestamp for the service.
  if (stop.status !== 'PENDING' || stop.actualArrivalTime || stop.tasks.some(t => t.actualQuantity !== null)) return null;
  const source = stop.tasks[0]?.orderStop;
  if (!source || !stop.locationId || source.locationId !== stop.locationId ||
    stop.tasks.some(t => t.orderStop?.id !== source.id) ||
    (source.windowStart && source.windowBasis !== 'SERVICE_START')) return null;
  const segments = schedule?.timeline.filter(t => t.type === 'SERVICE' && t.stopSequence === stop.sequence);
  if (segments && segments.length !== 1) return null;
  const seconds = segments?.[0].durationSec ?? source.serviceDurationMinutes * 60;
  return Number.isFinite(seconds) && seconds >= 0 ? { seconds, earliest: source.windowStart } : null;
}

export function visitWork(stops: VisitStop[], schedule: PublishedTripScheduleTimeline | null): Service[] | null {
  // Receipt confirmation is ordered by stop, but loads can be checked in one batch.
  if (stops.length > 1 && (!schedule || stops.some(s => s.stopType !== 'DELIVERY' ||
    !s.tasks.length || s.tasks.some(t => t.action !== 'UNLOAD')))) return null;
  const work: Service[] = [];
  let lastEnd = -Infinity;
  for (const stop of stops) {
    const service = remainingService(stop, schedule);
    if (!service) return null;
    if (schedule) {
      const segments = schedule.timeline.filter(t => t.stopSequence === stop.sequence);
      const planned = segments.find(t => t.type === 'SERVICE');
      if (!planned || Date.parse(planned.startAt) < lastEnd ||
          (work.length && segments.some(t => t.type !== 'SERVICE' && t.type !== 'WAIT')) ||
          (segments.some(t => t.type === 'WAIT') && !service.earliest)) return null;
      lastEnd = Date.parse(planned.endAt);
    }
    work.push(service);
  }
  return work;
}

export function afterService(start: number, work: Service[]) {
  for (const service of work) {
    start = Math.max(start, service.earliest?.getTime() ?? start) + service.seconds * 1000;
  }
  return start;
}

export function warehouseTimes(stops: VisitStop[], schedule: PublishedTripScheduleTimeline | null) {
  const first = stops[0];
  const wait = schedule?.timeline.find(s => s.stopSequence === first.sequence && s.type === 'WAIT');
  const arrivals = stops.flatMap(s => s.actualArrivalTime ? [+s.actualArrivalTime] : []);
  return {
    plannedWarehouseArrivalAt: wait ? new Date(wait.startAt) : first.plannedArrivalTime,
    actualWarehouseArrivalAt: arrivals.length ? new Date(Math.min(...arrivals)) : null,
  };
}

/** Confirmed custody belongs to an event, even when the package has left live tracking. */
export function acceptedReceipt(packageId: string, tripId: string, locationId: string, item: {
  packageId: string; result: string;
  receipt: { status: string; receiptType: string; receivedAt: Date | null; tripStopId: string | null; locationId: string };
} | null) {
  const receipt = item?.receipt;
  if (!receipt || item.packageId !== packageId || item.result !== 'RECEIVED' ||
      receipt.receiptType !== 'FROM_TRIP' || receipt.status !== 'CONFIRMED' || !receipt.receivedAt ||
      !receipt.tripStopId || receipt.locationId !== locationId) return null;
  return { acceptedAt: receipt.receivedAt, tripId, stopId: receipt.tripStopId };
}