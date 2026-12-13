import { groupVisits } from "../visits";
import { choices, ensure, integer, list, object, text } from "../../hub-live/checks";
import type { createDriverHubAdapter } from "../../hub-live/driver-adapter";
import type { Vector } from "./geometry";
import { validateProjection, type LoadingPlan, type ManifestTask, type Parcel, type PlannedPlacement } from "./model";
import { readAccessPaths, readUnloadPaths, readWeightBalance } from "./published-spatial";

type Detail = Awaited<ReturnType<ReturnType<typeof createDriverHubAdapter>["detail"]>>;

export function projectPublishedPlan(value: unknown, detail: Detail): LoadingPlan | null {
  const envelope = object(value);
  ensure(envelope.tripId === detail.trip.id, "WRONG_PLAN_SCOPE");
  if (envelope.plan === null) return null;
  const raw = object(envelope.plan);
  const revision = integer(raw.revision, 1);
  const publishedVersion = integer(raw.sourceTripVersion, 1) + 1;
  ensure(publishedVersion <= detail.trip.version && detail.assignment.status !== "REJECTED", "WRONG_PLAN_SCOPE");
  const dimensions = object(raw.cargoBay);
  ensure(dimensions.doorPosition === "REAR", "UNKNOWN_PLAN_ORIENTATION");
  const vehicleMm: Vector = [integer(dimensions.lengthMm, 1), integer(dimensions.widthMm, 1), integer(dimensions.heightMm, 1)];
  const scope = { driverId: detail.assignment.driverId, assignmentId: detail.assignment.id,
    assignmentVersion: detail.assignment.version, tripId: detail.trip.id, tripVersion: detail.trip.version };
  const visits = new Map(groupVisits(detail.stops).flatMap((v,i) => v.stops.map(s => [s.id,i+1] as const)));
  const all = new Map(detail.stops.flatMap(stop => stop.tasks.map(task => [task.id, { stop, task }] as const)));
  const parcels = new Map<string, Parcel>();
  const parcelDimensions = new Map<string, Vector>();
  for (const { task } of all.values()) {
    const pkg = task.package;
    if (!pkg || !task.order || pkg.weightG === null || !/^\d+$/.test(pkg.weightG)) continue;
    const size: Vector = [integer(pkg.lengthMm, 1), integer(pkg.widthMm, 1), integer(pkg.heightMm, 1)];
    const prior = parcels.get(pkg.id);
    if (prior) ensure(prior.orderId === task.order.id && size.every((side, i) => side === parcelDimensions.get(pkg.id)?.[i]),
      "PACKAGE_PLAN_CONFLICT");
    else {
      parcels.set(pkg.id, { id: pkg.id, code: pkg.code, orderId: task.order.id, orderNumber: task.order.orderNumber,
        weightG: integer(Number(pkg.weightG)) });
      parcelDimensions.set(pkg.id, size);
    }
  }
  const tasks = new Map<string, ManifestTask>();
  let previous = -1;
  let previousPlacements: readonly PlannedPlacement[] | undefined;
  const steps = list(raw.steps, value => {
    const row = object(value);
    const sequence = integer(row.stepNumber);
    ensure(sequence > previous, "INVALID_PLAN_SEQUENCE");
    const id = String(sequence);
    const taskIds = list(row.taskIds, value => {
      const taskId = text(value);
      const instance = all.get(taskId), pkg = instance?.task.package;
      ensure(instance && pkg && parcels.has(pkg.id) && !tasks.has(taskId), "INVALID_PLAN_TASK");
      tasks.set(taskId, { id: taskId, packageId: pkg.id, action: instance.task.action,
        visit: visits.get(instance.stop.id), sequence: instance.stop.sequence, stopId: instance.stop.id, stop: instance.stop.address ?? "Điểm " + instance.stop.sequence });
      return taskId;
    });
    const placements = list(row.placements, value => {
      const box = object(value);
      const packageId = text(box.packageId), originalMm = parcelDimensions.get(packageId);
      ensure(originalMm, "MISSING_PLACEMENT_PACKAGE");
      return { id: id + "/" + packageId, packageId, originalMm,
        effectiveMm: [integer(box.effectiveLengthMm, 1), integer(box.effectiveWidthMm, 1), integer(box.effectiveHeightMm, 1)] as Vector,
        originMm: [integer(box.xMm), integer(box.yMm), integer(box.zMm)] as Vector,
        orientation: choices(box.orientation, ["ALIGNED_0", "ROTATED_90"] as const),
        supportedBy: box.supportPackageId === null ? undefined : text(box.supportPackageId) };
    });
    const unloadIds = new Set(taskIds.flatMap(taskId => {
      const task = tasks.get(taskId);
      return task?.action === "UNLOAD" ? [task.packageId] : [];
    }));
    const accessPaths = readAccessPaths(row.accessPaths, placements, vehicleMm);
    const unloadPaths = readUnloadPaths(row.unloadPaths, sequence === previous + 1 ? previousPlacements : undefined,
      placements, unloadIds, vehicleMm);
    previous = sequence;
    previousPlacements = placements;
    return { id, placements, taskIds, accessPaths, unloadPaths, weightBalance: readWeightBalance(row.weightBalance, vehicleMm) };
  });
  return validateProjection({ id: text(raw.id), ...scope, scope, revision, publishedRevision: revision, publishedVersion, vehicleMm,
    steps, parcels: [...parcels.values()], tasks: [...tasks.values()] }, scope, revision);
}
