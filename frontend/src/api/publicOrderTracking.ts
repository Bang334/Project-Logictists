const statuses = ['AWAITING_SOURCE', 'AWAITING_DESTINATION', 'READY_FOR_PICKUP', 'COLLECTED', 'CANCELLED', 'ON_HOLD'] as const;
type TrackingStatus = (typeof statuses)[number];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isStatus = (value: unknown): value is TrackingStatus => statuses.some(status => value === status);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isTime = (value: unknown): value is string | null => value === null ||
  (typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)));

function parseTracking(value: unknown) {
  if (!isRecord(value)) throw new Error('Invalid tracking response');
  const { orderNumber, status, destination, expectedCount, receivedCount, plannedArrivalAt, readyAt, collectedAt } = value;
  if (typeof orderNumber !== 'string' || !isStatus(status) || !isRecord(destination) ||
      typeof destination.name !== 'string' || typeof destination.address !== 'string' ||
      !isCount(expectedCount) || !isCount(receivedCount) || receivedCount > expectedCount ||
      !isTime(plannedArrivalAt) || !isTime(readyAt) || !isTime(collectedAt) ||
      ((status === 'READY_FOR_PICKUP' || status === 'COLLECTED') && (expectedCount === 0 || receivedCount !== expectedCount))) {
    throw new Error('Invalid tracking response');
  }
  return { orderNumber, status, destination: { name: destination.name, address: destination.address },
    expectedCount, receivedCount, plannedArrivalAt, readyAt, collectedAt };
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
