const trackingStatuses = ['AWAITING_SOURCE', 'AWAITING_DESTINATION', 'READY_FOR_PICKUP', 'COLLECTED', 'CANCELLED', 'ON_HOLD'];
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function parseTracking(value: unknown) {
  if (!isRecord(value)) throw new Error('Invalid tracking response');
  const { orderNumber, status, milestones } = value;
  if (typeof orderNumber !== 'string' || typeof status !== 'string' || !trackingStatuses.includes(status) || !isRecord(milestones)) {
    throw new Error('Invalid tracking response');
  }
  const { tripPlanned, transportStarted, destinationReached } = milestones;
  if (typeof tripPlanned !== 'boolean' || typeof transportStarted !== 'boolean' || typeof destinationReached !== 'boolean' ||
      (transportStarted && !tripPlanned) || (destinationReached && !transportStarted)) {
    throw new Error('Invalid tracking response');
  }
  return { orderNumber, milestones: { tripPlanned, transportStarted, destinationReached },
    cancelled: status === 'CANCELLED', onHold: status === 'ON_HOLD' };
}

export type PublicOrderTracking = ReturnType<typeof parseTracking>;

export class PublicOrderLookupError extends Error {
  constructor(readonly status: number) { super(`Lookup failed (${status})`); }
}

export async function lookupPublicOrder(orderNumber: string) {
  const apiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/+$/, '');
  const response = await fetch(`${apiUrl}/public/orders/lookup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderNumber }),
    credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new PublicOrderLookupError(response.status);
  const data: unknown = await response.json();
  return parseTracking(data);
}
