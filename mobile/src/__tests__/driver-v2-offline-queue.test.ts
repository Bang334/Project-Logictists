import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDriverV2Repository } from "../features/driver-v2/repository";
import { QueueCoordinator } from "../features/driver-v2/offline-queue/coordinator";
import { seal, type Receipt, type Transport, type WireCommand } from "../features/driver-v2/offline-queue/envelope";
import { createFixtureQueueTransport } from "../features/driver-v2/offline-queue/fixture-transport";
import { createLocalQueueClient } from "../features/driver-v2/offline-queue/local-client";
import { createSqliteQueueStore, type QueueDatabase, type SqlConnection } from "../features/driver-v2/offline-queue/sqlite-store";

const digest = async (wire: string) => createHash("sha256").update(wire).digest("hex");
let databases: DatabaseSync[] = [];
let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "smart-tms-dv4-queue-test-")); });
afterEach(() => {
  for (const database of databases) if (database.isOpen) database.close();
  databases = [];
  const target = realpathSync(directory);
  if (!target.startsWith(realpathSync(tmpdir()) + sep + "smart-tms-dv4-queue-test-")) {
    throw new Error("INVALID_TEST_TEMP_DIRECTORY");
  }
  rmSync(target, { recursive: true, force: true });
});
function openDb(name = "queue.db") {
  const handle = new DatabaseSync(join(directory, name));
  databases.push(handle);
  const connection: SqlConnection = {
    async run(sql, ...params) { return { changes: Number(handle.prepare(sql).run(...params).changes) }; },
    async all<T>(sql: string, ...params: (string | number | null)[]) {
      // Node SQLite materializes rows from the typed SELECT contract supplied by the store.
      return handle.prepare(sql).all(...params) as T[];
    },
    async exec(sql) { handle.exec(sql); },
  };
  let tail = Promise.resolve();
  const database: QueueDatabase = {
    ...connection,
    transaction<T>(work: (tx: SqlConnection) => Promise<T>) {
      const next = tail.then(async () => {
        handle.exec("BEGIN IMMEDIATE");
        try {
          const value = await work(connection);
          handle.exec("COMMIT");
          return value;
        } catch (error) {
          handle.exec("ROLLBACK");
          throw error;
        }
      });
      tail = next.then(() => undefined, () => undefined);
      return next;
    },
  };
  return { handle, database, store: () => createSqliteQueueStore(database) };
}

const owner = { ownerId: "driver-a", generation: 1 };
const other = { ownerId: "driver-b", generation: 2 };
const relogin = { ownerId: "driver-a", generation: 3 };
function command(overrides: Partial<WireCommand> = {}): WireCommand {
  return { schema: 1, ownerId: "driver-a", assignmentId: "dv1-asgn-plan-dv3", tripId: "DV1-TRIP-plan-dv3",
    assignmentVersion: 3, tripVersion: 3, key: "qa-arrive-1", createdAt: 1000, type: "ARRIVE",
    stopId: "DV1-TRIP-plan-dv3-SOURCE", planRevision: 1, ...overrides } as WireCommand;
}
const simple: Transport = {
  authorize: async () => undefined,
  send: async (_session, sealed) => ({ kind: "ACK", receipt: { ...sealed, assignmentVersion: 4, tripVersion: 4 } }),
};
async function fixture() {
  const repo = createDriverV2Repository();
  const actor = repo.signIn("dv1.qa");
  const wrong = repo.signIn("dv1.other");
  const relief = repo.signIn("dv1.relief");
  for (const type of ["ACCEPT", "START"] as const) {
    const detail = repo.read(actor, command().assignmentId).detail;
    await repo.submit(actor, { type, assignmentId: detail.id, tripId: detail.trip.id,
      submissionId: repo.nextSubmissionId(actor), expectedVersion: detail.version, expectedTripVersion: detail.trip.version });
  }
  return { repo, actor, wrong, relief,
    view: () => repo.readStopExecution(actor, command().assignmentId) };
}

