import assert from "node:assert/strict";

import { classifyRisk, estimateEta, selectActual, validateDeadline } from "../features/shop/shipment/eta-core";
import type { EtaInput } from "../features/shop/shipment/eta-core";

const minute = 60_000;
const at = (time: string) => Date.parse("2026-12-01T" + time + "+07:00");
const clock = { nowMs: () => at("10:00:00") };
const limits = { maxAgeMs: 2 * minute, maxFutureSkewMs: 5_000 };
const scope = { orderId: "O", packageId: "P1", tripId: "T1", stopId: "B" };
const route: NonNullable<EtaInput["route"]> = { tripId: "T1", version: 3, stops: [
  { stopId: "A", sequence: 1, completed: false, travelMs: 10 * minute, remainingServiceMs: 5 * minute },
  { stopId: "B", sequence: 2, completed: false, travelMs: 12 * minute },
] };
const gps = { tripId: "T1", latitude: 10, longitude: 106, measuredAtMs: at("09:59:30") };
const input: EtaInput = { scope, milestone: "ARRIVAL", tripState: "RUNNING", publishedVersion: 3,
  plannedAtMs: at("10:40:00"), actuals: [], route, gps };
const estimate = (overrides: Partial<EtaInput> = {}) => estimateEta({ ...input, ...overrides }, clock, limits);
const deadline = { scope, milestone: "ARRIVAL" as const, atMs: at("10:25:00"), commitmentRef: "contract-1" };

test("ETA predicts 10:27 for 10+5+12 minutes and flags arrival deadline 10:25", () => {
  const result = estimate();
  assert.equal(result.kind, "PREDICTED");
  assert.ok("atMs" in result);
  assert.equal(result.atMs, at("10:27:00"));
  assert.equal(result.asOfMs, at("10:00:00"));
  assert.equal(classifyRisk(result, deadline), "AT_RISK");
  assert.equal(classifyRisk(result, { ...deadline, atMs: at("10:27:00") }), "ON_TRACK");
  assert.equal(classifyRisk(result, undefined), "UNKNOWN");
});

test("ETA rejects mismatched deadline semantics, scope and missing commitment", () => {
  const result = estimate();
  assert.equal(validateDeadline(result, deadline), true);
  assert.equal(classifyRisk(result, { ...deadline, milestone: "ACCEPTANCE" }), "UNKNOWN");
  assert.equal(classifyRisk(result, { ...deadline, commitmentRef: " " }), "UNKNOWN");
  assert.equal(classifyRisk(result, { ...deadline, scope: { ...scope, packageId: "other" } }), "UNKNOWN");
  assert.equal(classifyRisk(estimate({ milestone: "ACCEPTANCE" }), { ...deadline, milestone: "ACCEPTANCE" }), "UNKNOWN");
});

test("ETA uses measured time, rejecting late, missing, future or wrong-trip GPS", () => {
  const stale = estimate({ gps: { ...gps, measuredAtMs: at("09:55:00"), receivedAtMs: at("09:59:59") } });
  assert.equal(stale.freshness, "STALE");
  assert.equal(stale.kind, "PLANNED");
  assert.equal(classifyRisk(stale, deadline), "UNKNOWN");
  assert.equal(estimate({ gps: undefined }).freshness, "MISSING");
  assert.equal(estimate({ gps: { ...gps, tripId: "other" } }).freshness, "INVALID");
  assert.equal(estimate({ gps: { ...gps, latitude: 91 } }).freshness, "INVALID");
  assert.equal(estimate({ gps: { ...gps, measuredAtMs: at("10:00:06") } }).freshness, "FUTURE");
  assert.equal(estimate({ gps: { ...gps, measuredAtMs: at("09:58:00") } }).kind, "PREDICTED");
  assert.equal(estimate({ gps: { ...gps, measuredAtMs: at("10:00:05") } }).kind, "PREDICTED");
});

test("ETA preserves published order and rejects stale routes, invalid progress and missing duration", () => {
  const completed = { ...route, stops: [{ ...route.stops[0], completed: true }, route.stops[1]] };
  const next = estimate({ route: completed });
  assert.equal(next.kind, "PREDICTED");
  assert.ok("atMs" in next);
  assert.equal(next.atMs, at("10:12:00"));
  assert.deepEqual(estimate({ route: completed, publishedVersion: 4 }), {
    scope, milestone: "ARRIVAL", kind: "PLANNED", freshness: "FRESH", asOfMs: at("10:00:00"),
    reason: "ROUTE_VERSION_MISMATCH", atMs: at("10:40:00"),
  });
  for (const badRoute of [
    { ...route, stops: [route.stops[1], route.stops[0]] },
    { ...route, stops: [route.stops[0], { ...route.stops[1], stopId: "A" }] },
    { ...route, stops: [route.stops[0], { ...route.stops[1], completed: true }] },
    { ...route, stops: [{ ...route.stops[0], remainingServiceMs: undefined }, route.stops[1]] },
    { ...route, stops: [route.stops[0], { ...route.stops[1], travelMs: undefined }] },
    { ...route, stops: [route.stops[0], { ...route.stops[1], travelMs: -1 }] },
    { ...route, stops: [route.stops[0], { ...route.stops[1], travelMs: Number.MAX_SAFE_INTEGER }] },
  ]) assert.equal(estimate({ route: badRoute, plannedAtMs: undefined }).kind, "UNAVAILABLE");
});

test("ETA selects valid scoped actuals before prediction and uses planned for a trip yet to start", () => {
  const actual = { scope, milestone: "ACCEPTANCE" as const, atMs: at("10:32:00"), confirmed: true };
  const manyActuals = [
    { ...actual, confirmed: false, atMs: at("09:00:00") },
    { ...actual, scope: { ...scope, tripId: "wrong" }, atMs: at("09:01:00") },
    { ...actual, atMs: at("11:00:00") },
    actual,
  ];
  const later = { nowMs: () => at("10:35:00") };
  assert.equal(selectActual(manyActuals, scope, "ACCEPTANCE", later.nowMs()), actual.atMs);
  const output = estimateEta({ ...input, milestone: "ACCEPTANCE", tripState: "COMPLETED", actuals: manyActuals },
    later, limits);
  assert.equal(output.kind, "ACTUAL");
  assert.equal(classifyRisk(output, { ...deadline, milestone: "ACCEPTANCE", atMs: at("10:30:00") }), "LATE");
  assert.equal(estimate({ tripState: "NOT_STARTED" }).kind, "PLANNED");
  assert.equal(estimate({ packageCompleted: true, plannedAtMs: undefined }).kind, "UNAVAILABLE");
});

test("ETA keeps different Trips and Packages of one Order independent", () => {
  const secondScope = { ...scope, tripId: "T2", packageId: "P2" };
  const second = estimate({ scope: secondScope, gps: { ...gps, tripId: "T2" } });
  assert.equal(second.kind, "PLANNED");
  assert.deepEqual(second.scope, secondScope);
  assert.equal(estimate().kind, "PREDICTED");
  assert.equal(classifyRisk(second, deadline), "UNKNOWN");
});
