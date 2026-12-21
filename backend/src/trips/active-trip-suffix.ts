import { ForbiddenException } from '@nestjs/common';
import { PackageStatus, Prisma, StopType, TaskAction } from '@prisma/client';
import axios from 'axios';
import { createHash, randomUUID } from 'crypto';
import { hasPermission, Principal } from '../auth/access';
import { MapboxService } from '../mapbox/mapbox.service';
import { normalizeAllowedOrientations } from '../orders/package-orientations';
import { expandZoneCurfewsRelativeToEpoch } from '../zones/geo.utils';
import { findActiveTripStop, STOP_EN_ROUTE } from './active-trip-stop';
import { sanitizeDemoStackingPolicy } from './demo-stacking';
import { expectedWarehouseStopServiceSec, findMatchingWarehouseLocation, parseOperatingWindows } from './interprovincial-policy';
import { OptimizedRouteResult } from './optimizer-contract';
import { readPublishedSchedule, type PublishedTripScheduleTimeline, type TripTimelineSegment } from './trip-timeline';

const APPROVED = 'ACTIVE_SUFFIX_APPROVED';

async function recordSuffixCommand(tx: Prisma.TransactionClient, actorUserId: string, commandType: string, idempotencyKey: string) {
  return tx.processedCommand.create({ data: {
    actorUserId, commandType, idempotencyKey, status: 'COMPLETED',
    requestHash: createHash('sha256').update(idempotencyKey).digest('hex'),
  }, select: { id: true } });
}
type Scope = string | { in: string[] };
type FloorState = OptimizedRouteResult['spatial_validation']['step_states'][number];
type Coordinate = [number, number];
type WaypointGeometry = { type: 'LineString'; coordinates: Coordinate[]; waypoint_indices: number[] };
const siteFields = Prisma.validator<Prisma.LocationSelect>()({
  id: true, latitude: true, longitude: true, active: true, updatedAt: true, timezone: true,
  dockingTimeSec: true, handlingSecPerTon: true, handlingSecPerPackage: true, operatingWindows: true,
  maxVehiclePayloadKg: true, maxVehicleLengthCm: true,
});
type Site = Prisma.LocationGetPayload<{ select: typeof siteFields }>;
type VehicleDimensions = { lengthCm: number; payloadCapacityKg: number };

export type ActiveTripSuffix = {
  tripId: string;
  tripNumber: string;
  anchorId: string;
  anchorAddress: string;
  version: number;
  completionVersion: number;
  loadPlanId: string;
  assignmentId: string;
  assignmentVersion: number;
  vehicleTypeUpdatedAt: string;
  zonesFingerprint: string;
  savedDistanceKm: number;
  routeGeometry: string;
  steps: FloorState[];
  schedule?: PublishedTripScheduleTimeline;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function placedItems(validation: unknown) {
  const values: unknown[] = isRecord(validation) && Array.isArray(validation.placed_items) ? validation.placed_items : [];
  return new Map(values.flatMap(item => isRecord(item) && typeof item.item_id === 'string' ? [[item.item_id, item] as const] : []));
}

function readWaypointGeometry(value: unknown): WaypointGeometry | null {
  if (!isRecord(value) || value.type !== 'LineString' || !Array.isArray(value.coordinates) || !Array.isArray(value.waypoint_indices)) return null;
  const { coordinates, waypoint_indices: indices } = value;
  if (!coordinates.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)) ||
      indices.length < 2 || indices.some((point, index) => !Number.isInteger(point) || point < 0 || point >= coordinates.length ||
       (index > 0 && point < indices[index - 1]))) return null;
  return { type: 'LineString', coordinates, waypoint_indices: indices };
}

function replaceRouteBetweenWaypoints(
  original: WaypointGeometry,
  replacement: WaypointGeometry,
  start: number,
  end: number,
) {
  const { coordinates, waypoint_indices: points } = original;
  const startPoint = points[start];
  const endPoint = points[end];
  const segment = replacement.coordinates;
  const aligns = (coordinate: Coordinate, other: Coordinate) => coordinate.every((value, index) => Math.abs(value - other[index]) <= 1e-5);
  if (replacement.waypoint_indices.length !== end - start + 1 ||
      replacement.waypoint_indices[0] !== 0 || replacement.waypoint_indices.at(-1) !== segment.length - 1 ||
      !aligns(coordinates[startPoint], segment[0]) || !aligns(coordinates[endPoint], segment[segment.length - 1])) return null;
  const shift = startPoint + segment.length - 1 - endPoint;
  return {
    type: 'LineString',
    coordinates: [...coordinates.slice(0, startPoint + 1), ...segment.slice(1, -1), ...coordinates.slice(endPoint)],
    waypoint_indices: [...points.slice(0, start), ...replacement.waypoint_indices.map(index => index + startPoint),
      ...points.slice(end + 1).map(index => index + shift)],
  };
}

