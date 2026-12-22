import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sendLiveAssignment, replayLegacyResponse } from "../features/hub-live/assignment-recovery";
import { executionWire, sendLiveExecution } from "../features/hub-live/execution-recovery";
import { openLiveCommandStore } from "../features/hub-live/command-journal";
import { assignmentWire } from "../features/hub-live/driver-adapter";
import { HubHttpError } from "../features/hub-live/transport";
import type { QueueDatabase } from "../features/driver-v2/offline-queue/sqlite-store";

const scope = { authority: "https://qa.invalid", ownerId: "o", driverId: "d", tripId: "t", assignmentId: "a" };
const versions = { expectedAssignmentVersion: 2, expectedTripVersion: 8 };
const wire = assignmentWire({ ...versions, ownerId: "o", driverId: "d", tripId: "t", assignmentId: "a",
  key: "recovery-key-00001", decision: "ACCEPT" });
const fingerprint = async (value: string) => createHash("sha256").update(value).digest("hex");
const verifiedReceipt = { commandId: "receipt" } as Awaited<ReturnType<Parameters<typeof sendLiveAssignment>[2]["request"]>>;
let dir: string;
let database: DatabaseSync;
let filename: string;

function connection(): QueueDatabase {
  const db = database;
  const tx = {
    async all<T>(sql: string, ...args: (string | number | null)[]) {
      return db.prepare(sql).all(...args) as T[];
    },
    async run(sql: string, ...args: (string | number | null)[]) { return { changes: Number(db.prepare(sql).run(...args).changes) }; },
    async exec(sql: string) { db.exec(sql); },
  };
  let tail = Promise.resolve();
  return {
    ...tx, transaction<T>(work: (conn: typeof tx) => Promise<T>) {
      const result = tail.then(async () => {
        db.exec("BEGIN IMMEDIATE");
        try { const output = await work(tx); db.exec("COMMIT"); return output; }
        catch (error) { db.exec("ROLLBACK"); throw error; }
      });
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "smart-tms-hub-test-"));
  filename = join(dir, "isolated-command.db");
  database = new DatabaseSync(filename);
});
afterEach(() => { database.close(); rmSync(dir, {recursive: true, force: true}); });

test("persist before send, lose response, reopen SQLite and replay the exact wire", async () => {
  let store = await openLiveCommandStore(connection());
  const failing = jest.fn(async () => {
    const persisted = await store.pending(scope);
    expect(persisted).toMatchObject({ key: wire.key, state: "SENT_UNCERTAIN", attempts: 1, receipt: null });
    expect(JSON.parse(persisted!.wire)).toEqual(wire);
    throw new Error("response lost");
  });
  const ds = { store, fingerprint, verifyCurrent: async () => versions, request: failing, isCurrent: () => true, now: () => 7 };
  await expect(sendLiveAssignment(scope, wire, ds)).rejects.toThrow("response lost");
  database.close(); database = new DatabaseSync(filename);
  store = await openLiveCommandStore(connection());
  const pending = await store.pending(scope);
  expect(pending).toMatchObject({ state: "SENT_UNCERTAIN", receipt: null });
  expect(await store.pending({ ...scope, authority: "https://other.invalid" })).toBeUndefined();
  expect(await store.pending({ ...scope, ownerId: "other" })).toBeUndefined();
  expect(await store.pending({ ...scope, assignmentId: "otro" })).toBeUndefined();
  const retry = jest.fn().mockResolvedValue(verifiedReceipt);
  expect(retry).not.toHaveBeenCalled();
  await expect(sendLiveAssignment(scope, pending!, { ...ds, store, request: retry, verifyCurrent: async () =>
    ({ expectedAssignmentVersion: 3, expectedTripVersion: 8 }) })).resolves.toEqual(verifiedReceipt);
  expect(retry).toHaveBeenCalledWith(wire);
  expect(await store.pending(scope)).toBeUndefined();
  expect(database.prepare("SELECT state,attempts,receipt FROM hub_live_command").get()).toMatchObject({
    state: "CONFIRMED", attempts: 2, receipt: JSON.stringify(verifiedReceipt),
  });
  expect(database.prepare("SELECT name FROM sqlite_master WHERE name='driver_queue'").get()).toBeUndefined();
});