test("real SQLite migration reruns, exact insert is stable, FIFO and owner filtering work across reopen", async () => {
  const a = openDb();
  const store = await a.store();
  const first = await seal(command(), digest);
  const saved = await store.append(first);
  await expect(store.append(first)).resolves.toEqual(saved);
  await expect(store.append(await seal(command({ createdAt: 2 }), digest))).rejects.toThrow("COMMAND_KEY_CONFLICT");
  await expect(store.append(await seal(command({ key: "second" }), digest))).rejects.toThrow("CHAIN_BLOCKED");
  await store.append(await seal(command({ key: "second", tripId: "second-trip" }), digest));
  await store.append(await seal(command({ ownerId: other.ownerId }), digest));
  a.handle.close();
  const b = openDb();
  const restored = await b.store();
  expect((await restored.list(owner.ownerId)).map(row => row.command.key)).toEqual(["qa-arrive-1", "second"]);
  expect(await restored.list(other.ownerId)).toHaveLength(1);
  expect(b.handle.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 1 });
});

test("SQLite rollback loses uncommitted rows and receipt/state commit is atomic", async () => {
  const db = openDb();
  const store = await db.store();
  const initial = await store.append(await seal(command(), digest));
  await expect(db.database.transaction(async tx => {
    await tx.run("UPDATE driver_queue SET attempts = 42 WHERE seq = ?", initial.sequence);
    throw new Error("ROLLBACK_FIXTURE");
  })).rejects.toThrow("ROLLBACK_FIXTURE");
  const [original] = await store.list(owner.ownerId);
  expect(original.attempts).toBe(0);
  const coordinator = new QueueCoordinator(store, simple, digest, () => 100, () => true);
  coordinator.activate(owner);
  await coordinator.sync(owner, true);
  const [confirmed] = await store.list(owner.ownerId);
  expect(confirmed).toMatchObject({ status: "CONFIRMED", attempts: 1, confirmedAt: 100,
    receipt: { key: command().key, tripVersion: 4 } });
  await expect(store.save(confirmed, { ...confirmed, revision: confirmed.revision + 1, status: "PENDING" })).rejects.toThrow();
});

test("persist-first: disk failure never dispatches, queued data only advances on valid receipt", async () => {
  const store = await openDb().store();
  const send = jest.fn(simple.send);
  const broken = new QueueCoordinator({ ...store, append: async () => { throw new Error("DISK_WRITE_FAILED"); } },
    { ...simple, send }, digest, () => 0, () => true);
  broken.activate(owner);
  await expect(broken.enqueue(owner, command())).rejects.toThrow("DISK_WRITE_FAILED");
  await broken.sync(owner, true);
  expect(send).not.toHaveBeenCalled();
  const row = await store.append(await seal(command(), digest));
  const writer = jest.fn(async (_session, _sealed) => {
    expect(await store.list(owner.ownerId)).toEqual([expect.objectContaining({
      sequence: row.sequence, transmission: "SENT_UNCERTAIN", attempts: 1,
    })]);
    return { kind: "ACK", receipt: { ...row.command, assignmentVersion: 4, tripVersion: 4 } } as const;
  });
  const worker = new QueueCoordinator(store, { authorize: simple.authorize, send: writer }, digest, () => 0, () => true);
  worker.activate(owner);
  const first = worker.sync(owner, true);
  expect(worker.sync(owner, true)).toBe(first);
  await first;
  expect(writer).toHaveBeenCalledTimes(1);
});

