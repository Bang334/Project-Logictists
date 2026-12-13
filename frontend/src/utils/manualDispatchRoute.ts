import type { HubReadyOrder } from '../types/hub';

export function suggestManualStops(orders: HubReadyOrder[]): string[] {
  const queues = orders.map(order => [...order.stops].sort((a, b) => a.sequence - b.sequence));
  const result: string[] = [];
  let locationId: string | undefined;
  while (true) {
    const next = queues.find(queue => queue.length && queue[0].locationId === locationId)
      ?? queues.find(queue => queue.length);
    const stop = next?.shift();
    if (!stop) return result;
    locationId = stop.locationId;
    result.push(stop.id);
  }
}