test("never-sent records are not transmitted by loading, stale command stays in audit", async () => {
  const store = await openLiveCommandStore(connection());
  const row = await store.persist(scope, wire, await fingerprint(JSON.stringify(wire)), 3);
  const request = jest.fn();
  expect(await store.pending(scope)).toMatchObject({ state: "NEVER_SENT" });
  expect(request).not.toHaveBeenCalled();
  const ds = { store, fingerprint, verifyCurrent: async () => ({ ...versions, expectedTripVersion: 9 }),
    request, isCurrent: () => true, now: () => 4 };
  await expect(sendLiveAssignment(scope, row, ds)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect(request).not.toHaveBeenCalled();
  expect(database.prepare("SELECT state,trip_version,body FROM hub_live_command").get())
    .toMatchObject({ state: "CONFLICT", trip_version: 8, body: wire.body });
});

test("double tap is serialized and logout prevents an old receipt from being confirmed", async () => {
  const store = await openLiveCommandStore(connection());
  let active = true;
  const request = jest.fn(async () => { active = false; return verifiedReceipt; });
  const ds = { store, fingerprint, verifyCurrent: async () => versions, request, isCurrent: () => active, now: () => 5 };
  const first = sendLiveAssignment(scope, wire, ds);
  await expect(sendLiveAssignment(scope, wire, ds)).rejects.toThrow("LIVE_COMMAND_IN_FLIGHT");
  await expect(first).rejects.toThrow("LIVE_SESSION_CHANGED");
  expect(request).toHaveBeenCalledTimes(1);
  expect(await store.pending(scope)).toMatchObject({ state: "SENT_UNCERTAIN", receipt: null });
});

test("server VERSION_CONFLICT is terminal and preserves immutable bytes and key", async () => {
  const store = await openLiveCommandStore(connection());
  const request = jest.fn().mockRejectedValue(new HubHttpError(409, "VERSION_CONFLICT"));
  const ds = { store, fingerprint, verifyCurrent: async () => versions, request, isCurrent: () => true, now: () => 6 };
  await expect(sendLiveAssignment(scope, wire, ds)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect(await store.pending(scope)).toBeUndefined();
  expect(database.prepare("SELECT state,command_key,body,receipt FROM hub_live_command").get())
    .toMatchObject({ state: "CONFLICT", command_key: wire.key, body: wire.body, receipt: null });
});

test.each(["START", "FINISH"] as const)("%s persists before send and restores the original request after SQLite reopen", async kind => {
  let store = await openLiveCommandStore(connection(), kind);
  const authBinding = kind === "START" ? await fingerprint("original test session") : null;
  const command = executionWire(scope, { ...versions, kind, key: "execution-retry-00001",
    executionId: kind === "FINISH" ? "lease" : null, authBinding });
  const send = jest.fn(async () => {
    expect(await store.pending(scope)).toMatchObject({ state: "SENT_UNCERTAIN", attempts: 1, wire: JSON.stringify(command) });
    throw new Error("socket closed after commit");
  });
  const deps = { store, kind, authBinding, fingerprint, verifyCurrent: async () => versions, request: send,
    isCurrent: () => true, now: () => 7 };
  await expect(sendLiveExecution(scope, command, deps)).rejects.toThrow("socket closed after commit");
  database.close(); database = new DatabaseSync(filename);
  store = await openLiveCommandStore(connection(), kind);
  expect(await store.pending({ ...scope, ownerId: "other" })).toBeUndefined();
  const pending = await store.pending(scope);
  if (!pending) throw new Error("Missing pending command");
  const replay = jest.fn().mockResolvedValue({ id: "durable receipt" });
  if (kind === "START") {
    await expect(sendLiveExecution(scope, pending, { ...deps, store, request: replay,
      authBinding: await fingerprint("fresh login") })).rejects.toMatchObject({ code: "START_SESSION_CHANGED" });
    expect(await store.pending(scope)).toEqual(pending);
  }
  expect(replay).not.toHaveBeenCalled();
  await sendLiveExecution(scope, pending, { ...deps, store, request: replay,
    verifyCurrent: async () => ({ expectedAssignmentVersion: 3, expectedTripVersion: 9 }) });
  expect(replay).toHaveBeenCalledWith(command);
  expect(await store.pending(scope)).toBeUndefined();
});

test("revoked ownership and stale versions cannot send a new Finish or change the wire", async () => {
  const store = await openLiveCommandStore(connection(), "FINISH");
  const command = executionWire(scope, { ...versions, kind: "FINISH", key: "execution-retry-00001", executionId: "lease", authBinding: null });
  const request = jest.fn();
  const deps = { store, kind: "FINISH" as const, authBinding: null, fingerprint, request, isCurrent: () => true, now: () => 2 };
  await expect(sendLiveExecution(scope, command, { ...deps, verifyCurrent: async () => { throw new HubHttpError(403, "WRONG_DRIVER_SCOPE"); } }))
    .rejects.toMatchObject({ status: 403 });
  expect(await store.pending(scope)).toBeUndefined();
  await expect(sendLiveExecution(scope, command, { ...deps, verifyCurrent: async () => ({ ...versions, expectedTripVersion: 9 }) }))
    .rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect(request).not.toHaveBeenCalled();
  expect(database.prepare("SELECT state, body FROM hub_live_finish").get()).toEqual({ state: "CONFLICT", body: command.body });
});

test("disabled legacy response settles the exact uncertain entry without manufacturing an ACK", async () => {
  const store = await openLiveCommandStore(connection());
  const row = await store.persist(scope, wire, await fingerprint(JSON.stringify(wire)), 1);
  const sent = await store.begin(scope, row, 2);
  const request = jest.fn(async () => { throw new HubHttpError(409,"ASSIGNMENT_RESPONSE_DISABLED"); });
  await expect(replayLegacyResponse(scope, sent, { store, fingerprint, verifyCurrent:async()=>versions,
    request, isCurrent:()=>true, now:()=>3 })).rejects.toMatchObject({status:409});
  expect(request).toHaveBeenCalledWith(wire);
  expect(database.prepare("SELECT state,receipt FROM hub_live_command").get()).toMatchObject({state:"REJECTED",receipt:null});
});

test.each(["ASSIGNMENT_NOT_FOUND","HUB_HTTP_ERROR"])("Start race with reassignment: %s", async code => {
  const store = await openLiveCommandStore(connection(),"START");
  const authBinding = await fingerprint("test");
  const command = executionWire(scope,{...versions,kind:"START",key:"execution-race-00001",authBinding,executionId:null});
  await expect(sendLiveExecution(scope,command,{ store,kind:"START",authBinding,fingerprint,
    verifyCurrent:async()=>versions,request:async()=>{throw new HubHttpError(404,code);},
    isCurrent:()=>true,now:()=>4 })).rejects.toMatchObject({code});
  expect(database.prepare("SELECT state,receipt FROM hub_live_start").get()).toMatchObject({
    state:code==="ASSIGNMENT_NOT_FOUND"?"CONFLICT":"SENT_UNCERTAIN",receipt:null});
});

test("v27 cannot replay an unattempted legacy decision even when both versions still match", async () => {
  const store = await openLiveCommandStore(connection());
  const row = await store.persist(scope, wire, await fingerprint(JSON.stringify(wire)), 1);
  const request = jest.fn();
  await expect(replayLegacyResponse(scope, row, { store, fingerprint, verifyCurrent:async()=>versions,
    request, isCurrent:()=>true, now:()=>2 })).rejects.toThrow("LIVE_COMMAND_REVIEW_REQUIRED");
  expect(request).not.toHaveBeenCalled();
  expect(await store.pending(scope)).toMatchObject({state:"NEVER_SENT", attempts:0});
});