const readTrip = (tx: Prisma.TransactionClient, id: string) => tx.trip.findUnique({
  where: { id },
  include: {
    managingBranch: { select: { timezone: true } },
    vehicle: { include: { vehicleTypeRecord: true, endDepotLocation: true, homeDepotLocation: true } },
    assignments: { where: { status: 'ACCEPTED', role: 'PRIMARY' } },
    stops: { orderBy: { sequence: 'asc' }, include: {
      tasks: { include: {
        orderStop: { include: { location: { select: siteFields } } },
        order: { select: { id: true, customerId: true, orderedAt: true } },
        package: true,
        allocation: { select: { tripId: true, packageId: true, releasedAt: true } },
      } },
    } },
    LoadPlan: { orderBy: { revision: 'desc' }, take: 1, include: {
      steps: { orderBy: { stepNumber: 'asc' }, include: { placements: true, tasks: { select: { id: true, tripStopId: true } } } },
    } },
  },
});

type ActiveTrip = NonNullable<Awaited<ReturnType<typeof readTrip>>>;
type ActiveStop = ActiveTrip['stops'][number];

async function findSuffixAnchor(tx: Prisma.TransactionClient, tripId: string) {
  const active = await findActiveTripStop(tx, tripId);
  if (active) return { ...active, warehouse: false };
  const warehouse = await tx.tripStop.findFirst({
    where: { tripId, locationId: { not: null }, status: 'ARRIVED', actualArrivalTime: { not: null }, actualDepartureTime: null },
    orderBy: { sequence: 'asc' }, select: { id: true, status: true, sequence: true },
  });
  return warehouse ? { ...warehouse, warehouse: true } : null;
}

export function replaceSuffixDrive(
  schedule: PublishedTripScheduleTimeline,
  changes: { from: Date; to: Date; durationSec: number }[],
): PublishedTripScheduleTimeline | null {
  const replacementByStart = new Map(changes.map(change => [change.from.toISOString(), change]));
  let matched = 0;
  const segments: TripTimelineSegment[] = [];
  for (const segment of schedule.timeline) {
    const change = replacementByStart.get(segment.startAt);
    if (!change) {
      segments.push(segment);
      continue;
    }
    // Only change slots certified as entirely driving in the issued schedule.
    if (segment.type !== 'DRIVE' || segment.endAt !== change.to.toISOString() ||
        change.durationSec < 0 || change.durationSec > segment.durationSec) return null;
    matched++;
    const arrivalAt = new Date(+change.from + change.durationSec * 1000).toISOString();
    if (change.durationSec > 0) segments.push({ ...segment, endAt: arrivalAt, durationSec: change.durationSec });
    if (arrivalAt !== segment.endAt) segments.push({
      ...segment, type: 'WAIT', startAt: arrivalAt, durationSec: segment.durationSec - change.durationSec,
    });
  }
  return matched === changes.length
    ? { ...schedule, timeline: segments.map((segment, index) => ({ ...segment, sequence: index + 1 })) }
    : null;
}

function getSuffix(trip: ActiveTrip, anchor: ActiveStop) {
  const future = trip.stops.filter(stop => stop.sequence > anchor.sequence);
  const nextNonDelivery = future.findIndex(stop => stop.stopType !== StopType.DELIVERY);
  const stops = nextNonDelivery === -1 ? future : future.slice(0, nextNonDelivery);
  if (stops.length < 3 || stops.length > 24 || stops.some(stop =>
    stop.stopType !== StopType.DELIVERY || stop.status !== 'PENDING' || stop.actualArrivalTime || stop.actualDepartureTime ||
    !stop.plannedArrivalTime || !stop.plannedDepartureTime || !stop.tasks.length ||
    stop.tasks.some(task => task.action !== TaskAction.UNLOAD || !task.package || !task.order || !task.orderStop ||
      (task.actualQuantity ?? 0) !== 0 ||
      task.allocation?.tripId !== trip.id || task.allocation.packageId !== task.packageId || task.allocation.releasedAt),
  )) return null;
  return stops;
}

type LoadStep = ActiveTrip['LoadPlan'][number]['steps'][number];

function findDeliverySteps(steps: LoadStep[], anchor: LoadStep, deliveries: ActiveStop[]) {
  const startIndex = steps.indexOf(anchor) + 1;
  const deliverySteps = steps.slice(startIndex, startIndex + deliveries.length);
  if (deliverySteps.length !== deliveries.length || deliverySteps.some((step, index) =>
    step.stepNumber !== anchor.stepNumber + index + 1 || step.operationType !== 'DELIVERY' ||
    !step.tasks.length || step.tasks.some(task => task.tripStopId !== deliveries[index].id))) return null;
  return deliverySteps;
}

