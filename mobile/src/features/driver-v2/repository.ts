import { detailSchema } from "../../contracts";
import { driverFixture, fixtureProfile } from "./fixtures";
import { executionAuthority, executionView, startBlock } from "./policy";
import type { CommandType, Failure } from "./policy";
import { loadingFixture } from "./loading-plan/fixture";
import { LoadingPlanError, validateProjection, type Scope } from "./loading-plan/model";
import type { Access } from "./evidence/persistence";
import { createFixtureEvidenceAuthority } from "./evidence/fixture-authority";
import { EvidenceError, scopeKey, targetKey, type EvidenceScope, type HandoverTarget,
  type EvidenceReceipt, type TransferIdentity } from "./evidence/model";
import { createFixtureIncidents, validIncidentReceipt, type IncidentReceipt, type IncidentRequest } from "./incidents/fixture-authority";
import { publishedRouteFixture } from "./map/fixture";
import { projectRoute, projectStops } from "./map/model";

import { executionFixture } from "./stop-execution/fixture";
import { applyStop, initialExecution, projectExecution, stopBlock, StopError,
  type ActualExecution, type AssignedTask, type StopAction, type StopTarget } from "./stop-execution/policy";

export class FixtureError extends Error {
  constructor(readonly code: Failure) { super(code); }
}

export type Session = Readonly<{ driverId: string; expiresAt: number; generation: number }>;
type Envelope = Readonly<{
  assignmentId: string; tripId: string; submissionId: string;
  expectedVersion: number; expectedTripVersion: number;
}>;
export type Command = Envelope & Readonly<{ type: CommandType; reason?: string }>;
export type StopCommand = Envelope & Readonly<{ type: StopAction; target: StopTarget; generation: number }>;
export type Receipt = Readonly<{
  submissionId: string; assignmentId: string; tripId: string; assignmentVersion: number;
  tripVersion: number; actualStart: string | null; occurredAt?: number;
}>;

const evidenceTarget = (task: AssignedTask): HandoverTarget => ({ stopId: task.stopId, taskId: task.id,
  packageId: task.packageId, allocationId: task.allocationId });

export const httpEvidenceAssignment = (id: string) =>
  /^dv1-asgn-plan-dv3-evidence(?:-damage|-held|-wrong-hub)?$/.test(id);

