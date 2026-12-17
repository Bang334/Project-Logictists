import { operationalRoute, settled } from "../operational-task";
import { evaluateFreshness, sameScope, type Scope } from "../gps/lifecycle";
import { validSample, type Row } from "../gps/telemetry";
import { isPosition, normalizeGeometry, type Position } from "./route-geometry";

export interface MapScope {
  assignmentId: string;
  tripId: string;
  tripVersion: number;
}

export interface PublishedRoute extends MapScope {
  publication: "PUBLISHED" | "DRAFT";
  routeId: string;
  revision: number;
  snapshotAt: number;
  geometry: unknown;
}

export function projectRoute(scope: MapScope, snapshot: PublishedRoute | undefined, revision: number) {
  if (!snapshot || snapshot.publication !== "PUBLISHED") return { state: "MISSING" } as const;
  if (snapshot.assignmentId !== scope.assignmentId || snapshot.tripId !== scope.tripId ||
    snapshot.tripVersion !== scope.tripVersion || snapshot.revision !== revision) return { state: "STALE" } as const;
  if (snapshot.geometry == null) return { state: "MISSING" } as const;
  const geometry = normalizeGeometry(snapshot.geometry);
  if (!geometry || !snapshot.routeId || !Number.isSafeInteger(revision) || revision < 1 ||
    !Number.isSafeInteger(snapshot.snapshotAt) || snapshot.snapshotAt < 0) return { state: "INVALID" } as const;
  return { state: "READY", ...scope, geometry, routeId: snapshot.routeId, revision, snapshotAt: snapshot.snapshotAt } as const;
}

interface Stop {
  id: string;
  sequence: number;
  address: string;
  longitude: number | null;
  latitude: number | null;
  plannedArrivalTime: string | null;
}

export function projectStops(stops: readonly Stop[], actual: Readonly<Record<string, {
  arrivedAt?: number; departedAt?: number; completed?: boolean;
} | undefined>>, currentId?: string) {
  return [...stops].sort((a, b) => a.sequence - b.sequence).map(stop => {
    const position = [stop.longitude, stop.latitude];
    const progress = actual[stop.id];
    const status: "COMPLETED" | "CURRENT" | "REMAINING" = progress?.completed || progress?.departedAt !== undefined
      ? "COMPLETED" : currentId === stop.id ? "CURRENT" : "REMAINING";
    return {
      id: stop.id, sequence: stop.sequence, address: stop.address, plannedArrivalTime: stop.plannedArrivalTime,
      actualArrivalAt: progress?.arrivedAt, status, position: isPosition(position) ? position : null,
    };
  });
}

type LiveStop = Omit<Stop, "address" | "longitude" | "latitude"> & {
  address?: string; longitude?: number; latitude?: number;
  stopType: string; status: string; arrivedAt: string | null; departedAt: string | null;
};

export function projectLiveStops(stops: readonly LiveStop[], tripStatus: string, currentStopId?: string) {
  const actual = Object.fromEntries(stops.map(stop => [stop.id, {
    arrivedAt: stop.arrivedAt ? Date.parse(stop.arrivedAt) : undefined,
    completed: settled(stop),
  }]));
  const current = ["COMPLETED", "CANCELLED"].includes(tripStatus) ? undefined
    : stops.find(stop => stop.id === currentStopId) ?? operationalRoute(stops).find(stop => !actual[stop.id]?.completed);
  return projectStops(stops.map(stop => ({ ...stop, address: stop.address ?? "Điểm dừng",
    latitude: stop.latitude ?? null, longitude: stop.longitude ?? null })), actual, current?.id);
}

export function projectGps(scope: Scope | undefined, rows: readonly Row[], now: number) {
  if (!scope || !rows.length) return { state: "MISSING" } as const;
  const scoped = rows.filter(row => sameScope(scope, row.sample.scope));
  if (!scoped.length) return { state: "WRONG_SCOPE" } as const;
  const latest = scoped.reduce<Row | undefined>((best, row) =>
    validSample(row.sample, now) && (!best || row.sample.measuredAt > best.sample.measuredAt ||
      (row.sample.measuredAt === best.sample.measuredAt && row.sequence > best.sequence)) ? row : best, undefined);
  if (!latest) return { state: "INVALID" } as const;
  const { longitude, latitude, measuredAt, heading, accuracy } = latest.sample;
  const position: Position = [longitude, latitude];
  return {
    state: evaluateFreshness(measuredAt, now), position, measuredAt, accuracy, heading,
    delivery: latest.receivedAt === undefined ? "PENDING" : "SYNCED",
  } as const;
}

export function projectLiveGps(reading: { latitude: number; longitude: number; measuredAt: string; freshness: "FRESH" | "STALE" } | null, now: number): ReturnType<typeof projectGps> {
  if (!reading) return { state: "MISSING" };
  const position: Position = [reading.longitude, reading.latitude];
  if (!isPosition(position)) return { state: "INVALID" };
  const measuredAt = Date.parse(reading.measuredAt);
  const state = evaluateFreshness(measuredAt, now);
  if (state !== "FRESH" && state !== "STALE") return { state: "INVALID" };
  return { state: reading.freshness === "STALE" ? "STALE" : state, position, measuredAt,
    heading: null, accuracy: null, delivery: "SYNCED" };
}