function allowedAtSlot(stop: ActiveStop, slot: ActiveStop, sites: Site[], vehicle: VehicleDimensions) {
  const arrival = slot.plannedArrivalTime?.getTime();
  const departure = slot.plannedDepartureTime?.getTime();
  if (arrival === undefined || departure === undefined) return false;
  const serviceSeconds = (departure - arrival) / 1000;
  const weightKg = stop.tasks.reduce((sum, task) => sum + Number(task.package?.weightG ?? 0) / 1000, 0);
  return stop.tasks.every(({ order, orderStop }) => {
    if (!order || !orderStop || arrival < order.orderedAt.getTime()) return false;
    const location = orderStop.location ?? findMatchingWarehouseLocation(stop.latitude, stop.longitude, sites);
    if (location && (!location.active ||
      (location.maxVehiclePayloadKg !== null && vehicle.payloadCapacityKg > location.maxVehiclePayloadKg) ||
      (location.maxVehicleLengthCm !== null && vehicle.lengthCm > location.maxVehicleLengthCm))) return false;
    const expected = expectedWarehouseStopServiceSec({ baseServiceSec: orderStop.serviceDurationMinutes * 60,
      location, previousLocationKey: null, totalWeightKg: weightKg, packageCount: stop.tasks.length });
    if (serviceSeconds !== expected.expectedSec) return false;
    if (orderStop.windowBasis && orderStop.windowBasis !== 'SERVICE_START') return false;
    if ((orderStop.windowStart && arrival < orderStop.windowStart.getTime()) ||
        (orderStop.windowEnd && arrival > orderStop.windowEnd.getTime())) return false;
    const windows = parseOperatingWindows(location?.operatingWindows);
    if (!windows.length || !location) return true;
    const localTime = new Intl.DateTimeFormat('en-GB', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
      timeZone: location.timezone }).format(arrival);
    const [hour, minute, second] = localTime.split(':').map(Number);
    const localSeconds = hour * 3600 + minute * 60 + second;
    return windows.some(window => localSeconds >= window.start_sec && localSeconds < window.end_sec &&
      localSeconds + serviceSeconds <= window.end_sec);
  });
}

async function readLocationRules(tx: Prisma.TransactionClient, branchId: string, stops: ActiveStop[]) {
  const explicit = stops.flatMap(stop => stop.tasks.flatMap(task => task.orderStop?.locationId ? [task.orderStop.locationId] : []));
  const [zones, sites] = await Promise.all([
    tx.loadRestrictionZone.findMany({ where: { branchId, active: true }, orderBy: { id: 'asc' } }),
    tx.location.findMany({ where: { OR: [
      { id: { in: explicit } },
      { active: true, type: 'CENTRAL_WAREHOUSE', OR: stops.map(stop => ({
        latitude: { gte: stop.latitude - 0.0002, lte: stop.latitude + 0.0002 },
        longitude: { gte: stop.longitude - 0.0002, lte: stop.longitude + 0.0002 },
      })) },
    ] }, select: siteFields, orderBy: { id: 'asc' } }),
  ]);
  const fingerprint = createHash('sha256').update(JSON.stringify([zones, sites])).digest('hex');
  return { zones, sites, fingerprint };
}

function toCargo(task: ActiveStop['tasks'][number]) {
  const { package: pkg, order } = task;
  if (!pkg || !order) return null;
  const orientations = normalizeAllowedOrientations(pkg.allowedOrientations);
  return {
    id: pkg.id, order_id: order.id, customer_id: order.customerId,
    length_cm: pkg.lengthMm / 10, width_cm: pkg.widthMm / 10, height_cm: pkg.heightMm / 10,
    weight_kg: Number(pkg.weightG) / 1000,
    cargo_kind: pkg.cargoKind, allow_upper_tier: pkg.allowUpperTier,
    no_top_load_requested: pkg.noTopLoadRequested, max_top_load_g: pkg.maxTopLoadG,
    ...(orientations ? { allowed_orientations: orientations } : {}),
  };
}

