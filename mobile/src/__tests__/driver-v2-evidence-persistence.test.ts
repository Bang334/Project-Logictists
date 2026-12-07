import { createHash } from "node:crypto";
import { boundedSize, createEvidenceStore, opaqueFileRef, type Access, type LocalRow } from
  "../features/driver-v2/evidence/persistence";
import { fixtureMaxBytes } from "../features/driver-v2/evidence/model";

const bytes = Uint8Array.of(255, 216, 255, 224, 0, 1, 255, 217);
const now = 1760000000000;
const draft = { uri: "private-camera-fixture", capturedAt: now };
const scope = { ownerId: "driver-a", assignmentId: "asgn", tripId: "trip", executionId: "start" };
const target = { stopId: "stop", taskId: "task", allocationId: "allocation", packageId: "parcel" };
const access: Access = { ...scope, target, live: { scope, tripVersion: 30, unloadedAt: now } };
function testStore() {
  const files = new Map<string, Uint8Array>();
  const rows = new Map<string, LocalRow>();
  let count = 0;
  const fs = {
    readDraft: jest.fn(async () => bytes),
    writePrivate: jest.fn(async (key: string, content: Uint8Array) => { files.set(key, content.slice()); }),
    readPrivate: jest.fn(async (key: string) => {
      const content = files.get(key);
      if (!content) throw new Error("Missing");
      return content.slice();
    }),
    previewUri: (key: string) => "private://" + key,
  };
  const db = {
    list: jest.fn(async (a: Access) => [...rows.values()].filter(row =>
      row.request.scope.ownerId === a.ownerId && row.request.scope.assignmentId === a.assignmentId &&
      row.request.scope.tripId === a.tripId && row.request.target.taskId === a.target.taskId)),
    insert: jest.fn(async (row: LocalRow) => { rows.set(row.fileRef, row); }),
    change: jest.fn(async (row: LocalRow, state: LocalRow["state"], reason?: LocalRow["reason"]) => {
      expect(rows.get(row.fileRef)?.state).toBe(row.state);
      rows.set(row.fileRef, { ...row, state, reason });
    }),
  };
  const hash = jest.fn(async (data: Uint8Array) => createHash("sha256").update(data).digest("hex"));
  const open = () => createEvidenceStore(fs, db, hash,
    () => "00000000-0000-4000-8000-" + String(++count).padStart(12, "0"), () => now);
  return { files, rows, fs, db, hash, open, store: open() };
}
test("journal precedes private write and only verified bytes become pending without a receipt", async () => {
  const f = testStore();
  const row = await f.store.save(() => access, draft);
  expect(f.db.insert.mock.invocationCallOrder[0]).toBeLessThan(f.fs.writePrivate.mock.invocationCallOrder[0]);
  expect(f.fs.readPrivate.mock.invocationCallOrder[0]).toBeLessThan(f.db.change.mock.invocationCallOrder[0]);
  expect(row).toMatchObject({ state: "PENDING" });
  expect(row.receipt).toBeUndefined();
  expect((await f.open().recover(() => ({ ...access, live: undefined })))[0].uri).toBe("private://" + row.fileRef);
  expect(f.files.get(row.fileRef)).toEqual(bytes);
});

test("same bytes and double saves are serialized; replacement retains the original immutable file", async () => {
  const f = testStore();
  const [first, second] = await Promise.allSettled([f.store.save(() => access, draft), f.store.save(() => access, draft)]);
  expect(first.status).toBe("fulfilled");
  expect(second).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
  if (first.status !== "fulfilled") throw first.reason;
  f.fs.readDraft.mockResolvedValueOnce(Uint8Array.of(255, 216, 255, 224, 0, 9, 255, 217));
  const replacement = await f.store.save(() => access, draft, first.value.request.evidenceId);
  expect(replacement.request.replacesId).toBe(first.value.request.evidenceId);
  expect(replacement.request.idempotencyKey).not.toBe(first.value.request.idempotencyKey);
  expect(f.files.get(first.value.fileRef)).toEqual(bytes);
  expect([...f.rows.values()].map(x => x.state)).toEqual(["PENDING", "PENDING"]);
});

test("full storage leaves an intent that restart quarantines without inventing a file", async () => {
  const f = testStore();
  f.fs.writePrivate.mockRejectedValueOnce(new Error("Out of storage"));
  await expect(f.store.save(() => access, draft)).rejects.toThrow("Out of storage");
  expect((await f.open().recover(() => access))[0]).toMatchObject({ state: "QUARANTINED", reason: "INTERRUPTED" });
});

test("failed metadata commit safely recovers verified staged bytes only under the same scope/version", async () => {
  const f = testStore();
  f.db.change.mockRejectedValueOnce(new Error("SQLite unavailable"));
  await expect(f.store.save(() => access, draft)).rejects.toThrow("SQLite unavailable");
  expect((await f.open().recover(() => access))[0]).toMatchObject({ state: "PENDING" });
  const stale = testStore();
  stale.db.change.mockRejectedValueOnce(new Error("SQLite unavailable"));
  await expect(stale.store.save(() => access, draft)).rejects.toThrow();
  const changed: Access = { ...access, live: { scope, tripVersion: 31, unloadedAt: now } };
  expect((await stale.open().recover(() => changed))[0]).toMatchObject({ state: "QUARANTINED", reason: "SCOPE_CHANGED" });
});

test.each(["missing", "corrupt"])("restart quarantines a %s file and ignores unindexed bytes", async issue => {
  const f = testStore();
  const row = await f.store.save(() => access, draft);
  if (issue === "missing") f.files.delete(row.fileRef);
  else f.files.set(row.fileRef, Uint8Array.of(0, 1));
  f.files.set("orphan", bytes);
  const after = await f.open().recover(() => access);
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ state: "QUARANTINED", reason: "FILE_INTEGRITY" });
  expect(after[0].uri).toBeUndefined();
  expect(f.files.get("orphan")).toEqual(bytes);
});

test("logout during file I/O suppresses publication and another owner sees no evidence", async () => {
  const f = testStore();
  let allowed = true;
  f.fs.writePrivate.mockImplementationOnce(async (key, data) => {
    f.files.set(key, data);
    allowed = false;
  });
  await expect(f.store.save(() => {
    if (!allowed) throw new Error("Signed out");
    return access;
  }, draft)).rejects.toThrow("Signed out");
  expect(f.db.change).not.toHaveBeenCalled();
  expect(await f.open().recover(() => ({ ...access, ownerId: "driver-b", live: undefined }))).toEqual([]);
});

test("invalid paths, cap and mislabeled bytes fail before a journal is written", async () => {
  expect(() => opaqueFileRef("../../shared")).toThrow("INVALID");
  expect(() => boundedSize(fixtureMaxBytes + 1)).toThrow("INVALID");
  const f = testStore();
  f.fs.readDraft.mockResolvedValueOnce(Uint8Array.of(0, 0, 0));
  await expect(f.store.save(() => access, draft)).rejects.toThrow("INVALID");
  expect(f.db.insert).not.toHaveBeenCalled();
});