test("offline insert and app-store reopen require reconciliation, keep owner isolation and exact wire", async () => {
  const rig = await fixture();
  const transport = createFixtureQueueTransport({ repository: rig.repo, digest,
    resolveActor: actor => actor === other ? rig.wrong : rig.actor });
  const a = openDb();
  const store = await a.store();
  const old = new QueueCoordinator(store, transport, digest, Date.now, () => false);
  old.activate(owner);
  const entry = await old.enqueue(owner, command());
  expect(await old.sync(owner, true)).toBe("OFFLINE");
  expect(entry.transmission).toBe("NEVER_SENT");
  expect(rig.view()?.current?.actual.arrivedAt).toBeUndefined();
  old.deactivate(owner);
  a.handle.close();
  const b = openDb();
  const next = new QueueCoordinator(await b.store(), transport, digest, Date.now, () => true);
  next.activate(other);
  expect(await next.entries(other)).toEqual([]);
  await next.sync(other, true);
  expect(transport.appliedCount(owner.ownerId, command().key)).toBe(0);
  next.activate(relogin);
  expect(await next.sync(relogin)).toBe("RECONCILE");
  expect((await next.entries(relogin))[0].command).toEqual(entry.command);
  await next.sync(relogin, true);
  expect(transport.appliedCount(owner.ownerId, command().key)).toBe(1);
  expect((await next.entries(relogin))[0]).toMatchObject({ status: "CONFIRMED", command: entry.command });
  expect(rig.view()?.scope.tripVersion).toBe(4);
});

test("lost response after fixture apply stays uncertain; exact replay after replan applies once", async () => {
  const rig = await fixture();
  let revision = 1;
  let time = 1000;
  const transport = createFixtureQueueTransport({ repository: rig.repo, digest, resolveActor: () => rig.actor,
    publishedRevision: () => revision, loseResponse: () => true });
  const first = openDb();
  const queue = new QueueCoordinator(await first.store(), transport, digest, () => time, () => true);
  queue.activate(owner);
  const initial = await queue.enqueue(owner, command());
  await queue.sync(owner, true);
  expect((await queue.entries(owner))[0]).toMatchObject({ status: "RETRY_WAIT", issue: "TIMEOUT",
    transmission: "SENT_UNCERTAIN", retryAt: 2000 });
  first.handle.close();
  revision = 2;
  const recovery = new QueueCoordinator(await openDb().store(), transport, digest, () => time, () => true);
  recovery.activate(relogin);
  await recovery.sync(relogin, true);
  expect((await recovery.entries(relogin))[0].attempts).toBe(1);
  time = 2000;
  await recovery.sync(relogin);
  const [row] = await recovery.entries(relogin);
  expect(row).toMatchObject({ status: "CONFIRMED", command: initial.command, attempts: 2 });
  expect(transport.appliedCount(owner.ownerId, initial.command.key)).toBe(1);
  expect(rig.view()?.scope.tripVersion).toBe(4);
});

test("new command at an old revision conflicts and blocks the chain without rewriting the envelope", async () => {
  const rig = await fixture();
  let revision = 1;
  const transport = createFixtureQueueTransport({ repository: rig.repo, digest, resolveActor: () => rig.actor,
    publishedRevision: () => revision });
  const queue = new QueueCoordinator(await openDb().store(), transport, digest, Date.now, () => true);
  queue.activate(owner);
  const first = await queue.enqueue(owner, command());
  revision = 2;
  await queue.sync(owner, true);
  expect((await queue.entries(owner))[0]).toMatchObject({ status: "CONFLICT", issue: "PLAN_CONFLICT", command: first.command });
  expect(transport.appliedCount(owner.ownerId, first.command.key)).toBe(0);
  expect(rig.view()?.current?.actual.arrivedAt).toBeUndefined();
});

