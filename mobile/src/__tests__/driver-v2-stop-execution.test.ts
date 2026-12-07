import { createHash } from "node:crypto";
import { advanceEvidence, captureEvidence, type TransferIdentity } from "../features/driver-v2/evidence/model";
import { createFixtureIncidents, validIncidentReceipt, type IncidentRequest } from "../features/driver-v2/incidents/fixture-authority";
import { createDriverV2Repository, type StopCommand } from "../features/driver-v2/repository";
import { loadStep } from "../features/driver-v2/loading-plan/model";
import type { StopAction, StopTarget } from "../features/driver-v2/stop-execution/policy";

const seedTime = Date.parse("2026-12-04T01:00:00Z");
function setup(suffix = "plan-dv3", username = "dv1.qa", deliver?: () => Promise<void>, evidenceDigest = async (bytes: Uint8Array) => contentHash(bytes)) {
  let now = seedTime;
  const repo = createDriverV2Repository({ now: () => now, deliver, evidenceDigest });
  const id = "dv1-asgn-" + suffix;
  const owner = repo.signIn(username);
  function dv1(type: "ACCEPT" | "START") {
    const { detail } = repo.read(owner, id);
    return { type, assignmentId: id, tripId: detail.trip.id, submissionId: repo.nextSubmissionId(owner),
      expectedVersion: detail.version, expectedTripVersion: detail.trip.version };
  }
  const accept = () => repo.submit(owner, dv1("ACCEPT"));
  const start = () => repo.submit(owner, dv1("START"));
  const view = () => {
    const value = repo.readStopExecution(owner, id);
    if (!value) throw new Error("Missing execution fixture");
    return value;
  };
  const command = (type: StopAction, target: StopTarget, session = owner): StopCommand => {
    const { detail } = repo.read(session, id);
    return { type, target, generation: session.generation,
      assignmentId: id, tripId: detail.trip.id, submissionId: repo.nextSubmissionId(session),
      expectedVersion: detail.version, expectedTripVersion: detail.trip.version };
  };
  const target = (packageId: string) => {
    const projected = view();
    const task = projected.tasks.find(row => row.stopId === projected.current?.id && row.packageId === packageId);
    if (!task) throw new Error("Missing task");
    return { stopId: task.stopId, taskId: task.id, packageId, allocationId: task.allocationId, planRevision: projected.revision };
  };
  const run = (type: StopAction, parcel?: string) => {
    const projected = view();
    const stopId = (type === "COMPLETE" ? projected.stops.at(-1) : projected.current)?.id;
    if (!stopId) throw new Error("Missing stop");
    return repo.submit(owner, command(type, parcel ? target(parcel) : { stopId }));
  };
  return { repo, owner, id, accept, start, view, command, target, run, now: () => now, advance: (ms: number) => { now += ms; } };
}
type Fixture = ReturnType<typeof setup>;
async function origin(fixture: Fixture) {
  await fixture.accept();
  await fixture.start();
  await fixture.run("ARRIVE");
  for (const id of ["P-A", "P-B", "P-C"]) {
    await fixture.run("PICKUP", id);
    await fixture.run("LOAD", id);
  }
  await fixture.run("DEPART");
}
async function handover(fixture: Fixture, parcel: string) {
  await fixture.run("UNLOAD", parcel);
  await fixture.run("HANDOVER", parcel);
}
async function fullyDeparted(fixture: Fixture) {
  await origin(fixture);
  await fixture.run("ARRIVE");
  await handover(fixture, "P-C");
  fixture.advance(12000);
  await fixture.run("DEPART");
  await fixture.run("ARRIVE");
  await handover(fixture, "P-A");
  await handover(fixture, "P-B");
  fixture.advance(12000);
  await fixture.run("DEPART");
}

