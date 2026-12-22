import { assignmentWire, confirmAssignment, type ScopedAssignmentWire } from "./driver-adapter";
import type { CommandScope, LiveCommandRow, LiveCommandStore } from "./command-journal";
import { HubHttpError } from "./transport";

type Versions = { expectedAssignmentVersion: number; expectedTripVersion: number };
type Confirmation = ReturnType<typeof confirmAssignment>;
type RecoveryDependencies = {
  store: LiveCommandStore;
  fingerprint(bytes: string): Promise<string>;
  verifyCurrent(scope: CommandScope): Promise<Versions>;
  request(command: ScopedAssignmentWire): Promise<Confirmation>;
  isCurrent(): boolean;
  now(): number;
};
const inFlight = new Set<string>();

function decode(wire: string, scope: CommandScope): ScopedAssignmentWire {
  const parsed: ScopedAssignmentWire = JSON.parse(wire);
  if (parsed.ownerId !== scope.ownerId || parsed.driverId !== scope.driverId || parsed.tripId !== scope.tripId ||
      parsed.assignmentId !== scope.assignmentId || !/^[a-zA-Z0-9_-]{16,100}$/.test(parsed.key) ||
      !Number.isSafeInteger(parsed.expectedAssignmentVersion) || parsed.expectedAssignmentVersion < 1 ||
      !Number.isSafeInteger(parsed.expectedTripVersion) || parsed.expectedTripVersion < 1 ||
      (parsed.decision !== "ACCEPT" && parsed.decision !== "REJECT")) throw new Error("WRONG_LIVE_COMMAND_SCOPE");
  const body = JSON.parse(parsed.body);
  const canonical = assignmentWire({ ownerId: scope.ownerId, driverId: scope.driverId, assignmentId: scope.assignmentId,
    tripId: scope.tripId, key: parsed.key, expectedAssignmentVersion: parsed.expectedAssignmentVersion,
    expectedTripVersion: parsed.expectedTripVersion, decision: parsed.decision,
    ...(typeof body.reason === "string" ? { reason: body.reason } : {}) });
  if (parsed.method !== canonical.method || parsed.path !== canonical.path || parsed.body !== canonical.body) {
    throw new Error("LIVE_COMMAND_WIRE_CHANGED");
  }
  return Object.freeze(parsed);
}

// v27: only reconcile an existing attempted response, never create an assignment decision.
export async function replayLegacyResponse(scope: CommandScope, row: LiveCommandRow, deps: RecoveryDependencies) {
  const pending = await deps.store.pending(scope);
  if (!pending || pending.state !== "SENT_UNCERTAIN" || pending.key !== row.key ||
      pending.revision !== row.revision || pending.wire !== row.wire || pending.fingerprint !== row.fingerprint) {
    throw new Error("LIVE_COMMAND_REVIEW_REQUIRED");
  }
  return sendLiveAssignment(scope, pending, deps);
}

export async function sendLiveAssignment(scope: CommandScope, command: ScopedAssignmentWire | LiveCommandRow, dependencies: RecoveryDependencies) {
  const { store, fingerprint, verifyCurrent, request, isCurrent, now } = dependencies;
  const identity = JSON.stringify([scope.authority, scope.ownerId, scope.driverId, scope.tripId, scope.assignmentId]);
  if (inFlight.has(identity)) throw new Error("LIVE_COMMAND_IN_FLIGHT");
  inFlight.add(identity);
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error("LIVE_SESSION_CHANGED");
  };
  try {
    assertCurrent();
    const serialized = "wire" in command ? command.wire : JSON.stringify(command);
    const wire = decode(serialized, scope);
    const digest = await fingerprint(serialized);
    if ("wire" in command && (command.key !== wire.key || command.fingerprint !== digest)) {
      throw new Error("LIVE_COMMAND_WIRE_CHANGED");
    }
    const versions = await verifyCurrent(scope);
    assertCurrent();
    let row = await store.persist(scope, wire, digest, now());
    assertCurrent();
    // A previously attempted command may legitimately have committed with the original version.
    // Only the server's exact replay receipt can confirm it.
    if (row.state === "NEVER_SENT" &&
        (versions.expectedAssignmentVersion !== wire.expectedAssignmentVersion || versions.expectedTripVersion !== wire.expectedTripVersion)) {
      await store.settle(scope, row, "CONFLICT", null, now());
      throw new HubHttpError(409, "VERSION_CONFLICT");
    }
    row = await store.begin(scope, row, now());
    assertCurrent();
    let result: Confirmation;
    try {
      result = await request(wire);
    } catch (error) {
      if (isCurrent() && error instanceof HubHttpError) {
        if (error.status === 409 && error.code === "VERSION_CONFLICT") await store.settle(scope, row, "CONFLICT", null, now());
        else if (error.status === 400 || (error.status === 409 && ["IDEMPOTENCY_CONFLICT", "ASSIGNMENT_RESPONSE_DISABLED"].includes(error.code))) {
          await store.settle(scope, row, "REJECTED", null, now());
        }
      }
      throw error;
    }
    assertCurrent();
    await store.settle(scope, row, "CONFIRMED", JSON.stringify(result), now());
    return result;
  } finally {
    inFlight.delete(identity);
  }
}