type Fixture = ReturnType<typeof driverFixture>;
export type ExecutionSnapshot = {
  assignments: Fixture["assignments"]; trips: Fixture["trips"];
  actuals: [string, ActualExecution][];
  receipts: [string, { fingerprint: string; receipt: Receipt }][];
};
export type HttpProjection = ExecutionSnapshot & { incidents?: IncidentReceipt[]; proofs?: EvidenceReceipt[]; revision?: number };
type ExecutionRemote = {
  submit: (input: Command | StopCommand) => Promise<{ receipt: Receipt; snapshot: HttpProjection }>;
  projection: () => Promise<HttpProjection>;
  incident: (input: IncidentRequest) => Promise<{ receipt: IncidentReceipt; snapshot: HttpProjection }>;
};
async function fixtureDigest(bytes: Uint8Array) {
  const { digest, CryptoDigestAlgorithm } = await import("expo-crypto");
  const hash = await digest(CryptoDigestAlgorithm.SHA256, Uint8Array.from(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createDriverV2Repository({
  now = Date.now, seedTime = now(), deliver = () => Promise.resolve(), evidenceDigest = fixtureDigest,
  activeHttpProof, httpEvidenceFor, remote,
}: { now?: () => number; seedTime?: number; deliver?: () => Promise<void>; evidenceDigest?: typeof fixtureDigest;
  activeHttpProof?: (scope: EvidenceScope, target: HandoverTarget) => boolean;
  httpEvidenceFor?: (scope: EvidenceScope, target: HandoverTarget) => EvidenceReceipt[];
  remote?: ExecutionRemote } = {}) {
  const { assignments, trips } = driverFixture(seedTime);
  const sessions = new Map<Session, { online: boolean; loseStart: boolean; loseStop: boolean }>();
  const actuals = new Map<string, ActualExecution>();
  const unconfirmedStarts = new Map<string, Command>();
  const pendingStops = new Map<string, StopCommand>();
  const receipts = new Map<string, { fingerprint: string; receipt: Receipt }>();
  const refreshedPlans = new Set<string>();
  const evidence = createFixtureEvidenceAuthority(now, evidenceDigest);
  const incidents = createFixtureIncidents(now);
  const reconciled = new Map<string, EvidenceReceipt>();
  let publishedProofs: EvidenceReceipt[] = [];
  let projectionRevision = 0;
  let generation = 0;
  let submissions = 0;

  function sessionRecord(session: Session) {
    const current = sessions.get(session);
    if (!current || now() >= session.expiresAt) {
      sessions.delete(session);
      throw new FixtureError("SESSION_EXPIRED");
    }
    return current;
  }

  function authorizedTrip(assignment: (typeof assignments)[number]) {
    const trip = trips.find(row => row.id === assignment.detail.trip.id);
    return trip && !executionAuthority(assignment, trip, assignments) ? trip : undefined;
  }

  function resolve(session: Session, id: string) {
    const current = sessionRecord(session);
    const assignment = assignments.find(row => row.detail.id === id && row.ownerId === session.driverId);
    const trip = assignment && authorizedTrip(assignment);
    if (!assignment || !trip) throw new FixtureError("NOT_FOUND");
    return { current, assignment, trip };
  }

  function read(session: Session, id: string) {
    const { assignment, trip, current } = resolve(session, id);
    return {
      detail: detailSchema.parse({ ...assignment.detail,
        trip: { ...assignment.detail.trip, status: trip.status, version: trip.version } }),
      actualStart: trip.actualStart,
      eligibility: trip.eligibility,
      window: { ...trip.startWindow },
      online: current.online,
      now: now(),
      pendingStart: unconfirmedStarts.get(trip.id),
      policy: executionView(assignment, trip, assignments, now(), current.online),
    };
  }

  function loadingScope(session: Session, assignmentId: string, tripId?: string) {
    const { assignment, trip } = resolve(session, assignmentId);
    if ((trip.status !== "DISPATCHED" && trip.status !== "IN_PROGRESS") ||
      (assignment.detail.status !== "ASSIGNED" && assignment.detail.status !== "ACCEPTED") ||
      (tripId !== undefined && tripId !== trip.id)) throw new FixtureError("NOT_FOUND");
    return { driverId: session.driverId, assignmentId, tripId: trip.id,
      assignmentVersion: assignment.detail.version, tripVersion: trip.version } satisfies Scope;
  }

  function stopView(session: Session, id: string) {
    const { current, assignment, trip } = resolve(session, id);
    if (executionAuthority(assignment, trip, assignments) || assignment.detail.status !== "ACCEPTED" ||
      trip.executionAssignmentId !== id || !trip.actualStart || unconfirmedStarts.has(trip.id) ||
      (trip.status !== "IN_PROGRESS" && trip.status !== "COMPLETED")) throw new FixtureError("FORBIDDEN");
    const suffix = trip.id.slice("DV1-TRIP-".length);
    const plan = executionFixture(assignment.detail, suffix, seedTime);
    if (!plan) return null;
    const scope = { driverId: session.driverId, assignmentId: id, assignmentVersion: assignment.detail.version,
      tripId: trip.id, tripVersion: trip.version };
    const loadPlan = loadingFixture(suffix, scope, refreshedPlans.has(id));
    const actual = actuals.get(trip.id) ?? initialExecution;
    const evidenceScope = { ownerId: session.driverId, assignmentId: id, tripId: trip.id, executionId: trip.actualStart };
    const projection = projectExecution(plan, actual, now(), task => {
      const target = evidenceTarget(task);
      if (activeHttpProof) return activeHttpProof(evidenceScope, target);
      if (!remote) return evidence.activeFor(evidenceScope, target).some(row => row.type === "PHOTO");
      const confirmed = reconciled.get(JSON.stringify([scopeKey(evidenceScope), targetKey(target)]));
      return publishedProofs.some(row => row.type === "PHOTO" && scopeKey(row.scope) === scopeKey(evidenceScope) &&
        targetKey(row.target) === targetKey(target) &&
        (row.evidenceId === confirmed?.evidenceId || actual.parcels[task.packageId]?.handover));
    });
    const blockingIncident = projection.evidencePolicy === "DV7_PHOTO_REQUIRED" && incidents.list(evidenceScope).some(row => {
      const target = row.target;
      if (row.type === "OTHER") return false;
      return row.type !== "DAMAGED_PACKAGE" || target.kind !== "PACKAGE" ||
        !projection.tasks.some(task => targetKey(evidenceTarget(task)) === targetKey(target) &&
          task.acceptance?.outcome === "DAMAGED_ACCEPTED" && task.acceptance.actor);
    });
    return { ...projection, actual, scope, evidenceScope, blockingIncident, online: current.online,
      completed: trip.status === "COMPLETED", pending: pendingStops.get(trip.id),
      revision: loadPlan?.publishedRevision, trustedRevision: loadPlan?.plan.revision };
  }

  function evidenceView(session: Session, scope: EvidenceScope) {
    const view = stopView(session, scope.assignmentId);
    if (!view || view.evidencePolicy !== "DV7_PHOTO_REQUIRED" ||
      scopeKey(view.evidenceScope) !== scopeKey(scope)) throw new EvidenceError("SCOPE");
    return view;
  }

  function writeEvidenceView(session: Session, scope: EvidenceScope, expectedVersion: number, replay: boolean) {
    const view = evidenceView(session, scope);
    if (!view.online) throw new FixtureError("OFFLINE");
    if (!replay && (view.completed || view.scope.tripVersion !== expectedVersion)) throw new EvidenceError("STALE");
    return view;
  }

  function requireEvidenceTask(view: NonNullable<ReturnType<typeof stopView>>, target: HandoverTarget) {
    const task = view.tasks.find(item => item.action === "UNLOAD" && targetKey(evidenceTarget(item)) === targetKey(target));
    if (!task) throw new EvidenceError("SCOPE");
    return task;
  }

  function restoreHttpExecution(snapshot: HttpProjection) {
    if (remote && snapshot.revision !== undefined) {
      if (snapshot.revision <= projectionRevision) return;
      projectionRevision = snapshot.revision;
    }
    for (const entry of snapshot.assignments) {
      if (!httpEvidenceAssignment(entry.detail.id)) continue;
      const local = assignments.find(row => row.detail.id === entry.detail.id);
      if (!local) throw new FixtureError("NOT_FOUND");
      Object.assign(local, entry);
    }
    for (const entry of snapshot.trips) {
      if (!httpEvidenceAssignment(entry.id.replace("DV1-TRIP-", "dv1-asgn-"))) continue;
      const local = trips.find(row => row.id === entry.id);
      if (!local) throw new FixtureError("NOT_FOUND");
      Object.assign(local, entry);
    }
    for (const [id, execution] of snapshot.actuals) actuals.set(id, execution);
    if (!remote) for (const [key, value] of snapshot.receipts) receipts.set(key, value);
    if (snapshot.incidents) incidents.restore(snapshot.incidents);
    if (remote && snapshot.proofs) publishedProofs = snapshot.proofs;
  }

  return {
    restoreHttpExecution,
    httpSnapshot(): HttpProjection {
      const scoped = assignments.filter(row => httpEvidenceAssignment(row.detail.id));
      const ids = new Set(scoped.map(row => row.detail.trip.id));
      return { assignments: scoped, trips: trips.filter(row => ids.has(row.id)),
        actuals: [...actuals].filter(([id]) => ids.has(id)),
        receipts: [...receipts].filter(([, row]) => ids.has(row.receipt.tripId)),
        incidents: incidents.snapshot().filter(row => ids.has(row.scope.tripId)) };
    },
    async refreshHttpExecution(session: Session, assignmentId: string) {
      resolve(session, assignmentId);
      if (!remote || !httpEvidenceAssignment(assignmentId)) return;
      const snapshot = await remote.projection();
      resolve(session, assignmentId);
      restoreHttpExecution(snapshot);
    },
    activeEvidenceFor(session: Session, scope: EvidenceScope, target: HandoverTarget) {
      requireEvidenceTask(evidenceView(session, scope), target);
      return (remote ? publishedProofs.filter(row => scopeKey(row.scope) === scopeKey(scope) && targetKey(row.target) === targetKey(target))
        : httpEvidenceFor?.(scope, target) ?? evidence.activeFor(scope, target))
        .filter(row => row.type === "PHOTO");
    },
    authorizeHttpEvidence(session: Session, request: TransferIdentity, replay: boolean) {
      const view = writeEvidenceView(session, request.scope, request.expectedTripVersion, replay);
      const task = requireEvidenceTask(view, request.target);
      if (!httpEvidenceAssignment(request.scope.assignmentId) || request.type !== "PHOTO" ||
        task.parcel.unloadedAt === undefined || request.capturedAt < task.parcel.unloadedAt ||
        (!replay && view.current?.id !== task.stopId)) throw new EvidenceError("SCOPE");
    },
    reconcileHttpProof(session: Session, receipt: EvidenceReceipt, eligible: boolean) {
      const view = evidenceView(session, receipt.scope);
      const task = requireEvidenceTask(view, receipt.target);
      if (!remote || receipt.type !== "PHOTO" || view.current?.id !== task.stopId || task.parcel.unloadedAt === undefined) return;
      const key = JSON.stringify([scopeKey(receipt.scope), targetKey(receipt.target)]);
      if (eligible) {
        reconciled.set(key, receipt);
        publishedProofs = [...publishedProofs.filter(row => row.evidenceId !== receipt.replacesId && row.evidenceId !== receipt.evidenceId), receipt];
      } else {
        publishedProofs = publishedProofs.filter(row => row.evidenceId !== receipt.evidenceId);
        if (reconciled.get(key)?.evidenceId === receipt.evidenceId) reconciled.delete(key);
      }
    },
    evidenceTasks(session: Session, assignmentId: string) {
      const { assignment, trip } = resolve(session, assignmentId);
      if (!["ASSIGNED", "ACCEPTED"].includes(assignment.detail.status) ||
        !["DISPATCHED", "IN_PROGRESS", "COMPLETED"].includes(trip.status)) return [];
      const plan = executionFixture(assignment.detail, trip.id.slice("DV1-TRIP-".length), seedTime);
      if (plan?.evidencePolicy !== "DV7_PHOTO_REQUIRED") return [];
      return plan.tasks.filter(task => task.action === "UNLOAD").map(task => ({
        ...evidenceTarget(task), address: plan.stops.find(stop => stop.id === task.stopId)?.address ?? task.stopId,
      }));
    },
    localEvidenceAccess(session: Session, assignmentId: string, taskId: string): Access {
      const target = this.evidenceTasks(session, assignmentId).find(task => task.taskId === taskId);
      if (!target) throw new EvidenceError("SCOPE");
      const { trip, assignment } = resolve(session, assignmentId);
      const { stopId, packageId, allocationId } = target;
      const access = { ownerId: session.driverId, assignmentId, tripId: trip.id,
        target: { taskId, stopId, packageId, allocationId } };
      if (trip.status !== "IN_PROGRESS" || assignment.detail.status !== "ACCEPTED" ||
        unconfirmedStarts.has(trip.id)) return access;
      const view = stopView(session, assignmentId);
      const task = view?.tasks.find(item => item.id === taskId);
      const unloadedAt = task?.parcel.unloadedAt;
      if (!view || view.current?.id !== target.stopId || unloadedAt === undefined) return access;
      return { ...access, live: { scope: view.evidenceScope, tripVersion: trip.version, unloadedAt } };
    },
    async uploadFixtureEvidence(session: Session, request: TransferIdentity, bytes: Uint8Array) {
      if (remote) throw new EvidenceError("SCOPE");
      return evidence.confirm(request, bytes, (req, replay) => {
        const view = writeEvidenceView(session, req.scope, req.expectedTripVersion, replay);
        const task = requireEvidenceTask(view, req.target);
        if (!replay && (task.parcel.unloadedAt === undefined || view.current?.id !== task.stopId ||
          req.capturedAt < task.parcel.unloadedAt)) throw new EvidenceError("SCOPE");
      });
    },
    async readFixtureEvidence(session: Session, scope: EvidenceScope, target: HandoverTarget) {
      const expectedScope = { ...scope }, expectedTarget = { ...target };
      requireEvidenceTask(evidenceView(session, expectedScope), expectedTarget);
      await deliver();
      requireEvidenceTask(evidenceView(session, expectedScope), expectedTarget);
      return evidence.activeFor(expectedScope, expectedTarget);
    },
    reportFixtureIncident(session: Session, request: IncidentRequest) {
      if (remote) throw new EvidenceError("SCOPE");
      return incidents.report(request, (req, replay) => {
        const view = writeEvidenceView(session, req.scope, req.expectedTripVersion, replay);
        const target = req.target;
        if (target.kind !== "TRIP" && !view.stops.some(stop => stop.id === target.stopId)) throw new EvidenceError("SCOPE");
        const task = target.kind === "PACKAGE"
          ? view.tasks.find(item => targetKey(evidenceTarget(item)) === targetKey(target)) : undefined;
        if (target.kind === "PACKAGE" && !task) throw new EvidenceError("SCOPE");
        if (!replay && req.evidenceIds?.some(id => target.kind !== "PACKAGE" ||
          !(httpEvidenceFor?.(req.scope, target) ?? evidence.activeFor(req.scope, target)).some(row => row.evidenceId === id))) {
          throw new EvidenceError("SCOPE");
        }
        return task?.custody;
      });
    },
    listFixtureIncidents(session: Session, scope: EvidenceScope) {
      evidenceView(session, scope);
      return incidents.list(scope);
    },
    async submitIncident(session: Session, request: IncidentRequest) {
      evidenceView(session, request.scope);
      if (!remote) return this.reportFixtureIncident(session, request);
      const { receipt, snapshot } = await remote.incident(request);
      evidenceView(session, request.scope);
      if (!validIncidentReceipt(request, receipt)) throw new EvidenceError("RECEIPT_MISMATCH");
      restoreHttpExecution(snapshot);
      return receipt;
    },
    readMap(session: Session, assignmentId: string) {
      const { assignment, trip } = resolve(session, assignmentId);
      if (!["ASSIGNED", "ACCEPTED"].includes(assignment.detail.status) ||
        !["DISPATCHED", "IN_PROGRESS", "COMPLETED"].includes(trip.status)) throw new FixtureError("NOT_FOUND");
      const scope = { assignmentId, tripId: trip.id, tripVersion: trip.version };
      const { revision, snapshot } = publishedRouteFixture(scope, seedTime, now());
      const execution = (trip.status === "IN_PROGRESS" || trip.status === "COMPLETED") &&
        trip.executionAssignmentId === assignmentId && !unconfirmedStarts.has(trip.id) ? stopView(session, assignmentId) : null;
      const stops = assignment.detail.trip.stops.map(stop =>
        trip.id === "DV1-TRIP-plan-dv3-no-receipt" && stop.sequence === 2
          ? { ...stop, latitude: null, longitude: null } : stop);
      return { ...scope, tripNumber: assignment.detail.trip.tripNumber, revision,
        route: projectRoute(scope, snapshot, revision),
        stops: projectStops(stops, execution ? execution.actual.stops : {}, execution ? execution.current?.id : undefined) };
    },
    readStopExecution: stopView,
    async readLoadingPlan(session: Session, assignmentId: string, { refresh = false, tripId }: {
      refresh?: boolean; tripId?: string;
    } = {}) {
      const scope = loadingScope(session, assignmentId, tripId);
      const view = loadingFixture(scope.tripId.slice("DV1-TRIP-".length), scope, refresh || refreshedPlans.has(assignmentId));
      await deliver();
      const current = loadingScope(session, assignmentId, tripId);
      if (current.assignmentVersion !== scope.assignmentVersion || current.tripVersion !== scope.tripVersion) {
        throw new LoadingPlanError("STALE");
      }
      if (!view) return null;
      const plan = validateProjection(view.plan, current, view.publishedRevision);
      if (refresh) refreshedPlans.add(assignmentId);
      return plan;
    },
    signIn(username: string): Session {
      if (!__DEV__) throw new FixtureError("FORBIDDEN");
      const accounts: Record<string, string> = {
        "dv1.qa": "driver-a", "dv1.uncertain": "driver-a", "dv1.offline": "driver-a",
        "dv1.expired": "driver-a", "dv1.other": "driver-b", "dv3.uncertain": "driver-a",
        // Negative QA accounts provide no eligible assignments.
        "dv1.relief": "driver-relief", "dv1.secondary": "driver-secondary", "dv1.unknown-role": "driver-unknown",
      };
      if (!Object.prototype.hasOwnProperty.call(accounts, username)) throw new FixtureError("FORBIDDEN");
      const session = Object.freeze({ driverId: accounts[username], generation: ++generation,
        expiresAt: now() + (username === "dv1.expired" ? 12_000 : 1_800_000) });
      sessions.set(session, { online: username !== "dv1.offline", loseStart: username === "dv1.uncertain",
        loseStop: username === "dv3.uncertain" });
      return session;
    },
    signOut(session: Session) { sessions.delete(session); },
    profile(session: Session) { sessionRecord(session); return fixtureProfile(session.driverId); },
    read,
    canAccessAssignment(session: Session, id: string, tripId?: string) {
      try {
        const { trip } = resolve(session, id);
        return tripId === undefined || trip.id === tripId;
      } catch (error) {
        if (error instanceof FixtureError) return false;
        throw error;
      }
    },
    nextSubmissionId(session: Session) {
      sessionRecord(session);
      return "dv1-command-" + ++submissions;
    },
    list(session: Session, page = 1) {
      sessionRecord(session);
      const owned = assignments.filter(row => row.ownerId === session.driverId && authorizedTrip(row));
      const limit = 8;
      return { total: owned.length, page, limit, data: owned.slice((page - 1) * limit, page * limit).map(row => {
        const { detail } = read(session, row.detail.id);
        const { stops, ...trip } = detail.trip;
        return { ...detail, trip: { ...trip, start: stops[0] ?? null, end: stops.at(-1) ?? null } };
      }) };
    },
    readExecution(session: Session, id: string) {
      const view = read(session, id);
      if (view.pendingStart || (!view.policy.canEnterExecution && !stopView(session, id))) {
        throw new FixtureError("FORBIDDEN");
      }
      return view;
    },
    async submit(session: Session, command: Command | StopCommand): Promise<Receipt> {
      const input = "target" in command ? { ...command, target: { ...command.target } } : { ...command };
      const { current, assignment, trip } = resolve(session, input.assignmentId);
      const authority = executionAuthority(assignment, trip, assignments);
      if (authority) throw new FixtureError(authority);
      if (input.tripId !== trip.id) throw new FixtureError("NOT_FOUND");
      if (!current.online) throw new FixtureError("OFFLINE");
      if (remote) {
        if (!httpEvidenceAssignment(input.assignmentId)) throw new FixtureError("FORBIDDEN");
        try {
          const { receipt, snapshot } = await remote.submit(input);
          sessionRecord(session);
          restoreHttpExecution(snapshot);
          pendingStops.delete(trip.id);
          return receipt;
        } catch (error) {
          if ("target" in input && error instanceof FixtureError && error.code === "UNCERTAIN") pendingStops.set(trip.id, input);
          throw error;
        }
      }
      if (!input.submissionId?.trim() || ("target" in input ?
        !["ARRIVE", "PICKUP", "LOAD", "UNLOAD", "HANDOVER", "DEPART", "COMPLETE"].includes(input.type) :
        !["ACCEPT", "REJECT", "START"].includes(input.type) ||
        (input.type === "REJECT" ? !input.reason?.trim() || input.reason.length > 250 : input.reason !== undefined))) {
        throw new FixtureError("INVALID_INPUT");
      }
      const key = JSON.stringify([session.driverId, input.submissionId]);
      const fingerprint = JSON.stringify([input.assignmentId, input.tripId, input.type, input.expectedVersion,
        input.expectedTripVersion, "target" in input ? [activeHttpProof ? null : input.generation, input.target.stopId,
          input.target.taskId, input.target.packageId, input.target.allocationId, input.target.planRevision] : input.reason ?? null]);
      const previous = receipts.get(key);
      if (previous && previous.fingerprint !== fingerprint) throw new FixtureError("KEY_CONFLICT");
      const view = "target" in input ? stopView(session, input.assignmentId) : null;
      if ("target" in input && !view) throw new FixtureError("INVALID_STATE");
      if (view?.pending && view.pending.submissionId !== input.submissionId) throw new StopError("COMMAND_UNCERTAIN");
      let receipt = previous?.receipt;
      if (!receipt) {
        if ("target" in input && input.generation !== session.generation) throw new FixtureError("SESSION_EXPIRED");
        if (assignment.detail.version !== input.expectedVersion || trip.version !== input.expectedTripVersion) {
          throw new FixtureError("STALE_VERSION");
        }
        const acceptedAt = now();
        if ("target" in input) {
          if (!view || view.completed) throw new FixtureError("INVALID_STATE");
          const block = stopBlock(view, input.type, input.target, input.type === "LOAD" || input.type === "UNLOAD",
            view.revision, view.trustedRevision, view.blockingIncident);
          if (block) throw new StopError(block);
          actuals.set(trip.id, applyStop(view.actual, input.type, input.target, acceptedAt, view.scope));
          if (input.type === "COMPLETE") trip.status = "COMPLETED";
        } else if (input.type === "START") {
          const block = startBlock(assignment, trip, assignments, acceptedAt, current.online);
          if (block) throw new FixtureError(block);
          trip.status = "IN_PROGRESS";
          trip.executionAssignmentId = assignment.detail.id;
          trip.actualStart = new Date(acceptedAt).toISOString();
          unconfirmedStarts.set(trip.id, input);
        } else {
          if (assignment.detail.status !== "ASSIGNED" || trip.status !== "DISPATCHED") throw new FixtureError("INVALID_STATE");
          assignment.detail.status = input.type === "ACCEPT" ? "ACCEPTED" : "REJECTED";
          assignment.detail.respondedAt = new Date(acceptedAt).toISOString();
          assignment.detail.rejectionReason = input.reason?.trim() ?? null;
        }
        assignment.detail.version++;
        trip.version++;
        receipt = Object.freeze({
          submissionId: input.submissionId, assignmentId: input.assignmentId, tripId: trip.id,
          assignmentVersion: assignment.detail.version, tripVersion: trip.version, actualStart: trip.actualStart,
          ...("target" in input ? { occurredAt: acceptedAt } : {}),
        });
        receipts.set(key, { fingerprint, receipt });
      }
      const lostStart = !previous && input.type === "START" && current.loseStart;
      const lostStop = !previous && input.type === "ARRIVE" && "target" in input && current.loseStop;
      if (lostStart) current.loseStart = false;
      if (lostStop && "target" in input) {
        current.loseStop = false;
        pendingStops.set(trip.id, input);
      }
      // Apply and receipt lookup are synchronous in the fixture process.
      await deliver();
      const latest = resolve(session, input.assignmentId);
      if (executionAuthority(latest.assignment, latest.trip, assignments)) throw new FixtureError("FORBIDDEN");
      if (lostStart || lostStop) throw new FixtureError("UNCERTAIN");
      if (input.type === "START") unconfirmedStarts.delete(trip.id);
      if (view?.pending?.submissionId === input.submissionId) pendingStops.delete(trip.id);
      return receipt;
    },
    // QA setup only. Never called by the screen or linked to a backend endpoint.
    reassignBeforeStart(id: string, newOwner: string) {
      const assignment = assignments.find(row => row.detail.id === id);
      const trip = assignment && trips.find(row => row.id === assignment.detail.trip.id);
      if (!assignment || !trip || trip.status !== "DISPATCHED" || executionAuthority(assignment, trip, assignments)) {
        throw new FixtureError("INVALID_STATE");
      }
      assignment.active = false;
      assignment.detail.version++;
      trip.version++;
      const detail = { ...assignment.detail, id: id + "-replacement-" + trip.version, status: "ASSIGNED" as const,
        respondedAt: null, rejectionReason: null, version: 1 };
      assignments.push({ ownerId: newOwner, active: true, detail });
      return detail.id;
    },
  };
}

export type DriverV2Repository = ReturnType<typeof createDriverV2Repository>;
export type View = ReturnType<DriverV2Repository["read"]>;
