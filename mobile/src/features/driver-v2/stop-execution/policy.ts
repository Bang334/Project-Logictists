export type StopAction = "ARRIVE" | "PICKUP" | "LOAD" | "UNLOAD" | "HANDOVER" | "DEPART" | "COMPLETE";
export type ExecutionFailure = "STOP_SEQUENCE" | "NOT_ARRIVED" | "TASK_SCOPE" | "TASK_STATE" |
  "SOURCE_RECEIPT_REQUIRED" | "PLAN_STALE" | "TASKS_PENDING" | "ACCEPTANCE_PENDING" |
  "CUSTODY_UNRESOLVED" | "PROOF_REQUIRED" | "TRIP_INCOMPLETE" | "COMMAND_UNCERTAIN" | "INCIDENT_BLOCKING";
export class StopError extends Error {
  constructor(readonly code: ExecutionFailure) { super(code); }
}

export interface StopTarget {
  stopId: string;
  taskId?: string;
  packageId?: string;
  allocationId?: string;
  planRevision?: number;
}
export type WarehouseOutcome = "ACCEPTED" | "DAMAGED_ACCEPTED" | "REJECTED" | "MISSING" |
  "DAMAGED_HELD" | "WRONG_HUB" | "UNKNOWN";
export interface ScheduledStop {
  readonly id: string;
  readonly address: string;
  readonly sequence: number;
  readonly kind: "ORIGIN" | "INTERMEDIATE" | "DESTINATION";
}
export interface AssignedTask {
  readonly id: string;
  readonly stopId: string;
  readonly packageId: string;
  readonly allocationId: string;
  readonly action: "LOAD" | "UNLOAD";
}
interface WarehouseReceipt {
  readonly packageId: string;
  readonly hubId: string;
  readonly actor: string;
  readonly receivedAt: number;
}
export interface ExecutionPlan {
  readonly stops: readonly ScheduledStop[];
  readonly tasks: readonly AssignedTask[];
  readonly receipts: readonly WarehouseReceipt[];
  readonly outcomes: Readonly<Record<string, WarehouseOutcome | undefined>>;
  readonly evidencePolicy: "WAREHOUSE_RECEIPT_FIXTURE" | "PHOTO_REQUIRED" | "DV7_PHOTO_REQUIRED";
}
interface Handover {
  readonly sessionId: string;
  readonly assignmentId: string;
  readonly tripId: string;
  readonly stopId: string;
  readonly taskId: string;
  readonly packageId: string;
  readonly driverId: string;
  readonly at: number;
}
interface ParcelState {
  readonly pickupAt?: number;
  readonly loadedAt?: number;
  readonly unloadedAt?: number;
  readonly handover?: Handover;
}
interface StopState {
  readonly arrivedAt?: number;
  readonly departedAt?: number;
}
export interface ActualExecution {
  readonly completedAt?: number;
  readonly stops: Readonly<Record<string, StopState | undefined>>;
  readonly parcels: Readonly<Record<string, ParcelState | undefined>>;
}
export const initialExecution: ActualExecution = { stops: {}, parcels: {} };

export type Custody = "DESTINATION_HUB" | "DRIVER_AT_HUB" | "VEHICLE" | "DRIVER_AT_ORIGIN" | "ORIGIN_HUB" | "UNKNOWN";

interface Acceptance {
  readonly outcome: WarehouseOutcome;
  readonly hubId: string;
  readonly actor?: string;
  readonly at: number;
  readonly delivered: boolean;
}
export function projectExecution(plan: ExecutionPlan, actual: ActualExecution, now: number, hasPhoto: (task: AssignedTask) => boolean = () => false) {
  const stops = plan.stops.map(stop => ({ ...stop, actual: actual.stops[stop.id] ?? {} }));
  const current = stops.find(stop => stop.actual.departedAt === undefined);
  const tasks = plan.tasks.map(task => {
    const parcel = actual.parcels[task.packageId] ?? {};
    const receipt = plan.receipts.find(record => record.packageId === task.packageId &&
      record.hubId === plan.stops[0]?.id && record.receivedAt <= now && record.actor);
    const report = parcel.handover;
    const configuredOutcome = plan.outcomes[task.packageId];
    // The independent warehouse fixture feed becomes observable after the configured delay.
    // The driver's mutation writes only the report. It never writes these warehouse projections.
    const availableAt = report && report.at + (task.packageId === "P-A" ? 4000 : 12000);
    let acceptance: Acceptance | undefined;
    const proofReady = plan.evidencePolicy !== "DV7_PHOTO_REQUIRED" || hasPhoto(task);
    if (task.action === "UNLOAD" && proofReady && report && configuredOutcome && availableAt !== undefined && now >= availableAt) {
      const hubId = configuredOutcome === "WRONG_HUB" ? "DV3-FOREIGN-HUB" : report.stopId;
      const outcome = hubId === task.stopId ? configuredOutcome : "WRONG_HUB";
      acceptance = { outcome, hubId, at: availableAt,
        actor: outcome === "UNKNOWN" ? undefined : "Nhân viên kho QA",
        delivered: outcome === "ACCEPTED" || outcome === "DAMAGED_ACCEPTED" };
    }
    const custody: Custody = acceptance?.delivered || acceptance?.outcome === "DAMAGED_HELD" ? "DESTINATION_HUB" :
      acceptance?.outcome === "MISSING" || acceptance?.outcome === "UNKNOWN" ? "UNKNOWN" :
        parcel.unloadedAt !== undefined ? "DRIVER_AT_HUB" :
          parcel.loadedAt !== undefined ? "VEHICLE" : parcel.pickupAt !== undefined ? "DRIVER_AT_ORIGIN" :
            receipt ? "ORIGIN_HUB" : "UNKNOWN";
    return { ...task, parcel, receipt, acceptance, custody, proofReady };
  });
  return { stops, current, tasks, evidencePolicy: plan.evidencePolicy };
}
type Projection = ReturnType<typeof projectExecution>;

