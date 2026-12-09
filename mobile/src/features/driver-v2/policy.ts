import type { AssignmentDetail } from "../../contracts";

export type Assignment = {
  ownerId: string;
  active: boolean;
  detail: AssignmentDetail;
};

export type Trip = {
  id: string;
  status: AssignmentDetail["trip"]["status"];
  version: number;
  published: boolean;
  actualStart: string | null;
  executionAssignmentId: string | null;
  startWindow: { opensAt: number; closesAt: number };
  eligibility: "VERIFIED" | "UNKNOWN";
};

export type CommandType = "ACCEPT" | "REJECT" | "START";
export type Failure = "SESSION_EXPIRED" | "NOT_FOUND" | "FORBIDDEN" | "INVALID_ASSIGNMENT" |
  "INVALID_STATE" | "STALE_VERSION" | "KEY_CONFLICT" | "OFFLINE" | "INVALID_INPUT" |
  "TOO_EARLY" | "WINDOW_CLOSED" | "ELIGIBILITY_UNKNOWN" | "ACTOR_CONFLICT" | "UNCERTAIN";

export function executionAuthority(assignment: Assignment, trip: Trip, assignments: readonly Assignment[]): Failure | null {
  if (!assignment.active || assignment.detail.role !== "PRIMARY") return "FORBIDDEN";
  const primaries = assignments.filter(item => item.active && item.detail.trip.id === trip.id && item.detail.role === "PRIMARY");
  if (!trip.published || primaries.length !== 1 || primaries[0].detail.id !== assignment.detail.id) {
    return "INVALID_ASSIGNMENT";
  }
  return null;
}

export function startBlock(assignment: Assignment, trip: Trip, all: readonly Assignment[],
  now: number, online: boolean): Failure | null {
  const authority = executionAuthority(assignment, trip, all);
  if (authority) return authority;
  if (assignment.detail.status !== "ACCEPTED" || trip.status !== "DISPATCHED") return "INVALID_STATE";
  if (!online) return "OFFLINE";
  if (trip.executionAssignmentId || trip.actualStart) return "ACTOR_CONFLICT";
  if (trip.eligibility !== "VERIFIED") return "ELIGIBILITY_UNKNOWN";
  if (now < trip.startWindow.opensAt) return "TOO_EARLY";
  if (now > trip.startWindow.closesAt) return "WINDOW_CLOSED";
  return null;
}

export function executionView(assignment: Assignment, trip: Trip, all: readonly Assignment[],
  now: number, online: boolean) {
  const authority = executionAuthority(assignment, trip, all);
  const canEnterExecution = !authority && assignment.detail.status === "ACCEPTED" &&
    trip.status === "IN_PROGRESS" && Boolean(trip.actualStart) && trip.executionAssignmentId === assignment.detail.id;
  const canRespond = !authority && assignment.detail.status === "ASSIGNED" && trip.status === "DISPATCHED";
  const block = startBlock(assignment, trip, all, now, online);
  return {
    stage: canEnterExecution ? "IN_PROGRESS" : assignment.detail.status === "ACCEPTED"
      ? block ? "PRE_TRIP" : "START_ELIGIBLE" : assignment.detail.status,
    authority, canRespond, canEnterExecution, startBlock: block,
  } as const;
}
