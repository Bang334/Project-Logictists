import { isDriverCompatibleWithVehicleSlot } from './interprovincial-policy';

type Point = { latitude: number; longitude: number };
type Crew = Parameters<typeof isDriverCompatibleWithVehicleSlot>[0];
type Vehicle = Crew['vehicle'] & {
  depot: Crew['vehicle']['depot'] & Point;
  end_depot?: Point;
  available_start_sec: number;
  available_end_sec: number;
};
type Driver = Crew['driver'] & { available_end_sec: number };
type Order = {
  id: string;
  source_order_id?: string;
  pickup_location: Point;
  delivery_location: Point;
  pickup_service_time_sec: number;
  delivery_service_time_sec: number;
  items?: readonly { weight_kg: number }[];
};

export const ROLLING_CANDIDATE_MULTIPLIER = 2;
export const MAX_ROLLING_CANDIDATES = 500;
const MAX_ROLLING_PACKAGES = 4_000;
const MAX_ROLLING_MATRIX_POINTS = 512;
// Used only for sizing the search. Solver travel still comes from the road matrix.
const SECONDS_PER_STRAIGHT_LINE_KM = 100;
const EARTH_RADIUS_KM = 6371;

function distanceKm(from: Point, to: Point): number {
  const radians = Math.PI / 180;
  const dLat = (to.latitude - from.latitude) * radians;
  const dLon = (to.longitude - from.longitude) * radians;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitude * radians) * Math.cos(to.latitude * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function sizeRollingDispatch(
  orders: readonly Order[],
  vehicles: readonly Vehicle[],
  drivers: readonly Driver[],
  requiredOrderIds: ReadonlySet<string> = new Set(),
) {
  const vehiclesByCompatibility = vehicles.map(vehicle => ({
    vehicle,
    matches: drivers.filter(driver => isDriverCompatibleWithVehicleSlot({ driver, vehicle })),
  })).sort((a, b) => a.matches.length - b.matches.length);
  const usedDrivers = new Set<Driver>();
  const matchedVehicles: Vehicle[] = [];
  let crewSeconds = 0;
  for (const { vehicle, matches } of vehiclesByCompatibility) {
    const driver = matches.filter(match => !usedDrivers.has(match) && match.available_end_sec > vehicle.available_start_sec)
      .sort((a, b) => b.available_end_sec - a.available_end_sec)[0];
    if (!driver) continue;
    usedDrivers.add(driver);
    matchedVehicles.push(vehicle);
    crewSeconds += Math.min(driver.available_end_sec, vehicle.available_end_sec) - vehicle.available_start_sec;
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
    else if (byOrder.size < MAX_ROLLING_CANDIDATES) byOrder.set(id, [order]);
  }
  if (!byOrder.size) return { estimatedOrderCount: 0, orderIds: [] };
  const maxPayloadKg = Math.max(...matchedVehicles.map(vehicle => vehicle.payload_limit_kg));
  let estimatedSeconds = 0;
  for (const parts of byOrder.values()) {
    for (const part of parts) {
      const deadhead = Math.min(...matchedVehicles.map(vehicle => distanceKm(part.pickup_location, vehicle.depot)));
      const tripKm = distanceKm(part.pickup_location, part.delivery_location);
      const weightKg = part.items?.reduce((sum, item) => sum + item.weight_kg, 0) ?? 0;
      const minimumLoads = Math.max(1, Math.ceil(weightKg / maxPayloadKg));
      estimatedSeconds += Math.max(60, (deadhead + tripKm) * SECONDS_PER_STRAIGHT_LINE_KM * minimumLoads +
        part.pickup_service_time_sec + part.delivery_service_time_sec);
    }
  }
  const estimatedOrderCount = Math.max(1, Math.floor(crewSeconds * byOrder.size / estimatedSeconds));
  const coordinateKey = (point: Point) => `${point.latitude.toFixed(6)}:${point.longitude.toFixed(6)}`;
  const coordinates = new Set(vehicles.flatMap(vehicle => [
    coordinateKey(vehicle.depot), ...(vehicle.end_depot ? [coordinateKey(vehicle.end_depot)] : []),
  ]));
  const orderIds: string[] = [];
  let totalPackages = 0;
  for (const [id, parts] of byOrder) {
    const additionalPoints = new Set(parts.flatMap(part => [
      coordinateKey(part.pickup_location), coordinateKey(part.delivery_location),
    ]).filter(key => !coordinates.has(key)));
    const packages = parts.reduce((count, part) => count + (part.items?.length ?? 0), 0);
    if (orderIds.length >= Math.max(estimatedOrderCount * ROLLING_CANDIDATE_MULTIPLIER, requiredOrderIds.size) ||
        coordinates.size + additionalPoints.size > MAX_ROLLING_MATRIX_POINTS ||
        totalPackages + packages > MAX_ROLLING_PACKAGES) break;
    orderIds.push(id);
    totalPackages += packages;
    for (const key of additionalPoints) coordinates.add(key);
  }
  return { estimatedOrderCount, orderIds };
}