export function stopBlock(view: Projection, type: StopAction, target: StopTarget,
  dependsOnPlan: boolean, currentRevision: number | undefined, trustedRevision: number | undefined, blockingIncident = false): ExecutionFailure | null {
  const { current, stops, tasks, evidencePolicy } = view;
  if (type === "COMPLETE") {
    if (current || target.stopId !== stops.at(-1)?.id || stops.at(-1)?.kind !== "DESTINATION") return "TRIP_INCOMPLETE";
    if (tasks.some(task => task.action === "UNLOAD" && !task.acceptance?.delivered)) return "CUSTODY_UNRESOLVED";
    if (blockingIncident) return "INCIDENT_BLOCKING";
    if (evidencePolicy === "PHOTO_REQUIRED" ||
      tasks.some(task => task.action === "UNLOAD" && !task.proofReady) ||
      tasks.filter(task => task.action === "UNLOAD").some(task => !task.acceptance?.actor)) return "PROOF_REQUIRED";
    return null;
  }
  if (!current || target.stopId !== current.id) return "STOP_SEQUENCE";
  if (type === "ARRIVE") return current.actual.arrivedAt === undefined ? null : "TASK_STATE";
  if (current.actual.arrivedAt === undefined) return "NOT_ARRIVED";
  if (type === "DEPART") {
    const scoped = tasks.filter(task => task.stopId === target.stopId);
    if (scoped.some(task => task.action === "LOAD" ? task.parcel.loadedAt === undefined : !task.parcel.handover)) return "TASKS_PENDING";
    if (scoped.some(task => task.acceptance && !task.acceptance.delivered)) return "CUSTODY_UNRESOLVED";
    if (scoped.some(task => task.action === "UNLOAD" && !task.acceptance?.delivered)) return "ACCEPTANCE_PENDING";
    return null;
  }
  const task = tasks.find(row => row.id === target.taskId && row.stopId === target.stopId &&
    row.packageId === target.packageId && row.allocationId === target.allocationId);
  if (!task || ((type === "PICKUP" || type === "LOAD") ? task.action !== "LOAD" : task.action !== "UNLOAD")) {
    return "TASK_SCOPE";
  }
  if (dependsOnPlan &&
    (currentRevision === undefined || target.planRevision !== currentRevision || trustedRevision !== currentRevision)) return "PLAN_STALE";
  const parcel = task.parcel;
  switch (type) {
    case "PICKUP": return !task.receipt ? "SOURCE_RECEIPT_REQUIRED" : parcel.pickupAt !== undefined ? "TASK_STATE" : null;
    case "LOAD": return parcel.pickupAt === undefined || parcel.loadedAt !== undefined ? "TASK_STATE" : null;
    case "UNLOAD": return parcel.loadedAt === undefined || parcel.unloadedAt !== undefined ? "TASK_STATE" : null;
    case "HANDOVER": return parcel.unloadedAt === undefined || parcel.handover ? "TASK_STATE" :
      !task.proofReady ? "PROOF_REQUIRED" : null;
  }
}

export function applyStop(actual: ActualExecution, type: StopAction, target: StopTarget, at: number,
  scope: { assignmentId: string; tripId: string; driverId: string }): ActualExecution {
  if (type === "COMPLETE") return { ...actual, completedAt: at };
  if (type === "ARRIVE" || type === "DEPART") {
    const field = type === "ARRIVE" ? { arrivedAt: at } : { departedAt: at };
    return { ...actual, stops: { ...actual.stops, [target.stopId]: { ...actual.stops[target.stopId], ...field } } };
  }
  const { packageId, taskId, stopId } = target;
  if (!packageId || !taskId) throw new StopError("TASK_SCOPE");
  const change = {
    PICKUP: { pickupAt: at }, LOAD: { loadedAt: at }, UNLOAD: { unloadedAt: at },
    HANDOVER: { handover: { assignmentId: scope.assignmentId, tripId: scope.tripId, driverId: scope.driverId, sessionId: scope.tripId + "/" + stopId + "/handover", stopId, taskId, packageId, at } },
  }[type];
  return { ...actual, parcels: { ...actual.parcels, [packageId]: { ...actual.parcels[packageId], ...change } } };
}
