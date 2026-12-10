import type { DriverV2Repository, Session } from "../repository";
import type { Eligibility } from "./lifecycle";

export function isForegroundTrackingRoute(pathname: string, assignmentId: string) {
  return pathname === `/driver-v2/execution/${assignmentId}` || pathname === `/driver-v2/map/${assignmentId}`;
}

export function trackingEligibility(repository: DriverV2Repository, session: Session,
  assignmentId: string): Eligibility | undefined {
  try {
    const view = repository.read(session, assignmentId);
    const { detail, authority } = { detail: view.detail, authority: view.policy.authority };
    const { trip } = detail;
    if (!view.actualStart || authority || detail.role !== "PRIMARY") return;
    const execution = trip.status === "IN_PROGRESS" && !view.pendingStart;
    const stopView = execution ? repository.readStopExecution(session, assignmentId) : null;
    return {
      active: execution && view.policy.canEnterExecution,
      primaryCount: 1, actor: "PRIMARY", accepted: detail.status === "ACCEPTED",
      start: view.pendingStart ? "UNCERTAIN" : "CONFIRMED",
      complete: trip.status === "COMPLETED" ? "CONFIRMED" : stopView?.pending?.type === "COMPLETE" ? "UNCERTAIN" : "NONE",
      scope: { ownerId: session.driverId, assignmentId, tripId: trip.id,
        executionId: assignmentId + "-" + Date.parse(view.actualStart), generation: session.generation },
      versions: { assignmentVersion: detail.version, tripVersion: trip.version },
      expiresAt: session.expiresAt,
    };
  } catch { return undefined; }
}
