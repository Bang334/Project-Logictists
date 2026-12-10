import { DatabaseSync } from "node:sqlite";
import { TrackingCollector, type NativeCollector } from "../features/driver-v2/gps/collector";
import { decideCollector, evaluateFreshness, evaluateSample, fixtureTiming,
  type Coordinates, type Eligibility, type Lifecycle, type Scope } from "../features/driver-v2/gps/lifecycle";
import { openTelemetryStore } from "../features/driver-v2/gps/sqlite";
import { createTelemetryLedger, TelemetrySync, telemetrySummary,
  type Ack, type Row, type Sample, type TelemetryStore } from "../features/driver-v2/gps/telemetry";
import { isForegroundTrackingRoute, trackingEligibility } from "../features/driver-v2/gps/scope";
import { createDriverV2Repository } from "../features/driver-v2/repository";
import type { SqlConnection } from "../features/driver-v2/offline-queue/sqlite-store";

const now = 200_000;
const scope: Scope = { ownerId: "driver-a", assignmentId: "assignment", tripId: "trip", executionId: "live-1", generation: 1 };
const other = { ...scope, ownerId: "driver-b" };
const eligibility: Eligibility = {
  scope, active: true, actor: "PRIMARY", primaryCount: 1, accepted: true, start: "CONFIRMED", complete: "NONE",
  expiresAt: now + 1000, versions: { assignmentVersion: 2, tripVersion: 3 },
};
const ticket = { ...scope, collectorId: "collector-1" };
const frame: Coordinates = { measuredAt: now, latitude: 10, longitude: 106, accuracy: 3, speed: null, heading: null };
const input: Lifecycle = { eligibility, now, permission: "FOREGROUND", runtime: "FOREGROUND", foreground: true,
  collector: { state: "IDLE" } };
const active: Lifecycle = { ...input, collector: { state: "RUNNING", mode: "FOREGROUND", ticket } };
const sample = (id: string, measuredAt = now, target = scope): Sample => ({
  ...frame, measuredAt, scope: target, id, capturedAt: now, assignmentVersion: 2, tripVersion: 3,
});

function memory() {
  let rows: Row[] = [];
  const store: TelemetryStore = {
    async append(value) {
      if (rows.some(row => row.sample.id === value.id)) return false;
      rows.push({ sample: value, sequence: rows.length + 1 });
      return true;
    },
    async list(target, pendingOnly) {
      return rows.filter(row => row.sample.scope.ownerId === target.ownerId &&
        row.sample.scope.assignmentId === target.assignmentId && row.sample.scope.tripId === target.tripId &&
        row.sample.scope.executionId === target.executionId && (!pendingOnly || row.receivedAt === undefined));
    },
    async acknowledge(target, acks) {
      rows = rows.map(row => {
        const ack = acks.find(candidate => candidate.id === row.sample.id);
        return row.sample.scope.ownerId === target.ownerId && row.receivedAt === undefined && ack ?
          { ...row, receivedAt: ack.receivedAt } : row;
      });
    },
  };
  return store;
}

test.each([
  { accepted: false }, { start: "NONE" }, { start: "UNCERTAIN" }, { actor: "RELIEF" },
  { primaryCount: 2 }, { active: false }, { expiresAt: now }, { complete: "CONFIRMED" }, { complete: "UNCERTAIN" },
] satisfies Partial<Eligibility>[])("collector is fail-closed for %p", changes => {
  const blocked = { ...input, eligibility: { ...eligibility, ...changes } };
  expect(decideCollector(blocked).action).toBe("NONE");
  expect(decideCollector({ ...blocked, collector: active.collector }).action).toBe("STOP");
});
test("routes can change without rekeying the execution; permission and foreground handoff are explicit", () => {
  expect(decideCollector(input)).toMatchObject({ action: "START", mode: "FOREGROUND" });
  expect(decideCollector({ ...active, eligibility: { ...eligibility, versions: { assignmentVersion: 9, tripVersion: 9 } } }).action).toBe("NONE");
  expect(decideCollector({ ...active, permission: "DENIED" }).action).toBe("STOP");
  expect(decideCollector({ ...active, foreground: false }).action).toBe("STOP");
  expect(decideCollector({ ...input, foreground: false, runtime: "BACKGROUND", permission: "BACKGROUND" }))
    .toMatchObject({ action: "START", mode: "BACKGROUND" });
});
test("callback validates native values, timing, scope, order and collector ticket", () => {
  expect(evaluateSample(active, ticket, frame)).toBe("ACCEPT");
  expect(evaluateSample(active, ticket, frame, now)).toBe("OUT_OF_ORDER");
  expect(evaluateSample(active, { ...ticket, tripId: "wrong" }, frame)).toBe("WRONG_COLLECTOR");
  expect(evaluateSample(active, { ...ticket, assignmentId: "wrong" }, frame)).toBe("WRONG_COLLECTOR");
  expect(evaluateSample(active, { ...ticket, executionId: "wrong" }, frame)).toBe("WRONG_COLLECTOR");
  expect(evaluateSample(active, { ...ticket, generation: 2 }, frame)).toBe("WRONG_COLLECTOR");
  expect(evaluateSample(active, { ...ticket, collectorId: "new" }, frame)).toBe("WRONG_COLLECTOR");
  expect(evaluateSample(active, ticket, { ...frame, latitude: 91 })).toBe("INVALID");
  expect(evaluateSample(active, ticket, { ...frame, longitude: Infinity })).toBe("INVALID");
  expect(evaluateSample(active, ticket, { ...frame, accuracy: -3 })).toBe("INVALID");
  expect(evaluateSample(active, ticket, { ...frame, measuredAt: NaN })).toBe("INVALID");
  expect(evaluateSample(active, ticket, { ...frame, measuredAt: now + fixtureTiming.maxFutureSkewMs + 1 })).toBe("FUTURE");
  expect(evaluateFreshness(undefined, now)).toBe("MISSING");
  expect(evaluateFreshness(now - fixtureTiming.maxAgeMs - 1, now)).toBe("STALE");
});

