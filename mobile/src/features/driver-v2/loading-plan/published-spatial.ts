import { choices, ensure, integer, list, object, text, unique } from "../../hub-live/checks";
import type { Vector } from "./geometry";
import type { PlannedPlacement } from "./model";

export type PublishedPath = {
  packageId: string;
  isClear: boolean;
  pointsMm: readonly Vector[];
  blockerPackageIds: readonly string[];
};

const statuses = ["EMPTY", "BALANCED", "MODERATE", "IMBALANCED"] as const;
const bounded = (value: unknown, limit: number) => {
  if (value == null || typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > limit) return null;
  return value;
};

export function readWeightBalance(value: unknown, vehicleMm: Vector) {
  try {
    const row = object(value);
    return {
      status: choices(row.status, statuses), cgXMm: bounded(row.cgXMm, vehicleMm[0]),
      cgYMm: bounded(row.cgYMm, vehicleMm[1]), totalWeightKg: bounded(row.totalWeightKg, Number.MAX_SAFE_INTEGER),
      lateralImbalancePercent: bounded(row.lateralImbalancePercent, 100),
      longitudinalImbalancePercent: bounded(row.longitudinalImbalancePercent, 100),
    };
  } catch {
    return null;
  }
}
export type WeightBalance = NonNullable<ReturnType<typeof readWeightBalance>>;

function readPath(value: unknown, placements: ReadonlyMap<string, PlannedPlacement>, vehicleMm: Vector): PublishedPath {
  const row = object(value);
  const packageId = text(row.packageId);
  const placement = placements.get(packageId);
  ensure(placement && typeof row.isClear === "boolean", "INVALID_PATH_PACKAGE");
  const blockerPackageIds = unique(list(row.blockerPackageIds, text), id => id);
  ensure(blockerPackageIds.every(id => id !== packageId && placements.has(id)), "INVALID_PATH_BLOCKER");
  const pointsMm = list(row.points, (input): Vector => {
    const point = object(input);
    return [integer(point.xMm, 0, vehicleMm[0] - placement.effectiveMm[0]),
      integer(point.yMm, 0, vehicleMm[1] - placement.effectiveMm[1]),
      integer(point.zMm, 0, vehicleMm[2] - placement.effectiveMm[2])];
  });
  ensure(!row.isClear || (pointsMm.length > 0 && !blockerPackageIds.length), "INVALID_CLEAR_PATH");
  if (pointsMm.length > 0) {
    ensure(pointsMm[0].every((point, index) => point === placement.originMm[index]), "PATH_ANCHOR_MISMATCH");
  }
  return { packageId, isClear: row.isClear, pointsMm, blockerPackageIds };
}

export function readAccessPaths(value: unknown, placements: readonly PlannedPlacement[], vehicleMm: Vector) {
  if (!Array.isArray(value)) return [];
  const aboard = new Map(placements.map(row => [row.packageId, row]));
  const result = new Map<string, PublishedPath | null>();
  for (const row of value) {
    try {
      const path = readPath(row, aboard, vehicleMm);
      result.set(path.packageId, result.has(path.packageId) ? null : path);
    } catch {
      // Path data is optional. Keep valid placements and other packages' paths.
    }
  }
  return [...result.values()].filter(path => path !== null);
}

export function readUnloadPaths(value: unknown, before: readonly PlannedPlacement[] | undefined,
  after: readonly PlannedPlacement[], unloading: ReadonlySet<string>, vehicleMm: Vector) {
  if (!Array.isArray(value) || !before?.length || value.length !== unloading.size || !unloading.size) return [];
  const aboard = new Map(before.map(row => [row.packageId, row]));
  const retained = new Set(after.map(row => row.packageId));
  if ([...aboard.keys()].some(id => !retained.has(id) && !unloading.has(id))) return [];
  try {
    return value.map(row => {
      const path = readPath(row, aboard, vehicleMm);
      ensure(path.isClear && unloading.has(path.packageId) && !retained.has(path.packageId) &&
        ![...aboard.values()].some(placement => placement.supportedBy === path.packageId), "INVALID_UNLOAD_ORDER");
      aboard.delete(path.packageId);
      return path;
    });
  } catch {
    return [];
  }
}
