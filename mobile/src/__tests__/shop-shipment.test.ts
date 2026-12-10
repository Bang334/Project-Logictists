import { createShopFixtureRepository } from "../features/shop/fixture-repository";
import { shopOrders } from "../features/shop/fixtures";
import { shipmentFixture } from "../features/shop/shipment/shipment-fixtures";
import { projectShipment } from "../features/shop/shipment/shipment-model";
import type { CargoException, ExceptionKind, ShipmentSnapshot } from "../features/shop/shipment/shipment-model";

const now = Date.parse("2026-12-02T10:00:00+07:00");
const order = (id: string) => shopOrders.find(item => item.id === id)!;
const snapshot = shipmentFixture("REQ-001")!;

test("REQ-001 tracks only its packages and a completed trip leaves Order open", () => {
  const result = projectShipment(order("REQ-001"), snapshot, now)!;
  expect(result.totals).toEqual({ quantity: 3, weightKg: 48.5, volumeM3: 0.1785 });
  expect(result.trips.map(trip => [trip.tripId, trip.packageIds])).toEqual([
    ["TRP-01", ["PKG-01", "PKG-02"]], ["TRP-02", ["PKG-03"]],
  ]);
  expect(result.trips[0].status).toBe("COMPLETED");
  expect(result.completed).toBe(false);
  expect(projectShipment(order("REQ-002"), undefined, now)?.trips).toEqual([]);
  expect(projectShipment(order("REQ-001"), snapshot, now, { tripId: "TRP-01", packageId: "PKG-03" })).toBeNull();
  const scoped = projectShipment(order("REQ-001"), snapshot, now, { tripId: "TRP-02" })!;
  expect(scoped.trips.map(trip => trip.tripId)).toEqual(["TRP-02"]);
  expect(scoped.packages.map(item => item.packageId)).toEqual(["PKG-03"]);
});

test("prototype clock yields predicted 10:27 versus committed 10:25 without using server wall time", () => {
  const trip = projectShipment(order("REQ-001"), snapshot, 0)?.trips[1];
  expect(trip).toMatchObject({ risk: "AT_RISK", routeState: "CURRENT", estimate: {
    kind: "PREDICTED", freshness: "FRESH", atMs: now + 27 * 60_000, asOfMs: now,
  }, deadline: { atMs: now + 25 * 60_000 } });
  expect(projectShipment(order("REQ-001"), snapshot, now)?.trips[0].deadline).toBeUndefined();
});

test("scopes GPS, forecasts and commitments to the requested package on a shared Trip", () => {
  const original = order("REQ-001");
  const originalRow = snapshot.tracking![1];
  const secondPackageId = "PKG-01";
  const allocation = original.allocations.find(row => row.tripId === originalRow.tripId)!;
  const combined = { ...original, allocations: [ ...original.allocations,
    { ...allocation, packageIds: [secondPackageId] } ] };
  const secondScope = { ...originalRow.input.scope, packageId: secondPackageId };
  const secondRow = { tripId: originalRow.tripId, input: { ...originalRow.input, scope: secondScope,
    gps: undefined, plannedAtMs: now + 60_000 } };
  const mixed = { ...snapshot, tracking: [originalRow, secondRow] };
  const etaFor = (packageId?: string) => projectShipment(combined, mixed, now,
    { tripId: originalRow.tripId, packageId })?.trips[0];
  expect(etaFor(originalRow.input.scope.packageId)).toMatchObject({ risk: "AT_RISK", estimate: { kind: "PREDICTED" } });
  expect(etaFor(secondPackageId)).toMatchObject({
    risk: "UNKNOWN", estimate: { scope: secondScope, kind: "PLANNED", freshness: "MISSING" },
    measuredAtMs: undefined, deadline: undefined,
  });
  expect(etaFor()).toMatchObject({ risk: "UNKNOWN", estimate: undefined, measuredAtMs: undefined, deadline: undefined });
  const noScopedSnapshot = projectShipment(combined, { ...snapshot, tracking: [originalRow] }, now,
    { tripId: originalRow.tripId, packageId: secondPackageId })?.trips[0];
  expect(noScopedSnapshot).toMatchObject({ risk: "UNKNOWN", estimate: undefined, measuredAtMs: undefined, routeState: "MISSING" });
});

test.each([
  ["shop.gps-stale", "STALE", "CURRENT"],
  ["shop.gps-missing", "MISSING", "CURRENT"],
  ["shop.route-missing", "FRESH", "MISSING"],
  ["shop.route-mismatch", "FRESH", "MISMATCH"],
])("tracking fallback preserves planned ETA and UNKNOWN for %s", (scenario, freshness, routeState) => {
  expect(projectShipment(order("REQ-001"), shipmentFixture("REQ-001", scenario), now)?.trips[1]).toMatchObject({
    routeState, risk: "UNKNOWN", estimate: { freshness, kind: "PLANNED" },
  });
});

test("timeline excludes unknown Trips, future events and conflicting IDs, and preserves scope", () => {
  const tripId = "TRP-02";
  const valid = { tripId, kind: "STARTED" as const, at: "2026-12-01T13:00:00+07:00" };
  const data: ShipmentSnapshot = { asOfMs: now, events: [
    { ...valid, id: "same" }, { ...valid, id: "same" }, { ...valid, id: "other-source" },
    { ...valid, id: "conflict" }, { ...valid, id: "conflict", at: "2026-12-01T14:00:00+07:00" },
    { ...valid, id: "future", at: "2026-12-04T13:00:00+07:00" }, { ...valid, id: "wrong", tripId: "TRP-X" },
  ] };
  const result = projectShipment(order("REQ-001"), data, now)!;
  expect(result.events.filter(event => event.tripId)).toEqual([{
    tripId, at: valid.at, packageId: undefined, id: "shipment:same", label: "Đang vận chuyển",
  }]);
  expect(result.events.map(event => Date.parse(event.at))).toEqual(
    result.events.map(event => Date.parse(event.at)).sort((a, b) => a - b));
  expect(result.events.some(event => event.id === "completed")).toBe(false);
  expect(projectShipment(order("REQ-001"), data, now, { tripId })?.events).toHaveLength(1);
  expect(projectShipment(order("REQ-001"), data, now, { packageId: "PKG-03" })?.events.map(event => event.id))
    .toEqual(["receipt:PKG-03"]);
});

