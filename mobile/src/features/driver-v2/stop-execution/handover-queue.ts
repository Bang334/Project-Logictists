import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { QueueCoordinator } from "../offline-queue/coordinator";
import { open, type QueueSession, type Transport } from "../offline-queue/envelope";
import { openDriverQueue } from "../offline-queue/native-store";
import { FixtureError, type DriverV2Repository, type Session } from "../repository";
import { stopBlock, StopError, type StopTarget } from "./policy";

export async function connectHandoverQueue(repository: DriverV2Repository, session: Session, assignmentId: string,
  isCurrent: () => boolean) {
  const actor: QueueSession = { ownerId: session.driverId, generation: session.generation };
  const digest = (wire: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, wire);
  const store = await openDriverQueue();
  const transport: Transport = {
    async authorize(_actor, wire, phase) {
      if (!isCurrent() || wire.ownerId !== session.driverId) return { kind: "AUTH", issue: "AUTH_EXPIRED" };
      const view = repository.readStopExecution(session, assignmentId);
      if (!view || view.scope.tripId !== wire.tripId || wire.assignmentId !== assignmentId || wire.type !== "HANDOVER_REPORT") {
        return { kind: "DENIED", issue: "WRONG_SCOPE" };
      }
      if (phase === "ENQUEUE" && (view.pending || view.scope.tripVersion !== wire.tripVersion ||
        stopBlock(view, "HANDOVER", wire, false, view.revision, view.trustedRevision, view.blockingIncident))) {
        return { kind: "CONFLICT", issue: "VERSION_CONFLICT" };
      }
    },
    async send(_actor, sealed) {
      const wire = await open(sealed, digest);
      if (wire.type !== "HANDOVER_REPORT") return { kind: "REJECTED", issue: "INVALID" };
      try {
        const response = await repository.submit(session, { type: "HANDOVER", target: {
          stopId: wire.stopId, taskId: wire.taskId, packageId: wire.packageId, allocationId: wire.allocationId,
          planRevision: wire.planRevision,
        }, assignmentId, tripId: wire.tripId, expectedVersion: wire.assignmentVersion, expectedTripVersion: wire.tripVersion,
        generation: session.generation, submissionId: wire.key });
        return { kind: "ACK", receipt: { ownerId: actor.ownerId, assignmentId: response.assignmentId, tripId: response.tripId,
          key: response.submissionId, assignmentVersion: response.assignmentVersion, tripVersion: response.tripVersion,
          fingerprint: sealed.fingerprint } };
      } catch (error) {
        if (error instanceof FixtureError) {
          if (error.code === "SESSION_EXPIRED") return { kind: "AUTH", issue: "AUTH_EXPIRED" };
          if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") return { kind: "DENIED", issue: "NO_PERMISSION" };
          if (error.code === "STALE_VERSION" || error.code === "KEY_CONFLICT") return { kind: "CONFLICT", issue: "VERSION_CONFLICT" };
        }
        if (error instanceof StopError) return { kind: "REJECTED", issue: "INVALID" };
        return { kind: "TEMPORARY", issue: "NETWORK" };
      }
    },
  };
  const queue = new QueueCoordinator(store, transport, digest, Date.now, isCurrent,
    command => command.assignmentId === assignmentId && command.key.startsWith("dv7-handover-"));
  queue.activate(actor);
  const entries = () => queue.entries(actor);
  return {
    entries,
    dispose: () => queue.deactivate(actor),
    async send(target?: StopTarget) {
      if (target && !(await entries()).some(row => row.status !== "CONFIRMED")) {
        const view = repository.readStopExecution(session, assignmentId);
        if (!view || !target.taskId || !target.packageId || !target.allocationId || !target.planRevision) throw new Error("WRONG_SCOPE");
        await queue.enqueue(actor, { type: "HANDOVER_REPORT", schema: 1, ownerId: actor.ownerId,
          key: "dv7-handover-" + randomUUID(), assignmentId, tripId: view.scope.tripId,
          assignmentVersion: view.scope.assignmentVersion, tripVersion: view.scope.tripVersion, createdAt: Date.now(),
          stopId: target.stopId, taskId: target.taskId, packageId: target.packageId,
          allocationId: target.allocationId, planRevision: target.planRevision });
      }
      await queue.sync(actor, true);
      return (await entries()).find(row => row.status !== "CONFIRMED");
    },
  };
}