function validateStepStates(
  steps: FloorState[],
  stops: ActiveStop[],
  anchorStep: LoadStep,
  finalStep: LoadStep,
  sites: Site[],
  vehicle: VehicleDimensions,
) {
  if (steps.length !== stops.length || new Set(steps.map(step => step.stop_id)).size !== stops.length) return false;
  const onboard = new Map(anchorStep.placements.map(placement => [placement.packageId, placement]));
  const original = placedItems(anchorStep.validationResult);
  for (const [index, step] of steps.entries()) {
    const stop = stops.find(value => value.id === step.stop_id);
    if (!stop || !allowedAtSlot(stop, stops[index], sites, vehicle) || !step.is_valid || step.stop_type !== 'DELIVERY' ||
        !Array.isArray(step.unload_sequence) || !Array.isArray(step.placed_items) || !Array.isArray(step.package_access_paths)) return false;
    const expected = new Set(stop.tasks.map(task => task.packageId));
    if (step.unload_sequence.length !== expected.size || step.unload_sequence.some(id => !expected.delete(id) || !onboard.delete(id))) return false;
    if (step.placed_items.length !== onboard.size || new Set(step.placed_items.map(item => item.item_id)).size !== onboard.size) return false;
    if (step.placed_items.some(item => {
      const placement = onboard.get(item.item_id);
      return !placement || Math.round(item.x * 10) !== placement.xMm || Math.round(item.y * 10) !== placement.yMm ||
        Math.round((item.z ?? 0) * 10) !== placement.zMm || Math.round(item.length_cm * 10) !== placement.effectiveLengthMm ||
        Math.round(item.width_cm * 10) !== placement.effectiveWidthMm || Math.round(item.height_cm * 10) !== placement.effectiveHeightMm ||
        (item.support_item_id ?? null) !== (original.get(item.item_id)?.support_item_id ?? null);
    })) return false;
  }
  return onboard.size === finalStep.placements.length && steps.at(-1)?.stop_id === stops.at(-1)?.id &&
    finalStep.placements.every(p => {
      const initial = onboard.get(p.packageId);
      return initial && initial.xMm === p.xMm && initial.yMm === p.yMm && initial.zMm === p.zMm &&
        initial.effectiveLengthMm === p.effectiveLengthMm && initial.effectiveWidthMm === p.effectiveWidthMm &&
        initial.effectiveHeightMm === p.effectiveHeightMm && initial.orientation === p.orientation;
    });
}

