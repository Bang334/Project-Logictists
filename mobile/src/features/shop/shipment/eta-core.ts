// ETA calculation from the TV3 prototype checkpoint with Shop GPS validation.
import { evaluateFreshness } from "./freshness";
import type { Clock, Freshness, FreshnessLimits } from "./freshness";

export interface EtaScope {
  readonly orderId: string;
  readonly packageId: string;
  readonly tripId: string;
  readonly stopId: string;
}
export type Milestone = "ARRIVAL" | "ACCEPTANCE";
interface Actual {
  readonly scope: EtaScope;
  readonly milestone: Milestone;
  readonly atMs: number;
  readonly confirmed: boolean;
}
export interface Deadline {
  readonly scope: EtaScope;
  readonly milestone: Milestone;
  readonly atMs: number;
  readonly commitmentRef: string;
}
interface RouteStop {
  readonly stopId: string;
  readonly sequence: number;
  readonly completed: boolean;
  // On the first remaining stop this is from the current position.
  readonly travelMs?: number;
  readonly remainingServiceMs?: number;
}
interface Route {
  readonly tripId: string;
  readonly version: number;
  readonly stops: readonly RouteStop[];
}
export interface EtaInput {
  readonly scope: EtaScope;
  readonly milestone: Milestone;
  readonly tripState: "NOT_STARTED" | "RUNNING" | "COMPLETED";
  readonly packageCompleted?: boolean;
  readonly publishedVersion: number;
  readonly tripVersion?: number;
  readonly plannedAtMs?: number;
  readonly actuals: readonly Actual[];
  readonly route?: Route;
  readonly gps?: {
    readonly tripId: string;
    readonly latitude: number;
    readonly longitude: number;
    readonly measuredAtMs: number;
    readonly receivedAtMs?: number;
    readonly tripVersion?: number;
  };
}

type Reason = "INVALID_INPUT" | "NOT_RUNNING" | "NEEDS_ACCEPTANCE_MODEL" | "GPS_UNUSABLE"
  | "ROUTE_VERSION_MISMATCH" | "INVALID_PROGRESS" | "MISSING_DURATION";
export type Estimate = {
  readonly scope: EtaScope;
  readonly milestone: Milestone;
  readonly asOfMs: number;
  readonly freshness: Freshness;
} & (
  { readonly kind: "PREDICTED" | "ACTUAL"; readonly atMs: number }
  | { readonly kind: "PLANNED"; readonly atMs: number; readonly reason: Reason }
  | { readonly kind: "UNAVAILABLE"; readonly reason: Reason }
);

const validTime = (value: number | undefined): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0;
const validVersion = (value: number) => validTime(value) && value > 0;
const meaningful = (scope: EtaScope) => Object.values(scope).every(value => value.trim().length > 0);
const sameScope = (a: EtaScope, b: EtaScope) => a.orderId === b.orderId && a.packageId === b.packageId
  && a.tripId === b.tripId && a.stopId === b.stopId;

export function selectActual(actuals: readonly Actual[], scope: EtaScope,
  milestone: Milestone, nowMs: number): number | undefined {
  let selected: number | undefined;
  for (const actual of actuals) {
    if (actual.confirmed && sameScope(actual.scope, scope) && actual.milestone === milestone
        && validTime(actual.atMs) && actual.atMs <= nowMs) {
      selected = selected === undefined ? actual.atMs : Math.min(selected, actual.atMs);
    }
  }
  return selected;
}

export function estimateEta(input: EtaInput, clock: Clock, limits: FreshnessLimits): Estimate {
  const now = clock.nowMs();
  const gps = input.gps;
  const validGps = gps && gps.tripId === input.scope.tripId
    && (input.tripVersion === undefined || (validVersion(input.tripVersion) && gps.tripVersion === input.tripVersion))
    && (gps.receivedAtMs === undefined || (validTime(gps.receivedAtMs) && gps.receivedAtMs <= now
      && gps.receivedAtMs + limits.maxFutureSkewMs >= gps.measuredAtMs))
    && Number.isFinite(gps.latitude) && Math.abs(gps.latitude) <= 90
    && Number.isFinite(gps.longitude) && Math.abs(gps.longitude) <= 180;
  const freshness = gps && !validGps ? "INVALID"
    : evaluateFreshness(gps?.measuredAtMs, { nowMs: () => now }, limits);
  const meta = { scope: input.scope, milestone: input.milestone, asOfMs: now, freshness };
  const fallback = (reason: Reason): Estimate => validTime(input.plannedAtMs)
    ? { ...meta, kind: "PLANNED", atMs: input.plannedAtMs, reason }
    : { ...meta, kind: "UNAVAILABLE", reason };

  if (!meaningful(input.scope) || !validTime(now)) {
    return { ...meta, kind: "UNAVAILABLE", reason: "INVALID_INPUT" };
  }
  const actualAtMs = selectActual(input.actuals, input.scope, input.milestone, now);
  if (actualAtMs !== undefined) return { ...meta, kind: "ACTUAL", atMs: actualAtMs };
  if (input.tripState !== "RUNNING" || input.packageCompleted) return fallback("NOT_RUNNING");
  if (input.milestone !== "ARRIVAL") return fallback("NEEDS_ACCEPTANCE_MODEL");
  if (freshness !== "FRESH") return fallback("GPS_UNUSABLE");

  const route = input.route;
  if (!route || route.tripId !== input.scope.tripId || !validVersion(input.publishedVersion)
      || route.version !== input.publishedVersion) return fallback("ROUTE_VERSION_MISMATCH");

  let lastSequence = 0;
  let remainingStarted = false;
  const seen = new Set<string>();
  for (const stop of route.stops) {
    if (!stop.stopId.trim() || !validVersion(stop.sequence) || stop.sequence <= lastSequence
        || seen.has(stop.stopId) || (remainingStarted && stop.completed)) return fallback("INVALID_PROGRESS");
    seen.add(stop.stopId);
    lastSequence = stop.sequence;
    remainingStarted ||= !stop.completed;
  }
  const remaining = route.stops.filter(stop => !stop.completed);
  const target = remaining.findIndex(stop => stop.stopId === input.scope.stopId);
  if (target < 0) return fallback("INVALID_PROGRESS");

  let time = now;
  for (const [index, stop] of remaining.slice(0, target + 1).entries()) {
    if (!validTime(stop.travelMs)) return fallback("MISSING_DURATION");
    time += stop.travelMs;
    if (index < target) {
      if (!validTime(stop.remainingServiceMs)) return fallback("MISSING_DURATION");
      time += stop.remainingServiceMs;
    }
    if (!validTime(time)) return fallback("INVALID_INPUT");
  }
  return { ...meta, kind: "PREDICTED", atMs: time };
}

export function validateDeadline(estimate: Estimate, deadline: Deadline | undefined): boolean {
  return Boolean(deadline && deadline.commitmentRef.trim() && validTime(deadline.atMs)
    && sameScope(estimate.scope, deadline.scope) && estimate.milestone === deadline.milestone);
}

export function classifyRisk(estimate: Estimate, deadline: Deadline | undefined):
  "UNKNOWN" | "ON_TRACK" | "AT_RISK" | "LATE" {
  if (!deadline || !validateDeadline(estimate, deadline)) return "UNKNOWN";
  if (estimate.kind === "ACTUAL") return estimate.atMs > deadline.atMs ? "LATE" : "ON_TRACK";
  if (estimate.kind === "PREDICTED") return estimate.atMs > deadline.atMs ? "AT_RISK" : "ON_TRACK";
  return "UNKNOWN";
}
