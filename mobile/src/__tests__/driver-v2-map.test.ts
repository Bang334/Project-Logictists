import { canLoadMapRenderer } from "../features/driver-v2/map/renderer-gate";
import { cameraMode, fitBounds } from "../features/driver-v2/map/camera";
import { projectGps, projectLiveGps, projectLiveStops, projectRoute, projectStops, type PublishedRoute } from "../features/driver-v2/map/model";
import { normalizeGeometry } from "../features/driver-v2/map/route-geometry";
import { readDriverMap } from "../features/driver-v2/map/read-map";
import { createDriverV2Repository } from "../features/driver-v2/repository";
import type { Row } from "../features/driver-v2/gps/telemetry";

const timestamp = 1_800_000;
const scope = { assignmentId: "assignment", tripId: "trip", tripVersion: 3 };
const route: PublishedRoute = {
  ...scope, publication: "PUBLISHED", routeId: "route", revision: 1, snapshotAt: timestamp,
  geometry: { type: "MultiLineString", coordinates: [[[105, 20], [106, 21]], [[107, 19], [108, 18]]] },
};
const gpsScope = { ...scope, ownerId: "driver", executionId: "execution", generation: 1 };
const row: Row = { sequence: 2, sample: {
  scope: gpsScope, id: "sample-new", assignmentVersion: 2, tripVersion: 3, measuredAt: timestamp - 1,
  capturedAt: timestamp, longitude: 105, latitude: 20, heading: null, accuracy: 2, speed: null,
} };

test("normalizes GeoJSON without joining separated segments", () => {
  expect(projectRoute(scope, route, 1)).toMatchObject({ state: "READY", geometry: route.geometry });
  expect(normalizeGeometry({ type: "LineString", coordinates: [[106, 10], [107, 11]] })).toBeDefined();
});

test("live marker uses measured time and preserves server stale state", () => {
  const live = { longitude: 106, latitude: 10, measuredAt: new Date(timestamp).toISOString(), freshness: "FRESH" as const };
  expect(projectLiveGps(live, timestamp + 120_000)).toMatchObject({ state: "FRESH", position: [106, 10], delivery: "SYNCED" });
  expect(projectLiveGps(live, timestamp + 120_001)).toMatchObject({ state: "STALE", measuredAt: timestamp });
  expect(projectLiveGps({ ...live, freshness: "STALE" }, timestamp).state).toBe("STALE");
  expect(projectLiveGps({ ...live, latitude: 100 }, timestamp)).toEqual({ state: "INVALID" });
  expect(projectLiveGps(null, timestamp)).toEqual({ state: "MISSING" });
});

test.each([[], [[[105, 20]]], [[[20, 105], [106, 20]]], [[[NaN, 20], [106, 20]]]]
  .map(coordinates => ({ coordinates })))(
  "rejects malformed multi-line coordinates %#", ({ coordinates }) => {
    expect(normalizeGeometry({ type: "MultiLineString", coordinates })).toBeUndefined();
  },
);

test("rejects cross-trip, stale revision and draft and distinguishes missing geometry", () => {
  expect(projectRoute(scope, { ...route, tripId: "other" }, 1).state).toBe("STALE");
  expect(projectRoute(scope, route, 2).state).toBe("STALE");
  expect(projectRoute({ ...scope, tripVersion: 4 }, route, 1).state).toBe("STALE");
  expect(projectRoute(scope, { ...route, publication: "DRAFT" }, 1).state).toBe("MISSING");
  expect(projectRoute(scope, { ...route, geometry: null }, 1).state).toBe("MISSING");
});

test("stop sequence and progress use authoritative records and preserve missing coordinates", () => {
  const stop = { address: "Hub", longitude: 106, latitude: 10, plannedArrivalTime: null };
  expect(projectStops([{ ...stop, id: "b", sequence: 2, latitude: null }, { ...stop, id: "a", sequence: 1 }],
    { a: { arrivedAt: 1, departedAt: 2 } }, "b")).toMatchObject([
    { id: "a", status: "COMPLETED", position: [106, 10], actualArrivalAt: 1 },
    { id: "b", status: "CURRENT", position: null },
  ]);
});

test("the live map completes the final depot on confirmed arrival without a departure", () => {
  const time = new Date(timestamp).toISOString();
  const depot = { id: "end", sequence: 2, address: "Kho đích", plannedArrivalTime: time,
    stopType: "DEPOT_END", status: "PENDING", arrivedAt: null, departedAt: null };
  const delivery = { ...depot, id: "delivery", sequence: 1, stopType: "DELIVERY", status: "COMPLETED", arrivedAt: time };
  expect(projectLiveStops([delivery, depot], "IN_PROGRESS").map(stop => stop.status)).toEqual(["CURRENT", "REMAINING"]);
  const departed = { ...delivery, departedAt: time };
  expect(projectLiveStops([departed, depot], "IN_PROGRESS").map(stop => stop.status)).toEqual(["COMPLETED", "CURRENT"]);
  expect(projectLiveStops([departed, { ...depot, status: "COMPLETED", arrivedAt: time }], "COMPLETED"))
    .toMatchObject([{ status: "COMPLETED" }, { status: "COMPLETED", actualArrivalAt: timestamp }]);
});

