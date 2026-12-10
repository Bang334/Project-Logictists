import { Prisma } from '@prisma/client';
import { readDriverPublishedPlan } from '../hub-driver/published-plan';
import { ValhallaRouting } from '../mapbox/valhalla-routing';

type Point = [number, number];
type Leg = { point: Point; serviceMinutes: number; windowStart: Date | null };
type Arrival = { stopId: string; sequence: number; packageIds: string[]; plannedAt: Date | null; actualAt: Date | null;
  legs: Leg[] | null };
const freshMs = 120_000;

type Position = { latitude: number; longitude: number; measuredAt: Date };

export function arrivalTime(asOf: Date, travelSeconds: number[], legs: Leg[]) {
  if (!legs.length || travelSeconds.length !== legs.length) return null;
  let time = asOf.getTime();
  for (const [index, leg] of legs.entries()) {
    const duration = travelSeconds[index];
    if (!Number.isFinite(duration) || duration < 0 || !Number.isFinite(leg.serviceMinutes) || leg.serviceMinutes < 0) return null;
    time += duration * 1000;
    // Arrival at the target precedes its wait and service.
    if (index < legs.length - 1) time = Math.max(time, leg.windowStart?.getTime() ?? time) + leg.serviceMinutes * 60_000;
  }
  return Number.isFinite(time) ? new Date(time) : null;
}

export function shopDelayRisk(times: { actualAt: Date | null; predictedAt: Date | null; deadlineAt: Date | null }) {
  const { actualAt, predictedAt, deadlineAt } = times;
  if (!deadlineAt || (!actualAt && !predictedAt)) return 'UNKNOWN' as const;
  if (actualAt) return actualAt > deadlineAt ? 'LATE' as const : 'ON_TRACK' as const;
  return predictedAt && predictedAt > deadlineAt ? 'AT_RISK' as const : 'ON_TRACK' as const;
}

const hasFreshPosition = (position: Position | null, asOf: Date) =>
  Boolean(position && +asOf - +position.measuredAt <= freshMs);

const point = (stop: { latitude: number; longitude: number }): Point => [stop.longitude, stop.latitude];
const realPoint = ([lon, lat]: Point) =>
  Number.isFinite(lon) && Math.abs(lon) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 90;

export async function readShopLiveTrips(tx: Prisma.TransactionClient, orderId: string, asOf: Date) {
  const trips = await tx.trip.findMany({
    where: { status: 'IN_PROGRESS', actualStartTime: { lte: asOf },
      stops: { some: { locationId: { not: null }, actualDepartureTime: { lte: asOf } } },
      currentPackages: { some: { orderId, status: 'LOADED' } } },
    orderBy: { id: 'asc' },
    select: { id: true, version: true, approvedPlanVersion: true,
      currentPackages: { where: { orderId, status: 'LOADED' }, orderBy: { id: 'asc' }, select: { id: true } },
      stops: { orderBy: { sequence: 'asc' }, select: {
        id: true, sequence: true, locationId: true, latitude: true, longitude: true, status: true,
        plannedArrivalTime: true, actualArrivalTime: true, actualDepartureTime: true,
        tasks: { where: { cancelledAt: null }, orderBy: [{ operationSequence: 'asc' }, { id: 'asc' }], select: {
          id: true, orderId: true, action: true, packageId: true, operationSequence: true,
          allocation: { select: { packageId: true, releasedAt: true } },
          orderStop: { select: { id: true, locationId: true, windowBasis: true, windowStart: true, serviceDurationMinutes: true } },
        } },
      } },
    },
  });
  return Promise.all(trips.map(async trip => {
    const row = await tx.gpsEvent.findFirst({
      where: { tripId: trip.id, executionSession: { tripId: trip.id, revokedAt: null, expiresAt: { gt: asOf },
        authSession: { revokedAt: null, expiresAt: { gt: asOf }, user: { active: true, role: 'DRIVER' } },
        assignment: { tripId: trip.id, status: 'ACCEPTED', role: 'PRIMARY', actualEndTime: null } } },
      orderBy: [{ measuredAt: 'desc' }, { sequence: 'desc' }, { id: 'desc' }],
      select: { id: true, measuredAt: true, latitude: true, longitude: true },
    });
    const position = row ? { latitude: Number(row.latitude), longitude: Number(row.longitude), measuredAt: row.measuredAt } : null;
    const packageIds = trip.currentPackages.map(pkg => pkg.id);
    const plan = hasFreshPosition(position, asOf) ? await readDriverPublishedPlan(tx, trip.id) : null;
    const orderedTasks = plan?.steps.flatMap(step => step.taskIds) ?? [];
    const arrivals = trip.stops.flatMap(target => {
      if (!target.locationId || target.status === 'SKIPPED') return [];
      const targetIds = target.tasks.flatMap(task => {
        const id = task.packageId ?? task.allocation?.packageId;
        return task.action === 'UNLOAD' && task.orderId === orderId && id && packageIds.includes(id)
          && !task.allocation?.releasedAt ? [id] : [];
      });
      if (!targetIds.length) return [];
      const remaining = trip.stops.filter(stop => stop.sequence <= target.sequence && stop.locationId &&
        !(stop.status === 'SKIPPED' || stop.actualDepartureTime));
      const remainingTasks = remaining.flatMap(stop => stop.tasks);
      const relevant = new Set(remainingTasks.map(task => task.id));
      const expected = orderedTasks.filter(id => relevant.has(id));
      const taskOrder = expected.map(id => remaining.find(stop => stop.tasks.some(task => task.id === id))?.sequence ?? -1);
      // LoadPlan step numbers establish published order even for legacy null operationSequence.
      const matchingTasks = new Set(expected).size === remainingTasks.length && expected.length === remainingTasks.length &&
        taskOrder.every((sequence, index) => sequence >= 0 && (index === 0 || sequence >= taskOrder[index - 1]));
      const legs: Leg[] = [];
      const canPredict = plan?.route && matchingTasks && remaining.length && remaining.every((stop, index) => {
        const coords = point(stop);
        if (!realPoint(coords) || stop.actualArrivalTime || stop.status !== 'PENDING' || !stop.tasks.length) return false;
        if (index === remaining.length - 1) {
          legs.push({ point: coords, serviceMinutes: 0, windowStart: null });
          return true;
        }
        const source = stop.tasks[0].orderStop;
        if (!source || source.locationId !== stop.locationId ||
          stop.tasks.some(task => task.orderStop?.id !== source.id) ||
          (source.windowStart && source.windowBasis !== 'SERVICE_START')) return false;
        legs.push({ point: coords, serviceMinutes: source.serviceDurationMinutes, windowStart: source.windowStart });
        return true;
      });
      const arrival: Arrival = { stopId: target.id, sequence: target.sequence, packageIds: [...new Set(targetIds)],
        plannedAt: target.plannedArrivalTime, actualAt: target.actualArrivalTime,
        legs: canPredict && !target.actualArrivalTime ? legs : null };
      return [arrival];
    });
    const version = JSON.stringify([trip.version, trip.approvedPlanVersion, plan?.id, plan?.revision, plan?.route, row?.id,
      packageIds, arrivals]);
    return { tripId: trip.id, packageIds, position, arrivals, version };
  }));
}

