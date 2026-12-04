import type { OptimizedStopUI } from '../types';

type Stop = Pick<OptimizedStopUI, 'stop_type' | 'allocation_id' | 'order_id' | 'items_loaded' | 'items_unloaded'>;

function addPickup(index: Map<string, Set<number>>, key: string | undefined, number: number) {
  if (!key) return;
  const numbers = index.get(key) ?? new Set<number>();
  numbers.add(number);
  index.set(key, numbers);
}

export function buildRouteStopLabels(stops: readonly Stop[]): string[] {
  const byPackage = new Map<string, Set<number>>();
  const byAllocation = new Map<string, Set<number>>();
  const byOrder = new Map<string, Set<number>>();
  const pickupsWithPackages = new Set<number>();
  let pickupNumber = 0;

  return stops.map(stop => {
    if (stop.stop_type === 'PICKUP') {
      pickupNumber += 1;
      addPickup(byAllocation, stop.allocation_id, pickupNumber);
      addPickup(byOrder, stop.order_id, pickupNumber);
      const loaded = stop.items_loaded ?? [];
      if (loaded.length) pickupsWithPackages.add(pickupNumber);
      for (const id of loaded) addPickup(byPackage, id, pickupNumber);
      return String(pickupNumber);
    }

    const unloaded = stop.items_unloaded ?? [];
    if (unloaded.length) {
      const matches = unloaded.map(id => byPackage.get(id));
      if (matches.every(numbers => numbers?.size === 1)) {
        return [...new Set(matches.flatMap(numbers => [...(numbers ?? [])]))].sort((a, b) => a - b).join('/');
      }
      if (matches.some(numbers => numbers !== undefined)) return '—';
    }

    // Older results can lack package references. A unique pickup is still identifiable.
    const matchingPickup = stop.allocation_id
      ? byAllocation.get(stop.allocation_id)
      : stop.order_id ? byOrder.get(stop.order_id) : undefined;
    if (matchingPickup?.size !== 1) return '—';
    const [number] = matchingPickup;
    return unloaded.length && pickupsWithPackages.has(number) ? '—' : String(number);
  });
}