test("receipt, report, destination acceptance and completion stay independent", () => {
  expect(projectShipment(order("REQ-003"), undefined, now)?.packages.filter(item => item.receiptAt)).toHaveLength(1);
  const partial = projectShipment(order("REQ-009"), shipmentFixture("REQ-009"), now)!;
  expect(partial.packages.filter(item => item.acceptedAt)).toHaveLength(1);
  expect(partial.hasDriverReport).toBe(true);
  expect(partial.completed).toBe(false);
  const completed = storeCompleted();
  expect(completed.packages.filter(item => item.acceptedAt)).toHaveLength(3);
  expect(completed.completed).toBe(true);
  expect(projectShipment(order("REQ-006"), undefined, now)?.packages.some(item => item.acceptedAt)).toBe(false);
  const original = order("REQ-008");
  for (const override of [{ hubId: "OTHER" }, { tripId: "TRP-02" }, { outcome: "REJECTED" as const }]) {
    const changed = { ...original, destinationAcceptances: [
      { ...original.destinationAcceptances[0], ...override }, ...original.destinationAcceptances.slice(1),
    ] };
    expect(projectShipment(changed, undefined, now)?.completed).toBe(false);
  }
  const future = { ...original, completion: { confirmed: true, at: "2026-12-03T13:30:00+07:00" } };
  const premature = { ...original, completion: { confirmed: true, at: "2026-12-01T11:00:00+07:00" } };
  expect(projectShipment(future, undefined, now)?.completed).toBe(false);
  expect(projectShipment(premature, undefined, now)?.completed).toBe(false);
});

function storeCompleted() { return projectShipment(order("REQ-008"), undefined, now)!; }

test.each([
  ["MISSING", "UNKNOWN", "UNCONFIRMED"], ["DAMAGED", "DESTINATION", "DELIVERED"],
  ["REJECTED", "DESTINATION", "NOT_DELIVERED"], ["HELD", "DESTINATION", "UNCONFIRMED"],
  ["RETURNED", "SOURCE", "NOT_DELIVERED"], ["WRONG_HUB", "OTHER_HUB", "NOT_DELIVERED"],
  ["UNKNOWN", "UNKNOWN", "UNCONFIRMED"],
] as [ExceptionKind, CargoException["custody"], CargoException["outcome"]][])(
  "exception fixture %s preserves custody and outcome separately", (kind, custody, outcome) => {
    const item: CargoException = {
      packageId: "REQ-009-PKG-02", kind, custody, outcome, state: "OPEN", description: "Bản ghi fixture",
    };
    const result = projectShipment(order("REQ-009"), { asOfMs: now, exceptions: [
      item, { ...item, packageId: "OTHER-ORDER-PKG" },
    ] }, now)!;
    expect(result.exceptions).toEqual([item]);
    expect(result.completed).toBe(false);
  },
);

test("restricted evidence metadata stays out of the projection; missing evidence is empty", () => {
  const result = projectShipment(order("REQ-009"), shipmentFixture("REQ-009"), now)!;
  expect(result.evidence.map(item => item.id)).toEqual(["QA-POD-009-PHOTO"]);
  expect(result.restrictedEvidence).toEqual([{ tripId: "REQ-009-TRIP", packageId: "REQ-009-PKG-01" }]);
  expect(JSON.stringify(result)).not.toContain("QA-POD-009-RESTRICTED");
  expect(projectShipment(order("REQ-008"), undefined, now)?.evidence).toEqual([]);
});

test("shipment validates role fixture ownership and rejects malformed or foreign scopes", async () => {
  const repository = createShopFixtureRepository({ now: () => now, wait: async () => {} });
  const shopB = await repository.signIn("shop.b", "fixture");
  const shopA = await repository.signIn("shop.qa", "fixture");
  await expect(repository.shipment(shopB, "REQ-001", "tracking", {})).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  await expect(repository.shipment(shopA, "REQ-001", "tracking", { tripId: "REQ-009-TRIP" })).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  await expect(repository.shipment(shopA, "REQ-001", "handover", { packageId: "REQ-006-PKG-01" })).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  await expect(repository.shipment(shopA, "REQ-001", "tracking", { tripId: ["TRP-01"] })).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  await expect(repository.shipment(shopA, "REQ-001", "invalid", {})).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  await expect(repository.shipment(shopB, "REQ-B001", "timeline", {})).resolves.toMatchObject({ id: "REQ-B001" });
});

test("logout and expiry invalidate reads in flight before a new owner can see data", async () => {
  let nowMs = now;
  let release: (() => void) | undefined;
  let hold = false;
  const repository = createShopFixtureRepository({
    now: () => nowMs, wait: () => hold ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve(),
  });
  const a = await repository.signIn("shop.qa", "fixture");
  const b = await repository.signIn("shop.b", "fixture");
  hold = true;
  const pending = repository.shipment(a, "REQ-001", "tracking", {});
  repository.logout(a);
  release?.();
  await expect(pending).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  const expiring = repository.shipment(b, "REQ-B001", "timeline", {});
  nowMs = b.expiresAt;
  release?.();
  await expect(expiring).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
});
