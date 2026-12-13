import { DatabaseSync } from "node:sqlite";
import { BackgroundCapture, backgroundQaLeaseMs } from "../features/driver-v2/gps/background-capture";
import { selectBackgroundQa } from "../features/driver-v2/gps/background-mode";
import type { Coordinates, Eligibility } from "../features/driver-v2/gps/lifecycle";
import { openTelemetryStore, type BackgroundTelemetryStore } from "../features/driver-v2/gps/sqlite";
import { TelemetrySync } from "../features/driver-v2/gps/telemetry";
import type { SqlConnection } from "../features/driver-v2/offline-queue/sqlite-store";

const epoch = 200_000;
const scope = { ownerId: "primary", assignmentId: "assign", tripId: "trip", executionId: "started", generation: 1 };
const primary: Eligibility = {
  scope, active: true, actor: "PRIMARY", primaryCount: 1, accepted: true, start: "CONFIRMED",
  complete: "NONE", expiresAt: epoch + 60 * 60_000, versions: { assignmentVersion: 2, tripVersion: 3 },
};
const fix: Coordinates = { measuredAt: epoch + 1, latitude: 10, longitude: 106, accuracy: 3, heading: null, speed: null };
let db: DatabaseSync;
let store: BackgroundTelemetryStore;
beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  const connection: SqlConnection = {
    async all<T>(sql: string, ...args: (string | number | null)[]) { return db.prepare(sql).all(...args) as T[]; },
    async run(sql, ...args) { return { changes: Number(db.prepare(sql).run(...args).changes) }; },
    async exec(sql) { db.exec(sql); },
  };
  store = await openTelemetryStore({ ...connection, async transaction<T>(fn: (tx: SqlConnection) => Promise<T>) {
    db.exec("BEGIN");
    try { const result = await fn(connection); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  } });
});
afterEach(() => db.close());

function setup(storage = store, runtime = "qa") {
  let authorized = true;
  let now = epoch;
  let id = 0;
  const source = { begin: jest.fn(async () => {}), stop: jest.fn(async () => {}), authorized: jest.fn(async () => authorized) };
  const capture = new BackgroundCapture(source, storage, () => now, () => runtime + "-" + ++id);
  return { source, capture, clock: (next: number) => { now = next; }, permit: (next: boolean) => { authorized = next; } };
}

test.each([{ actor: "RELIEF" }, { primaryCount: 2 }, { active: false }, { accepted: false },
  { start: "UNCERTAIN" }, { complete: "CONFIRMED" }, { expiresAt: epoch }] satisfies Partial<Eligibility>[])(
  "native background registration fails closed for %p", async changes => {
    const { capture, source } = setup();
    await expect(capture.start(() => ({ ...primary, ...changes }))).resolves.toBe(false);
    expect(source.begin).not.toHaveBeenCalled();
    await expect(capture.receive([fix])).resolves.toBe(0);
  });

test("one registration, durable window check, SQLite dedup and offline buffering", async () => {
  const { capture, source } = setup();
  expect(await Promise.all([capture.start(() => primary), capture.start(() => primary)])).toEqual([true, false]);
  expect(source.begin).toHaveBeenCalledTimes(1);
  await expect(capture.receive([fix, fix, { ...fix, measuredAt: epoch - 1 }, { ...fix, latitude: -91 }])).resolves.toBe(1);
  const pending = await store.list(scope, true);
  expect(pending[0]).toMatchObject({ sample: { scope, measuredAt: fix.measuredAt, capturedAt: epoch } });
  expect(pending).toHaveLength(1);
  expect(await store.summary(scope)).toMatchObject({ measured: fix.measuredAt, pending: 1, confirmed: null });
  expect(await store.summary({ ...scope, executionId: "other" })).toMatchObject({ measured: null, pending: 0 });
  const send = jest.fn(async () => []);
  await new TelemetrySync(store, { send }, () => scope, () => false).sync();
  expect(send).not.toHaveBeenCalled();
  expect(await setup().capture.receive([{ ...fix, measuredAt: epoch + 2 }])).toBe(0);
  await capture.stop();
  expect(db.prepare("SELECT active FROM driver_gps_lease").get()).toEqual({ active: 0 });
});

test.each(["logout", "complete", "revoked", "other owner", "lease deadline", "permission"] as const)(
  "%s invalidates the lease before the next sample", async event => {
    const { capture, source, clock, permit } = setup();
    let allowed: Eligibility | undefined = primary;
    await capture.start(() => allowed);
    if (event === "logout") allowed = undefined;
    if (event === "complete") allowed = { ...primary, complete: "CONFIRMED" };
    if (event === "revoked") allowed = { ...primary, active: false };
    if (event === "other owner") allowed = { ...primary, scope: { ...scope, ownerId: "different" } };
    if (event === "lease deadline") clock(epoch + backgroundQaLeaseMs);
    if (event === "permission") permit(false);
    await expect(capture.receive([fix])).resolves.toBe(0);
    expect(source.stop).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT active FROM driver_gps_lease").get()).toEqual({ active: 0 });
  });

