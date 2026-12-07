// Ported from the checkpointed TV3 GPS lifecycle prototype.
import { evaluateFreshness as evaluateShopFreshness, type Freshness } from "../../shop/shipment/freshness";
export const fixtureTiming = { maxAgeMs: 120_000, maxFutureSkewMs: 5_000 };
export interface Scope {
  readonly ownerId: string;
  readonly assignmentId: string;
  readonly tripId: string;
  readonly executionId: string;
  readonly generation: number;
}
export interface Versions {
  readonly assignmentVersion: number;
  readonly tripVersion: number;
  readonly routeVersion?: number;
}
export type Mode = "FOREGROUND" | "BACKGROUND";
export type Permission = "UNREQUESTED" | "DENIED" | "RESTRICTED" | "SERVICES_DISABLED" | Mode;
export interface Ticket extends Scope { readonly collectorId: string }
export type Collector = { state: "IDLE" } |
  { state: "STARTING" | "RUNNING" | "STOPPING"; ticket: Ticket; mode: Mode };
export interface Eligibility {
  readonly active: boolean;
  readonly primaryCount: number;
  readonly actor: "PRIMARY" | "RELIEF";
  readonly accepted: boolean;
  readonly start: "NONE" | "UNCERTAIN" | "CONFIRMED";
  readonly complete: "NONE" | "UNCERTAIN" | "CONFIRMED";
  readonly expiresAt: number;
  readonly scope: Scope;
  readonly versions: Versions;
}
export interface Lifecycle {
  readonly eligibility?: Eligibility;
  readonly permission: Permission;
  readonly runtime: "UNSUPPORTED" | Mode;
  readonly foreground: boolean;
  readonly collector: Collector;
  readonly now: number;
}
export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracy: number | null;
  readonly speed: number | null;
  readonly heading: number | null;
  readonly measuredAt: number;
}

export const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0;
export function evaluateFreshness(measuredAt: number | undefined, now: number, limits = fixtureTiming): Freshness {
  return evaluateShopFreshness(measuredAt, { nowMs: () => now }, limits);
}
export function sameExecution(a: Scope, b: Scope) {
  return a.ownerId === b.ownerId && a.assignmentId === b.assignmentId && a.tripId === b.tripId && a.executionId === b.executionId;
}
export function sameScope(a: Scope, b: Scope) {
  return sameExecution(a, b) && a.generation === b.generation;
}
function desired(input: Lifecycle) {
  const { eligibility: e, permission, runtime, foreground, now } = input;
  if (!e || !e.active || !nonnegative(now) || !nonnegative(e.expiresAt) || now >= e.expiresAt ||
    !nonnegative(e.scope.generation) || !e.scope.ownerId || !e.scope.assignmentId || !e.scope.tripId || !e.scope.executionId ||
    e.actor !== "PRIMARY" || e.primaryCount !== 1 || !e.accepted || e.start !== "CONFIRMED" || e.complete !== "NONE" ||
    (permission !== "FOREGROUND" && permission !== "BACKGROUND") || runtime === "UNSUPPORTED") return;
  if (foreground) return { scope: e.scope, mode: "FOREGROUND" as const };
  if (runtime === "BACKGROUND" && permission === "BACKGROUND") return { scope: e.scope, mode: "BACKGROUND" as const };
}
export function decideCollector(input: Lifecycle) {
  const target = desired(input);
  const { collector } = input;
  if (collector.state === "IDLE" && target) return { action: "START" as const, ...target };
  if ((collector.state === "STARTING" || collector.state === "RUNNING") &&
    (!target || !sameScope(collector.ticket, target.scope) || collector.mode !== target.mode)) {
    return { action: "STOP" as const, ticket: collector.ticket };
  }
  return { action: "NONE" as const };
}

const optional = (value: number | null, max = Infinity) => value === null ||
  (Number.isFinite(value) && value >= 0 && value <= max);
export function validCoordinates(sample: Coordinates) {
  return Number.isFinite(sample.latitude) && Math.abs(sample.latitude) <= 90 &&
    Number.isFinite(sample.longitude) && Math.abs(sample.longitude) <= 180 &&
    optional(sample.accuracy) && optional(sample.speed) && optional(sample.heading, 360);
}
export function evaluateSample(input: Lifecycle, ticket: Ticket, sample: Coordinates, lastMeasuredAt?: number) {
  const target = desired(input);
  const current = input.collector;
  if (!target || current.state !== "RUNNING" || current.mode !== target.mode ||
    !sameScope(ticket, target.scope) || !sameScope(ticket, current.ticket) ||
    ticket.collectorId !== current.ticket.collectorId) return "WRONG_COLLECTOR";
  if (!validCoordinates(sample)) return "INVALID";
  const freshness = evaluateFreshness(sample.measuredAt, input.now);
  if (freshness !== "FRESH") return freshness;
  return lastMeasuredAt !== undefined && lastMeasuredAt >= sample.measuredAt ? "OUT_OF_ORDER" : "ACCEPT";
}