export async function prepareActiveTripSuffixes(
  db: Prisma.TransactionClient,
  scope: Scope,
  user: Principal,
  from: Date,
  mapbox: MapboxService,
  optimizerUrl: string,
  signal?: AbortSignal,
) {
  const running = await db.trip.findMany({
    where: { managingBranchId: scope, status: 'IN_PROGRESS', plannedEndTime: { gt: from },
      transferAssignments: { none: {} }, executionEvents: { some: { eventType: STOP_EN_ROUTE } } },
    select: { id: true, managingBranchId: true }, orderBy: { id: 'asc' },
  });
  const plans: ActiveTripSuffix[] = [];
  let unavailableCount = 0;
  for (const row of running) {
    signal?.throwIfAborted();
    if (!row.managingBranchId || !hasPermission(user, 'trips.publish', row.managingBranchId)) continue;
    const trip = await readTrip(db, row.id);
    const active = await findSuffixAnchor(db, row.id);
    const anchor = trip?.stops.find(stop => stop.id === active?.id);
    const plan = trip?.LoadPlan[0];
    const geometry = plan?.geometrySnapshot;
    const anchorStep = plan?.steps.find(step => step.tasks.length > 0 && step.tasks.every(task => task.tripStopId === anchor?.id));
    const vehicleType = trip?.vehicle.vehicleTypeRecord;
    if (!trip?.managingBranch || !anchor || !anchor.plannedDepartureTime || anchor.plannedDepartureTime < from || !plan || !anchorStep ||
        plan.validationStatus !== 'VALID' || !vehicleType || !isRecord(geometry) ||
        trip.assignments.length !== 1 || trip.assignments[0].startStopId || trip.assignments[0].endStopId) continue;
    const stops = getSuffix(trip, anchor);
    if (!stops) continue;
    const originalDeliveries = findDeliverySteps(plan.steps, anchorStep, stops);
    const finalStep = originalDeliveries?.at(-1);
    if (!finalStep) continue;
    const { zones, sites, fingerprint } = await readLocationRules(db, row.managingBranchId, stops);
    const timezone = trip.managingBranch.timezone;

    const anchorRemaining = anchor.tasks.filter(task => (task.actualQuantity ?? 0) < task.plannedQuantity);
    if (!anchorRemaining.length || anchorRemaining.some(task => task.plannedQuantity !== 1 || (task.actualQuantity ?? 0) !== 0 ||
      task.allocation?.tripId !== trip.id || task.allocation.packageId !== task.packageId || task.allocation.releasedAt ||
      task.package?.status !== (task.action === TaskAction.LOAD ? PackageStatus.ALLOCATED : PackageStatus.LOADED))) continue;
    const loadingAtAnchor = new Set(anchorRemaining.filter(task => task.action === TaskAction.LOAD).map(task => task.packageId));
    const occupied = await db.allocation.findMany({
      where: { tripId: trip.id, releasedAt: null, package: { status: PackageStatus.LOADED } }, select: { packageId: true },
    });
    const expectedAfterAnchor = new Set([...occupied.map(record => record.packageId), ...loadingAtAnchor]);
    for (const task of anchorRemaining.filter(task => task.action === TaskAction.UNLOAD)) expectedAfterAnchor.delete(task.packageId);
    if (expectedAfterAnchor.size !== anchorStep.placements.length || anchorStep.placements.some(p => !expectedAfterAnchor.has(p.packageId))) continue;
    const raw = placedItems(anchorStep.validationResult);
    const deliveries = stops.flatMap(stop => stop.tasks.map(task => task.packageId));
    if (new Set(deliveries).size !== deliveries.length || deliveries.some(id => !expectedAfterAnchor.has(id))) continue;
    const tasksByPackageId = new Map(trip.stops.flatMap(stop => stop.tasks.map(task => [task.packageId, task] as const)));
    const onboard = anchorStep.placements.flatMap(p => {
      const task = tasksByPackageId.get(p.packageId);
      const item = task && toCargo(task);
      const pose = raw.get(p.packageId);
      if (!item || !pose) return [];
      return [{ item, retained: !deliveries.includes(p.packageId), x: p.xMm / 10, y: p.yMm / 10, z: p.zMm / 10,
        placed_length_cm: p.effectiveLengthMm / 10, placed_width_cm: p.effectiveWidthMm / 10,
        placed_height_cm: p.effectiveHeightMm / 10, support_item_id: pose.support_item_id ?? null }];
    });
    if (onboard.length !== expectedAfterAnchor.size || !onboard.length) continue;
    const coordinate = (stop: { longitude: number; latitude: number }): Coordinate => [stop.longitude, stop.latitude];
    const locations = [anchor, ...stops].map(coordinate);
    const slots = stops.map((stop, i) => ((stop.plannedArrivalTime?.getTime() ?? 0) -
      ((i === 0 ? anchor : stops[i - 1]).plannedDepartureTime?.getTime() ?? Infinity)) / 1000);
    if (slots.some(seconds => !Number.isFinite(seconds) || seconds < 0)) continue;
    const allowedSlots = stops.map(stop => {
      const curfews = expandZoneCurfewsRelativeToEpoch(zones, stop.latitude, stop.longitude, trip.plannedStartTime,
        (trip.plannedEndTime.getTime() - trip.plannedStartTime.getTime()) / 86_400_000, timezone);
      return stops.flatMap((slot, index) => {
        if (!allowedAtSlot(stop, slot, sites, vehicleType) || !slot.plannedArrivalTime || !slot.plannedDepartureTime) return [];
        const arrival = (slot.plannedArrivalTime.getTime() - trip.plannedStartTime.getTime()) / 1000;
        const departure = (slot.plannedDepartureTime.getTime() - trip.plannedStartTime.getTime()) / 1000;
        return curfews.some(window => Number(vehicleType.payloadCapacityKg) > window.max_payload_kg &&
          arrival < window.end_sec && (departure > arrival ? departure > window.start_sec : arrival >= window.start_sec)) ? [] : [index];
      });
    });
    if (allowedSlots.some((allowed, index) => !allowed.includes(index))) continue;

    try {
      const original = readWaypointGeometry(trip.routeGeometry && JSON.parse(trip.routeGeometry));
      if (!original) continue;
      // Automatic plans include the origin as a geometry waypoint even when
      // there is no depot TripStop, and may append a depot after the last task.
      const extra = original.waypoint_indices.length - trip.stops.length;
      const offset = extra > 0 ? 1 : 0;
      if (extra < 0 || extra > 2) continue;
      const firstIndex = trip.stops.indexOf(anchor) + offset;
      const lastIndex = trip.stops.indexOf(stops[stops.length - 1]) + offset;
      if (lastIndex >= original.waypoint_indices.length) continue;
      const matrix = await mapbox.getRoadMatrix(locations, { signal });
      const readableMatrix = (grid: number[][]) => grid.map(line => line.map(value => Number.isFinite(value) && value >= 0 ? value : null));
      const { data } = await axios.post<{ steps: FloorState[]; saved_distance_m: number }>(
        `${optimizerUrl}/optimize-active-suffix`, {
          vehicle: { id: trip.vehicleId, plate_number: trip.vehicle.plateNumber, length_cm: vehicleType.lengthCm, width_cm: vehicleType.widthCm,
            height_cm: vehicleType.heightCm, payload_limit_kg: Number(vehicleType.payloadCapacityKg), door_position: 'REAR' },
          stacking: sanitizeDemoStackingPolicy(geometry.demoStackingPolicy ?? (isRecord(geometry.spatialValidation) ? geometry.spatialValidation.demo_stacking ?? null : null)) ?? null,
          onboard,
          deliveries: stops.map((stop, index) => ({ id: stop.id, address: stop.address, package_ids: stop.tasks.map(task => task.packageId),
            allowed_slots: allowedSlots[index] })),
          leg_slots_sec: slots, distance_m: readableMatrix(matrix.distancesMeters), duration_sec: readableMatrix(matrix.durationsSeconds),
        }, { timeout: 8000, signal },
      );
      if (!Array.isArray(data?.steps) || !Number.isFinite(data.saved_distance_m)) throw new Error('Invalid optimizer response');
      if (data.steps.length === 0 && data.saved_distance_m === 0) continue;
      if (!(data.saved_distance_m > 0 && data.saved_distance_m / 1000 <= trip.totalDistanceKm) ||
          !validateStepStates(data.steps, stops, anchorStep, finalStep, sites, vehicleType)) {
        throw new Error('Invalid active suffix');
      }
      let previousNode = 0;
      let computedSaving = 0;
      const changes: { from: Date; to: Date; durationSec: number }[] = [];
      for (const [slot, step] of data.steps.entries()) {
        const target = stops.findIndex(stop => stop.id === step.stop_id) + 1;
        const drive = matrix.durationsSeconds[previousNode]?.[target];
        const oldDrive = matrix.durationsSeconds[slot]?.[slot + 1];
        const meters = matrix.distancesMeters[previousNode]?.[target];
        const oldMeters = matrix.distancesMeters[slot]?.[slot + 1];
        if (![drive, oldDrive, meters, oldMeters].every(x => Number.isFinite(x) && x >= 0) ||
            !allowedSlots[target - 1].includes(slot) ||
            ((previousNode !== slot || target !== slot + 1) && (Math.abs(slots[slot] - oldDrive) > 1 || drive > Math.min(slots[slot], oldDrive)))) {
          throw new Error('Active suffix changes a protected time slot');
        }
        computedSaving += oldMeters - meters;
        if (previousNode !== slot || target !== slot + 1) {
          const from = (slot === 0 ? anchor : stops[slot - 1]).plannedDepartureTime;
          const to = stops[slot].plannedArrivalTime;
          if (!from || !to) throw new Error('Missing active suffix time slot');
          changes.push({ from, to, durationSec: Math.ceil(drive) });
        }
        previousNode = target;
      }
      if (Math.abs(computedSaving - data.saved_distance_m) > 0.01) throw new Error('Invalid active suffix road distance');
      const coordinatesByStop = new Map(stops.map(stop => [stop.id, coordinate(stop)]));
      const reordered = data.steps.flatMap(step => {
        const point = coordinatesByStop.get(step.stop_id);
        return point ? [point] : [];
      });
      const directions = await mapbox.getRoute([coordinate(anchor), ...reordered], { signal });
      const replacement = readWaypointGeometry(directions.geometry);
      const routeGeometry = replacement && replaceRouteBetweenWaypoints(original, replacement, firstIndex, lastIndex);
      if (!routeGeometry) throw new Error('Missing compatible route geometry');
      const issued = readPublishedSchedule(trip.planningSnapshot);
      const schedule = issued && replaceSuffixDrive(issued, changes);
      if (!schedule) continue;
      plans.push({ tripId: trip.id, tripNumber: trip.tripNumber, anchorId: anchor.id, anchorAddress: anchor.address,
        version: trip.version, completionVersion: trip.version + (active?.warehouse ? 2 : anchorRemaining.length), loadPlanId: plan.id,
        assignmentId: trip.assignments[0].id, assignmentVersion: trip.assignments[0].version,
        vehicleTypeUpdatedAt: vehicleType.updatedAt.toISOString(), zonesFingerprint: fingerprint, savedDistanceKm: data.saved_distance_m / 1000,
        routeGeometry: JSON.stringify(routeGeometry), steps: data.steps, schedule });
    } catch (error) {
      if (signal?.aborted) throw error;
      unavailableCount++;
    }
  }
  return { plans, unavailableCount };
}

