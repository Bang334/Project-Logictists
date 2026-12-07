import { createHash } from "node:crypto";
import { createUploader, TransportError, type Attempt, type History, type UploadResult } from "../features/driver-v2/evidence/upload";
import type { Access, LocalRow } from "../features/driver-v2/evidence/persistence";

const image = Uint8Array.of(255, 216, 255, 224, 1, 255, 217);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const scope = { ownerId: "driver-a", assignmentId: "assignment", tripId: "trip", executionId: "execution" };
const target = { stopId: "stop", taskId: "task", packageId: "package", allocationId: "allocation" };
const row: LocalRow = { fileRef: "opaque-file", createdAt: 100, state: "PENDING", request: {
  scope, target, expectedTripVersion: 4, evidenceId: "evidence0001", idempotencyKey: "request0001",
  type: "PHOTO", mimeType: "image/jpeg", sizeBytes: image.length, contentHash: sha(image), capturedAt: 100,
} };
const result: UploadResult = { receipt: { ...row.request, authority: "DV7_FIXTURE", confirmedAt: 101 }, active: true };
const access = (tripVersion = 4): Access => ({ ...scope, target, live: { scope, tripVersion, unloadedAt: 99 } });

function setup() {
  let current: Attempt | undefined;
  let now = 1000;
  let bytes = image;
  const writes: Attempt[] = [];
  const history: History = {
    async read() { return current; },
    async write(_row, previous, next) {
      expect(current).toBe(previous);
      current = next;
      writes.push(next);
    },
  };
  return {
    writes, state: () => current, time: (n: number) => { now = n; },
    corrupt: () => { bytes = Uint8Array.of(1); },
    uploader: () => createUploader(history, async () => bytes, async value => sha(value), () => now),
  };
}

test("persists an attempt before upload and confirms only a validated receipt", async () => {
  const f = setup();
  const send = jest.fn(async (request, bytes) => {
    expect(f.state()).toMatchObject({ state: "UPLOADING", attempts: 1 });
    expect(request).toBe(row.request);
    expect(bytes).toEqual(image);
    return result;
  });
  await expect(f.uploader()(row, access, send)).resolves.toEqual(result);
  expect(f.state()).toMatchObject({ state: "CONFIRMED", receipt: result.receipt, revision: 2 });
});

test("lost response persists uncertainty and exact retry can reconcile after recreation", async () => {
  const f = setup();
  const send = jest.fn().mockRejectedValueOnce(new TransportError("UNCERTAIN")).mockResolvedValue(result);
  await f.uploader()(row, access, send);
  expect(f.state()).toMatchObject({ state: "SENT_UNCERTAIN", attempts: 1 });
  await f.uploader()(row, access, send);
  expect(send).toHaveBeenCalledTimes(1);
  f.time(5000);
  await f.uploader()(row, () => access(5), send);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(f.state()).toMatchObject({ state: "CONFIRMED", attempts: 2 });
});

test.each(["AUTH_PAUSED", "CONFLICT", "FAILED"] as const)("retains upload identity on %s", async state => {
  const f = setup();
  await f.uploader()(row, access, async () => { throw new TransportError(state); });
  expect(f.state()).toMatchObject({ state, attempts: 1, receipt: undefined });
});

test("stale unsent evidence and physically changed file fail before HTTP", async () => {
  const f = setup();
  const send = jest.fn(async () => result);
  await f.uploader()(row, () => access(5), send);
  expect(f.state()).toMatchObject({ state: "CONFLICT", attempts: 0 });
  const g = setup();
  g.corrupt();
  await g.uploader()(row, access, send);
  expect(g.state()).toMatchObject({ state: "QUARANTINED", attempts: 0 });
  expect(send).not.toHaveBeenCalled();
});

test("receipt mismatch or account switch cannot yield a confirmed projection", async () => {
  const f = setup();
  await f.uploader()(row, access, async () => ({ ...result, receipt: { ...result.receipt, sizeBytes: 0 } }));
  expect(f.state()?.state).toBe("QUARANTINED");
  const g = setup();
  let active = true;
  const guard = () => {
    if (!active) throw new Error("session closed");
    return access();
  };
  await expect(g.uploader()(row, guard, async () => { active = false; return result; })).resolves.toBeUndefined();
  expect(g.state()?.state).toBe("SENT_UNCERTAIN");
});

test("single-flight suppresses a second tap and inactive replay cannot restore proof", async () => {
  const f = setup();
  const upload = f.uploader();
  const send = jest.fn(async () => ({ ...result, active: false }));
  await Promise.all([upload(row, access, send), upload(row, access, send)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(f.state()?.state).toBe("SUPERSEDED");
});
