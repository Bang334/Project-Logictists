import { createShopProductRepository } from "../features/shop/product-repository";
import type { HubTransport } from "../features/hub-live/transport";

jest.mock("expo-crypto", () => ({ randomUUID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }));

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", customerId = "customer";
const created = "2026-01-01T00:00:00Z", occurred = "2026-01-01T00:05:00Z", accepted = "2026-01-01T00:06:00Z";
const destination = { id: "dest", name: "Hub" };
const trip = (id: string) => ({ id, tripNumber: id, status: "IN_PROGRESS", version: 4 });
const stop = (leg: string, sequence = 1) => ({
  id: leg + sequence, sequence, location: destination, stopType: "DELIVERY", status: "COMPLETED",
  actualArrivalTime: occurred, actualDepartureTime: null, plannedArrivalTime: null, plannedDepartureTime: null, trip: trip(leg),
});
const receipt = (leg = "A") => ({
  id: "event", eventType: "WAREHOUSE_RECEIVED", occurredAt: occurred, location: destination,
  tripId: leg, stopId: leg + "1", acceptedAt: accepted,
});
function pack(key: string, legs: string[], current: string | null, events: unknown[] = []) {
  return { id: key, packageCode: key, status: current ? "LOADED" : "DELIVERED", currentTrip: current ? trip(current) : null,
    currentLocation: current ? null : destination, events, tripIds: legs as unknown };
}
const done = () => pack("p", ["A"], null, [receipt()]);
const live = (leg = "A", key = "p") => ({
  tripId: leg, packageIds: [key], freshness: "FRESH", position: { latitude: 10, longitude: 106, measuredAt: occurred },
  arrivals: [{ stopId: leg + "1", sequence: 1, packageIds: [key], milestone: "ARRIVAL", plannedAt: null,
    predictedWarehouseArrivalAt: "2026-01-01T01:00:00Z", predictedHandlingAt: "2026-01-01T01:10:00Z",
    predictedAt: "2026-01-01T01:10:00Z", actualWarehouseArrivalAt: null, actualAt: null,
    deadlineAt: null, predictionSource: "VALHALLA_PUBLISHED_PLAN", risk: "UNKNOWN" }],
});
async function setup(packages = [done()], itinerary = [stop("A")], trips: unknown[] = []) {
  const contact = { address: "QA", contactName: "QA", contactPhone: "0000000000" };
  const header = { id, status: "IN_TRANSIT", reviewStatus: null };
  const get = async (_: unknown, path: string) => {
    if (path.startsWith("/warehouses/")) return { pageSize: 50, total: 0, items: [] };
    if (path === "/hub/orders/" + id + "/tracking") return { ...header, packages, itinerary, events: [],
      itineraryLimit: 100, eventLimitPerStream: 100, liveTracking: { asOf: occurred, trips } };
    if (path !== "/hub/orders/" + id) throw Error(path);
    return { ...header, customerId, orderNumber: "HUB-QA", version: 1, serviceConfirmedAt: null, createdAt: created,
      protectionFeeVnd: 0, packageDataStatus: "COMPLETE", items: [{ id: "item", description: "QA",
        packages: packages.map(p => ({ id: p.id, orderId: id, packageCode: p.id, status: p.status, weightG: "1000",
          currentLocationId: p.currentLocation?.id ?? null, currentTripId: p.currentTrip?.id ?? null,
          lengthMm: 100, widthMm: 100, heightMm: 100, positionObservedAt: null })) }],
      stops: [{ ...contact, type: "PICKUP", locationId: "origin" }, { ...contact, type: "DELIVERY", locationId: "dest" }] };
  };
  const repo = createShopProductRepository({ get,
    login: async () => ({ user: { id: "u", role: "CUSTOMER" }, expiresAt: new Date(Date.now() + 60000).toISOString() }),
    profile: async () => ({ name: "QA", customers: [{ id: customerId, code: "QA", name: "QA" }] }),
  } as unknown as HubTransport);
  const session = await repo.signIn("qa", "unused");
  if ("choose" in session) throw Error("Expected one customer");
  return (tripId?: string, packageId?: string) => repo.shipment(session, id, "eta", { tripId, packageId });
}