export async function approveActiveTripSuffix(
  tx: Prisma.TransactionClient, plan: ActiveTripSuffix, scope: Scope, user: Principal, sourceJobId: string,
) {
  await tx.$queryRaw`SELECT id FROM trips WHERE id = ${plan.tripId} FOR UPDATE`;
  const trip = await tx.trip.findUnique({ where: { id: plan.tripId, managingBranchId: scope },
    select: { status: true, version: true, managingBranchId: true } });
  const anchor = await findSuffixAnchor(tx, plan.tripId);
  if (!trip?.managingBranchId || !hasPermission(user, 'trips.publish', trip.managingBranchId)) {
    throw new ForbiddenException('Không có quyền thay đổi chuyến đang chạy ngoài phạm vi được cấp');
  }
  if (trip.status !== 'IN_PROGRESS' || trip.version !== plan.version || anchor?.id !== plan.anchorId) return false;
  const command = await recordSuffixCommand(tx, user.id, APPROVED, `${sourceJobId}:${plan.tripId}`);
  await tx.executionEvent.create({ data: {
    tripId: plan.tripId, tripStopId: plan.anchorId, eventType: APPROVED, actorUserId: user.id,
    occurredAt: new Date(), commandId: command.id,
    payload: plan as unknown as Prisma.InputJsonValue,
  } });
  return true;
}