test("authorization pause, permanently rejected entries, malformed wire and foreign receipts fail closed", async () => {
  const store = await openDb().store();
  const send = jest.fn<ReturnType<Transport["send"]>, Parameters<Transport["send"]>>();
  send.mockResolvedValueOnce({ kind: "AUTH", issue: "AUTH_EXPIRED" });
  send.mockResolvedValueOnce({ kind: "REJECTED", issue: "INVALID" });
  send.mockResolvedValueOnce({ kind: "ACK", receipt: { ownerId: "another" } as Receipt });
  const queue = new QueueCoordinator(store, { authorize: simple.authorize, send }, digest, Date.now, () => true);
  queue.activate(owner);
  await queue.enqueue(owner, command());
  await queue.sync(owner, true);
  expect((await queue.entries(owner))[0].status).toBe("AUTH_PAUSED");
  await queue.sync(owner);
  expect(send).toHaveBeenCalledTimes(1);
  await queue.sync(owner, true);
  expect((await queue.entries(owner))[0].status).toBe("REJECTED");
  await queue.enqueue(owner, command({ key: "wrong-receipt", tripId: "second-trip" }));
  const malformed = await seal(command({ key: "malformed", tripId: "third-trip" }), digest);
  await store.append({ ...malformed, wire: "{}" });
  await queue.sync(owner, true);
  expect((await queue.entries(owner)).map(entry => entry.issue)).toEqual(["INVALID", "BAD_RECEIPT", "INVALID"]);
  expect(send).toHaveBeenCalledTimes(3);
});

test("logout during submit ignores old result and leaves durable uncertain identity for exact replay", async () => {
  const store = await openDb().store();
  let release: (() => void) | undefined;
  let sent: (() => void) | undefined;
  const entered = new Promise<void>(resolve => { sent = resolve; });
  const transport: Transport = { authorize: simple.authorize, async send(session, sealed) {
    if (session === owner) await new Promise<void>(resolve => { release = resolve; sent?.(); });
    return simple.send(session, sealed);
  } };
  const queue = new QueueCoordinator(store, transport, digest, Date.now, () => true);
  queue.activate(owner);
  const first = await queue.enqueue(owner, command());
  const job = queue.sync(owner, true);
  await entered;
  queue.deactivate(owner);
  queue.activate(other);
  release?.();
  expect(await job).toBe("INACTIVE");
  expect(await queue.entries(other)).toEqual([]);
  expect((await store.list(owner.ownerId))[0]).toMatchObject({ status: "PENDING", transmission: "SENT_UNCERTAIN" });
  queue.activate(relogin);
  await queue.sync(relogin, true);
  expect((await queue.entries(relogin))[0]).toMatchObject({ command: first.command, status: "CONFIRMED" });
});

test("fixture preflight validates binding, wrong owner/RELIEF, version and unpublished action state", async () => {
  const rig = await fixture();
  const store = await openDb().store();
  const transport = createFixtureQueueTransport({ repository: rig.repo, digest,
    resolveActor: actor => actor.generation === 2 ? rig.relief : rig.actor });
  const queue = new QueueCoordinator(store, transport, digest, Date.now, () => false);
  queue.activate(owner);
  await expect(queue.enqueue(owner, command({ assignmentId: "wrong" }))).rejects.toThrow("WRONG_SCOPE");
  await expect(queue.enqueue(owner, command({ assignmentVersion: 1 }))).rejects.toThrow("VERSION_CONFLICT");
  await expect(queue.enqueue(owner, command({
    type: "LOAD", taskId: "other", packageId: "P-A", allocationId: "wrong",
  }))).rejects.toThrow("INVALID");
  const reliefClient = { ownerId: rig.relief.driverId, generation: 2 };
  queue.activate(reliefClient);
  await expect(queue.enqueue(reliefClient, command({ ownerId: reliefClient.ownerId, assignmentId: "dv1-asgn-relief" })))
    .rejects.toThrow("WRONG_SCOPE");
  expect(await store.list(owner.ownerId)).toEqual([]);
});