test("a late callback cannot pass a revoked SQLite row or write into the next grant", async () => {
  const { capture, clock } = setup();
  await capture.start(() => primary);
  db.exec("UPDATE driver_gps_lease SET active = 0");
  expect(await capture.receive([fix])).toBe(0);
  const stopping = capture.stop();
  const late = capture.receive([fix]);
  await stopping;
  clock(epoch + 10);
  const newScope = { ...scope, ownerId: "next", generation: 2 };
  await capture.start(() => ({ ...primary, scope: newScope }));
  expect(await late).toBe(0);
  expect(await capture.receive([fix])).toBe(0);
  expect(await store.list(newScope)).toEqual([]);
});

test("failed storage yields no row and stop cancels an in-flight permission check", async () => {
  const broken = setup({ ...store, appendBackground: async () => { throw new Error("DISK_FULL"); } });
  await broken.capture.start(() => primary);
  await expect(broken.capture.receive([fix])).rejects.toThrow("DISK_FULL");
  expect(await store.list(scope)).toEqual([]);
  const { capture, source } = setup();
  await capture.initialize();
  let release!: (granted: boolean) => void;
  let entered!: () => void;
  const checking = new Promise<void>(resolve => { entered = resolve; });
  source.authorized.mockImplementationOnce(() => new Promise(resolve => { release = resolve; entered(); }));
  const start = capture.start(() => primary);
  await checking;
  const stop = capture.stop();
  release(true);
  await expect(start).resolves.toBe(false);
  await stop;
  expect(source.begin).not.toHaveBeenCalled();
});

test("startup revokes an orphan and keeps both pending and acknowledged telemetry intact", async () => {
  const previous = setup(store, "old-runtime");
  await previous.capture.start(() => primary);
  await previous.capture.receive([fix, { ...fix, measuredAt: epoch + 2 }]);
  await store.acknowledge(scope, [{ id: "old-runtime-2", receivedAt: epoch + 10 }]);
  const before = await store.list(scope);
  expect(before).toHaveLength(2);
  expect(before.filter(row => row.receivedAt === undefined)).toHaveLength(1);
  const next = setup(store, "new-runtime");
  await expect(next.capture.receive([fix])).resolves.toBe(0);
  await next.capture.initialize();
  expect(db.prepare("SELECT id, active FROM driver_gps_lease").get()).toEqual({ id: "old-runtime-1", active: 0 });
  expect(next.capture.isTracking(scope)).toBe(false);
  next.permit(true);
  await expect(next.capture.reconcile()).resolves.toBe(false);
  await expect(next.capture.start(() => undefined)).resolves.toBe(false);
  expect(next.source.begin).not.toHaveBeenCalled();
  expect(await store.list(scope)).toEqual(before);

  next.clock(epoch + 15);
  await expect(next.capture.start(() => primary)).resolves.toBe(true);
  // Generation and execution can be identical. The grant still owns a different UUID.
  await previous.capture.stop();
  await next.capture.initialize();
  expect(db.prepare("SELECT id, active FROM driver_gps_lease").get()).toEqual({ id: "new-runtime-1", active: 1 });
  await expect(next.capture.reconcile()).resolves.toBe(true);
  await expect(next.capture.receive([{ ...fix, measuredAt: epoch + 15 }])).resolves.toBe(1);
});

test("a callback waiting to enter its SQLite write observes synchronous revoke and inserts nothing", async () => {
  let unblock!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const { capture } = setup({
    ...store,
    async appendBackground(...args) {
      entered();
      await gate;
      return store.appendBackground(...args);
    },
  });
  await capture.start(() => primary);
  const late = capture.receive([fix]);
  await waiting;
  const stop = capture.stop();
  unblock();
  await expect(late).resolves.toBe(0);
  await stop;
  expect(await store.list(scope)).toEqual([]);
  expect(db.prepare("SELECT active FROM driver_gps_lease").get()).toEqual({ active: 0 });
});

test("background fixture flag remains disabled in production, Legacy and Shop", () => {
  expect(selectBackgroundQa(true, "1", "0", "1")).toBe(true);
  expect(selectBackgroundQa(false, "1", "0", "1")).toBe(false);
  expect(selectBackgroundQa(true, "1", "1", "1")).toBe(false);
  expect(selectBackgroundQa(true, "1", "0", "0")).toBe(false);
  expect(selectBackgroundQa(true, "0", "0", "1")).toBe(false);
});
