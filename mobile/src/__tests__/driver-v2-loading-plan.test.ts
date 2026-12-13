import { inflateSync } from "node:zlib";
import { createDriverV2Repository } from "../features/driver-v2/repository";
import { projectPoint, selectPackage, validatePlan, visibleFaces } from "../features/driver-v2/loading-plan/geometry";
import { loadingFixture } from "../features/driver-v2/loading-plan/fixture";
import { loadStep, sequenceFor, validateProjection } from "../features/driver-v2/loading-plan/model";
import { paintScene } from "../features/driver-v2/loading-plan/renderer";

const id = "dv1-asgn-plan";
const scope = { assignmentId: id, driverId: "driver-a", tripId: "DV1-TRIP-plan", assignmentVersion: 1, tripVersion: 1 };
function fixture() {
  const found = loadingFixture("plan", scope, false);
  if (!found) throw new Error("Expected fixture");
  return found.plan;
}

test("S1/S2 retain actual fixture geometry, units, step tasks and removed parcel", () => {
  const plan = validateProjection(fixture(), scope, 1);
  const s1 = loadStep(plan, "S1");
  const s2 = loadStep(plan, "S2");
  expect(s1.scene.vehicleCm).toEqual([600, 240, 240]);
  expect(s1.totalKg).toBe(250);
  expect(s2.totalKg).toBe(170);
  expect(s2.scene.boxes.map(box => box.packageId)).toEqual(["P-A", "P-B"]);
  const rotated = selectPackage(plan, plan, { stepId: "S1", packageId: "P-B" });
  expect(rotated).toMatchObject({ originCm: [70, 35, 80], originalCm: [60, 100, 50], effectiveCm: [100, 60, 50] });
  expect(selectPackage(plan, plan, { stepId: "S2", packageId: "P-C" })).toBeUndefined();
  expect(sequenceFor(plan, "UNLOAD", false)[0].tasks[0]).toMatchObject({ action: "UNLOAD", packageId: "P-C", stopId: scope.tripId + "-DEST" });
  expect(() => loadStep(plan, "unknown")).toThrow("INVALID");
});

test("orthographic cameras and isometric faces preserve axis direction", () => {
  expect(projectPoint([21, 9, 4], "top")).toEqual({ x: 21, y: 9, depth: 4 });
  expect(projectPoint([21, 9, 4], "side")).toEqual({ x: 21, y: -4, depth: 9 });
  expect(projectPoint([21, 9, 4], "rear")).toEqual({ x: -9, y: -4, depth: 21 });
  const scene = loadStep(fixture(), "S1").scene;
  expect(visibleFaces(scene.boxes[0], "iso").map(face => face.face)).toEqual(["side", "rear", "top"]);
  expect(projectPoint([600, 0, 0], "iso").x).toBeCloseTo(485.4102);
});

test("rejects overlapping, duplicate, out-of-bounds and incorrectly rotated placements", () => {
  const plan = fixture();
  const [a, b] = plan.steps[0].placements;
  const placements = (second: typeof a) => ({ ...plan, steps: [{ id: "S1", placements: [a, second] }] });
  expect(() => validatePlan(placements({ ...b, originMm: [700, 350, 700] }), plan)).toThrow("OVERLAPPING");
  expect(() => validatePlan(placements(a), plan)).toThrow("INVALID_PACKAGE_ID");
  expect(() => validatePlan(placements({ ...b, originMm: [5999, 350, 800] }), plan)).toThrow("OUT_OF_BOUNDS");
  expect(() => validatePlan(placements({ ...b, orientation: "ALIGNED_0" }), plan)).toThrow("INVALID_ORIENTATION");
  expect(() => validatePlan({ ...plan, vehicleMm: [Infinity, 4, 4] }, plan)).toThrow("INVALID_VEHICLE");
});

