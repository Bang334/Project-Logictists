import { isDriverCompatibleWithVehicleSlot } from './interprovincial-policy';
import {
  isCargoUnitHazmat,
  isTemperatureCompatible,
  type OptimizerCargoTemperature,
  type OptimizerTemperatureMode,
  vehicleAllowsHazmat,
} from './optimizer-payload';

type Point = {
  latitude: number;
  longitude: number;
  requires_dock_or_lift?: boolean;
  allows_hazmat?: boolean;
};
type Crew = Parameters<typeof isDriverCompatibleWithVehicleSlot>[0];
type Dimensions = { length_cm?: number; width_cm?: number; height_cm?: number };

function volumeCm3({ length_cm, width_cm, height_cm }: Dimensions): number {
  return length_cm && width_cm && height_cm ? length_cm * width_cm * height_cm : 0;
}

type Vehicle = Crew['vehicle'] & Dimensions & {
  id?: string;
  source_vehicle_id?: string;
  temperature_mode?: OptimizerTemperatureMode;
  allows_hazmat?: boolean;
  has_tail_lift?: boolean;
  depot: Crew['vehicle']['depot'] & Point;
  end_depot?: Point;
  return_to_depot?: boolean;
  available_start_sec: number;
  available_end_sec: number;
};
type Driver = Crew['driver'] & {
  available_end_sec: number;
  allows_overnight?: boolean;
  initial_weekly_driving_sec?: number;
};
type OrderItem = Dimensions & {
  weight_kg: number;
  is_hazmat?: boolean;
  required_temperature?: OptimizerCargoTemperature | null;
  cargo_group?: string | null;
  requires_lift_equipment?: boolean;
};
type Order = {
  id: string;
  source_order_id?: string;
  ordered_at_sec?: number;
  order_value_vnd?: number;
  allowed_source_vehicle_ids?: readonly string[];
  pickup_window_start_sec?: number;
  pickup_window_end_sec?: number;
  delivery_window_end_sec?: number;
  pickup_location: Point;
  delivery_location: Point;
  pickup_service_time_sec: number;
  delivery_service_time_sec: number;
  items?: readonly OrderItem[];
};

export type RollingRoadMatrix = {
  durationsSeconds: readonly (readonly number[])[];
  coordIndexByKey: ReadonlyMap<string, number>;
};

export type RollingDispatchSizingOptions = {
  stopMode?: 'FIXED_CEILING' | 'CONVERGENCE';
  candidateMultiplier?: number;
  maxPackages?: number;
  effectiveSearchSeconds?: number;
  routingProvider?: 'VALHALLA' | 'MAPBOX';
  hubClusterRadiusKm?: number;
  hubClusterRadiusSec?: number;
  roadMatrix?: RollingRoadMatrix;
  shiftEndSec?: number;
  nextDispatchSec?: number;
  maxDailyDrivingSec?: number;
  maxWeeklyDrivingSec?: number | null;
  deliveryGraceDays?: number;
  lateDeliveryPenaltyMode?: string;
  lateDeliveryPenaltyValue?: number;
  urgentOrderIds?: ReadonlySet<string>;
};

// A convergence run can keep improving a wider pool. Fixed budgets retain
// the smaller pool to leave time for the spatial audit.
const CONVERGENCE_CANDIDATE_MULTIPLIER = 4;
export type RollingSearchProfile = 'SMALL_THREE' | 'SMALL_FOUR';

export function rollingPatience(profile?: RollingSearchProfile, fleetSize?: number) {
  const defaultPatience =
    fleetSize !== undefined && fleetSize > 0 && fleetSize <= 16 ? 40 : 80;
  return {
    use_savings_initialization: true,
    convergence_patience_seconds: profile === 'SMALL_THREE' ? 40 : profile === 'SMALL_FOUR' ? 20 : defaultPatience,
  };
}

export const ROLLING_CANDIDATE_MULTIPLIER = 3;
export const BASE_SHARD_CREW_COUNT = 50;
export const MAX_ROLLING_CANDIDATES = 500;
export const HARD_MAX_ROLLING_CANDIDATES = 10_000;
export const MAX_ROLLING_PACKAGES = 4_000;
export const HARD_MAX_ROLLING_PACKAGES = 80_000;
const BASE_ROLLING_MATRIX_POINTS = 512;
export const MAX_VALHALLA_ROLLING_MATRIX_POINTS = 2_500;
const MAX_SCAN_ORDER_GROUPS = 25_000;
const DEFAULT_HUB_CLUSTER_RADIUS_KM = 45;
export const DEFAULT_HUB_RADIUS_SEC = 4_500;
const AGE_BUCKET_SIZE = 24;
const AGE_PRIORITY_BUCKET_SEC = 7_200;
// Used only for sizing the search (calibrated to Vietnam road-time median ~60-65s per
// straight-line km for the full crew loop). Solver travel still comes from the road matrix.
const SECONDS_PER_STRAIGHT_LINE_KM = 65;
const EARTH_RADIUS_KM = 6371;

export type FleetScaledRollingCapsInput = {
  matchedCrewCount: number;
  estimatedOrderCount: number;
  requiredOrderCount?: number;
  candidateMultiplier?: number;
  effectiveSearchSeconds?: number;
  explicitMaxPackages?: number;
  routingProvider?: 'VALHALLA' | 'MAPBOX';
};

export type FleetScaledRollingCaps = {
  shardScale: number;
  maxOrderCeiling: number;
  orderCap: number;
  packageCap: number;
  matrixPointCap: number;
};

export function estimateMaxRollingCandidateCeiling(
  usableCrewCount: number,
  requiredOrderCount = 0,
): number {
  const safeCrews = Math.max(1, Math.trunc(usableCrewCount));
  const shardScale = Math.max(1, safeCrews / BASE_SHARD_CREW_COUNT);
  return Math.min(
    HARD_MAX_ROLLING_CANDIDATES,
    Math.max(
      MAX_ROLLING_CANDIDATES,
      Math.ceil(MAX_ROLLING_CANDIDATES * shardScale),
      Math.max(0, Math.trunc(requiredOrderCount)),
    ),
  );
}