test("Accept keeps Trip dispatched; explicit confirmed Start grants stop commands", async () => {
  const f = setup();
  const firstStop = f.repo.read(f.owner, f.id).detail.trip.stops[0].id;
  await expect(f.repo.submit(f.owner, f.command("ARRIVE", { stopId: firstStop }))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await f.accept();
  expect(f.repo.read(f.owner, f.id).detail.trip.status).toBe("DISPATCHED");
  await expect(f.repo.submit(f.owner, f.command("ARRIVE", { stopId: firstStop }))).rejects.toMatchObject({ code: "FORBIDDEN" });
  await f.start();
  expect(f.view().current?.actual).toEqual({});
  await f.run("ARRIVE");
  expect(f.view().current?.actual.arrivedAt).toBe(seedTime);
});

test("wrong stop, wrong task identity, before arrival and partial pickup remain blocked", async () => {
  const f = setup();
  await f.accept();
  await f.start();
  const second = f.view().stops[1].id;
  await expect(f.repo.submit(f.owner, f.command("ARRIVE", { stopId: second }))).rejects.toMatchObject({ code: "STOP_SEQUENCE" });
  await expect(f.run("PICKUP", "P-A")).rejects.toMatchObject({ code: "NOT_ARRIVED" });
  await f.run("ARRIVE");
  const target = f.target("P-A");
  await expect(f.repo.submit(f.owner, f.command("PICKUP", { ...target, packageId: "P-B" })))
    .rejects.toMatchObject({ code: "TASK_SCOPE" });
  await expect(f.run("LOAD", "P-A")).rejects.toMatchObject({ code: "TASK_STATE" });
  await f.run("PICKUP", "P-A");
  const load = f.command("LOAD", target);
  const receipt = await f.repo.submit(f.owner, load);
  expect(f.view().actual.parcels["P-A"]).toMatchObject({ loadedAt: seedTime });
  await expect(f.repo.submit(f.owner, load)).resolves.toEqual(receipt);
  await expect(f.run("LOAD", "P-A")).rejects.toMatchObject({ code: "TASK_STATE" });
  await expect(f.run("DEPART")).rejects.toMatchObject({ code: "TASKS_PENDING" });
  await expect(f.run("COMPLETE")).rejects.toMatchObject({ code: "TRIP_INCOMPLETE" });
});

test("missing source receipt stays missing; driver cannot create a source receipt", async () => {
  const f = setup("plan-dv3-no-receipt");
  await f.accept();
  await f.start();
  await f.run("ARRIVE");
  await expect(f.run("PICKUP", "P-B")).rejects.toMatchObject({ code: "SOURCE_RECEIPT_REQUIRED" });
  expect(f.view().actual.parcels["P-B"]).toBeUndefined();
});

test("planned S2/S3 never affect actual custody; stale published revision blocks dependent commands", async () => {
  const f = setup("plan-dv3-stale");
  await f.accept();
  await f.start();
  await f.run("ARRIVE");
  await f.run("PICKUP", "P-C");
  await expect(f.run("LOAD", "P-C")).rejects.toMatchObject({ code: "PLAN_STALE" });
  const before = f.view().actual;
  const plan = await f.repo.readLoadingPlan(f.owner, f.id, { refresh: true });
  if (!plan) throw new Error("Expected revised plan");
  expect(loadStep(plan, "S2").totalKg).toBe(170);
  expect(loadStep(plan, "S3").totalKg).toBe(0);
  expect(f.view().actual).toEqual(before);
  await expect(f.repo.submit(f.owner, f.command("LOAD", { ...f.target("P-C"), planRevision: 1 })))
    .rejects.toMatchObject({ code: "PLAN_STALE" });
  await f.run("LOAD", "P-C");
  expect(f.view().actual.parcels["P-C"]?.loadedAt).toBe(seedTime);
});

test("unload does not deliver; handover and independent warehouse acceptance have separate scope and time", async () => {
  const f = setup();
  await origin(f);
  await f.run("ARRIVE");
  const wrong = f.view().tasks.find(task => task.action === "UNLOAD" && task.packageId === "P-A");
  if (!wrong) throw new Error("Expected P-A task");
  await expect(f.repo.submit(f.owner, f.command("UNLOAD", { ...wrong })))
    .rejects.toMatchObject({ code: "STOP_SEQUENCE" });
  await f.run("UNLOAD", "P-C");
  expect(f.view().tasks.find(task => task.id === f.target("P-C").taskId)?.custody).toBe("DRIVER_AT_HUB");
  await f.run("HANDOVER", "P-C");
  const task = () => f.view().tasks.find(row => row.id === f.target("P-C").taskId);
  expect(task()?.acceptance).toBeUndefined();
  expect(task()?.parcel.handover).toMatchObject({ assignmentId: f.id, driverId: f.owner.driverId, at: seedTime });
  await expect(f.run("DEPART")).rejects.toMatchObject({ code: "ACCEPTANCE_PENDING" });
  f.advance(12000);
  expect(task()?.acceptance).toMatchObject({ outcome: "ACCEPTED", delivered: true, at: seedTime + 12000,
    hubId: f.view().current?.id });
});

test.each([
  ["wrong-hub", "WRONG_HUB", "DRIVER_AT_HUB"], ["missing", "MISSING", "UNKNOWN"],
  ["held", "DAMAGED_HELD", "DESTINATION_HUB"], ["rejected", "REJECTED", "DRIVER_AT_HUB"],
  ["unknown", "UNKNOWN", "UNKNOWN"], ["damage", "DAMAGED_ACCEPTED", "DESTINATION_HUB"],
] as const)("warehouse case %s projects exception and custody", async (scenario, outcome, custody) => {
  const f = setup("plan-dv3-" + scenario);
  await origin(f);
  await f.run("ARRIVE");
  await handover(f, "P-C");
  f.advance(12000);
  const task = f.view().tasks.find(row => row.action === "UNLOAD" && row.packageId === "P-C");
  expect(task).toMatchObject({ custody, acceptance: { outcome, delivered: outcome === "DAMAGED_ACCEPTED" } });
  if (outcome === "DAMAGED_ACCEPTED") await f.run("DEPART");
  else await expect(f.run("DEPART")).rejects.toMatchObject({ code: "CUSTODY_UNRESOLVED" });
});

test("partial warehouse acceptance at final stop prevents departure", async () => {
  const f = setup("plan-dv3-partial");
  await origin(f);
  await f.run("ARRIVE");
  await handover(f, "P-C");
  f.advance(12000);
  await f.run("DEPART");
  await f.run("ARRIVE");
  await handover(f, "P-A");
  await handover(f, "P-B");
  f.advance(12000);
  const tasks = f.view().tasks.filter(task => task.stopId === f.view().current?.id);
  expect(tasks.map(task => task.acceptance?.delivered)).toEqual([true, undefined]);
  await expect(f.run("DEPART")).rejects.toMatchObject({ code: "ACCEPTANCE_PENDING" });
});

test("explicit Complete records timestamp and one receipt, keeps package task/Order statuses separate", async () => {
  const f = setup();
  await fullyDeparted(f);
  expect(f.repo.read(f.owner, f.id).detail.trip.status).toBe("IN_PROGRESS");
  const stopId = f.view().stops.at(-1)?.id ?? "";
  const command = f.command("COMPLETE", { stopId });
  const receipt = await f.repo.submit(f.owner, command);
  await expect(f.repo.submit(f.owner, command)).resolves.toEqual(receipt);
  expect(f.view().actual.completedAt).toBe(receipt.occurredAt);
  expect(f.repo.read(f.owner, f.id).detail).toMatchObject({ status: "ACCEPTED", trip: { status: "COMPLETED" } });
  expect(f.repo.read(f.owner, f.id).detail.trip.stops.every(stop => stop.status === "PENDING")).toBe(true);
  await expect(f.run("COMPLETE")).rejects.toMatchObject({ code: "INVALID_STATE" });
});

test("proof-required variant has no photo despite warehouse acceptance", async () => {
  const f = setup("plan-dv3-proof");
  await fullyDeparted(f);
  await expect(f.run("COMPLETE")).rejects.toMatchObject({ code: "PROOF_REQUIRED" });
  expect(f.view().completed).toBe(false);
});

test("uncertain Arrive blocks dependent actions and exact retry clears pending", async () => {
  const f = setup("plan-dv3", "dv3.uncertain");
  await f.accept();
  await f.start();
  const arrive = f.command("ARRIVE", { stopId: f.view().current?.id ?? "" });
  await expect(f.repo.submit(f.owner, arrive)).rejects.toMatchObject({ code: "UNCERTAIN" });
  await expect(f.run("PICKUP", "P-A")).rejects.toMatchObject({ code: "COMMAND_UNCERTAIN" });
  await expect(f.repo.submit(f.owner, { ...arrive, target: { stopId: "different" } })).rejects.toMatchObject({ code: "KEY_CONFLICT" });
  const receipt = await f.repo.submit(f.owner, arrive);
  expect(f.view().pending).toBeUndefined();
  expect(f.view().scope.tripVersion).toBe(receipt.tripVersion);
  await f.run("PICKUP", "P-A");
});

test("lost Start never unlocks a fresh execution deep link or direct Arrive", async () => {
  const f = setup("plan-dv3", "dv1.uncertain");
  await f.accept();
  await expect(f.start()).rejects.toMatchObject({ code: "UNCERTAIN" });
  expect(() => f.repo.readExecution(f.owner, f.id)).toThrow("FORBIDDEN");
  const detail = f.repo.read(f.owner, f.id);
  await expect(f.repo.submit(f.owner, f.command("ARRIVE", { stopId: detail.detail.trip.stops[0].id })))
    .rejects.toMatchObject({ code: "FORBIDDEN" });
  if (!detail.pendingStart) throw new Error("Expected recoverable pending Start");
  await f.repo.submit(f.owner, detail.pendingStart);
  expect(f.view().current?.actual).toEqual({});
});

test("role, owner, reassignment, duplicate PRIMARY and offline all fail closed", async () => {
  const f = setup();
  await f.accept();
  await f.start();
  const target = { stopId: f.view().current?.id ?? "" };
  const command = f.command("ARRIVE", target);
  const actors: [string, string][] = [["dv1.relief", "NOT_FOUND"], ["dv1.other", "NOT_FOUND"], ["dv1.offline", "OFFLINE"]];
  for (const [username, code] of actors) {
    await expect(f.repo.submit(f.repo.signIn(username), command)).rejects.toMatchObject({ code });
  }
  const relief = f.repo.signIn("dv1.relief");
  expect(() => f.repo.readStopExecution(relief, "dv1-asgn-relief")).toThrow("NOT_FOUND");
  expect(() => f.repo.readStopExecution(f.owner, "dv1-asgn-conflict")).toThrow("NOT_FOUND");
  const reassigned = setup();
  const old = reassigned.command("ARRIVE", { stopId: target.stopId });
  reassigned.repo.reassignBeforeStart(reassigned.id, "driver-b");
  await expect(reassigned.repo.submit(reassigned.owner, old)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("two devices cannot change the same expected version; a logged-out response cannot be received", async () => {
  let unblock: (() => void) | undefined;
  let delay = false;
  const f = setup("plan-dv3", "dv1.qa", () => delay ? new Promise(resolve => { unblock = resolve; }) : Promise.resolve());
  await f.accept();
  await f.start();
  const other = f.repo.signIn("dv1.qa");
  const target = { stopId: f.view().current?.id ?? "" };
  const a = f.command("ARRIVE", target);
  const b = f.command("ARRIVE", target, other);
  delay = true;
  const late = f.repo.submit(f.owner, a);
  await expect(f.repo.submit(other, b)).rejects.toMatchObject({ code: "STALE_VERSION" });
  f.repo.signOut(f.owner);
  unblock?.();
  await expect(late).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  delay = false;
  await expect(f.repo.submit(other, a)).resolves.toMatchObject({ submissionId: a.submissionId });
});

const imageBytes = Uint8Array.of(255, 216, 255, 224, 0, 16, 255, 217);
const contentHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function atUnload(suffix = "plan-dv3-evidence", deliver?: () => Promise<void>,
  digest?: (bytes: Uint8Array) => Promise<string>) {
  const f = setup(suffix, "dv1.qa", deliver, digest);
  await origin(f);
  await f.run("ARRIVE");
  await f.run("UNLOAD", "P-C");
  return f;
}
function uploadRequest(f: Fixture, parcel = "P-C", id = "photo0001", type: TransferIdentity["type"] = "PHOTO",
  bytes = imageBytes): TransferIdentity {
  const target = f.target(parcel);
  if (!target.taskId || !target.allocationId) throw new Error("Expected handover target");
  return { scope: f.view().evidenceScope, target: { stopId: target.stopId, packageId: parcel,
    taskId: target.taskId, allocationId: target.allocationId }, expectedTripVersion: f.view().scope.tripVersion,
    evidenceId: id, idempotencyKey: "key-" + id, type, mimeType: "image/jpeg", sizeBytes: bytes.length,
    contentHash: contentHash(bytes), capturedAt: f.now() };
}
const photo = (f: Fixture, parcel = "P-C") => f.repo.uploadFixtureEvidence(f.owner, uploadRequest(f, parcel), imageBytes);

test("incident receipt restoration preserves exact retry and rejects altered approval fields", async () => {
  const f = await atUnload();
  const view = f.view();
  const request: IncidentRequest = {
    scope: view.evidenceScope, target: { kind: "TRIP" }, expectedTripVersion: view.scope.tripVersion,
    type: "OTHER", description: "QA observation", observedAt: f.now(), idempotencyKey: "incident-qa-100",
  };
  const receipt = f.repo.reportFixtureIncident(f.owner, request);
  expect(validIncidentReceipt(request, receipt)).toBe(true);
  expect(validIncidentReceipt(request, { ...receipt, idempotencyKey: "incident-qa-101" })).toBe(false);
  expect(validIncidentReceipt(request, { ...receipt, target: { kind: "STOP", stopId: "other-stop" } })).toBe(false);
  expect(validIncidentReceipt(request, { ...receipt, reportedAt: f.now() - 1 })).toBe(false);
  const restored = createFixtureIncidents(() => f.now() + 5000);
  restored.restore([receipt]);
  expect(restored.report(request, (_request, replay) => {
    expect(replay).toBe(true);
    return undefined;
  })).toEqual(receipt);
  expect(() => restored.report({ ...request, description: "Changed" }, () => undefined))
    .toThrow(expect.objectContaining({ code: "CONFLICT" }));
});

test.each(["held", "wrong-hub"] as const)("DV7 PHOTO in %s scenario cannot substitute for authorized acceptance", async scenario => {
  const f = await atUnload("plan-dv3-evidence-" + scenario);
  await photo(f);
  const view = f.view();
  const req = uploadRequest(f);
  f.repo.reportFixtureIncident(f.owner, {
    scope: req.scope, target: { ...req.target, kind: "PACKAGE" }, expectedTripVersion: view.scope.tripVersion,
    type: scenario === "held" ? "DAMAGED_PACKAGE" : "WRONG_HUB", description: "QA disposition",
    observedAt: f.now(), idempotencyKey: "incident-hub-scope",
  });
  await f.run("HANDOVER", "P-C");
  f.advance(12001);
  const task = f.view().tasks.find(item => item.id === req.target.taskId);
  expect(task?.acceptance).toMatchObject({ delivered: false, outcome: scenario === "held" ? "DAMAGED_HELD" : "WRONG_HUB" });
  expect(f.view().blockingIncident).toBe(true);
  await expect(f.run("DEPART")).rejects.toMatchObject({ code: "CUSTODY_UNRESOLVED" });
  await expect(f.run("COMPLETE")).rejects.toMatchObject({ code: "TRIP_INCOMPLETE" });
});

test("DV7 local capture is limited to an unloaded current task and archive remains owner-scoped", async () => {
  const f = setup("plan-dv3-evidence");
  const task = f.repo.evidenceTasks(f.owner, f.id).find(row => row.packageId === "P-C")!;
  expect(f.repo.localEvidenceAccess(f.owner, f.id, task.taskId).live).toBeUndefined();
  await origin(f);
  await f.run("ARRIVE");
  expect(f.repo.localEvidenceAccess(f.owner, f.id, task.taskId).live).toBeUndefined();
  await f.run("UNLOAD", "P-C");
  const access = f.repo.localEvidenceAccess(f.owner, f.id, task.taskId);
  expect(access).toMatchObject({
    ownerId: f.owner.driverId,
    assignmentId: f.id,
    target: { taskId: task.taskId, packageId: "P-C" },
    live: { scope: f.view().evidenceScope, tripVersion: f.view().scope.tripVersion },
  });
  expect(() => f.repo.localEvidenceAccess(f.owner, f.id, "unknown-task")).toThrow();
  const other = f.repo.signIn("dv1.other");
  expect(() => f.repo.localEvidenceAccess(other, f.id, task.taskId)).toThrow();
  const restored = setup("plan-dv3-evidence");
  const archive = restored.repo.localEvidenceAccess(restored.owner, restored.id, task.taskId);
  expect(archive.target).toEqual(access.target);
  expect(archive.live).toBeUndefined();
});

test("DV7 confirmed photo gates handover and independent acceptance per package; Trip does not emit Order completion", async () => {
  const f = await atUnload();
  await expect(f.run("HANDOVER", "P-C")).rejects.toMatchObject({ code: "PROOF_REQUIRED" });
  await f.repo.uploadFixtureEvidence(f.owner, uploadRequest(f, "P-C", "sign0001", "SIGNATURE"), imageBytes);
  f.advance(12_000);
  expect(f.view().tasks.find(row => row.action === "UNLOAD" && row.packageId === "P-C")?.acceptance).toBeUndefined();
  await expect(f.run("HANDOVER", "P-C")).rejects.toMatchObject({ code: "PROOF_REQUIRED" });
  await photo(f);
  await f.run("HANDOVER", "P-C");
  await expect(f.run("DEPART")).rejects.toMatchObject({ code: "ACCEPTANCE_PENDING" });
  f.advance(12_000);
  await f.run("DEPART");
  await f.run("ARRIVE");
  for (const parcel of ["P-A", "P-B"]) {
    await f.run("UNLOAD", parcel);
    await expect(f.run("HANDOVER", parcel)).rejects.toMatchObject({ code: "PROOF_REQUIRED" });
    await f.repo.uploadFixtureEvidence(f.owner, uploadRequest(f, parcel, "new-photo-" + parcel), imageBytes);
    await f.run("HANDOVER", parcel);
  }
  f.advance(12_000);
  await f.run("DEPART");
  const receipt = await f.run("COMPLETE");
  expect(f.view().completed).toBe(true);
  expect(receipt).not.toHaveProperty("order");
});

test.each([
  { mimeType: "application/octet-stream" }, { mimeType: "image/png" }, { sizeBytes: 0 },
  { sizeBytes: 9_000_000 }, { contentHash: "a".repeat(64) }, { capturedAt: NaN }, { capturedAt: 1 },
])("DV7 rejects invalid metadata or mismatching file bytes %j", async change => {
  const f = await atUnload();
  await expect(f.repo.uploadFixtureEvidence(f.owner, { ...uploadRequest(f), ...change }, imageBytes)).rejects.toBeInstanceOf(Error);
  expect(await f.repo.readFixtureEvidence(f.owner, f.view().evidenceScope, uploadRequest(f).target)).toEqual([]);
});

test("DV7 validates byte signature, offline local states, and a matching authoritative receipt", async () => {
  const f = await atUnload();
  const req = uploadRequest(f);
  const fake = Uint8Array.from(imageBytes, () => 0);
  expect(() => captureEvidence(req, "file0001", f.now(), fake)).toThrow("INVALID");
  expect(() => captureEvidence(req, "file:///secret/photo", f.now(), imageBytes)).toThrow("INVALID");
  const local = captureEvidence(req, "file0001", f.now(), imageBytes);
  const sending = advanceEvidence(advanceEvidence(local, "PENDING"), "UPLOADING");
  expect(() => advanceEvidence(sending, "CONFIRMED")).toThrow("RECEIPT_MISMATCH");
  const failed = advanceEvidence(sending, "FAILED");
  expect(failed.receipt).toBeUndefined();
  await expect(f.run("HANDOVER", "P-C")).rejects.toMatchObject({ code: "PROOF_REQUIRED" });
  const receipt = await photo(f);
  expect(() => advanceEvidence(sending, "CONFIRMED", { ...receipt, evidenceId: "wrong0001" })).toThrow("RECEIPT_MISMATCH");
  expect(advanceEvidence(sending, "CONFIRMED", receipt)).toMatchObject({ state: "CONFIRMED" });
});

test("DV7 lost response exact retry after command progress, key/payload conflict and active replacement", async () => {
  const f = await atUnload();
  const req = uploadRequest(f);
  await f.repo.uploadFixtureEvidence(f.owner, req, imageBytes); // Receipt intentionally ignored to model transport loss.
  await f.run("HANDOVER", "P-C");
  const replay = await f.repo.uploadFixtureEvidence(f.owner, req, imageBytes);
  expect(replay).toBe(await f.repo.uploadFixtureEvidence(f.owner, req, imageBytes));
  await expect(f.repo.uploadFixtureEvidence(f.owner, { ...req, evidenceId: "changed01" }, imageBytes)).rejects.toThrow("CONFLICT");
  await expect(f.repo.uploadFixtureEvidence(f.owner, uploadRequest(f, "P-C", "photo0002"), imageBytes)).rejects.toThrow("CONFLICT");
  const newBytes = Uint8Array.from(imageBytes); newBytes[5]++;
  const replacement = { ...uploadRequest(f, "P-C", "photo0003", "PHOTO", newBytes), replacesId: req.evidenceId };
  await f.repo.uploadFixtureEvidence(f.owner, replacement, newBytes);
  expect((await f.repo.readFixtureEvidence(f.owner, req.scope, req.target)).map(x => x.evidenceId)).toEqual(["photo0003"]);
});

test("DV7 rejects wrong owners and non-primary sessions, wrong Trip, Stop and Package", async () => {
  const f = await atUnload();
  const req = uploadRequest(f);
  for (const account of ["dv1.other", "dv1.relief", "dv1.secondary", "dv1.unknown-role"]) {
    await expect(f.repo.uploadFixtureEvidence(f.repo.signIn(account), req, imageBytes)).rejects.toThrow("NOT_FOUND");
  }
  await expect(f.repo.uploadFixtureEvidence(f.owner, { ...req, scope: { ...req.scope, tripId: "wrong" } }, imageBytes)).rejects.toThrow("SCOPE");
  for (const field of ["stopId", "packageId", "taskId", "allocationId"] as const) {
    await expect(f.repo.uploadFixtureEvidence(f.owner, { ...req, target: { ...req.target, [field]: "wrong" } }, imageBytes)).rejects.toThrow("SCOPE");
  }
});

test("DV7 checks session again after digest and evidence read", async () => {
  let resume!: () => void;
  let wait = false;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const f = await atUnload("plan-dv3-evidence", async () => { if (wait) await gate; },
    async bytes => { await gate; return contentHash(bytes); });
  const req = uploadRequest(f);
  const upload = f.repo.uploadFixtureEvidence(f.owner, req, imageBytes);
  wait = true;
  const read = f.repo.readFixtureEvidence(f.owner, req.scope, req.target);
  f.repo.signOut(f.owner);
  resume();
  await expect(upload).rejects.toThrow("SESSION_EXPIRED");
  await expect(read).rejects.toThrow("SESSION_EXPIRED");
  const next = f.repo.signIn("dv1.qa");
  expect(await f.repo.readFixtureEvidence(next, req.scope, req.target)).toEqual([]);
});

test.each(["MISSING_PACKAGE", "WRONG_HUB", "WAREHOUSE_REFUSED", "DAMAGED_PACKAGE"] as const)(
  "DV7 %s remains open and blocks completion without authorized resolution", async type => {
    const f = await atUnload();
    const request: IncidentRequest = { scope: f.view().evidenceScope, target: { kind: "PACKAGE", ...uploadRequest(f).target },
      type, description: "Observation at hub", idempotencyKey: "incident01", expectedTripVersion: f.view().scope.tripVersion,
      observedAt: f.now() };
    const receipt = f.repo.reportFixtureIncident(f.owner, request);
    expect(receipt).toMatchObject({ state: "OPEN", authority: "DV7_FIXTURE", recordedCustody: "DRIVER_AT_HUB" });
    expect(f.repo.reportFixtureIncident(f.owner, request)).toBe(receipt);
    expect(() => f.repo.reportFixtureIncident(f.owner, { ...request, description: "Different observation" })).toThrow("CONFLICT");
    expect(f.repo).not.toHaveProperty("resolveIncident");
    await photo(f);
    await f.run("HANDOVER", "P-C");
    f.advance(12_000);
    await f.run("DEPART");
    await f.run("ARRIVE");
    for (const parcel of ["P-A", "P-B"]) {
      await f.run("UNLOAD", parcel);
      await f.repo.uploadFixtureEvidence(f.owner, uploadRequest(f, parcel, "new-photo-" + parcel), imageBytes);
      await f.run("HANDOVER", parcel);
    }
    f.advance(12_000);
    await f.run("DEPART");
    await expect(f.run("COMPLETE")).rejects.toMatchObject({ code: "INCIDENT_BLOCKING" });
  });

test("DV7 independent damaged acceptance does not erase the incident and custody follows the warehouse", async () => {
  const f = await atUnload("plan-dv3-evidence-damage");
  const req = uploadRequest(f);
  f.repo.reportFixtureIncident(f.owner, { scope: req.scope, target: { kind: "PACKAGE", ...req.target },
    expectedTripVersion: req.expectedTripVersion, type: "DAMAGED_PACKAGE", description: "Damaged wrap",
    idempotencyKey: "incident01", observedAt: f.now(), observedCondition: "DAMAGED" });
  expect(f.view().blockingIncident).toBe(true);
  await photo(f);
  await f.run("HANDOVER", "P-C");
  f.advance(12_000);
  expect(f.view().tasks.find(task => task.id === req.target.taskId)).toMatchObject({
    custody: "DESTINATION_HUB", acceptance: { outcome: "DAMAGED_ACCEPTED", delivered: true },
  });
  expect(f.view().blockingIncident).toBe(false);
  expect(f.repo.listFixtureIncidents(f.owner, req.scope)[0].state).toBe("OPEN");
});

test("DV7 rejects deep links to revoked and duplicate PRIMARY assignments and writes with stale versions", async () => {
  const f = await atUnload();
  const req = uploadRequest(f);
  for (const variant of ["revoked", "conflict"]) {
    const scope = { ...req.scope, assignmentId: "dv1-asgn-" + variant, tripId: "DV1-TRIP-" + variant };
    await expect(f.repo.readFixtureEvidence(f.owner, scope, req.target)).rejects.toThrow("NOT_FOUND");
    await expect(f.repo.uploadFixtureEvidence(f.owner, { ...req, scope }, imageBytes)).rejects.toThrow("NOT_FOUND");
  }
  await expect(f.repo.uploadFixtureEvidence(f.owner, { ...req, expectedTripVersion: req.expectedTripVersion - 1 }, imageBytes))
    .rejects.toThrow("STALE");
  expect(await f.repo.readFixtureEvidence(f.owner, req.scope, req.target)).toEqual([]);
});

test("DV7 trip and stop observations are scoped and do not apply a custody or warehouse decision", async () => {
  const f = await atUnload();
  const evidence = uploadRequest(f);
  const base = { scope: evidence.scope, description: "Warehouse observation", observedAt: f.now(),
    expectedTripVersion: evidence.expectedTripVersion, type: "OTHER" as const };
  const before = f.view().actual;
  const report = (input: IncidentRequest) => f.repo.reportFixtureIncident(f.owner, input);
  report({ ...base, target: { kind: "TRIP" }, idempotencyKey: "trip-note" });
  report({ ...base, target: { kind: "STOP", stopId: evidence.target.stopId }, idempotencyKey: "stop-note" });
  expect(() => report({ ...base, target: { kind: "STOP", stopId: "wrong" }, idempotencyKey: "wrong-stop" })).toThrow("SCOPE");
  expect(() => report({ ...base, target: { kind: "PACKAGE", ...evidence.target },
    idempotencyKey: "fake-proof", evidenceIds: ["photo0001"] })).toThrow("SCOPE");
  expect(f.repo.listFixtureIncidents(f.owner, base.scope)).toHaveLength(2);
  expect(f.view().actual).toBe(before);
  expect(f.view().blockingIncident).toBe(false);
});