test("only one watcher starts; late callbacks after logout do not reach storage", async () => {
  const store = memory();
  const close = jest.fn();
  let callback: ((frame: Coordinates) => void) | undefined;
  const watch = jest.fn<ReturnType<NativeCollector["watch"]>, Parameters<NativeCollector["watch"]>>()
    .mockImplementation(async (_mode, listener) => { callback = listener; return close; });
  let current: Eligibility | undefined = eligibility;
  let id = 0;
  const tracker = new TrackingCollector({ watch }, store, () => ({
    ...input, eligibility: current,
  }), () => "id-" + ++id, () => undefined, () => undefined);
  await Promise.all([tracker.reconcile(), tracker.reconcile()]);
  expect(watch).toHaveBeenCalledTimes(1);
  callback?.(frame);
  await tracker.reconcile();
  expect(await store.list(scope)).toHaveLength(1);
  current = undefined;
  callback?.({ ...frame, measuredAt: now + 1 });
  await tracker.close();
  expect(close).toHaveBeenCalledTimes(1);
  expect(await store.list(scope)).toHaveLength(1);
});

test("repo derives eligibility only after confirmed Start and for the active owner", async () => {
  const repo = createDriverV2Repository({ now: () => now });
  const driver = repo.signIn("dv1.uncertain");
  const id = "dv1-asgn-plan-dv3";
  function command(type: "ACCEPT" | "START") {
    const { detail } = repo.read(driver, id);
    return { type, assignmentId: id, tripId: detail.trip.id, submissionId: repo.nextSubmissionId(driver),
      expectedVersion: detail.version, expectedTripVersion: detail.trip.version };
  }
  expect(trackingEligibility(repo, driver, id)).toBeUndefined();
  await repo.submit(driver, command("ACCEPT"));
  const start = command("START");
  await expect(repo.submit(driver, start)).rejects.toMatchObject({ code: "UNCERTAIN" });
  expect(trackingEligibility(repo, driver, id)?.active).toBe(false);
  await repo.submit(driver, start);
  expect(trackingEligibility(repo, driver, id)?.active).toBe(true);
  for (const role of ["relief", "secondary", "unknown-role"]) {
    const actor = repo.signIn("dv1." + role);
    expect(trackingEligibility(repo, actor, "dv1-asgn-" + role)).toBeUndefined();
    expect(trackingEligibility(repo, actor, id)).toBeUndefined();
  }
  expect(trackingEligibility(repo, repo.signIn("dv1.other"), id)).toBeUndefined();
  repo.signOut(driver);
  expect(trackingEligibility(repo, driver, id)).toBeUndefined();
});

test("offline buffering and partial ack preserve exact retry; old measurements cannot replace latest", async () => {
  let received = now + 10;
  const ledger = createTelemetryLedger(() => received);
  const store = memory();
  await store.append(sample("new", now));
  await store.append(sample("old", now - 1000));
  await store.append(sample("other", now, other));
  const calls: Sample[][] = [];
  let connected = false;
  const worker = new TelemetrySync(store, { async send(target, batch) {
    calls.push([...batch]);
    const result = ledger.ingest(target, batch);
    return calls.length === 1 ? result.slice(0, 1) : result;
  } }, () => scope, () => connected);
  await worker.sync();
  expect(calls).toHaveLength(0);
  connected = true;
  await worker.sync();
  expect((await store.list(scope, true)).map(row => row.sample.id)).toEqual(["old"]);
  received += 1000;
  await worker.sync();
  expect(calls[1][0]).toEqual(calls[0][1]);
  expect(ledger.rows()).toHaveLength(2);
  expect(ledger.latest(scope)?.sample.id).toBe("new");
  expect((await store.list(scope))[1].receivedAt).toBe(now + 10);
  expect((await store.list(other, true))).toHaveLength(1);
  expect(telemetrySummary(await store.list(scope), now + fixtureTiming.maxAgeMs + 1).freshness).toBe("STALE");
  expect(telemetrySummary(await store.list(scope), now, 99).freshness).toBe("MISSING");
});
test("fixture ledger rejects wrong scopes and invalid input; receives old history without resetting freshness", () => {
  const ledger = createTelemetryLedger(() => now);
  expect(ledger.ingest(scope, [sample("bad", now, other), sample("bad-time", now + 99_999),
    { ...sample("bad-lat"), latitude: -91 }])).toEqual([]);
  expect(ledger.ingest(scope, [sample("older", 500)])).toHaveLength(1);
  expect(telemetrySummary(ledger.rows(), now).freshness).toBe("STALE");
});
test("changed owner or generation cannot apply acknowledgements from an old async response", async () => {
  const store = memory();
  await store.append(sample("queued"));
  let activeScope = scope;
  let release: ((acks: readonly Ack[]) => void) | undefined;
  let started: (() => void) | undefined;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const sync = new TelemetrySync(store, { async send() {
    return new Promise<readonly Ack[]>(resolve => { release = resolve; started?.(); });
  } }, () => activeScope, () => true);
  const old = sync.sync();
  await entered;
  activeScope = other;
  release?.([{ id: "queued", receivedAt: now }]);
  await old;
  expect((await store.list(scope, true))).toHaveLength(1);
  expect((await store.list(other))).toHaveLength(0);
});