it("R01 keeps all loaded scopes", async () => {
  const read = await setup([pack("p", ["A"], "A")], [stop("A")], [live()]);
  for (const result of [await read(), await read("A"), await read(undefined, "p")]) {
    expect(result.packages[0].currentTripId).toBe("A");
    expect(result.trips[0].liveTracking?.tripId).toBe("A");
  }
});
it("R02 retains history without restoring custody", async () => {
  const read = await setup();
  const result = await read("A", "p");
  expect(result.packages[0]).toMatchObject({ accepted: true, acceptanceTripId: "A", tripIds: ["A"] });
  expect(result.packages[0].currentTripId).toBeUndefined();
  expect((await read(undefined, "p")).packages[0].acceptedAt).toBe(accepted);
});
it("R03 refreshes the same trip and package repeatedly", async () => {
  const rows = [pack("p", ["A"], "A")], read = await setup(rows);
  expect((await read("A", "p")).packages[0].accepted).toBe(false);
  rows[0] = done();
  for (let i = 0; i < 2; i++) expect((await read("A", "p")).packages[0].acceptedAt).toBe(accepted);
});
it("R04 uses acceptedAt instead of occurredAt", async () => {
  const read = await setup();
  expect((await read()).packages[0].acceptedAt).toBe(accepted);
  expect((await read("A")).events.find(e => e.id === "accept:p")?.at).toBe(accepted);
});
it("R05 counts only one of two, with no GPS for the received package", async () => {
  const read = await setup([done(), pack("q", ["A"], "A")], [stop("A")], [live("A", "q")]);
  const result = await read("A");
  expect(result.packages.map(p => p.accepted)).toEqual([true, false]);
  expect((await read("A", "p")).trips[0].liveTracking).toBeUndefined();
  expect((await read("A", "q")).trips[0].liveTracking?.packageIds).toEqual(["q"]);
});
it("R06 keeps split manifests separate", async () => {
  const read = await setup([done(), pack("q", ["B"], "B")], [stop("A"), stop("B")]);
  expect((await read("A")).trips[0].packageIds).toEqual(["p"]);
  expect((await read("B")).trips[0].packageIds).toEqual(["q"]);
});
it("FRT12 R07 keeps receipt A separate from custody B", async () => {
  const read = await setup([pack("p", ["A", "B"], "B", [receipt()])], [stop("A"), stop("B")], [live("B")]);
  const a = await read("A", "p"), b = await read("B", "p");
  expect(a.packages[0].acceptedAt).toBe(accepted);
  expect(a.trips[0].liveTracking).toBeUndefined();
  expect(b.packages[0].accepted).toBe(false);
  expect(b.packages[0].acceptedAt).toBeUndefined();
  expect(b.packages[0].acceptanceTripId).toBeUndefined();
  expect(b.trips[0].liveTracking?.tripId).toBe("B");
});
it("R08 matches the exact visit, not the first matching warehouse", async () => {
  const read = await setup([pack("p", ["A"], null, [{ ...receipt(), stopId: "A3" }])],
    [{ ...stop("A"), status: "SKIPPED" }, stop("A", 3)]);
  expect((await read("A")).events.filter(e => e.id === "accept:p")).toHaveLength(1);
});
it("R09 denies unrelated trip and package", async () => {
  const read = await setup([done()], [stop("A"), stop("B")]);
  await expect(read("B", "p")).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  expect((await read("B")).packages).toHaveLength(0);
});
it("R10 never attaches a sibling receipt to another package", async () => {
  const read = await setup([done(), pack("q", ["A"], null)]);
  expect((await read("A", "q")).packages[0].acceptedAt).toBeUndefined();
});
it("R11 rejects unrelated trip, stop, type, skipped stop and warehouse", async () => {
  for (const [event, target] of [
    [receipt("B"), stop("A")], [{ ...receipt(), stopId: "B1" }, stop("A")],
    [receipt(), { ...stop("A"), stopType: "PICKUP" }], [receipt(), { ...stop("A"), status: "SKIPPED" }],
    [receipt(), { ...stop("A"), location: { id: "other", name: "Hub" } }],
  ] as const) {
    const read = await setup([pack("p", ["A"], null, [event])], [target, stop("B")]);
    expect((await read("A")).packages[0].accepted).toBe(false);
  }
});
it("R12 legacy event remains order-only", async () => {
  const p = pack("p", [], null, [{ id: "r", eventType: "WAREHOUSE_RECEIVED", occurredAt: occurred, location: destination }]);
  p.tripIds = undefined;
  const read = await setup([p]);
  expect((await read()).packages[0].acceptedAt).toBe(occurred);
  expect((await read("A")).packages).toHaveLength(0);
});
it("R13 invalid metadata fails closed through repository error translation", async () => {
  for (const p of [{ ...done(), tripIds: ["A", "A"] }, { ...done(), tripIds: 3 },
    { ...done(), events: [{ ...receipt(), acceptedAt: 123 }] }, { ...done(), events: [{ ...receipt(), tripId: 42 }] }]) {
    const read = await setup([p]);
    await expect(read()).rejects.toMatchObject({ code: "ORDERS_UNAVAILABLE" });
  }
});
it("R14 rejects a live projection for a historical package", async () => {
  const read = await setup([done()], [stop("A")], [live()]);
  await expect(read()).rejects.toMatchObject({ code: "ORDERS_UNAVAILABLE" });
});
it("R15 receipt does not complete the trip or order", async () => {
  const result = await (await setup())("A");
  expect(result.trips[0].status).toBe("IN_PROGRESS");
  expect(result.completed).toBe(false);
});
it("R16 keeps both ETA fields, legacy predictedAt and actual timestamps", async () => {
  const snapshot = live();
  const read = await setup([pack("p", ["A"], "A")], [stop("A")], [snapshot]);
  expect((await read()).trips[0].liveTracking?.arrivals[0]).toMatchObject({
    predictedAt: snapshot.arrivals[0].predictedAt, predictedWarehouseArrivalAt: snapshot.arrivals[0].predictedWarehouseArrivalAt,
    predictedHandlingAt: snapshot.arrivals[0].predictedHandlingAt });
  const arrived = { ...snapshot, arrivals: [{ ...snapshot.arrivals[0], actualWarehouseArrivalAt: occurred,
    predictedAt: null, predictedWarehouseArrivalAt: null, predictedHandlingAt: null, predictionSource: null }] };
  const after = await setup([pack("p", ["A"], "A")], [stop("A")], [arrived]);
  expect((await after()).trips[0].liveTracking?.arrivals[0].actualWarehouseArrivalAt).toBe(occurred);
});
it("R17 whole order refresh retains its identity", async () => {
  const rows = [pack("p", ["A"], "A")], read = await setup(rows);
  expect((await read()).id).toBe(id);
  rows[0] = done();
  expect((await read()).packages[0]).toMatchObject({ packageId: "p", acceptedAt: accepted });
});
it("R18 partial metadata never fabricates scoped acceptance", async () => {
  for (const field of ["acceptedAt", "tripId", "stopId"]) {
    const read = await setup([pack("p", ["A"], null, [{ ...receipt(), [field]: null }])]);
    expect((await read("A")).packages[0].acceptedAt).toBeUndefined();
  }
  const read = await setup([{ ...done(), tripIds: null }]);
  expect((await read("A")).packages).toHaveLength(0);
});

