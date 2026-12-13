import type { FleetOptimizationCandidateResult } from './optimizer-contract';

export type HubVehicleQueue = ReadonlyMap<string, { locationId: string; presentSinceMs: number }>;

export function prioritizeHubVehiclesAtWarehouse<T extends { id: string }>(vehicles: T[], queue: HubVehicleQueue): T[] {
  const byWarehouse = new Map<string, Array<{ vehicle: T; presentSinceMs: number }>>();
  for (const vehicle of vehicles) {
    const presence = queue.get(vehicle.id);
    if (!presence) continue;
    const entries = byWarehouse.get(presence.locationId) ?? [];
    entries.push({ vehicle, presentSinceMs: presence.presentSinceMs });
    byWarehouse.set(presence.locationId, entries);
  }
  const sorted = new Map([...byWarehouse].map(([locationId, entries]) => [
    locationId, entries.sort((a, b) => a.presentSinceMs - b.presentSinceMs).values(),
  ]));
  // Put each sorted warehouse queue back into that warehouse's original slots.
  return vehicles.map(vehicle => {
    const presence = queue.get(vehicle.id);
    return (presence && sorted.get(presence.locationId)?.next().value?.vehicle) ?? vehicle;
  });
}

function equivalentPlanKey(candidate: FleetOptimizationCandidateResult): string {
  const result = candidate.result;
  const objective = result.planning_objective;
  if (!objective) return String(candidate.rank);
  return JSON.stringify([
    result.status, result.unassigned_orders.map(order => order.order_id).sort(),
    objective.extra_order_trips, objective.selection_score_vnd, result.total_cost_vnd,
    objective.active_route_count ?? result.routes.length,
    objective.physical_vehicle_count ?? new Set(result.routes.map(route => route.vehicle_id)).size,
  ]);
}

function warehousePriorities(candidate: FleetOptimizationCandidateResult, queue: HubVehicleQueue) {
  const byWarehouse = new Map<string, number[]>();
  for (const id of new Set(candidate.result.routes.map(route => route.vehicle_id))) {
    const presence = queue.get(id);
    if (!presence) return null;
    const times = byWarehouse.get(presence.locationId) ?? [];
    times.push(presence.presentSinceMs);
    byWarehouse.set(presence.locationId, times);
  }
  for (const times of byWarehouse.values()) times.sort((a, b) => a - b);
  return byWarehouse;
}

function comesEarlierAtSameWarehouses(current: Map<string, number[]> | null, previous: Map<string, number[]> | null) {
  if (!current || !previous || current.size !== previous.size) return false;
  let earlier = false;
  for (const [locationId, times] of current) {
    const otherTimes = previous.get(locationId);
    if (!otherTimes || times.length !== otherTimes.length) return false;
    const firstDifference = times.findIndex((time, index) => time !== otherTimes[index]);
    if (firstDifference < 0) continue;
    if (times[firstDifference] > otherTimes[firstDifference]) return false;
    earlier = true;
  }
  return earlier;
}

export function prioritizeEquivalentHubPlans(candidates: FleetOptimizationCandidateResult[], queue: HubVehicleQueue) {
  if (candidates.length < 2) return candidates;
  const ranked = candidates.map(candidate => ({
    candidate, key: equivalentPlanKey(candidate), priority: warehousePriorities(candidate, queue),
  }));
  // Preserve solver order when warehouse use differs or a local improvement would worsen another warehouse's queue.
  for (let index = 1; index < ranked.length; index++) {
    const current = ranked[index];
    let position = index;
    while (position > 0 && current.key === ranked[position - 1].key &&
      comesEarlierAtSameWarehouses(current.priority, ranked[position - 1].priority)) {
      ranked[position] = ranked[position - 1];
      position--;
    }
    ranked[position] = current;
  }
  return ranked.map(({ candidate }, index) => ({ ...candidate, rank: index + 1, is_best_found: index === 0 }));
}
