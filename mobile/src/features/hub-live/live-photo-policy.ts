import { photoBlock, type Purpose } from "./evidence-rights";
import type { LiveExecution, LiveTarget, LiveVersions, createDriverHubAdapter } from "./driver-adapter";
import type { PendingPhoto } from "./native-live-photo";
import { HubHttpError } from "./transport";

type Api = ReturnType<typeof createDriverHubAdapter>;
export async function readPhotoContext(api:Api, session:Parameters<Api["detail"]>[0], execution:LiveExecution, driverId:string) {
  const [detail,ready] = await Promise.all([api.detail(session,execution.tripId,driverId),api.proofReadiness(session,execution.tripId)]);
  if (detail.trip.version !== ready.expectedTripVersion || detail.assignment.version !== ready.expectedAssignmentVersion)
    throw new HubHttpError(409,"VERSION_CONFLICT");
  return {...detail,stops:detail.stops.map(stop=>({...stop,tasks:stop.tasks.map(task=>({...task,
    rights:ready.items.find(t=>t.stopId===stop.id && t.taskId===task.id && t.action===task.action &&
      t.packageId===task.package?.id && t.allocationId===task.allocation?.id)?.rights,
  }))}))};
}
type Draft = { uri: string; capturedAt: string };

export async function photoWireForSend({ purpose = "HANDOVER", replace = false, replacesId, pending, draft, execution, target, read, isCurrent, stage }: {
  purpose?: Purpose; replace?: boolean; replacesId?:string;
  pending: PendingPhoto | null;
  draft: Draft | undefined;
  execution: LiveExecution;
  target: LiveTarget;
  read(): Promise<Awaited<ReturnType<typeof readPhotoContext>>>;
  isCurrent(): boolean;
  stage(versions: LiveVersions, draft: Draft): Promise<PendingPhoto>;
}) {
  if (pending && ((pending.purpose ?? "HANDOVER") !== purpose || (purpose === "INCIDENT" && pending.replacesId))) {
    throw new HubHttpError(403, "PHOTO_SCOPE_CHANGED");
  }
  if (pending || !draft) return pending;

  const current = await read();
  if (!isCurrent()) return null;
  if (current.trip.id !== execution.tripId || current.assignment.id !== execution.assignmentId ||
      current.tracking?.id !== execution.id || Date.parse(current.tracking.expiresAt) <= Date.now()) {
    throw new HubHttpError(403, "TRACKING_SCOPE_DENIED");
  }
  const stop = current.stops.find(row => row.id === target.stopId);
  const task = stop?.tasks.find(row => row.id === target.taskId);
  if (!task || task.allocation?.id !== target.allocationId || task.allocation.packageId !== target.packageId ||
      (task.package && task.package.id !== target.packageId)) {
    throw new HubHttpError(404, "PACKAGE_TARGET_NOT_FOUND");
  }
  if (!["DISPATCHED", "IN_PROGRESS"].includes(current.trip.status) || current.assignment.status !== "ACCEPTED") {
    throw new HubHttpError(403, "TRACKING_SCOPE_DENIED");
  }
  if (purpose === "HANDOVER" && stop?.departedAt) throw new HubHttpError(409, "PACKAGE_HANDOVER_ALREADY_RECORDED");
  if (purpose === "HANDOVER" && task.rights?.handoverProofId !== replacesId) throw new HubHttpError(409,"ACTIVE_PROOF_CHANGED");
  if (photoBlock(task, purpose, replace)) throw new HubHttpError(409, "PHOTO_PERMISSION_CHANGED");
  return stage({ expectedTripVersion: current.trip.version, expectedAssignmentVersion: current.assignment.version }, draft);
}