export type ShopLiveTrip = Awaited<ReturnType<typeof readShopLiveTrips>>[number];
export type ShopPredictions = Map<string, { version: string; times: Map<string, Date> }>;

export async function predictShopArrivals(trips: ShopLiveTrip[], asOf: Date): Promise<ShopPredictions> {
  const base = process.env.VALHALLA_URL?.trim();
  if (!base) return new Map();
  const routing = new ValhallaRouting(base);
  const calculated = await Promise.all(trips.map(async trip => {
    const times = new Map<string, Date>();
    const position = trip.position;
    if (position && realPoint(point(position)) && hasFreshPosition(position, asOf)) {
      await Promise.all(trip.arrivals.map(async arrival => {
        if (!arrival.legs?.length) return;
        try {
          const seconds = await routing.travelSeconds([point(position), ...arrival.legs.map(leg => leg.point)],
            AbortSignal.timeout(3500));
          const predicted = arrivalTime(asOf, seconds, arrival.legs);
          if (predicted) times.set(arrival.stopId, predicted);
        } catch {
          // Map/provider availability cannot grant authority or fabricate an estimate.
        }
      }));
    }
    return [trip.tripId, { version: trip.version, times }] as const;
  }));
  return new Map(calculated);
}

export function presentShopLiveTrips(trips: ShopLiveTrip[], asOf: Date, predictions?: ShopPredictions) {
  return { asOf, trips: trips.map(trip => {
    const freshness = !trip.position ? 'MISSING' : hasFreshPosition(trip.position, asOf) ? 'FRESH' : 'STALE';
    const result = predictions?.get(trip.tripId);
    return {
      tripId: trip.tripId, packageIds: trip.packageIds, position: trip.position, freshness,
      arrivals: trip.arrivals.map(arrival => {
        const predictedAt = !arrival.actualAt && freshness === 'FRESH' && result?.version === trip.version
          ? result.times.get(arrival.stopId) ?? null : null;
        // Existing OrderStop windows are planner service constraints, not a scoped arrival commitment.
        const times = { actualAt: arrival.actualAt, predictedAt, deadlineAt: null };
        return { stopId: arrival.stopId, sequence: arrival.sequence, packageIds: arrival.packageIds,
          milestone: 'ARRIVAL', plannedAt: arrival.plannedAt, ...times,
          predictionSource: predictedAt ? 'VALHALLA_PUBLISHED_PLAN' : null,
          risk: shopDelayRisk(times) };
      }),
    };
  }) };
}