test("requires manifest identity, valid provided support, and current publication/scope", () => {
  const plan = fixture();
  expect(() => validateProjection(plan, { ...scope, driverId: "another" }, 1)).toThrow("UNAVAILABLE");
  expect(() => validateProjection(plan, scope, 2)).toThrow("STALE");
  expect(() => validateProjection({ ...plan, parcels: plan.parcels.slice(0, 2) }, scope, 1)).toThrow("INVALID");
  const [first, second] = plan.steps;
  const placements = first.placements.map(box => ({ ...box, supportedBy: undefined }));
  expect(validateProjection({ ...plan, steps: [{ ...first, placements }, second] }, scope, 1)).toBeTruthy();
  expect(() => validateProjection({ ...plan, steps: [{ ...first, placements: [
    placements[0], { ...placements[1], supportedBy: "P-X" }, placements[2],
  ] }, second] }, scope, 1)).toThrow("INVALID");
});

test("fixture read validates scope and publication, refresh replaces stale geometry, no command is written", async () => {
  const repo = createDriverV2Repository();
  const owner = repo.signIn("dv1.qa");
  const other = repo.signIn("dv1.other");
  const before = repo.read(owner, id).detail;
  await expect(repo.readLoadingPlan(other, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(repo.readLoadingPlan(owner, id, { tripId: "wrong" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(repo.readLoadingPlan(owner, "dv1-asgn-revoked")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(repo.readLoadingPlan(owner, "dv1-asgn-plan-invalid")).rejects.toMatchObject({ code: "INVALID" });
  await expect(repo.readLoadingPlan(owner, "dv1-asgn-plan-unpublished")).resolves.toBeNull();
  await expect(repo.readLoadingPlan(owner, "dv1-asgn-main")).resolves.toBeNull();
  const stale = "dv1-asgn-plan-replan";
  await expect(repo.readLoadingPlan(owner, stale)).rejects.toMatchObject({ code: "STALE" });
  await expect(repo.readLoadingPlan(owner, stale, { refresh: true })).resolves.toMatchObject({ revision: 2 });
  await expect(repo.readLoadingPlan(owner, stale)).resolves.toMatchObject({ revision: 2 });
  await expect(repo.readLoadingPlan(owner, id)).resolves.toMatchObject({ revision: 1 });
  expect(repo.read(owner, id).detail).toEqual(before);
});

test("RELIEF is denied its own plan; stale sessions and revoked assignments are rejected", async () => {
  let unblock: () => void = () => {};
  let now = Date.now();
  const repo = createDriverV2Repository({ now: () => now, deliver: () => new Promise(resolve => { unblock = resolve; }) });
  const relief = repo.signIn("dv1.relief");
  await expect(repo.readLoadingPlan(relief, "dv1-asgn-plan-relief")).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(() => repo.readExecution(relief, "dv1-asgn-plan-relief")).toThrow("NOT_FOUND");
  const owner = repo.signIn("dv1.qa");
  const read = repo.readLoadingPlan(owner, id);
  repo.reassignBeforeStart(id, "driver-b");
  unblock();
  await expect(read).rejects.toMatchObject({ code: "NOT_FOUND" });
  const expires = repo.signIn("dv1.expired");
  const late = repo.readLoadingPlan(expires, "dv1-asgn-plan-replan", { refresh: true });
  now += 13000;
  unblock();
  await expect(late).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  const loggedOut = repo.readLoadingPlan(owner, "dv1-asgn-plan-replan", { refresh: true });
  repo.signOut(owner);
  unblock();
  await expect(loggedOut).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  await expect(repo.readLoadingPlan(repo.signIn("dv1.other"), id)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test.each([10, 50, 100])("density scenario validates and renders %i parcels", async count => {
  const repo = createDriverV2Repository();
  const plan = await repo.readLoadingPlan(repo.signIn("dv1.qa"), "dv1-asgn-plan-" + count);
  if (!plan) throw new Error("Expected density fixture");
  const { scene } = loadStep(plan, "S1");
  expect(scene.boxes).toHaveLength(count);
  const png = Buffer.from(paintScene(scene, "iso", 1).split(",")[1], "base64");
  expect(png.readUInt32BE(16)).toBe(480);
  expect(png.readUInt32BE(20)).toBe(330);
  const idat = png.indexOf("IDAT");
  const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  expect(rows.length).toBe((480 * 3 + 1) * 330);
  expect(rows.indexOf(Buffer.from([82, 188, 230]))).toBeGreaterThan(0);
});
