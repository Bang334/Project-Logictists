import { resolveStep, validatePlan, type Placement, type Plan } from "./geometry";
import type { PublishedPath, WeightBalance } from "./published-spatial";

export interface Scope {
  driverId: string;
  assignmentId: string;
  assignmentVersion: number;
  tripId: string;
  tripVersion: number;
}
export interface ManifestTask {
  id: string;
  visit?: number;
  sequence?: number;
  stopId: string;
  stop: string;
  action: "LOAD" | "UNLOAD";
  packageId: string;
}
export interface Parcel {
  id: string;
  code?: string;
  orderId: string;
  orderNumber?: string;
  weightG: number;
}
export interface PlannedPlacement extends Placement {
  id: string;
  supportedBy?: string;
}
export interface PlannedStep {
  id: string;
  placements: readonly PlannedPlacement[];
  taskIds: readonly string[];
  accessPaths?: readonly PublishedPath[];
  unloadPaths?: readonly PublishedPath[];
  weightBalance?: WeightBalance | null;
}
export interface LoadingPlan extends Plan {
  id: string;
  scope: Scope;
  publishedRevision: number;
  publishedVersion: number;
  steps: readonly PlannedStep[];
  parcels: readonly Parcel[];
  tasks: readonly ManifestTask[];
}
export type PlanError = "STALE" | "UNAVAILABLE" | "INVALID";
export class LoadingPlanError extends Error {
  constructor(readonly code: PlanError) { super(code); }
}

export function validateProjection(plan: LoadingPlan, scope: Scope, revision: number) {
  if (Object.keys(scope).some(key => plan.scope[key as keyof Scope] !== scope[key as keyof Scope])) {
    throw new LoadingPlanError("UNAVAILABLE");
  }
  if (plan.revision !== revision || plan.publishedRevision !== revision) throw new LoadingPlanError("STALE");
  try {
    if (!plan.id || !Number.isSafeInteger(plan.publishedVersion) || plan.publishedVersion < 1 || !plan.steps.length) {
      throw new Error("Invalid publication");
    }
    validatePlan(plan, { ...scope, revision });
    const parcels = new Map(plan.parcels.map(parcel => [parcel.id, parcel]));
    const tasks = new Map(plan.tasks.map(task => [task.id, task]));
    if (parcels.size !== plan.parcels.length || tasks.size !== plan.tasks.length ||
      plan.parcels.some(parcel => !parcel.id || !Number.isSafeInteger(parcel.weightG) || parcel.weightG < 0) ||
      plan.tasks.some(task => !task.id || !task.stopId || !parcels.has(task.packageId))) throw new Error("Invalid manifest");
    const placementIds = new Set<string>();
    const usedTasks = new Set<string>();
    for (const [index, step] of plan.steps.entries()) {
      const current = new Set(step.placements.map(placement => placement.packageId));
      const previous = new Set(plan.steps[index - 1]?.placements.map(placement => placement.packageId));
      for (const id of step.taskIds) {
        const task = tasks.get(id);
        if (!task || usedTasks.has(id) ||
          (task.action === "LOAD" ? !current.has(task.packageId) || previous.has(task.packageId) :
            current.has(task.packageId) || !previous.has(task.packageId))) throw new Error("Invalid step binding");
        usedTasks.add(id);
      }
      for (const placement of step.placements) {
        if (!placement.id || !parcels.has(placement.packageId) || placementIds.has(placement.id)) {
          throw new Error("Invalid placement binding");
        }
        placementIds.add(placement.id);
        if (placement.supportedBy) {
          const support = step.placements.find(box => box.packageId === placement.supportedBy);
          if (!support || support.originMm[2] + support.effectiveMm[2] !== placement.originMm[2] ||
            ![0, 1].every(axis =>
              support.originMm[axis] < placement.originMm[axis] + placement.effectiveMm[axis] &&
              placement.originMm[axis] < support.originMm[axis] + support.effectiveMm[axis])) {
            throw new Error("Invalid support reference");
          }
        }
      }
    }
    return plan;
  } catch {
    throw new LoadingPlanError("INVALID");
  }
}
export function loadStep(plan: LoadingPlan, stepId: string) {
  const step = plan.steps.find(candidate => candidate.id === stepId);
  const scene = resolveStep(plan, plan, stepId);
  if (!step || !scene) throw new LoadingPlanError("INVALID");
  const current = new Set(step.placements.map(box => box.packageId));
  return {
    step, scene,
    tasks: step.taskIds.map(id => plan.tasks.find(task => task.id === id)).filter(task => task !== undefined),
    totalM3: scene.boxes.reduce((volume, box) => {
      const [l, w, h] = box.effectiveCm;
      return volume + l * w * h;
    }, 0) / 1_000_000,
    totalKg: plan.parcels.reduce((grams, parcel) => grams + (current.has(parcel.id) ? parcel.weightG : 0), 0) / 1000,
  };
}
// The live adapter preserves the verified published unload_sequence in unloadPaths.
export function canonicalUnload(plan: LoadingPlan, index: number) {
  const step = plan.steps[index];
  const paths = step?.unloadPaths;
  const previous = plan.steps[index - 1];
  if (!paths?.length || !previous?.placements.length) return null;
  const tasks = plan.tasks.filter(t => step.taskIds.includes(t.id) && t.action === "UNLOAD");
  const byPackage = new Map(tasks.map(t => [t.packageId, t]));
  if (byPackage.size !== tasks.length || paths.length !== tasks.length) return null;
  const ordered: ManifestTask[] = [];
  for (const path of paths) {
    const task = byPackage.get(path.packageId);
    if (!task || !path.isClear || path.blockerPackageIds.length ||
        !previous.placements.some(box => box.packageId === path.packageId) ||
        step.placements.some(box => box.packageId === path.packageId)) return null;
    ordered.push(task);
    byPackage.delete(path.packageId);
  }
  return { paths, tasks: ordered };
}

