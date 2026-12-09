import { z } from "zod";
import { FixtureError, type Session } from "../repository";
import { type Block, type Entry, type Transport, type WireCommand } from "./envelope";

export const queueFixtureAssignmentId = "dv1-asgn-plan-dv3";
const assignmentId = queueFixtureAssignmentId;
const stateSchema = z.object({
  assignmentId: z.string(), tripId: z.string(), assignmentVersion: z.number().int(), tripVersion: z.number().int(),
  status: z.enum(["ASSIGNED", "ACCEPTED", "IN_PROGRESS", "COMPLETED"]),
  revision: z.number().int().optional(),
  currentStop: z.object({ id: z.string(), address: z.string(), arrived: z.boolean() }).nullable(),
  targets: z.array(z.object({
    type: z.enum(["ARRIVE", "PICKUP", "LOAD", "UNLOAD", "HANDOVER_REPORT"]),
    stopId: z.string(), taskId: z.string().optional(), packageId: z.string().optional(),
    allocationId: z.string().optional(), planRevision: z.number().int().optional(),
  })),
}).nullable();
export type QueueSnapshot = z.infer<typeof stateSchema>;
const issue = z.enum(["NETWORK", "TIMEOUT", "TRANSIENT", "UNKNOWN", "AUTH_EXPIRED", "NO_PERMISSION",
  "WRONG_SCOPE", "INVALID", "VERSION_CONFLICT", "PLAN_CONFLICT", "BAD_RECEIPT"]);
const blockSchema = z.object({ kind: z.enum(["TEMPORARY", "AUTH", "DENIED", "CONFLICT", "REJECTED"]), issue });
const resultSchema = z.union([blockSchema, z.object({ kind: z.literal("ACK"), receipt: z.object({
  ownerId: z.string(), key: z.string(), assignmentId: z.string(), tripId: z.string(), fingerprint: z.string(),
  assignmentVersion: z.number().int(), tripVersion: z.number().int(),
}) })]);

export type QueueDraft = NonNullable<QueueSnapshot>["targets"][number];
export function createLocalQueueClient(session: Session, username: string, active: () => boolean,
  canAccess: (id: string, tripId?: string) => boolean) {
  const inScope = (id: string, tripId?: string) => id === assignmentId && canAccess(id, tripId);
  function assertScope() {
    if (!inScope(assignmentId)) throw new FixtureError("NOT_FOUND");
  }
  function parseSnapshot(data: unknown) {
    const state = stateSchema.parse(data);
    if (state && !inScope(state.assignmentId, state.tripId)) throw new FixtureError("NOT_FOUND");
    return state;
  }
  // This is the loopback QA service. The route that imports this module is guarded by Driver V2 fixture mode.
  const base = "http://127.0.0.1:4006";
  let token: string | undefined;
  let snapshot: QueueSnapshot;
  function assertSession() {
    if (!active() || Date.now() >= session.expiresAt) throw new FixtureError("SESSION_EXPIRED");
  }
  async function request(path: string, body: object) {
    assertSession();
    assertScope();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const response = await fetch(base + path, {
        method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify(body), signal: abort.signal,
      });
      if (response.status === 401) throw new FixtureError("SESSION_EXPIRED");
      if (!response.ok) throw new Error("FIXTURE_SERVICE_ERROR");
      const data: unknown = await response.json();
      assertSession();
      assertScope();
      return data;
    } finally { clearTimeout(timer); }
  }
  async function refresh() {
    snapshot = parseSnapshot(await request("/view", { assignmentId }));
    return snapshot;
  }
  const transport: Transport = {
    async authorize(client, command, phase) {
      if (!active() || Date.now() >= session.expiresAt) return { kind: "AUTH", issue: "AUTH_EXPIRED" };
      if (client !== sessionAdapter || client.ownerId !== command.ownerId || !inScope(command.assignmentId, command.tripId)) {
        return { kind: "DENIED", issue: "WRONG_SCOPE" };
      }
      if (phase === "REPLAY") {
        try { return z.union([blockSchema, z.null()]).parse(await request("/authorize", command)) ?? undefined; }
        catch (error) {
          return error instanceof FixtureError ? { kind: "AUTH", issue: "AUTH_EXPIRED" } :
            { kind: "TEMPORARY", issue: "NETWORK" };
        }
      }
      if (!snapshot || snapshot.tripId !== command.tripId || snapshot.assignmentId !== command.assignmentId) {
        return { kind: "DENIED", issue: "WRONG_SCOPE" };
      }
      if (snapshot.revision !== command.planRevision) return { kind: "CONFLICT", issue: "PLAN_CONFLICT" };
      if (snapshot.tripVersion !== command.tripVersion || snapshot.assignmentVersion !== command.assignmentVersion) {
        return { kind: "CONFLICT", issue: "VERSION_CONFLICT" };
      }
      const allowed = snapshot.targets.some(target => target.type === command.type && target.stopId === command.stopId &&
        ("taskId" in command ? target.taskId === command.taskId && target.packageId === command.packageId &&
          target.allocationId === command.allocationId : target.taskId === undefined));
      return allowed ? undefined : { kind: "REJECTED", issue: "INVALID" };
    },
    async send(client, sealed) {
      if (client !== sessionAdapter || client.ownerId !== sealed.ownerId || !inScope(sealed.assignmentId, sealed.tripId)) {
        return { kind: "DENIED", issue: "WRONG_SCOPE" };
      }
      try { return resultSchema.parse(await request("/command", sealed)); }
      catch (error) {
        const block: Block = error instanceof FixtureError ? { kind: "AUTH", issue: "AUTH_EXPIRED" } :
          { kind: "TEMPORARY", issue: "TIMEOUT" };
        return block;
      }
    },
  };
  const sessionAdapter = { ownerId: session.driverId, generation: session.generation };
  return {
    transport, sessionAdapter,
    async signIn() {
      if (!__DEV__) throw new FixtureError("FORBIDDEN");
      const data = z.object({ token: z.string(), driverId: z.string() })
        .parse(await request("/session", { username, password: "fixture" }));
      if (data.driverId !== session.driverId) throw new FixtureError("FORBIDDEN");
      token = data.token;
      return refresh();
    },
    refresh,
    async recordDeviceRead(entries: readonly Entry[]) {
      await request("/device-read", { entries: entries.map(({ command, sequence, attempts, status, transmission }) => ({
        id: command.key, fingerprint: command.fingerprint, sequence, attempts, status, transmission,
      })) });
    },
    async onlineCommand(type: "ACCEPT" | "START") {
      if (!snapshot) throw new Error("FIXTURE_NOT_READY");
      const { assignmentVersion, tripVersion } = snapshot;
      snapshot = parseSnapshot(await request("/online", { assignmentId, type, assignmentVersion, tripVersion }));
      return snapshot;
    },
    draft(target: QueueDraft, key: string): WireCommand {
      if (!snapshot) throw new Error("FIXTURE_NOT_READY");
      return {
        ...target, schema: 1, ownerId: session.driverId, assignmentId: snapshot.assignmentId,
        tripId: snapshot.tripId, assignmentVersion: snapshot.assignmentVersion, tripVersion: snapshot.tripVersion,
        key, createdAt: Date.now(),
      } as WireCommand;
    },
  };
}
