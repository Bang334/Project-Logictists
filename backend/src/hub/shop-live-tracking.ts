import { Prisma } from '@prisma/client';
import { readDriverPublishedPlan } from '../hub-driver/published-plan';
import { createHash } from 'node:crypto';
import { EtaRoutingError, type EtaRoutingFailure, ValhallaRouting } from '../mapbox/valhalla-routing';
import { driverRestEventTypes, readPublishedSchedule, readScheduledRests, type PublishedRestBreak } from '../trips/trip-timeline';

import { groupWarehouseVisits } from './warehouse-visits';
import { executableHubStop } from './hub-order-cancellation';
import { afterService, visitWork, warehouseTimes, type Service } from './shop-visit-eta';

type Point = [number, number];
type Leg = { work?: Service[]; point: Point; serviceMinutes: number; windowStart: Date | null; estimatedRestSec?: number; observedRest?: boolean };
type Arrival = { stopId: string; sequence: number; packageIds: string[]; plannedAt: Date | null; actualAt: Date | null;
  plannedWarehouseArrivalAt?: Date | null; actualWarehouseArrivalAt?: Date | null;
  serviceBasis?: 'PUBLISHED_SERVICE' | 'ORDER_STOP_ESTIMATE';
  firstInVisit?: boolean; targetWork?: Service[] | null;
  unavailable?: 'INVALID_ROUTING_LOCATION' | 'REST_TIMING_UNCERTAIN' | 'REMAINING_SERVICE_UNKNOWN' | 'EXECUTION_PROGRESS_UNCERTAIN';
  legs: Leg[] | null };
const freshMs = 120_000;
const ETA_MAX_ACCURACY_M = 50;

function eligibleForEta(accuracyM: number | null | undefined) {
  // Android fixes without an accuracy flag cannot be distinguished from zero here.
  return typeof accuracyM === 'number' && Number.isFinite(accuracyM) &&
    accuracyM > 0 && accuracyM <= ETA_MAX_ACCURACY_M;
}

type Position = { latitude: number; longitude: number; measuredAt: Date; receivedAt?: Date };
type ObservedRest = { startAt: Date; endAt?: Date };

export function arrivalTime(asOf: Date, travelSeconds: number[], legs: Leg[]) {
  if (!legs.length || travelSeconds.length !== legs.length) return null;
  let time = asOf.getTime();
  for (const [index, leg] of legs.entries()) {
    const duration = travelSeconds[index];
    if (!Number.isFinite(duration) || duration < 0 || !Number.isFinite(leg.serviceMinutes) || leg.serviceMinutes < 0) return null;
    time += (duration + (leg.estimatedRestSec ?? 0)) * 1000;
    // Arrival at the target precedes its wait and service.
    if (index < legs.length - 1) time = leg.work ? afterService(time, leg.work) : Math.max(time, leg.windowStart?.getTime() ?? time) + leg.serviceMinutes * 60_000;
  }
  return Number.isFinite(time) ? new Date(time) : null;
}