test("SQLite schema, duplicate/owner filtering, atomic ack and reload on the same database", async () => {
  const db = new DatabaseSync(":memory:");
  const connection: SqlConnection = {
    async all<T>(sql: string, ...args: (string | number | null)[]) { return db.prepare(sql).all(...args) as T[]; },
    async run(sql, ...args) { return { changes: Number(db.prepare(sql).run(...args).changes) }; },
    async exec(sql) { db.exec(sql); },
  };
  const database = { ...connection, async transaction<T>(job: (tx: SqlConnection) => Promise<T>) {
    db.exec("BEGIN");
    try { const result = await job(connection); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  } };
  try {
    const store = await openTelemetryStore(database);
    expect(await store.append(sample("p1"))).toBe(true);
    expect(await store.append(sample("p2"))).toBe(false);
    await store.append(sample("b1", now, other));
    await store.append(sample("rejected", now - 1));
    await store.acknowledge(scope, [{ id: "b1", receivedAt: now }, { id: "p1", receivedAt: now + 1 }]);
    await store.quarantine(other, "rejected", "INVALID_GPS_SAMPLE");
    const pending = await store.list(scope, true);
    expect(pending).toHaveLength(1);
    await store.quarantine(scope, "rejected", "INVALID_GPS_SAMPLE");
    const reopened = await openTelemetryStore(database);
    expect((await reopened.list(scope))[0]).toMatchObject({ sequence: 1, sample: sample("p1"), receivedAt: now + 1 });
    expect(await reopened.list(other, true)).toHaveLength(1);
    expect(await reopened.list(scope, true)).toEqual([]);
    expect(await reopened.quarantineCount(scope)).toBe(1);
    expect(await reopened.quarantineCount(other)).toBe(0);
    expect((await reopened.list(scope))[1]).toEqual(pending[0]);
  } finally { db.close(); }
});

test("failed storage never enters a GPS batch", async () => {
  const store = { ...memory(), append: async () => { throw new Error("DISK_FULL"); } };
  const send = jest.fn(async () => []);
  const failed = jest.fn();
  let update: ((value: Coordinates) => void) | undefined;
  const collector = new TrackingCollector({ async watch(_mode, callback) { update = callback; return () => undefined; } },
    store, () => input, () => "id", () => undefined, failed);
  await collector.reconcile();
  update?.(frame);
  await collector.reconcile();
  await new TelemetrySync(store, { send }, () => scope, () => true).sync();
  expect(failed).toHaveBeenCalledWith("STORAGE");
  expect(send).not.toHaveBeenCalled();
});

test("native watcher resolved after scope revocation is removed, never activated", async () => {
  const store = memory();
  let allowed: Eligibility | undefined = eligibility;
  let resolveStart: ((remove: () => void) => void) | undefined;
  let releaseWait: (() => void) | undefined;
  const ready = new Promise<void>(resolve => { releaseWait = resolve; });
  const remove = jest.fn();
  const tracker = new TrackingCollector({ async watch() {
    return new Promise<() => void>(resolve => { resolveStart = resolve; releaseWait?.(); });
  } }, store, () => ({ ...input, eligibility: allowed }), () => "late", () => undefined, () => undefined);
  const start = tracker.reconcile();
  await ready;
  allowed = undefined;
  const stop = tracker.reconcile();
  resolveStart?.(remove);
  await Promise.all([start, stop]);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(tracker.status()).toBe("IDLE");
});

test("foreground GPS stays eligible across execution and map only for the same assignment", () => {
  expect(isForegroundTrackingRoute("/driver-v2/execution/assigned", "assigned")).toBe(true);
  expect(isForegroundTrackingRoute("/driver-v2/map/assigned", "assigned")).toBe(true);
  expect(isForegroundTrackingRoute("/driver-v2/map/other", "assigned")).toBe(false);
  expect(isForegroundTrackingRoute("/driver-v2/assignments/assigned", "assigned")).toBe(false);
  expect(isForegroundTrackingRoute("/driver-v2/account", "assigned")).toBe(false);
});