it("R19 counts confirmed damaged once and keeps quality separate",async()=>{
  const ev = {...receipt(),eventType:"WAREHOUSE_DISCREPANCY"};
  const read=await setup([done(),{...pack("d",["A"],null,[ev,{...ev,id:"duplicate"}]),status:"DAMAGED"}]);
  const items=(await read()).packages;
  expect(items.filter(p=>p.acceptedAt)).toHaveLength(2);
  expect(items.find(p=>p.packageId==="d")?.damaged).toBe(true);
});
it("R20 excludes confirmed missing and unscoped discrepancies",async()=>{
  const ev={...receipt(),eventType:"WAREHOUSE_DISCREPANCY",acceptedAt:null,receiptResult:"MISSING"};
  const read=await setup([done(),pack("m",["A"],"A",[ev])]);
  const items=(await read()).packages;
  expect(items.filter(p=>p.acceptedAt)).toHaveLength(1);
  expect(items.find(p=>p.packageId==="m")?.missingAtDestination).toBe(true);
  const unknown=await setup([pack("m",["A"],"A",[{...ev,receiptResult:undefined}])]);
  expect((await unknown()).packages[0].acceptedAt).toBeUndefined();
  expect((await unknown()).packages[0].missingAtDestination).toBe(false);
});

it("R21 binds missing and quality to a matching delivery and ignores conflicting flags", async () => {
  const bad = { ...receipt("B"), eventType:"WAREHOUSE_DISCREPANCY", receiptResult:"MISSING" };
  const read = await setup([pack("m",["A"],"A",[bad]), pack("g",["A"],null,[{ ...receipt(), receiptCondition:"GOOD" }])]);
  const items = (await read("A")).packages;
  expect(items.find(p => p.packageId === "m")).toMatchObject({ missingAtDestination:false, accepted:false });
  expect(items.find(p => p.packageId === "g")).toMatchObject({ intact:true, accepted:true });
});