export function estimatedLegRestSeconds(
  rests: readonly PublishedRestBreak[], start: Date, end: Date,
  asOf: Date, departureDelayMs: number | null,
  observed = new Map<string, ObservedRest>(),
) {
  return rests.reduce((total, rest) => {
    const restStart = Date.parse(rest.startAt);
    const restEnd = Date.parse(rest.endAt);
    if (restStart < +start || restEnd > +end) return total;
    const actual = observed.get(rest.startAt);
    if (actual) {
      // An ended break is closed. Never invent another interval to meet a planned duration.
      if (actual.endAt && actual.endAt <= asOf) return total;
      const elapsed = Math.floor(Math.max(0, +asOf - +actual.startAt) / 1000);
      return total + Math.max(0, rest.durationSec - elapsed);
    }
    if (departureDelayMs === null) return total + rest.durationSec;
    return total + Math.ceil(Math.max(0, restEnd + departureDelayMs - Math.max(+asOf, restStart + departureDelayMs)) / 1000);
  }, 0);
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

export async function readShopLiveTrips(tx: Prisma.TransactionClient, orderId: string | null, asOf: Date, tripId?: string) {
  if (orderId === null && !tripId) return [];
  const trips = await tx.trip.findMany({
    where: { ...(tripId ? { id: tripId } : {}), status: 'IN_PROGRESS', actualStartTime: { lte: asOf },
      stops: { some: { locationId: { not: null }, actualDepartureTime: { lte: asOf } } },
      currentPackages: { some: { ...(orderId ? { orderId } : {}), status: 'LOADED' } } },
    orderBy: { id: 'asc' },
    select: { id: true, version: true, approvedPlanVersion: true, planningSnapshot: true, plannedStartTime: true,
      currentPackages: { where: { ...(orderId ? { orderId } : {}), status: 'LOADED' }, orderBy: { id: 'asc' }, select: { id: true } },
      stops: { where: executableHubStop, orderBy: { sequence: 'asc' }, select: {
        id: true, sequence: true, stopType: true, locationId: true, latitude: true, longitude: true, status: true,
        plannedArrivalTime: true, plannedDepartureTime: true, actualArrivalTime: true, actualDepartureTime: true,
        tasks: { where: { cancelledAt: null }, orderBy: [{ operationSequence: 'asc' }, { id: 'asc' }], select: {
          id: true, orderId: true, action: true, packageId: true, operationSequence: true, actualQuantity: true, plannedQuantity: true,
          allocation: { select: { id: true, tripId: true, packageId: true, releasedAt: true } },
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
      select: { id: true, executionSessionId: true, receivedAt: true, measuredAt: true, latitude: true, longitude: true, accuracyM: true,
        executionSession: { select: { assignmentId: true } } },
    });
    const position: Position | null = row ? { latitude: Number(row.latitude), longitude: Number(row.longitude), measuredAt: row.measuredAt, receivedAt: row.receivedAt } : null;
    // Keep quality private and evaluate only the latest authorized fix.
    const etaAccuracyM = row?.accuracyM?.toNumber() ?? null;
    const packageIds = trip.currentPackages.map(pkg => pkg.id);
    const plan = hasFreshPosition(position, asOf) ? await readDriverPublishedPlan(tx, trip.id) : null;
    const schedule = plan?.schedule ?? readPublishedSchedule(trip.planningSnapshot);
    const scheduledRests = schedule?.restBreaks ?? readScheduledRests(trip.planningSnapshot);
    const assignmentId = row?.executionSession?.assignmentId;
    const observedRests = plan && scheduledRests?.length && assignmentId ? await tx.executionEvent.findMany({
      where: { tripId: trip.id, occurredAt: { lte: asOf }, eventType: { in: [...driverRestEventTypes] },
        payload: { path: ['assignmentId'], equals: assignmentId } },
      orderBy: [{ occurredAt: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, occurredAt: true, eventType: true, payload: true },
    }) : [];
    const observed = new Map<string, ObservedRest>();
    for (const event of observedRests) {
      const payload = event.payload;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.plannedStartAt !== 'string') continue;
      const key = payload.plannedStartAt;
      const current = observed.get(key);
      if (event.eventType === driverRestEventTypes[0] && !current) observed.set(key, { startAt: event.occurredAt });
      if (event.eventType === driverRestEventTypes[1] && current && !current.endAt) current.endAt = event.occurredAt;
    }
    const orderedTasks = plan?.steps.flatMap(step => step.taskIds) ?? [];
    const visits = groupWarehouseVisits(trip.stops);
    const arrivals: Arrival[] = [];
    for (const [visitIndex, visit] of visits.entries()) {
      const first = visit[0];
      if (!first.locationId) continue;
      const times = warehouseTimes(visit, schedule);
      for (const [targetIndex, target] of visit.entries()) {
        if (target.status === 'SKIPPED') continue;
        const targetIds = target.tasks.flatMap(task => {
          const allocation = task.allocation;
          const id = task.packageId ?? allocation?.packageId;
          return task.action === 'UNLOAD' && (!orderId || task.orderId === orderId) && id && packageIds.includes(id)
            && allocation?.tripId === trip.id && allocation.packageId === id && !allocation.releasedAt
            && task.orderStop?.locationId === target.locationId ? [id] : [];
        });
        if (!targetIds.length) continue;
        const arrival: Arrival = { stopId: target.id, sequence: target.sequence, packageIds: [...new Set(targetIds)],
          plannedAt: target.plannedArrivalTime, actualAt: target.actualArrivalTime, ...times, legs: null };
        arrivals.push(arrival);
        if (times.actualWarehouseArrivalAt || target.actualDepartureTime || !plan?.route) continue;
        if (trip.planningSnapshot && typeof trip.planningSnapshot === 'object' &&
            ('timelineRevision' in trip.planningSnapshot && !schedule ||
             'restBreaks' in trip.planningSnapshot && !scheduledRests)) {
          arrival.unavailable = 'REST_TIMING_UNCERTAIN';
          continue;
        }
        const prefix = visits.slice(0, visitIndex + 1);
        const startIndex = prefix.findIndex(group => !group[0].actualDepartureTime);
        if (startIndex < 0) continue;
        const remaining = prefix.slice(startIndex);
        if (remaining.some(group => group.some(s => s.actualDepartureTime || s.actualArrivalTime ||
          s.status !== 'PENDING' || !s.locationId || s.tasks.some(task => task.actualQuantity !== null)))) {
          arrival.unavailable = 'EXECUTION_PROGRESS_UNCERTAIN';
          continue;
        }
        const relevant = new Map(remaining.flat().flatMap(s => s.tasks.map(t => [t.id, s.sequence] as const)));
        const expected = orderedTasks.filter(id => relevant.has(id));
        const matching = expected.length === relevant.size && new Set(expected).size === relevant.size &&
          expected.every((id, i) => !i || relevant.get(id)! >= relevant.get(expected[i - 1])!);
        if (!matching || !relevant.size) continue;
        const legs: Leg[] = [];
        for (const [i, group] of remaining.entries()) {
          const stop = group[0];
          const coords = point(stop);
          if (!realPoint(coords) || group.some(s => s.latitude !== stop.latitude || s.longitude !== stop.longitude)) {
            arrival.unavailable = 'INVALID_ROUTING_LOCATION';
            break;
          }
          const preceding = prefix[startIndex + i - 1]?.at(-1);
          if (preceding && i === 0 && (!preceding.actualDepartureTime || preceding.actualDepartureTime > asOf)) {
            arrival.unavailable = 'EXECUTION_PROGRESS_UNCERTAIN';
            break;
          }
          const start = preceding?.plannedDepartureTime ?? (preceding ? null : trip.plannedStartTime);
          const delay = i === 0 && preceding?.actualDepartureTime && preceding.actualDepartureTime <= asOf && start
            ? +preceding.actualDepartureTime - +start : null;
          const end = stop.plannedArrivalTime;
          const rests = scheduledRests?.filter(rest => rest.legAfterSequence === (preceding?.sequence ?? 0));
          if (rests?.length && (!start || !end || (!i && delay === null) ||
              rests.some(r => Date.parse(r.startAt) < +start || Date.parse(r.endAt) > +end))) {
            arrival.unavailable = 'REST_TIMING_UNCERTAIN';
            break;
          }
          const estimatedRestSec = rests && start && end
            ? estimatedLegRestSeconds(rests, start, end, asOf, delay, !i ? observed : undefined) : undefined;
          const work = group === visit ? [] : visitWork(group, schedule);
          if (!work) {
            arrival.unavailable = 'REMAINING_SERVICE_UNKNOWN';
            break;
          }
          legs.push({ point: coords, serviceMinutes: 0, windowStart: null, work, estimatedRestSec,
            observedRest: !i && rests?.some(r => observed.has(r.startAt)) });
        }
        if (legs.length !== remaining.length) continue;
        arrival.legs = legs;
        arrival.targetWork = visitWork(visit.slice(0, targetIndex + 1), schedule);
        arrival.firstInVisit = targetIndex === 0;
        arrival.serviceBasis = schedule ? 'PUBLISHED_SERVICE' : 'ORDER_STOP_ESTIMATE';
      }
    }
    // Only the time-dependent remaining rest is excluded. A new sample, plan,
    // assignment, execution, allocation or observed progress invalidates in-flight I/O.
    const version = createHash('sha256').update(JSON.stringify([trip.version, trip.approvedPlanVersion,
      plan?.id, plan?.revision, plan?.route, plan?.schedule, row?.id, row?.executionSessionId, assignmentId, etaAccuracyM,
      packageIds, scheduledRests, observedRests.map(event => event.id), trip.stops,
      arrivals.map(arrival => ({ ...arrival, legs: arrival.legs?.map(({ estimatedRestSec, ...leg }) => leg) }))])).digest('hex');
    return { tripId: trip.id, packageIds, position, arrivals, version, etaAccuracyM };
  }));
}

export type ShopLiveTrip = Awaited<ReturnType<typeof readShopLiveTrips>>[number];
export type ShopPredictions = Map<string, { version: string; times: Map<string, Date>; restSeconds?: Map<string, number>;
  warehouse?: Map<string, Date>; handling?: Map<string, Date>; calculatedAt?: Date; failures?: Map<string, EtaRoutingFailure> }>;

// Only identical rejected ETA requests. No coordinates, account data or forecasts in the cache.
const rejected = new Map<string, { until: number; reason: EtaRoutingFailure }>();
const pending = new Map<string, Promise<number[]>>();

function routeEta(base: string, routing: ValhallaRouting, points: Point[]) {
  const key = createHash('sha256').update(JSON.stringify([base, routing.profile, points])).digest('hex');
  const previous = rejected.get(key);
  if (previous && previous.until > Date.now()) throw new EtaRoutingError(previous.reason);
  rejected.delete(key);
  const current = pending.get(key);
  if (current) return current;
  const request = routing.travelSeconds(points, AbortSignal.timeout(3500)).catch((error: unknown) => {
    if (error instanceof EtaRoutingError && error.cacheable) {
      if (rejected.size >= 256) rejected.delete(rejected.keys().next().value!);
      rejected.set(key, { until: Date.now() + freshMs, reason: error.reason });
    }
    throw error;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

export async function predictShopArrivals(trips: ShopLiveTrip[], asOf: Date): Promise<ShopPredictions> {
  const base = process.env.VALHALLA_URL?.trim();
  const routing = base ? new ValhallaRouting(base) : undefined;
  const calculated = await Promise.all(trips.map(async trip => {
    const times = new Map<string, Date>();
    const restSeconds = new Map<string, number>();
    const warehouse = new Map<string, Date>();
    const handling = new Map<string, Date>();
    const failures = new Map<string, EtaRoutingFailure>();
    const position = trip.position;
    if (position && hasFreshPosition(position, asOf) && eligibleForEta(trip.etaAccuracyM)) {
      await Promise.all(trip.arrivals.map(async arrival => {
        if (arrival.actualAt || !arrival.legs?.length) return;
        try {
          if (!base || !routing) throw new EtaRoutingError('ROUTING_UNAVAILABLE');
          const seconds = await routeEta(base, routing, [point(position), ...arrival.legs.map(leg => leg.point)]);
          const predicted = arrivalTime(asOf, seconds, arrival.legs);
          if (predicted) {
            warehouse.set(arrival.stopId, predicted);
            // v14 predictedAt stays the stop milestone before its own wait/service.
            const work = arrival.targetWork;
            if (work?.length) {
              const stopTime = afterService(+predicted, work.slice(0, -1));
              times.set(arrival.stopId, new Date(stopTime));
              handling.set(arrival.stopId, new Date(Math.max(stopTime, work.at(-1)?.earliest?.getTime() ?? stopTime)));
            } else if (arrival.firstInVisit || work === undefined) times.set(arrival.stopId, predicted);
            if (arrival.legs.every(leg => leg.estimatedRestSec !== undefined)) {
              restSeconds.set(arrival.stopId, arrival.legs.reduce((sum, leg) => sum + (leg.estimatedRestSec ?? 0), 0));
            }
          }
        } catch (error) {
          failures.set(arrival.stopId, error instanceof EtaRoutingError ? error.reason : 'ROUTING_UNAVAILABLE');
        }
      }));
    }
    return [trip.tripId, { version: trip.version, times, restSeconds, failures, warehouse, handling, calculatedAt: asOf }] as const;
  }));
  return new Map(calculated);
}

export function presentShopLiveTrips(trips: ShopLiveTrip[], asOf: Date, predictions?: ShopPredictions) {
  return { asOf, trips: trips.map(trip => {
    const freshness = !trip.position ? 'MISSING' : hasFreshPosition(trip.position, asOf) ? 'FRESH' : 'STALE';
    const result = predictions?.get(trip.tripId);
    const canPredict = freshness === 'FRESH' && eligibleForEta(trip.etaAccuracyM);
    return {
      tripId: trip.tripId, packageIds: trip.packageIds, position: trip.position, freshness,
      arrivals: trip.arrivals.map(arrival => {
        const valid = !arrival.actualAt && !arrival.actualWarehouseArrivalAt &&
          canPredict && result?.version === trip.version ? result : undefined;
        const predictedAt = valid?.times.get(arrival.stopId) ?? null;
        const predictedWarehouseArrivalAt = valid?.warehouse?.get(arrival.stopId) ?? null;
        const predictedHandlingAt = valid?.handling?.get(arrival.stopId) ?? null;
        const failure = valid?.failures?.get(arrival.stopId) ?? (canPredict ? arrival.unavailable : undefined);
        const includedRestSec = predictedAt || predictedWarehouseArrivalAt ? result?.restSeconds?.get(arrival.stopId) ?? null : null;
        // Existing OrderStop windows are planner service constraints, not a scoped arrival commitment.
        const times = { actualAt: arrival.actualAt, predictedAt, deadlineAt: null };
        return { stopId: arrival.stopId, sequence: arrival.sequence, packageIds: arrival.packageIds,
          milestone: 'ARRIVAL', plannedAt: arrival.plannedAt, ...times,
          plannedWarehouseArrivalAt: arrival.plannedWarehouseArrivalAt ?? null,
          actualWarehouseArrivalAt: arrival.actualWarehouseArrivalAt ?? null,
          predictedWarehouseArrivalAt, predictedHandlingAt,
          serviceBasis: predictedHandlingAt ? arrival.serviceBasis ?? null : null,
          predictionCalculatedAt: predictedWarehouseArrivalAt ? valid?.calculatedAt ?? null : null,
          ...(arrival.actualWarehouseArrivalAt ? { handlingUnavailableReason: 'SERVICE_PROGRESS_UNKNOWN' } : {}),
          ...(predictedWarehouseArrivalAt && !predictedHandlingAt ? { handlingUnavailableReason: 'SERVICE_ORDER_UNVERIFIED' } : {}),
          ...(failure ? { predictionUnavailableReason: failure } : {}),
          predictionSource: predictedAt ? 'VALHALLA_PUBLISHED_PLAN' : null,
          restBasis: includedRestSec === null ? null
            : arrival.legs?.some(leg => leg.observedRest) ? 'DRIVER_REPORTED' : 'PLANNED_TIMELINE',
          includedRestSec,
          risk: shopDelayRisk(times) };
      }),
    };
  }) };
}