export function computeFleetScaledRollingCaps(
  input: FleetScaledRollingCapsInput,
): FleetScaledRollingCaps {
  const safeCrews = Math.max(1, Math.trunc(input.matchedCrewCount));
  const shardScale = Math.max(1, safeCrews / BASE_SHARD_CREW_COUNT);
  const requiredCount = Math.max(0, Math.trunc(input.requiredOrderCount ?? 0));
  const multiplier = input.candidateMultiplier ?? ROLLING_CANDIDATE_MULTIPLIER;
  const maxOrderCeiling = estimateMaxRollingCandidateCeiling(safeCrews, requiredCount);
  // Required orders sit on top of the estimated pool, as in compute_fleet_scaled_rolling_caps.
  const orderCap = Math.max(
    requiredCount,
    Math.min(
      maxOrderCeiling,
      Math.ceil(Math.max(1, input.estimatedOrderCount) * multiplier) + requiredCount,
    ),
  );
  const perShardPackageCap =
    input.effectiveSearchSeconds !== undefined
      ? Math.min(
          MAX_ROLLING_PACKAGES,
          Math.max(600, Math.floor(input.effectiveSearchSeconds * 17)),
        )
      : MAX_ROLLING_PACKAGES;
  const scaledPackageCeiling = Math.min(
    HARD_MAX_ROLLING_PACKAGES,
    Math.ceil(perShardPackageCap * shardScale),
  );
  const packageCap =
    input.explicitMaxPackages !== undefined
      ? Math.min(HARD_MAX_ROLLING_PACKAGES, Math.max(1, Math.trunc(input.explicitMaxPackages)))
      : scaledPackageCeiling;
  const matrixPointCap =
    input.routingProvider === 'MAPBOX'
      ? BASE_ROLLING_MATRIX_POINTS
      : Math.min(
          MAX_VALHALLA_ROLLING_MATRIX_POINTS,
          Math.ceil(BASE_ROLLING_MATRIX_POINTS * shardScale),
        );
  return {
    shardScale,
    maxOrderCeiling,
    orderCap,
    packageCap,
    matrixPointCap,
  };
}

function distanceKm(from: Point, to: Point): number {
  const radians = Math.PI / 180;
  const dLat = (to.latitude - from.latitude) * radians;
  const dLon = (to.longitude - from.longitude) * radians;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitude * radians) * Math.cos(to.latitude * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}

export const rollingCoordinateKey = (point: Point) => `${point.latitude.toFixed(6)}:${point.longitude.toFixed(6)}`;
const coordinateKey = rollingCoordinateKey;

function isOrderCompatibleWithVehicle(order: Order, vehicle: Vehicle): boolean {
  const allowed = order.allowed_source_vehicle_ids;
  if (allowed?.length) {
    const vPhys = vehicle.source_vehicle_id ?? vehicle.id;
    if (!((vPhys && allowed.includes(vPhys)) || (vehicle.id && allowed.includes(vehicle.id)))) {
      return false;
    }
  }
  const vHazmat = vehicleAllowsHazmat(vehicle);
  let requiresLift = false;
  let requiresHazmat = false;
  for (const item of order.items ?? []) {
    if (isCargoUnitHazmat(item)) {
      requiresHazmat = true;
      if (!vHazmat) return false;
    }
    if (!isTemperatureCompatible(item.required_temperature, vehicle.temperature_mode, vHazmat)) {
      return false;
    }
    if (item.requires_lift_equipment) {
      requiresLift = true;
    }
  }
  for (const loc of [order.pickup_location, order.delivery_location]) {
    if (requiresHazmat && loc.allows_hazmat === false) return false;
    if (requiresLift && loc.requires_dock_or_lift && vehicle.has_tail_lift === false) return false;
  }
  return true;
}

function lookupRoadDurationSec(
  roadMatrix: RollingRoadMatrix | undefined,
  fromKey: string,
  toKey: string,
): number | null {
  if (!roadMatrix) return null;
  const fromIdx = roadMatrix.coordIndexByKey.get(fromKey);
  const toIdx = roadMatrix.coordIndexByKey.get(toKey);
  if (fromIdx === undefined || toIdx === undefined) return null;
  const sec = roadMatrix.durationsSeconds[fromIdx]?.[toIdx];
  return typeof sec === 'number' && Number.isFinite(sec) && sec >= 0 ? sec : null;
}

