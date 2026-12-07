import { FixtureError, type DriverV2Repository, type Session, type StopCommand } from "../repository";
import { stopBlock, StopError, type StopTarget } from "../stop-execution/policy";
import { open, type Block, type Fingerprint, type QueueSession, type Receipt, type SealedCommand,
  type Transport, type WireCommand } from "./envelope";

type View = NonNullable<ReturnType<DriverV2Repository["readStopExecution"]>>;
const authPaused: Block = { kind: "AUTH", issue: "AUTH_EXPIRED" };
const denied: Block = { kind: "DENIED", issue: "NO_PERMISSION" };
const wrongScope: Block = { kind: "DENIED", issue: "WRONG_SCOPE" };
const versionConflict: Block = { kind: "CONFLICT", issue: "VERSION_CONFLICT" };
const planConflict: Block = { kind: "CONFLICT", issue: "PLAN_CONFLICT" };
const rejected: Block = { kind: "REJECTED", issue: "INVALID" };

function translate(command: WireCommand, session: Session): StopCommand {
  const target: StopTarget = { stopId: command.stopId, planRevision: command.planRevision };
  if ("taskId" in command) {
    target.taskId = command.taskId;
    target.packageId = command.packageId;
    target.allocationId = command.allocationId;
  }
  return { type: command.type === "HANDOVER_REPORT" ? "HANDOVER" : command.type, target, generation: session.generation,
    submissionId: command.key, assignmentId: command.assignmentId, tripId: command.tripId,
    expectedVersion: command.assignmentVersion, expectedTripVersion: command.tripVersion };
}

function classify(error: unknown): Block {
  if (error instanceof FixtureError) {
    switch (error.code) {
      case "SESSION_EXPIRED": return authPaused;
      case "FORBIDDEN": case "INVALID_ASSIGNMENT": return denied;
      case "NOT_FOUND": return wrongScope;
      case "STALE_VERSION": return versionConflict;
      case "OFFLINE": return { kind: "TEMPORARY", issue: "NETWORK" };
      case "UNCERTAIN": return { kind: "TEMPORARY", issue: "TIMEOUT" };
      default: return rejected;
    }
  }
  if (error instanceof StopError) {
    if (error.code === "PLAN_STALE" || error.code === "STOP_SEQUENCE") return planConflict;
    if (error.code === "COMMAND_UNCERTAIN") return versionConflict;
    return rejected;
  }
  return { kind: "TEMPORARY", issue: "UNKNOWN" };
}

/** Fixture authority is independent of a queue coordinator or its SQLite database. */
export function createFixtureQueueTransport(options: {
  repository: DriverV2Repository;
  // This resolver must authenticate the client and return the fixture authority's session.
  resolveActor: (client: QueueSession) => Session | undefined;
  digest: Fingerprint;
  publishedRevision?: (view: View) => number | undefined;
  loseResponse?: (command: WireCommand) => boolean;
}): Transport & { appliedCount(ownerId: string, key: string): number } {
  const ledger = new Map<string, { command: SealedCommand; receipt?: Receipt }>();
  const keyOf = (ownerId: string, key: string) => JSON.stringify([ownerId, key]);

  function scoped(client: QueueSession, command: WireCommand | SealedCommand) {
    const actor = options.resolveActor(client);
    if (!actor) return { block: authPaused };
    if (client.ownerId !== command.ownerId || actor.driverId !== client.ownerId) return { block: wrongScope };
    try {
      const view = options.repository.readStopExecution(actor, command.assignmentId);
      if (!view || view.scope.tripId !== command.tripId) return { block: wrongScope };
      return { actor, view };
    } catch (error) {
      return { block: classify(error) };
    }
  }

  function preflight(command: WireCommand, actor: Session, view: View) {
    const revision = options.publishedRevision ? options.publishedRevision(view) : view.revision;
    if (command.planRevision !== undefined && command.planRevision !== revision) return planConflict;
    if (view.completed || command.assignmentVersion !== view.scope.assignmentVersion ||
      command.tripVersion !== view.scope.tripVersion || view.pending) return versionConflict;
    const input = translate(command, actor);
    const block = stopBlock(view, input.type, input.target, input.type === "LOAD" || input.type === "UNLOAD",
      revision, view.trustedRevision);
    return block ? classify(new StopError(block)) : undefined;
  }

  return {
    async authorize(client, command, phase) {
      const { actor, view, block } = scoped(client, command);
      if (block || !actor || !view) return block ?? denied;
      return phase === "ENQUEUE" ? preflight(command, actor, view) : undefined;
    },
    async send(client, sealed) {
      let command: WireCommand;
      try { command = await open(sealed, options.digest); }
      catch { return rejected; }
      const { actor, view, block } = scoped(client, command);
      if (block || !actor || !view) return block ?? denied;
      const identity = keyOf(command.ownerId, command.key);
      const previous = ledger.get(identity);
      if (previous && (previous.command.wire !== sealed.wire || previous.command.fingerprint !== sealed.fingerprint)) return rejected;
      if (previous?.receipt) return { kind: "ACK", receipt: previous.receipt };
      if (previous) return { kind: "TEMPORARY", issue: "TRANSIENT" };
      const invalid = preflight(command, actor, view);
      if (invalid) return invalid;
      ledger.set(identity, { command: sealed });
      let result: Awaited<ReturnType<DriverV2Repository["submit"]>>;
      try { result = await options.repository.submit(actor, translate(command, actor)); }
      catch (error) {
        ledger.delete(identity);
        return classify(error);
      }
      const receipt: Receipt = { ownerId: command.ownerId, key: result.submissionId, tripId: result.tripId,
        assignmentId: result.assignmentId, fingerprint: sealed.fingerprint,
        assignmentVersion: result.assignmentVersion, tripVersion: result.tripVersion };
      ledger.set(identity, { command: sealed, receipt });
      return options.loseResponse?.(command) ? { kind: "TEMPORARY", issue: "TIMEOUT" } : { kind: "ACK", receipt };
    },
    appliedCount(ownerId, key) { return ledger.get(keyOf(ownerId, key))?.receipt ? 1 : 0; },
  };
}
