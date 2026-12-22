import { createHmac, timingSafeEqual } from 'crypto';
import {
  assertFleetOptimizationResult,
  FleetOptimizationResult,
} from './optimizer-contract';
import type { RemainingTripVersion } from './remaining-trip-plans';
import type { ActiveTripSuffix } from './active-trip-suffix';

export type OptimizationResourceVersions = {
  orders: Array<{ id: string; version: number }>;
  vehicles: Array<{
    id: string;
    updatedAt: string;
    vehicleTypeUpdatedAt: string;
  }>;
  drivers: Array<{ id: string; updatedAt: string }>;
};

export type OptimizationProposal = {
  transportMode?: 'HUB_TO_HUB';
  branchId: string;
  companyWide?: boolean;
  planningEpochIso: string;
  scheduleMode?: string;
  expiresAt: string;
  resources: OptimizationResourceVersions;
  replacementTrips?: RemainingTripVersion[];
  activeTripSuffixes?: ActiveTripSuffix[];
  result: FleetOptimizationResult;
};

export function optimizationProposalExpiry(
  planningEpoch: Date,
  routes: ReadonlyArray<{ start_time_sec: number }>,
): string {
  // A proposal that only updates trips already underway has no new departure.
  if (!routes.length) return new Date(Date.now() + 30 * 60_000).toISOString();
  const firstStart = routes.reduce(
    (first, route) => Math.min(first, route.start_time_sec),
    Infinity,
  );
  return new Date(planningEpoch.getTime() + firstStart * 1000).toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidDateString(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function assertVersionRows(
  value: unknown,
  kind: 'orders' | 'vehicles' | 'drivers',
): void {
  if (!Array.isArray(value)) {
    throw new Error(`Proposal thiếu resources.${kind}`);
  }
  for (const row of value) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id.length === 0) {
      throw new Error(`Proposal có resources.${kind} không hợp lệ`);
    }
    if (kind === 'orders') {
      if (!Number.isInteger(row.version) || Number(row.version) < 1) {
        throw new Error('Proposal có version đơn hàng không hợp lệ');
      }
    } else if (!isValidDateString(row.updatedAt)) {
      throw new Error(`Proposal có updatedAt của ${kind} không hợp lệ`);
    } else if (
      kind === 'vehicles' &&
      !isValidDateString(row.vehicleTypeUpdatedAt)
    ) {
      throw new Error('Proposal có vehicleTypeUpdatedAt không hợp lệ');
    }
  }
}

export function assertOptimizationProposal(
  value: unknown,
): asserts value is OptimizationProposal {
  if (!isRecord(value)) throw new Error('Proposal phải là object');
  if (value.transportMode !== undefined && value.transportMode !== 'HUB_TO_HUB') throw new Error('Proposal có transportMode không hợp lệ');
  if (typeof value.branchId !== 'string' || value.branchId.length === 0) {
    throw new Error('Proposal thiếu branchId');
  }
  if (value.companyWide !== undefined && typeof value.companyWide !== 'boolean') throw new Error('Invalid companyWide');
  if (!isValidDateString(value.planningEpochIso)) {
    throw new Error('Proposal thiếu planningEpochIso hợp lệ');
  }
  if (!isValidDateString(value.expiresAt)) {
    throw new Error('Proposal thiếu expiresAt hợp lệ');
  }
  if (
    value.scheduleMode !== undefined &&
    typeof value.scheduleMode !== 'string'
  ) {
    throw new Error('Proposal có scheduleMode không hợp lệ');
  }
  if (!isRecord(value.resources)) {
    throw new Error('Proposal thiếu resources');
  }
  assertVersionRows(value.resources.orders, 'orders');
  assertVersionRows(value.resources.vehicles, 'vehicles');
  assertVersionRows(value.resources.drivers, 'drivers');
  if (value.replacementTrips !== undefined) {
    assertVersionRows(value.replacementTrips, 'orders');
  }
  if (value.activeTripSuffixes !== undefined && (!Array.isArray(value.activeTripSuffixes) ||
    value.activeTripSuffixes.some(plan => !isRecord(plan) || typeof plan.tripId !== 'string' ||
      typeof plan.anchorId !== 'string' || !Number.isInteger(plan.version) || !Array.isArray(plan.steps)))) {
    throw new Error('Proposal có phương án chuyến đang chạy không hợp lệ');
  }
  assertFleetOptimizationResult(value.result);
}

function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Không thể ký số không hữu hạn');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`)
      .join(',')}}`;
  }
  throw new Error('Proposal chứa kiểu dữ liệu không thể ký');
}

export function signOptimizationProposal(
  proposal: OptimizationProposal,
  secret: string,
): string {
  return createHmac('sha256', secret)
    .update(canonicalize(proposal))
    .digest('base64url');
}

export function verifyOptimizationProposalSignature(
  proposal: OptimizationProposal,
  signature: string,
  secret: string,
): boolean {
  const expected = Buffer.from(signOptimizationProposal(proposal, secret));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
