import type { LiveExecution, LiveTarget, LiveVersions, createDriverHubAdapter } from "./driver-adapter";
import type { PendingPhoto } from "./native-live-photo";
import { HubHttpError } from "./transport";

type Detail = Awaited<ReturnType<ReturnType<typeof createDriverHubAdapter>["detail"]>>;
type Draft = { uri: string; capturedAt: string };

export async function photoWireForSend({ pending, draft, execution, target, read, isCurrent, stage }: {
  pending: PendingPhoto | null;
  draft: Draft | undefined;
  execution: LiveExecution;
  target: LiveTarget;
  read(): Promise<Detail>;
  isCurrent(): boolean;
  stage(versions: LiveVersions, draft: Draft): Promise<PendingPhoto>;
}) {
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
  if (stop?.departedAt) throw new HubHttpError(409, "PACKAGE_HANDOVER_ALREADY_RECORDED");
  return stage({ expectedTripVersion: current.trip.version, expectedAssignmentVersion: current.assignment.version }, draft);
}