function clusterPointsIntoRoadHubs(
  pointsByKey: Map<string, Point>,
  roadMatrix: RollingRoadMatrix,
  radiusSec: number,
  pointWeights?: ReadonlyMap<string, number>,
): Map<string, string> {
  const keys = [...pointsByKey.keys()];
  if (radiusSec <= 0 || keys.length <= 1) {
    return new Map(keys.map(key => [key, key]));
  }
  const orderedKeys = [...keys].sort((a, b) => {
    const wDiff = (pointWeights?.get(b) ?? 1) - (pointWeights?.get(a) ?? 1);
    if (wDiff !== 0) return wDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const pairSec = (keyA: string, keyB: string): number => {
    if (keyA === keyB) return 0;
    const ab = lookupRoadDurationSec(roadMatrix, keyA, keyB);
    const ba = lookupRoadDurationSec(roadMatrix, keyB, keyA);
    if (ab !== null && ba !== null) return Math.min(ab, ba);
    return Infinity;
  };
  const centers: string[] = [];
  for (const key of orderedKeys) {
    if (centers.some(center => pairSec(key, center) <= radiusSec)) continue;
    centers.push(key);
  }
  const assignments = new Map<string, string>();
  for (const key of keys) {
    let bestCenter = key;
    let bestDur = Infinity;
    for (const center of centers) {
      const dur = pairSec(key, center);
      if (dur <= radiusSec && dur < bestDur - 1e-9) {
        bestDur = dur;
        bestCenter = center;
      }
    }
    assignments.set(key, bestCenter);
  }
  return assignments;
}

function clusterPointsIntoHubs(
  pointsByKey: Map<string, Point>,
  radiusKm: number,
  pointWeights?: ReadonlyMap<string, number>,
): Map<string, string> {
  const keys = [...pointsByKey.keys()];
  if (radiusKm <= 0 || keys.length <= 1) {
    return new Map(keys.map(key => [key, key]));
  }
  // Bounded-radius medoid clustering (no transitive chaining across long corridors):
  // Anchor hubs on the busiest depots/warehouses first, then assign every point to its nearest center <= radiusKm.
  const orderedKeys = [...keys].sort((a, b) => {
    const wDiff = (pointWeights?.get(b) ?? 1) - (pointWeights?.get(a) ?? 1);
    if (wDiff !== 0) return wDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const latCellDeg = Math.max(0.05, radiusKm / 110.574);
  const centers: string[] = [];
  const centerPoints: Point[] = [];
  const centerGrid = new Map<string, number[]>();

  const findNearestCenterIndex = (pt: Point): number => {
    const cLat = Math.floor(pt.latitude / latCellDeg);
    const cLon = Math.floor(pt.longitude / latCellDeg);
    const lonSpan = Math.min(6, Math.max(1, Math.ceil(1 / Math.max(0.2, Math.cos((pt.latitude * Math.PI) / 180)))));
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLon = -lonSpan; dLon <= lonSpan; dLon++) {
        const bucket = centerGrid.get(`${cLat + dLat}:${cLon + dLon}`);
        if (!bucket) continue;
        for (const cIdx of bucket) {
          const dist = distanceKm(pt, centerPoints[cIdx]);
          if (dist <= radiusKm && (dist < bestDist - 1e-9 || (Math.abs(dist - bestDist) <= 1e-9 && (bestIdx === -1 || cIdx < bestIdx)))) {
            bestDist = dist;
            bestIdx = cIdx;
          }
        }
      }
    }
    return bestIdx;
  };

  for (const key of orderedKeys) {
    const pt = pointsByKey.get(key)!;
    if (findNearestCenterIndex(pt) !== -1) continue;
    const cIdx = centers.length;
    centers.push(key);
    centerPoints.push(pt);
    const cellKey = `${Math.floor(pt.latitude / latCellDeg)}:${Math.floor(pt.longitude / latCellDeg)}`;
    const bucket = centerGrid.get(cellKey);
    if (bucket) bucket.push(cIdx);
    else centerGrid.set(cellKey, [cIdx]);
  }

  const assignments = new Map<string, string>();
  for (const key of keys) {
    const pt = pointsByKey.get(key)!;
    const nearestIdx = findNearestCenterIndex(pt);
    assignments.set(key, nearestIdx !== -1 ? centers[nearestIdx] : key);
  }
  return assignments;
}

type OrderGroupEntry = {
  id: string;
  rankIndex: number;
  orderedAtSec?: number;
  isRequired: boolean;
  isUrgent: boolean;
  maxDirectSec: number;
  packages: number;
  weightKg: number;
  pickupKey: string;
  deliveryKey: string;
  pointKeys: string[];
};

type CrewBudget = { seconds: number; overnight: boolean };

// Estimate a departure wave. The optimizer still owns the detailed route,
// crew, package splits, driving breaks and 3D checks.
function selectByCrewWork(
  entries: OrderGroupEntry[], groups: Map<string, Order[]>, budgets: Map<Vehicle, CrewBudget>,
  matrix: RollingRoadMatrix, options: RollingDispatchSizingOptions, limits: FleetScaledRollingCaps,
  coordinates: Set<string>,
): string[] {
  type Leg = { from: string; to: string; kg: number; volume: number; emptyReturn?: boolean };
  const radius = options.hubClusterRadiusSec ?? DEFAULT_HUB_RADIUS_SEC;
  const crews = Array.from(budgets, ([vehicle, budget]) => ({
    vehicle, ...budget, shiftSeconds: budget.seconds, handlingLeft: budget.seconds, depot: coordinateKey(vehicle.depot), legs: [] as Leg[],
  }));
  const accepted = new Set<string>();
  let packages = 0;
  const maximumWeight = Math.max(...crews.map(c => c.vehicle.payload_limit_kg));
  const maximumVolume = Math.max(...crews.map(c => volumeCm3(c.vehicle)));
  const work = entries.map(entry => {
    const parts = groups.get(entry.id)!;
    const volume = parts.reduce((sum, part) => sum + (part.items ?? []).reduce((v, it) => v + volumeCm3(it), 0), 0);
    const handling = Math.max(60, parts.reduce((sum, part) =>
      sum + part.pickup_service_time_sec + part.delivery_service_time_sec, 0));
    const needsSplit = entry.weightKg > maximumWeight || (maximumVolume > 0 && volume > maximumVolume);
    return { entry, parts, volume, handling, needsSplit };
  });
  const age = (entry: OrderGroupEntry) => entry.orderedAtSec === undefined
    ? Math.floor(entry.rankIndex / AGE_BUCKET_SIZE) : Math.floor(entry.orderedAtSec / AGE_PRIORITY_BUCKET_SEC);
  work.sort((a, b) => Number(b.entry.isRequired) - Number(a.entry.isRequired)
    || Number(b.entry.isUrgent) - Number(a.entry.isUrgent)
    || age(a.entry) - age(b.entry) || Number(b.needsSplit) - Number(a.needsSplit)
    || a.entry.rankIndex - b.entry.rankIndex);

  for (const { entry, parts, volume, handling } of work) {
    if (accepted.size >= limits.orderCap) break;
    const extra = new Set(entry.pointKeys.filter(key => !coordinates.has(key)));
    if (packages + entry.packages > limits.packageCap || coordinates.size + extra.size > limits.matrixPointCap) {
      if (entry.isRequired) break;
      continue;
    }
    const { pickupKey: from, deliveryKey: to, weightKg: kg } = entry;
    const direct = lookupRoadDurationSec(matrix, from, to);
    const choices = crews.flatMap(crew => {
      const { vehicle, depot } = crew;
      if (!parts.every(part => isOrderCompatibleWithVehicle(part, vehicle))) return [];
      const capacity = volumeCm3(vehicle);
      const fits = (leg: Leg) => leg.from === from &&
        leg.kg + kg <= vehicle.payload_limit_kg && (!capacity || leg.volume + volume <= capacity);
      let shared = crew.legs.find(leg => leg.to === to && fits(leg));
      const approach = lookupRoadDurationSec(matrix, depot, from);
      const back = vehicle.return_to_depot === false ? 0 :
        lookupRoadDurationSec(matrix, to, vehicle.end_depot ? coordinateKey(vehicle.end_depot) : depot);
      if (approach === null || direct === null || back === null) return [];
      const loads = Math.max(1, Math.ceil(kg / vehicle.payload_limit_kg), capacity ? Math.ceil(volume / capacity) : 1);
      let detour = 0;
      if (!shared) {
        const empty = crew.legs.find(leg => leg.emptyReturn && fits(leg));
        const original = empty && lookupRoadDurationSec(matrix, from, empty.to);
        if (empty && original != null && direct + back - original <= radius) {
          shared = empty;
          detour = Math.max(0, direct + back - original);
        }
      }
      const cost = handling + (shared ? detour : (approach + direct + back) * loads);
      return [{ crew, shared, cost, approach, loads }];
    });
    // Allow an overnight departure to finish later, but don't send a distant
    // idle crew past a closer depot just to fill the current candidate list.
    const nearest = choices.reduce((best, c) => Math.min(best, c.approach), Infinity);
    const best = choices.filter(c => {
      if (c.crew.handlingLeft < handling) return false;
      if (c.shared) return c.crew.overnight || c.crew.seconds >= c.cost;
      if (c.approach > nearest + radius) return false;
      const longLane = c.loads === 1 && c.cost > c.crew.shiftSeconds;
      return c.crew.seconds >= c.cost || (longLane && c.crew.overnight && c.crew.seconds >= c.approach + handling);
    })
      .sort((a, b) => Number(!!b.shared) - Number(!!a.shared) ||
        a.cost - b.cost || b.crew.seconds - a.crew.seconds)[0];
    if (!best && !entry.isRequired && !entry.isUrgent) continue;
    if (best) {
      const { crew, shared, cost, loads } = best;
      crew.seconds -= cost;
      crew.handlingLeft -= handling;
      if (shared) {
        shared.emptyReturn = false;
        shared.to = to;
        shared.kg += kg;
        shared.volume += volume;
      } else if (loads === 1) {
        crew.legs.push({ from, to, kg, volume });
        if (crew.vehicle.return_to_depot !== false && !crew.vehicle.end_depot && to !== crew.depot) {
          crew.legs.push({ from: to, to: crew.depot, kg: 0, volume: 0, emptyReturn: true });
        }
      }
    }
    accepted.add(entry.id);
    packages += entry.packages;
    for (const key of extra) coordinates.add(key);
  }
  return entries.filter(e => accepted.has(e.id)).map(e => e.id);
}

export function sizeRollingDispatch(
  orders: readonly Order[],
  vehicles: readonly Vehicle[],
  drivers: readonly Driver[],
  requiredOrderIds: ReadonlySet<string> = new Set(),
  options: RollingDispatchSizingOptions = {},
): { estimatedOrderCount: number; orderIds: string[]; searchProfile?: RollingSearchProfile } {
  const vehiclesByCompatibility = vehicles.map(vehicle => ({
    vehicle,
    matches: drivers.filter(driver => isDriverCompatibleWithVehicleSlot({ driver, vehicle })),
  })).sort((a, b) => a.matches.length - b.matches.length);
  const usedDrivers = new Set<Driver>();
  const matchedVehicles: Vehicle[] = [];
  const crewBudgets = new Map<Vehicle, CrewBudget>();
  let crewSeconds = 0;
  const shiftEndSec = options.shiftEndSec;
  const maxDailyDrivingSec = options.maxDailyDrivingSec ?? 36_000;
  const maxWeeklyDrivingSec = options.maxWeeklyDrivingSec;
  for (const { vehicle, matches } of vehiclesByCompatibility) {
    const driver = matches.filter(match => !usedDrivers.has(match) && match.available_end_sec > vehicle.available_start_sec)
      .sort((a, b) => b.available_end_sec - a.available_end_sec)[0];
    if (!driver) continue;
    usedDrivers.add(driver);
    matchedVehicles.push(vehicle);
    const previousSeconds = crewSeconds;
    const availEnd = Math.min(driver.available_end_sec, vehicle.available_end_sec);
    const windowSec = Math.max(0, availEnd - vehicle.available_start_sec);
    if (shiftEndSec !== undefined) {
      const shiftSpan = Math.max(0, Math.min(shiftEndSec, availEnd) - vehicle.available_start_sec);
      if (driver.allows_overnight && windowSec > shiftSpan) {
        let overnightCap = Math.floor(maxDailyDrivingSec * 1.7);
        if (typeof maxWeeklyDrivingSec === 'number') {
          overnightCap = Math.min(overnightCap, Math.max(0, maxWeeklyDrivingSec - (driver.initial_weekly_driving_sec ?? 0)));
        }
        crewSeconds += Math.min(windowSec, Math.max(shiftSpan, overnightCap));
      } else {
        crewSeconds += shiftSpan;
      }
    } else {
      crewSeconds += windowSec;
    }
    if (crewSeconds > previousSeconds) crewBudgets.set(vehicle, {
      seconds: Math.max(0, Math.min(shiftEndSec ?? availEnd, availEnd) - vehicle.available_start_sec),
      overnight: Boolean(driver.allows_overnight && shiftEndSec !== undefined && availEnd > shiftEndSec),
    });
  }

  if (!matchedVehicles.length) return { estimatedOrderCount: 0, orderIds: [] };
  const byOrder = new Map<string, Order[]>();
  const isRequired = (order: Order) => requiredOrderIds.has(order.source_order_id ?? order.id);
  const ordered = requiredOrderIds.size
    ? [...orders.filter(isRequired), ...orders.filter(order => !isRequired(order))]
    : orders;
  for (const order of ordered) {
    const id = order.source_order_id ?? order.id;
    const parts = byOrder.get(id);
    if (parts) parts.push(order);
    else if (byOrder.size < MAX_SCAN_ORDER_GROUPS) byOrder.set(id, [order]);
  }
  if (!byOrder.size) return { estimatedOrderCount: 0, orderIds: [] };

  const uniqueMatchedVehicles = matchedVehicles.map(vehicle => ({
    vehicle,
    depotKey: coordinateKey(vehicle.depot),
    returnsToDepot: vehicle.return_to_depot !== false,
  }));
  let estimatedSeconds = 0;
  let workloadGroupCount = 0;
  const pointsByKey = new Map<string, Point>();
  const pointWeights = new Map<string, number>();
  const addPointWeight = (key: string, weight: number) => {
    pointWeights.set(key, (pointWeights.get(key) ?? 0) + weight);
  };
  for (const vehicle of vehicles) {
    const depotKey = coordinateKey(vehicle.depot);
    pointsByKey.set(depotKey, vehicle.depot);
    addPointWeight(depotKey, 3);
    if (vehicle.end_depot) {
      const endKey = coordinateKey(vehicle.end_depot);
      pointsByKey.set(endKey, vehicle.end_depot);
      addPointWeight(endKey, 1);
    }
  }

  const entries: OrderGroupEntry[] = [];
  const explicitUrgentIds = options.urgentOrderIds;
  const nextDispatchSec = options.nextDispatchSec;
  const hasSlaPenalty =
    Boolean(options.lateDeliveryPenaltyMode) &&
    options.lateDeliveryPenaltyMode !== 'NONE' &&
    (options.lateDeliveryPenaltyValue ?? 0) > 0 &&
    options.deliveryGraceDays !== undefined;
  let rankIndex = 0;
  for (const [id, parts] of byOrder) {
    let packages = 0;
    let weightKg = 0;
    let maxDirectSec = 0;
    let isUrgent = Boolean(explicitUrgentIds?.has(id));
    let groupEstimatedSeconds = 0;
    let groupHasCompatibleVehicle = false;
    const pointKeys: string[] = [];
    for (const part of parts) {
      const pKey = coordinateKey(part.pickup_location);
      const dKey = coordinateKey(part.delivery_location);
      const tripKm = distanceKm(part.pickup_location, part.delivery_location);
      const roadDirectSec = lookupRoadDurationSec(options.roadMatrix, pKey, dKey);
      const directSec = roadDirectSec ?? Math.ceil(tripKm * SECONDS_PER_STRAIGHT_LINE_KM);
      const partWeightKg = part.items?.reduce((sum, item) => sum + item.weight_kg, 0) ?? 0;
      const partVolume = part.items?.reduce((sum, item) => sum + volumeCm3(item), 0) ?? 0;
      const handlingSec = part.pickup_service_time_sec + part.delivery_service_time_sec;
      let bestPartWorkSec = Infinity;
      const compatibleVehicles = uniqueMatchedVehicles.filter(({ vehicle }) =>
        isOrderCompatibleWithVehicle(part, vehicle));
      if (compatibleVehicles.length > 0) {
        groupHasCompatibleVehicle = true;
        for (const { vehicle, depotKey, returnsToDepot } of compatibleVehicles) {
          let loopSec: number | null = null;
          if (roadDirectSec !== null) {
            const d1 = lookupRoadDurationSec(options.roadMatrix, depotKey, pKey);
            const d2 = returnsToDepot ? lookupRoadDurationSec(options.roadMatrix, dKey, depotKey) : 0;
            if (d1 !== null && d2 !== null) loopSec = d1 + roadDirectSec + d2;
          }
          if (loopSec === null) {
            const loopKm = distanceKm(vehicle.depot, part.pickup_location) + tripKm +
              (returnsToDepot ? distanceKm(part.delivery_location, vehicle.depot) : 0);
            loopSec = loopKm * SECONDS_PER_STRAIGHT_LINE_KM;
          }
          // Lower bound only. The solver still checks actual 3D packing and unloading.
          const capacity = volumeCm3(vehicle);
          const loads = Math.max(1, Math.ceil(partWeightKg / vehicle.payload_limit_kg),
            capacity > 0 ? Math.ceil(partVolume / capacity) : 1);
          bestPartWorkSec = Math.min(bestPartWorkSec, Math.max(60, loopSec * loads + handlingSec));
        }
      }
      maxDirectSec = Math.max(maxDirectSec, directSec);
      if (!isUrgent && nextDispatchSec !== undefined && compatibleVehicles.length > 0) {
        const minDeliveryIfDeferred = nextDispatchSec + directSec;
        const expiresPickup = part.pickup_window_end_sec !== undefined && part.pickup_window_end_sec < nextDispatchSec;
        const missesHardDelivery =
          part.delivery_window_end_sec !== undefined && minDeliveryIfDeferred > part.delivery_window_end_sec;
        const travelGraceSec = Math.round(tripKm * 300);
        const slaDeadlineSec =
          (part.ordered_at_sec ?? 0) + (options.deliveryGraceDays ?? 0) * 86_400 + travelGraceSec;
        const missesSla = hasSlaPenalty && minDeliveryIfDeferred > slaDeadlineSec;
        if (expiresPickup || missesHardDelivery || missesSla) {
          isUrgent = true;
        }
      }
      if (Number.isFinite(bestPartWorkSec)) {
        groupEstimatedSeconds += bestPartWorkSec;
      }
      packages += part.items?.length ?? 0;
      weightKg += partWeightKg;
      pointsByKey.set(pKey, part.pickup_location);
      pointsByKey.set(dKey, part.delivery_location);
      addPointWeight(pKey, 2);
      addPointWeight(dKey, 1);
      pointKeys.push(pKey, dKey);
    }
    if (groupHasCompatibleVehicle) {
      estimatedSeconds += groupEstimatedSeconds;
      workloadGroupCount += 1;
    }
    entries.push({
      id,
      rankIndex: rankIndex++,
      orderedAtSec: parts[0].ordered_at_sec,
      isRequired: requiredOrderIds.has(id),
      isUrgent,
      maxDirectSec,
      packages,
      weightKg,
      pickupKey: coordinateKey(parts[0].pickup_location),
      deliveryKey: coordinateKey(parts[0].delivery_location),
      pointKeys,
    });
  }

  const estimatedOrderCount = workloadGroupCount > 0 && estimatedSeconds > 0
    ? Math.max(1, Math.floor(crewSeconds * workloadGroupCount / estimatedSeconds))
    : 0;
  const totalEntryPackages = entries.reduce((sum, entry) => sum + entry.packages, 0);
  const automatic = options.stopMode === 'CONVERGENCE' && options.effectiveSearchSeconds === undefined;
  // Measure the full backlog before selection so a small cap cannot trigger the small-fleet policy.
  const small = automatic && entries.length <= 30 && totalEntryPackages <= 151;
  const searchProfile: RollingSearchProfile | undefined = small && matchedVehicles.length === 3
    ? 'SMALL_THREE' : small && matchedVehicles.length === 4 ? 'SMALL_FOUR' : undefined;
  const useCrewWork = automatic && options.candidateMultiplier === undefined && options.roadMatrix &&
    options.shiftEndSec !== undefined && options.nextDispatchSec !== undefined;
  const limits = computeFleetScaledRollingCaps({
    matchedCrewCount: matchedVehicles.length,
    estimatedOrderCount: useCrewWork ? entries.length : estimatedOrderCount,
    candidateMultiplier: useCrewWork ? 1 : options.candidateMultiplier ??
      (automatic && searchProfile !== 'SMALL_THREE'
        ? CONVERGENCE_CANDIDATE_MULTIPLIER : ROLLING_CANDIDATE_MULTIPLIER),
    requiredOrderCount: requiredOrderIds.size,
    effectiveSearchSeconds: options.effectiveSearchSeconds,
    explicitMaxPackages: options.maxPackages,
    routingProvider: options.routingProvider,
  });
  const { orderCap, packageCap, matrixPointCap } = limits;
  const coordinates = new Set(vehicles.flatMap(vehicle => [
    coordinateKey(vehicle.depot), ...(vehicle.end_depot ? [coordinateKey(vehicle.end_depot)] : []),
  ]));
  if (useCrewWork && options.roadMatrix) {
    if (!crewBudgets.size) return { estimatedOrderCount: 0, orderIds: [] };
    const orderIds = selectByCrewWork(entries, byOrder, crewBudgets, options.roadMatrix, options, limits, coordinates);
    return { estimatedOrderCount: orderIds.length, orderIds, ...(searchProfile ? { searchProfile } : {}) };
  }

  const baseCoordinates = new Set(coordinates);
  const hubRadiusKm = options.hubClusterRadiusKm ?? DEFAULT_HUB_CLUSTER_RADIUS_KM;
  const hubOf = options.roadMatrix
    ? clusterPointsIntoRoadHubs(
        pointsByKey,
        options.roadMatrix,
        options.hubClusterRadiusSec ?? DEFAULT_HUB_RADIUS_SEC,
        pointWeights,
      )
    : clusterPointsIntoHubs(pointsByKey, hubRadiusKm, pointWeights);
  const distinctPickupHubs = new Set(entries.map(entry => hubOf.get(entry.pickupKey)!));

  // Single-hub or full-fit fast path: preserve age sequence (after required & urgent orders)
  if (distinctPickupHubs.size <= 1 || (entries.length <= orderCap && totalEntryPackages <= packageCap)) {
    const prioritizedEntries = entries.some(entry => entry.isUrgent && !entry.isRequired)
      ? [
          ...entries.filter(entry => entry.isRequired),
          ...entries.filter(entry => !entry.isRequired && entry.isUrgent),
          ...entries.filter(entry => !entry.isRequired && !entry.isUrgent),
        ]
      : entries;
    const admitted = new Set<string>();
    let totalPackages = 0;
    for (const entry of prioritizedEntries) {
      const additionalPoints = new Set(entry.pointKeys.filter(key => !coordinates.has(key)));
      if (admitted.size >= orderCap ||
          coordinates.size + additionalPoints.size > matrixPointCap ||
          totalPackages + entry.packages > packageCap) {
        if (entry.isRequired) break;
        continue;
      }
      admitted.add(entry.id);
      totalPackages += entry.packages;
      for (const key of additionalPoints) coordinates.add(key);
    }
    const orderIds = prioritizedEntries === entries
      ? entries.filter(entry => admitted.has(entry.id)).map(entry => entry.id)
      : prioritizedEntries.filter(entry => admitted.has(entry.id)).map(entry => entry.id);
    return { estimatedOrderCount, orderIds, ...(searchProfile ? { searchProfile } : {}) };
  }

  // Multi-hub corridor bundling + closed-loop backhaul selection
  const hubVehicles = new Map<string, number>();
  for (const vehicle of matchedVehicles) {
    const vHub = hubOf.get(coordinateKey(vehicle.depot))!;
    hubVehicles.set(vHub, (hubVehicles.get(vHub) ?? 0) + 1);
  }

  const selectedIds = new Set<string>();
  let totalPackages = 0;

  const tryAdmit = (entry: OrderGroupEntry): boolean => {
    if (selectedIds.has(entry.id)) return true;
    const additionalPoints = new Set(entry.pointKeys.filter(key => !coordinates.has(key)));
    if (selectedIds.size >= orderCap ||
        coordinates.size + additionalPoints.size > matrixPointCap ||
        totalPackages + entry.packages > packageCap) {
      return false;
    }
    selectedIds.add(entry.id);
    totalPackages += entry.packages;
    for (const key of additionalPoints) coordinates.add(key);
    return true;
  };

  // 1) Mandatory required orders & SLA-urgent orders first
  const forcedHubs = new Set<string>();
  const openedDestHubs = new Set<string>();
  for (const entry of entries) {
    if (!entry.isRequired) continue;
    if (!tryAdmit(entry)) break;
    forcedHubs.add(hubOf.get(entry.pickupKey)!);
    openedDestHubs.add(hubOf.get(entry.deliveryKey)!);
  }
  for (const entry of entries) {
    if (selectedIds.has(entry.id) || !entry.isUrgent) continue;
    if (tryAdmit(entry)) {
      openedDestHubs.add(hubOf.get(entry.deliveryKey)!);
    }
  }

  const hubEntries = new Map<string, OrderGroupEntry[]>();
  for (const entry of entries) {
    if (selectedIds.has(entry.id)) continue;
    const pHub = hubOf.get(entry.pickupKey)!;
    const group = hubEntries.get(pHub);
    if (group) group.push(entry);
    else hubEntries.set(pHub, [entry]);
  }

  const ageBucketOf = (list: readonly OrderGroupEntry[]): number => {
    const timestamps = list
      .map(item => item.orderedAtSec)
      .filter((ts): ts is number => ts !== undefined);
    if (timestamps.length === list.length && list.length > 0) {
      return Math.floor(Math.min(...timestamps) / AGE_PRIORITY_BUCKET_SEC);
    }
    return Math.floor(list[0].rankIndex / AGE_BUCKET_SIZE);
  };

  const rankedHubs = [...hubEntries.entries()].sort(([hubA, listA], [hubB, listB]) => {
    const forcedDiff = (forcedHubs.has(hubA) ? 0 : 1) - (forcedHubs.has(hubB) ? 0 : 1);
    if (forcedDiff !== 0) return forcedDiff;
    const bucketDiff = ageBucketOf(listA) - ageBucketOf(listB);
    if (bucketDiff !== 0) return bucketDiff;
    const fleetDiff = ((hubVehicles.get(hubB) ?? 0) > 0 ? 1 : 0) - ((hubVehicles.get(hubA) ?? 0) > 0 ? 1 : 0);
    if (fleetDiff !== 0) return fleetDiff;
    return listA[0].rankIndex - listB[0].rankIndex;
  });

  const openedHubs = new Set<string>(forcedHubs);
  const deferredHubs: Array<[string, OrderGroupEntry[]]> = [];
  const deferredHubIds = new Set<string>();
  const outboundBudgetIntoDest = new Map<string, { orders: number; packages: number }>();

  const recordOutbound = (item: OrderGroupEntry) => {
    const pHub = hubOf.get(item.pickupKey)!;
    const dHub = hubOf.get(item.deliveryKey)!;
    openedDestHubs.add(dHub);
    if (dHub !== pHub) {
      const cur = outboundBudgetIntoDest.get(dHub) ?? { orders: 0, packages: 0 };
      cur.orders += 1;
      cur.packages += item.packages;
      outboundBudgetIntoDest.set(dHub, cur);
    }
  };

  const canHubFitWhole = (list: readonly OrderGroupEntry[]): boolean => {
    const rem = list.filter(item => !selectedIds.has(item.id));
    if (!rem.length) return true;
    const remPkgs = rem.reduce((sum, item) => sum + item.packages, 0);
    const remPts = new Set(rem.flatMap(item => item.pointKeys).filter(key => !coordinates.has(key)));
    return (
      selectedIds.size + rem.length <= orderCap &&
      totalPackages + remPkgs <= packageCap &&
      coordinates.size + remPts.size <= matrixPointCap
    );
  };

  const pullInterleavedBackhauls = (destHub: string, targetReturnHubs: ReadonlySet<string>) => {
    if (openedHubs.has(destHub) || selectedIds.size >= orderCap || totalPackages >= packageCap) return;
    const destList = hubEntries.get(destHub);
    if (!destList?.length) return;
    const budget = outboundBudgetIntoDest.get(destHub);
    if (!budget || (budget.orders <= 0 && budget.packages <= 0)) return;
    const usesPackageBudget = budget.packages > 0;
    const candidates = destList
      .filter(item => !selectedIds.has(item.id) && targetReturnHubs.has(hubOf.get(item.deliveryKey)!))
      .sort((a, b) => (b.packages - a.packages) || (b.weightKg - a.weightKg) || (a.rankIndex - b.rankIndex));
    for (const item of candidates) {
      if (selectedIds.size >= orderCap || totalPackages >= packageCap) break;
      if (usesPackageBudget ? budget.packages <= 0 : budget.orders <= 0) break;
      if (tryAdmit(item)) {
        openedDestHubs.add(hubOf.get(item.deliveryKey)!);
        budget.orders = Math.max(0, budget.orders - 1);
        budget.packages = Math.max(0, budget.packages - item.packages);
      }
    }
  };

  const admitHubDestinationsBackhauls = (touchedDestHubs: ReadonlySet<string>, returnHubs: ReadonlySet<string>) => {
    for (const dHub of touchedDestHubs) {
      if (openedHubs.has(dHub)) continue;
      const destList = hubEntries.get(dHub);
      if (!destList?.length) continue;
      if (deferredHubIds.has(dHub) || !canHubFitWhole(destList)) {
        pullInterleavedBackhauls(dHub, returnHubs);
      }
    }
  };

  // 2) Whole-Hub Admission + Oversized-Hub Corridor Soft-Split + Interleaved Backhaul Pull
  for (const [hubId, list] of rankedHubs) {
    const remList = list.filter(item => !selectedIds.has(item.id));
    if (!remList.length) {
      openedHubs.add(hubId);
      continue;
    }
    const hubPackages = remList.reduce((sum, item) => sum + item.packages, 0);
    const hubPoints = new Set(remList.flatMap(item => item.pointKeys).filter(key => !coordinates.has(key)));
    if (selectedIds.size + remList.length <= orderCap &&
        totalPackages + hubPackages <= packageCap &&
        coordinates.size + hubPoints.size <= matrixPointCap) {
      const touchedDests = new Set<string>();
      for (const item of remList) {
        if (tryAdmit(item)) {
          recordOutbound(item);
          touchedDests.add(hubOf.get(item.deliveryKey)!);
        }
      }
      openedHubs.add(hubId);
      admitHubDestinationsBackhauls(touchedDests, openedHubs);
      continue;
    }

    // Soft-split inherently oversized hubs (> wave cap on their own) by complete O-D lanes at their
    // rightful age-priority rank so smaller newer hubs cannot jump ahead and starve them indefinitely.
    const hubBasePoints = new Set(remList.flatMap(item => item.pointKeys).filter(key => !baseCoordinates.has(key)));
    const isInherentlyOversized =
      remList.length > orderCap ||
      hubPackages > packageCap ||
      baseCoordinates.size + hubBasePoints.size > matrixPointCap;
    const underUtilized =
      totalPackages < Math.floor(packageCap * 0.6) && selectedIds.size < Math.floor(orderCap * 0.6);
    const hasMeaningfulHeadroom =
      underUtilized ||
      ((packageCap - totalPackages) >= Math.floor(packageCap * 0.25) &&
        (orderCap - selectedIds.size) >= Math.max(1, Math.floor(orderCap * 0.25)));

    if (isInherentlyOversized && hasMeaningfulHeadroom) {
      const byDest = new Map<string, OrderGroupEntry[]>();
      for (const item of remList) {
        const dHub = hubOf.get(item.deliveryKey)!;
        const lane = byDest.get(dHub);
        if (lane) lane.push(item);
        else byDest.set(dHub, [item]);
      }
      const hasReverseBackhaulFor = (destHub: string): boolean =>
        destHub !== hubId &&
        !openedHubs.has(destHub) &&
        (hubEntries.get(destHub)?.some(x => !selectedIds.has(x.id) && hubOf.get(x.deliveryKey) === hubId) ?? false);

      const lanes = [...byDest.entries()].sort(([dA, lA], [dB, lB]) => {
        const linkA = openedHubs.has(dA) || openedDestHubs.has(dA) ? 0 : 1;
        const linkB = openedHubs.has(dB) || openedDestHubs.has(dB) ? 0 : 1;
        if (linkA !== linkB) return linkA - linkB;
        const bucketDiff = ageBucketOf(lA) - ageBucketOf(lB);
        if (bucketDiff !== 0) return bucketDiff;
        const revDiff = (hasReverseBackhaulFor(dA) ? 0 : 1) - (hasReverseBackhaulFor(dB) ? 0 : 1);
        if (revDiff !== 0) return revDiff;
        const wDiff = lB.reduce((s, x) => s + x.weightKg, 0) - lA.reduce((s, x) => s + x.weightKg, 0);
        if (wDiff !== 0) return wDiff;
        return lA[0].rankIndex - lB[0].rankIndex;
      });
      let admittedFromOversized = 0;
      for (const [dHub, lane] of lanes) {
        if (selectedIds.size >= orderCap || totalPackages >= packageCap) break;
        const lanePkgs = lane.reduce((s, x) => s + x.packages, 0);
        const lanePts = new Set(lane.flatMap(x => x.pointKeys).filter(key => !coordinates.has(key)));
        const hasReverseBackhaul = hasReverseBackhaulFor(dHub);
        const laneFitsWhole =
          selectedIds.size + lane.length <= orderCap &&
          totalPackages + lanePkgs <= packageCap &&
          coordinates.size + lanePts.size <= matrixPointCap;
        if (laneFitsWhole) {
          let laneAdmitted = 0;
          for (const item of lane) {
            if (tryAdmit(item)) {
              recordOutbound(item);
              laneAdmitted++;
              admittedFromOversized++;
            }
          }
          if (laneAdmitted > 0) {
            openedHubs.add(hubId);
            admitHubDestinationsBackhauls(new Set([dHub]), openedHubs);
          }
        } else if (admittedFromOversized === 0 || lane.length > orderCap || lanePkgs > packageCap) {
          const remOrders = orderCap - selectedIds.size;
          const remPkgs = packageCap - totalPackages;
          const sliceOrderLimit = hasReverseBackhaul ? Math.max(1, Math.floor(remOrders * 0.7)) : remOrders;
          const slicePkgLimit = hasReverseBackhaul ? Math.max(1, Math.floor(remPkgs * 0.7)) : remPkgs;
          const maxLaneDirectSec = lane.reduce((best, x) => Math.max(best, x.maxDirectSec), 0);
          const partialLane = maxLaneDirectSec <= 14_400
            ? [...lane].sort((a, b) => a.rankIndex - b.rankIndex)
            : [...lane].sort((a, b) =>
                (b.packages - a.packages) || (b.weightKg - a.weightKg) || (a.rankIndex - b.rankIndex));
          let slicedOrders = 0;
          let slicedPkgs = 0;
          for (const item of partialLane) {
            if (slicedOrders >= sliceOrderLimit || (item.packages > 0 && slicedPkgs + item.packages > slicePkgLimit && slicedOrders > 0)) {
              break;
            }
            if (tryAdmit(item)) {
              recordOutbound(item);
              slicedOrders++;
              slicedPkgs += item.packages;
              admittedFromOversized++;
            }
          }
          if (slicedOrders > 0) {
            openedHubs.add(hubId);
            admitHubDestinationsBackhauls(new Set([dHub]), openedHubs);
          }
        }
      }
      const leftover = remList.filter(item => !selectedIds.has(item.id));
      if (leftover.length) {
        deferredHubs.push([hubId, leftover]);
        deferredHubIds.add(hubId);
      }
      continue;
    }

    deferredHubs.push([hubId, remList]);
    deferredHubIds.add(hubId);
    if (openedDestHubs.has(hubId)) {
      pullInterleavedBackhauls(hubId, openedHubs);
    }
  }

  // 3) Closed-Loop Backhaul Pull (return loads from opened destinations back to opened hubs)
  const backhauls = deferredHubs
    .flatMap(([, list]) => list)
    .filter(item => !selectedIds.has(item.id) &&
      openedDestHubs.has(hubOf.get(item.pickupKey)!) &&
      openedHubs.has(hubOf.get(item.deliveryKey)!))
    .sort((a, b) => (b.packages - a.packages) || (b.weightKg - a.weightKg) || (a.rankIndex - b.rankIndex));

  for (const item of backhauls) {
    if (selectedIds.size >= orderCap || totalPackages >= packageCap) break;
    if (tryAdmit(item)) openedDestHubs.add(hubOf.get(item.deliveryKey)!);
  }

  // 4) Fill remaining headroom by complete destination lanes & heavy-anchor orders first
  if (selectedIds.size < orderCap && totalPackages < packageCap) {
    for (const [hubId, list] of deferredHubs) {
      const remainingInHub = list.filter(item => !selectedIds.has(item.id));
      if (!remainingInHub.length) continue;
      const remHubPackages = remainingInHub.reduce((sum, item) => sum + item.packages, 0);
      const headroomPackages = packageCap - totalPackages;
      const underUtilized = totalPackages < Math.floor(packageCap * 0.6) && selectedIds.size < Math.floor(orderCap * 0.6);
      if ((hubVehicles.get(hubId) ?? 0) > 0 && !underUtilized && remHubPackages > 0 && headroomPackages < remHubPackages * 0.75) {
        continue;
      }
      const byDest = new Map<string, OrderGroupEntry[]>();
      for (const item of remainingInHub) {
        const dHub = hubOf.get(item.deliveryKey)!;
        const lane = byDest.get(dHub);
        if (lane) lane.push(item);
        else byDest.set(dHub, [item]);
      }
      const lanes = [...byDest.entries()].sort(([dA, lA], [dB, lB]) => {
        const linkA = openedHubs.has(dA) || openedDestHubs.has(dA) ? 0 : 1;
        const linkB = openedHubs.has(dB) || openedDestHubs.has(dB) ? 0 : 1;
        if (linkA !== linkB) return linkA - linkB;
        const wDiff = lB.reduce((s, x) => s + x.weightKg, 0) - lA.reduce((s, x) => s + x.weightKg, 0);
        if (wDiff !== 0) return wDiff;
        return lA[0].rankIndex - lB[0].rankIndex;
      });
      for (const [dHub, lane] of lanes) {
        const lanePkgs = lane.reduce((s, x) => s + x.packages, 0);
        const lanePts = new Set(lane.flatMap(x => x.pointKeys).filter(key => !coordinates.has(key)));
        if (selectedIds.size + lane.length <= orderCap &&
            totalPackages + lanePkgs <= packageCap &&
            coordinates.size + lanePts.size <= matrixPointCap) {
          for (const item of lane) {
            if (tryAdmit(item)) openedDestHubs.add(dHub);
          }
        } else {
          const maxLaneDirectSec = lane.reduce((best, x) => Math.max(best, x.maxDirectSec), 0);
          const partialLane = maxLaneDirectSec <= 14_400
            ? [...lane].sort((a, b) => a.rankIndex - b.rankIndex)
            : [...lane].sort((a, b) =>
                (b.packages - a.packages) || (b.weightKg - a.weightKg) || (a.rankIndex - b.rankIndex));
          for (const item of partialLane) {
            if (selectedIds.size >= orderCap || totalPackages >= packageCap) break;
            if (tryAdmit(item)) openedDestHubs.add(dHub);
          }
        }
      }
    }
  }

  const orderIds = entries.filter(entry => selectedIds.has(entry.id)).map(entry => entry.id);
  return { estimatedOrderCount, orderIds, ...(searchProfile ? { searchProfile } : {}) };
}
