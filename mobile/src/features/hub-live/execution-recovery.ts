import type { CommandScope, LiveCommandRow, LiveCommandStore } from "./command-journal";
import { HubHttpError, type Wire } from "./transport";

export type ExecutionKind = "START" | "FINISH";
type Versions = { expectedTripVersion: number; expectedAssignmentVersion: number };
type Intent = Versions & { kind: ExecutionKind; key: string; executionId: string | null; authBinding: string | null };
export type ExecutionWire = Readonly<Intent & CommandScope & Wire>;

export function executionWire(scope: CommandScope, intent: Intent): ExecutionWire {
  const { kind, key, expectedTripVersion, expectedAssignmentVersion, executionId, authBinding } = intent;
  if (!/^[a-zA-Z0-9_-]{16,100}$/.test(key) || !Number.isSafeInteger(expectedTripVersion) || expectedTripVersion < 1 ||
      !Number.isSafeInteger(expectedAssignmentVersion) || expectedAssignmentVersion < 1 ||
      (kind === "START" && (executionId !== null || !authBinding || !/^[a-f0-9]{64}$/.test(authBinding))) ||
      (kind === "FINISH" && (authBinding !== null || (executionId !== null && !executionId)))) throw new Error("INVALID_EXECUTION_WIRE");
  const trip = encodeURIComponent(scope.tripId);
  const path = kind === "START" ? `/hub/driver/assignments/${trip}/${encodeURIComponent(scope.assignmentId)}/explicit-start` :
    `/hub/trips/${trip}/finish`;
  const body = kind === "START" ? JSON.stringify({ expectedTripVersion, expectedAssignmentVersion }) : JSON.stringify({ version: expectedTripVersion });
  return Object.freeze({ ...scope, kind, key, executionId, authBinding, expectedTripVersion, expectedAssignmentVersion, method: "POST", path, body });
}

type Recovery = {
  store: LiveCommandStore;
  kind: ExecutionKind;
  authBinding: string | null;
  fingerprint(value: string): Promise<string>;
  verifyCurrent(scope: CommandScope): Promise<Versions>;
  request(wire: ExecutionWire): Promise<unknown>;
  isCurrent(): boolean;
  now(): number;
};
const inFlight = new Set<string>();

export async function sendLiveExecution(scope: CommandScope, command: ExecutionWire | LiveCommandRow, deps: Recovery) {
  const lock = JSON.stringify([scope.authority, scope.ownerId, scope.driverId, scope.tripId, scope.assignmentId, deps.kind]);
  if (inFlight.has(lock)) throw new Error("LIVE_COMMAND_IN_FLIGHT");
  inFlight.add(lock);
  const assertCurrent = () => { if (!deps.isCurrent()) throw new HubHttpError(401, "SESSION_EXPIRED"); };
  try {
    assertCurrent();
    const stored = "wire" in command;
    const serialized = stored ? command.wire : JSON.stringify(command);
    const parsed: ExecutionWire = JSON.parse(serialized);
    const wire = executionWire(scope, parsed);
    const digest = await deps.fingerprint(serialized);
    if (parsed.kind !== deps.kind || serialized !== JSON.stringify(wire) || (stored && (command.key !== wire.key || command.fingerprint !== digest))) {
      throw new Error("LIVE_COMMAND_WIRE_CHANGED");
    }
    const versions = await deps.verifyCurrent(scope);
    assertCurrent();
    if (wire.kind === "START" && wire.authBinding !== deps.authBinding) {
      // Start hashes the auth session on the server. Replaying after a new login cannot recover that receipt.
      throw new HubHttpError(409, "START_SESSION_CHANGED");
    }
    let row = await deps.store.persist(scope, wire, digest, deps.now());
    assertCurrent();
    if (row.state === "NEVER_SENT" && (versions.expectedTripVersion !== wire.expectedTripVersion ||
        versions.expectedAssignmentVersion !== wire.expectedAssignmentVersion)) {
      await deps.store.settle(scope, row, "CONFLICT", null, deps.now());
      throw new HubHttpError(409, "VERSION_CONFLICT");
    }
    row = await deps.store.begin(scope, row, deps.now());
    assertCurrent();
    let receipt: unknown;
    try { receipt = await deps.request(wire); }
    catch (error) {
      if (deps.isCurrent() && error instanceof HubHttpError) {
        if (error.status === 409 || (wire.kind === "START" && error.status === 404 && error.code === "ASSIGNMENT_NOT_FOUND")) await deps.store.settle(scope, row, "CONFLICT", null, deps.now());
        else if (error.status === 400) await deps.store.settle(scope, row, "REJECTED", null, deps.now());
      }
      throw error;
    }
    assertCurrent();
    await deps.store.settle(scope, row, "CONFIRMED", JSON.stringify(receipt), deps.now());
  } finally { inFlight.delete(lock); }
}