test("GPS picks latest measuredAt within scope and retains pending, synced and stale labels", () => {
  const old = { sequence: 99, receivedAt: timestamp, sample: { ...row.sample, measuredAt: timestamp - 10 } };
  expect(projectGps(gpsScope, [row, old], timestamp)).toMatchObject({ state: "FRESH", delivery: "PENDING" });
  expect(projectGps(gpsScope, [old], timestamp + 130_000)).toMatchObject({ state: "STALE", delivery: "SYNCED" });
  expect(projectGps(gpsScope, [], timestamp).state).toBe("MISSING");
  expect(projectGps({ ...gpsScope, executionId: "other" }, [row], timestamp).state).toBe("WRONG_SCOPE");
  expect(projectGps(gpsScope, [{ ...row, sample: { ...row.sample, measuredAt: timestamp + 10_000 } }], timestamp).state)
    .toBe("INVALID");
});

test("manual pan cancels follow and route fitting has no fallback coordinate", () => {
  expect(cameraMode("FOLLOW", "PAN", true)).toBe("EXPLORE");
  expect(cameraMode("EXPLORE", "FOLLOW", false)).toBe("EXPLORE");
  expect(cameraMode("EXPLORE", "FOLLOW", true)).toBe("FOLLOW");
  expect(fitBounds([])).toBeUndefined();
  expect(fitBounds([[106, 10], [105, 12]])).toEqual({ west: 105, east: 106, south: 10, north: 12 });
});

const fixtureId = "dv1-asgn-plan-dv3";
test("owner refresh swaps the published fixture revision without any execution mutation", async () => {
  let clock = timestamp;
  const repo = createDriverV2Repository({ now: () => clock });
  const user = repo.signIn("dv1.qa");
  const readTelemetry = jest.fn(async () => []);
  const read = () => readDriverMap(repo, user, fixtureId, () => true, readTelemetry, () => clock);
  const before = await read();
  expect(before).toMatchObject({ revision: 1, route: { state: "READY" } });
  clock += 120_000;
  const after = await read();
  expect(after).toMatchObject({ revision: 2, route: { state: "READY" } });
  expect(after.route).not.toEqual(before.route);
  expect(after.tripVersion).toBe(before.tripVersion);
  expect(repo.read(user, fixtureId).detail.trip.status).toBe("DISPATCHED");
  expect(readTelemetry).not.toHaveBeenCalled();
});

test.each([
  ["dv1.other", fixtureId], ["dv1.relief", "dv1-asgn-relief"], ["dv1.secondary", "dv1-asgn-secondary"],
  ["dv1.unknown-role", "dv1-asgn-unknown-role"], ["dv1.qa", "dv1-asgn-revoked"], ["dv1.qa", "dv1-asgn-conflict"],
])("authorization rejects %s / %s before telemetry", async (username, assignmentId) => {
  const repo = createDriverV2Repository({ now: () => timestamp });
  const readTelemetry = jest.fn(async () => []);
  await expect(readDriverMap(repo, repo.signIn(username), assignmentId, () => true, readTelemetry)).rejects.toThrow("NOT_FOUND");
  expect(readTelemetry).not.toHaveBeenCalled();
});

test("logout while telemetry is being read discards the result", async () => {
  const repo = createDriverV2Repository({ now: () => timestamp });
  const user = repo.signIn("dv1.qa");
  for (const type of ["ACCEPT", "START"] as const) {
    const { detail } = repo.read(user, fixtureId);
    await repo.submit(user, { type, assignmentId: fixtureId, tripId: detail.trip.id, submissionId: type,
      expectedVersion: detail.version, expectedTripVersion: detail.trip.version });
  }
  let finish!: (rows: Row[]) => void;
  const pending = readDriverMap(repo, user, fixtureId, () => true, () => new Promise(resolve => { finish = resolve; }));
  repo.signOut(user);
  finish([row]);
  await expect(pending).rejects.toThrow("SESSION_EXPIRED");
});


test("native renderer probes only the approved Android development and verified Driver QA release apps", () => {
  const hasNativeMap = jest.fn(() => true);
  const qa = { driverFixture: true, android: true, storeClient: false,
    applicationId: "com.smarttms.driver.dv5qa", hasNativeMap };
  for (const context of [{ driverFixture: false }, { android: false }, { storeClient: true },
    { applicationId: "com.smarttms.app" }, { applicationId: "com.smarttms.driver.releaseqa" },
    { driverQaRelease: true, applicationId: "com.smarttms.shop.releaseqa" }]) {
    expect(canLoadMapRenderer({ ...qa, ...context })).toBe(false);
  }
  expect(hasNativeMap).not.toHaveBeenCalled();
  expect(canLoadMapRenderer(qa)).toBe(true);
  const release = { ...qa, driverFixture: false, driverQaRelease: true, applicationId: "com.smarttms.driver.releaseqa" };
  expect(canLoadMapRenderer(release)).toBe(true);
  hasNativeMap.mockReturnValue(false);
  expect(canLoadMapRenderer(qa)).toBe(false);
  expect(canLoadMapRenderer(release)).toBe(false);
});