export function sequenceFor(plan: LoadingPlan, action: ManifestTask["action"], live = true) {
  return plan.steps.flatMap((step, index) => {
    const manifest = plan.tasks.filter(task => step.taskIds.includes(task.id) && task.action === action);
    if (!manifest.length) return [];
    const tasks = action === "UNLOAD" && live ? canonicalUnload(plan, index)?.tasks ?? [] : manifest;
    return [{ step, number: index + 1, tasks }];
  });
}

export function stepGuide(plan: LoadingPlan, index: number) {
  const step = plan.steps[index];
  const tasks = step.taskIds.map(id => plan.tasks.find(t => t.id === id)).filter(t => t !== undefined);
  const unload = canonicalUnload(plan, index);
  return { loads: tasks.filter(t => t.action === "LOAD"), unloads: unload?.tasks ?? [],
    unavailable: tasks.some(t => t.action === "UNLOAD") && !unload };
}

export function packageSteps(plan: LoadingPlan, packageId: string) {
  const tasks = new Map(plan.tasks.filter(t => t.packageId === packageId).map(t => [t.id, t]));
  return plan.steps.flatMap((step, index) => step.taskIds.flatMap(id => {
    const task = tasks.get(id);
    if (!task) return [];
    const position = task.action === "UNLOAD" ? canonicalUnload(plan, index)?.tasks.findIndex(t => t.id === id) : undefined;
    return [{ task, index, position }];
  }));
}

export function unloadPreview(plan: LoadingPlan, stepIndex: number, completed: number) {
  const previous = plan.steps[stepIndex - 1];
  const paths = canonicalUnload(plan, stepIndex)?.paths;
  if (!paths) return null;
  const count = Math.max(0, Math.min(completed, paths.length));
  const removed = new Set(paths.slice(0, count).map(path => path.packageId));
  const scene = loadStep(plan, previous.id).scene;
  return { count, paths, current: paths[count], scene: { ...scene, boxes: scene.boxes.filter(box => !removed.has(box.packageId)) } };
}