test("coordinators sharing one SQLite store cannot dispatch the same row concurrently", async () => {
  const store = await openDb().store();
  const send = jest.fn(simple.send);
  const transport = { ...simple, send };
  const first = new QueueCoordinator(store, transport, digest, Date.now, () => true);
  const second = new QueueCoordinator(store, transport, digest, Date.now, () => true);
  first.activate(owner);
  second.activate(owner);
  await first.enqueue(owner, command());
  await Promise.all([first.sync(owner, true), second.sync(owner, true)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect((await store.list(owner.ownerId))[0].status).toBe("CONFIRMED");
});

test("mark-sent write failure keeps the row never sent and transport untouched", async () => {
  const store = await openDb().store();
  const send = jest.fn(simple.send);
  const queue = new QueueCoordinator({ ...store, save: async () => { throw new Error("DISK_WRITE_FAILED"); } },
    { ...simple, send }, digest, Date.now, () => true);
  queue.activate(owner);
  await queue.enqueue(owner, command());
  await expect(queue.sync(owner, true)).rejects.toThrow("DISK_WRITE_FAILED");
  expect((await queue.entries(owner))[0]).toMatchObject({ status: "PENDING", transmission: "NEVER_SENT", attempts: 0 });
  expect(send).not.toHaveBeenCalled();
});

test("current assignment revocation quarantines even a previously applied receipt", async () => {
  const rig = await fixture();
  let now = 1000;
  const real = createFixtureQueueTransport({ repository: rig.repo, digest, resolveActor: () => rig.actor,
    loseResponse: () => true });
  let revoked = false;
  const transport: Transport = {
    send: real.send,
    authorize: (session, wire, phase) => revoked ?
      Promise.resolve({ kind: "DENIED", issue: "NO_PERMISSION" }) : real.authorize(session, wire, phase),
  };
  const queue = new QueueCoordinator(await openDb().store(), transport, digest, () => now, () => true);
  queue.activate(owner);
  const first = await queue.enqueue(owner, command());
  await queue.sync(owner, true);
  expect(real.appliedCount(owner.ownerId, first.command.key)).toBe(1);
  revoked = true;
  now += 1000;
  await queue.sync(owner, true);
  expect((await queue.entries(owner))[0]).toMatchObject({
    status: "QUARANTINED", transmission: "SENT_UNCERTAIN", issue: "NO_PERMISSION", command: first.command, attempts: 1,
  });
});

test("revoked fixture scope hides a saved command and blocks replay without deleting the row", async () => {
  const repo = createDriverV2Repository();
  const actor = repo.signIn("dv1.qa");
  const store = await openDb().store();
  const wire = command();
  const saved = await store.append(await seal(wire, digest));
  const authorize = jest.fn(simple.authorize);
  const send = jest.fn(simple.send);
  const queue = new QueueCoordinator(store, { authorize, send }, digest, Date.now, () => true,
    row => repo.canAccessAssignment(actor, row.assignmentId, row.tripId));
  queue.activate(owner);
  expect(await queue.entries(owner)).toEqual([saved]);
  repo.reassignBeforeStart(wire.assignmentId, "driver-b");
  expect(await queue.entries(owner)).toEqual([]);
  await queue.sync(owner, true);
  expect(authorize).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(await store.list(owner.ownerId)).toEqual([saved]);
});

test("loopback transport denies an out-of-scope command before making a request", async () => {
  const repo = createDriverV2Repository();
  const driver = repo.signIn("dv1.relief");
  const client = createLocalQueueClient(driver, "dv1.relief", () => true,
    (id, tripId) => repo.canAccessAssignment(driver, id, tripId));
  const wire = command({ ownerId: driver.driverId, assignmentId: "dv1-asgn-relief", tripId: "DV1-TRIP-relief" });
  const fetch = jest.spyOn(globalThis, "fetch");
  try {
    await expect(client.signIn()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(client.transport.authorize(client.sessionAdapter, wire, "REPLAY"))
      .resolves.toEqual({ kind: "DENIED", issue: "WRONG_SCOPE" });
    await expect(client.transport.send(client.sessionAdapter, await seal(wire, digest)))
      .resolves.toEqual({ kind: "DENIED", issue: "WRONG_SCOPE" });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