export async function activateApprovedTripSuffix(
  tx: Prisma.TransactionClient, tripId: string, anchorId: string, nextVersion: number, occurredAt: Date, actorUserId: string,
) {
  const approved = await tx.executionEvent.findFirst({
    where: { tripId, tripStopId: anchorId, eventType: APPROVED },
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], select: { id: true, payload: true },
  });
  if (!approved) return;
  if (await tx.executionEvent.findFirst({ where: { tripId, tripStopId: anchorId,
    eventType: { in: ['ACTIVE_SUFFIX_SKIPPED', 'ACTIVE_SUFFIX_ACTIVATED'] },
    payload: { path: ['approvalId'], equals: approved.id },
  }, select: { id: true } })) return;
  // The only writer is approval of the server-signed optimization result.
  const plan = approved.payload as unknown as ActiveTripSuffix;
  const trip = await readTrip(tx, tripId);
  const anchor = trip?.stops.find(stop => stop.id === anchorId);
  const latest = trip?.LoadPlan[0];
  const anchorStep = latest?.steps.find(step => step.tasks.length > 0 && step.tasks.every(task => task.tripStopId === anchorId));
  const suffix = trip && anchor ? getSuffix(trip, anchor) : null;
  const originalDeliveries = latest && anchorStep && suffix ? findDeliverySteps(latest.steps, anchorStep, suffix) : null;
  const finalStep = originalDeliveries?.at(-1);
  const geometry = latest?.geometrySnapshot;
  const loaded = await tx.allocation.findMany({ where: { tripId, releasedAt: null, package: { status: PackageStatus.LOADED } }, select: { packageId: true } });
  const onboardIds = new Set(loaded.map(allocation => allocation.packageId));
  const assignment = trip?.assignments.find(item => item.id === plan.assignmentId);
  const locationRules = trip?.managingBranchId && suffix ? await readLocationRules(tx, trip.managingBranchId, suffix) : null;
  const valid = trip?.managingBranchId && anchor?.status === 'COMPLETED' && anchor.plannedDepartureTime && latest?.id === plan.loadPlanId &&
    occurredAt <= anchor.plannedDepartureTime && Date.now() <= anchor.plannedDepartureTime.getTime() &&
    nextVersion === plan.completionVersion && assignment?.version === plan.assignmentVersion &&
    trip.vehicle.vehicleTypeRecord.updatedAt.toISOString() === plan.vehicleTypeUpdatedAt &&
    suffix && originalDeliveries && finalStep && anchorStep && isRecord(geometry) && onboardIds.size === anchorStep.placements.length &&
    anchorStep.placements.every(p => onboardIds.has(p.packageId)) && locationRules?.fingerprint === plan.zonesFingerprint &&
    plan.schedule && readPublishedSchedule(plan.schedule) && isRecord(trip.planningSnapshot) &&
    validateStepStates(plan.steps, suffix, anchorStep, finalStep, locationRules.sites, trip.vehicle.vehicleTypeRecord);
  if (!valid) {
    const command = await recordSuffixCommand(tx, actorUserId, 'ACTIVE_SUFFIX_SKIPPED', approved.id);
    await tx.executionEvent.create({ data: { tripId, tripStopId: anchorId, eventType: 'ACTIVE_SUFFIX_SKIPPED',
      commandId: command.id, actorUserId, occurredAt, payload: { approvalId: approved.id } } });
    return;
  }

  const prefix = latest.steps.filter(step => step.stepNumber <= anchorStep.stepNumber);
  const laterSteps = latest.steps.filter(step => step.stepNumber > finalStep.stepNumber);
  const oldStepByStop = new Map(originalDeliveries.map(step => [step.tasks[0].tripStopId, step]));
  const approvedStates = plan.steps.map((step, index) => ({ ...step, step_index: anchorStep.stepNumber + index + 1 }));
  const previousSpatial = isRecord(geometry.spatialValidation) ? geometry.spatialValidation : {};
  const fullSpatial = { ...previousSpatial, step_states: [...prefix.map(step => step.validationResult), ...approvedStates,
    ...laterSteps.map(step => step.validationResult)] };
  const copyStep = (step: LoadStep): Prisma.LoadPlanStepUncheckedCreateWithoutLoadPlanInput => ({
      stepNumber: step.stepNumber, operationType: step.operationType, stopTaskId: step.stopTaskId, packageId: step.packageId,
      validationResult: step.validationResult ?? Prisma.JsonNull, handlingPath: step.handlingPath ?? Prisma.JsonNull,
      tasks: { connect: step.tasks.map(task => ({ id: task.id })) },
      placements: { createMany: { data: step.placements.map(placementData) } },
  });
  const steps = prefix.map(copyStep);
  for (const state of approvedStates) {
    const onboard = new Set(state.placed_items.map(item => item.item_id));
    steps.push({ stepNumber: state.step_index,
      operationType: 'DELIVERY', tasks: { connect: oldStepByStop.get(state.stop_id)?.tasks.map(task => ({ id: task.id })) },
      validationResult: state as unknown as Prisma.InputJsonValue, handlingPath: state.package_access_paths as unknown as Prisma.InputJsonValue,
      placements: { createMany: { data: anchorStep.placements.filter(placement => onboard.has(placement.packageId)).map(placementData) } },
    });
  }
  steps.push(...laterSteps.map(copyStep));
  const revisedPlan = await tx.loadPlan.create({ data: { tripId, revision: latest.revision + 1,
    sourceTripVersion: latest.sourceTripVersion,
    initialStateSnapshot: latest.initialStateSnapshot ?? Prisma.JsonNull,
    geometrySnapshot: { ...geometry, spatialValidation: fullSpatial } as Prisma.InputJsonValue,
    validatorVersion: latest.validatorVersion, validationStatus: 'VALID',
    inputHash: createHash('sha256').update(JSON.stringify(fullSpatial)).digest('hex'), steps: { create: steps },
  } });
  // Stage unique sequence numbers before assigning the existing delivery slots.
  const sequenceOffset = Math.max(...trip.stops.map(stop => stop.sequence)) + 1;
  await tx.tripStop.updateMany({ where: { id: { in: suffix.map(stop => stop.id) } }, data: { sequence: { increment: sequenceOffset } } });
  const slotUpdates = approvedStates.map((step, index) => {
    const { sequence, plannedArrivalTime, plannedDepartureTime } = suffix[index];
    return Prisma.sql`(${step.stop_id}, ${sequence}::int, ${plannedArrivalTime}::timestamptz, ${plannedDepartureTime}::timestamptz)`;
  });
  await tx.$executeRaw(Prisma.sql`
    UPDATE trip_stops AS stop SET sequence = slot.sequence,
      "plannedArrivalTime" = slot.arrival, "plannedDepartureTime" = slot.departure
    FROM (VALUES ${Prisma.join(slotUpdates)}) AS slot(id, sequence, arrival, departure)
    WHERE stop.id = slot.id AND stop."tripId" = ${tripId}
  `);
  await tx.trip.update({ where: { id: tripId }, data: {
    routeGeometry: plan.routeGeometry, totalDistanceKm: { decrement: plan.savedDistanceKm },
    planningSnapshot: { ...trip.planningSnapshot as Prisma.JsonObject, ...plan.schedule } as Prisma.InputJsonObject,
  } });
  const command = await recordSuffixCommand(tx, actorUserId, 'ACTIVE_SUFFIX_ACTIVATED', approved.id);
  await tx.executionEvent.create({ data: { tripId, tripStopId: anchorId, eventType: 'ACTIVE_SUFFIX_ACTIVATED',
    commandId: command.id, actorUserId, occurredAt, payload: { approvalId: approved.id, version: nextVersion,
      previousRouteGeometry: trip.routeGeometry, previousLoadPlanId: latest.id,
      previousStops: suffix.map(stop => ({ id: stop.id, sequence: stop.sequence,
        plannedArrivalTime: stop.plannedArrivalTime?.toISOString() ?? null, plannedDepartureTime: stop.plannedDepartureTime?.toISOString() ?? null })),
    } } });
  await tx.outboxEvent.create({ data: { eventId: randomUUID(), aggregateType: 'Trip', aggregateId: tripId,
    aggregateVersion: nextVersion, eventType: 'TRIP_PLAN_UPDATED', payload: {
      tripId, anchorId, loadPlanId: revisedPlan.id, routeGeometrySha256: createHash('sha256').update(plan.routeGeometry).digest('hex'),
    } } });
}

function placementData(placement: ActiveTrip['LoadPlan'][number]['steps'][number]['placements'][number]) {
  const { packageId, xMm, yMm, zMm, orientation, effectiveLengthMm, effectiveWidthMm, effectiveHeightMm, supportPackageId } = placement;
  return { packageId, xMm, yMm, zMm, orientation, effectiveLengthMm, effectiveWidthMm, effectiveHeightMm, supportPackageId };
}
