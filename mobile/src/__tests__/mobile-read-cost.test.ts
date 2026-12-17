import { createShopProductRepository } from "../features/shop/product-repository";
import type { HubTransport } from "../features/hub-live/transport";

jest.mock("expo-crypto", () => ({ randomUUID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }));
it("bounds network reads for Shop list, cancelled detail and concurrent shipment detail", async () => {
  const orderId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const customerId = "shop-a";
  const createdAt = "2026-12-01T03:00:00.000Z";
  const planned = "2026-12-01T04:00:00.000Z";
  const actual = "2026-12-01T04:05:00.000Z";
  const trip = { id: "trip", tripNumber: "TRIP-1", status: "IN_PROGRESS", version: 4 };
  const from = { id: "source", name: "Kho nguồn" }, to = { id: "destination", name: "Kho đích" };
  const pack = { id: "package-a", orderId, packageCode: "PKG-A", status: "LOADED",
    lengthMm: 100, widthMm: 200, heightMm: 300, weightG: "1000",
    currentLocationId: null, currentTripId: trip.id, positionObservedAt: null };
  const contact = { address: "Địa chỉ QA", contactName: "Shop", contactPhone: "0000000000" };
  const consolidated = { id: orderId, customerId, orderNumber: "ORDER-A", version: 3, status: "IN_TRANSIT",
    reviewStatus: "APPROVED", serviceConfirmedAt: createdAt, protectionFeeVnd: 0, packageDataStatus: "READY", createdAt,
    items: [{ id: "item", description: "Kiện hàng", packages: [pack] }],
    stops: [{ ...contact, type: "PICKUP", locationId: from.id }, { ...contact, type: "DELIVERY", locationId: to.id }] };
  const stop = { status: "ARRIVED", trip, actualDepartureTime: null, plannedDepartureTime: null };
  const itinerary = [
    { ...stop, id: "later", stopType: "DELIVERY", sequence: 3, location: to, plannedArrivalTime: null, actualArrivalTime: null },
    { ...stop, id: "source", stopType: "PICKUP", sequence: 1, location: from, plannedArrivalTime: planned, actualArrivalTime: actual },
    { ...stop, id: "destination", stopType: "DELIVERY", sequence: 2, location: to, plannedArrivalTime: planned, actualArrivalTime: actual },
    { ...stop, id: "relay", stopType: "DELIVERY", sequence: 4, location: { id: "relay", name: "Kho trung chuyển" },
      plannedArrivalTime: planned, actualArrivalTime: actual },
    { ...stop, id: "skipped", stopType: "DELIVERY", status: "SKIPPED", sequence: 5, location: to,
      plannedArrivalTime: planned, actualArrivalTime: null },
  ];
  const tracked = { id: orderId, status: "IN_TRANSIT", reviewStatus: "APPROVED", itinerary, events: [],
    itineraryLimit: 100, eventLimitPerStream: 100, packages: [
      { id: pack.id, status: "LOADED", packageCode: pack.packageCode, currentLocation: null, currentTrip: trip, events: [] },
      { id: "other-order-package", status: "LOADED", packageCode: "OTHER", currentLocation: null, currentTrip: trip, events: [] },
    ] };
  const liveTracking = { asOf: actual, trips: [{ tripId: trip.id, packageIds: [pack.id], freshness: "FRESH",
    position: { longitude: 106.8, latitude: 10.9, measuredAt: actual },
    arrivals: [{ stopId: "later", sequence: 3, packageIds: [pack.id], milestone: "ARRIVAL",
      plannedAt: planned, predictedAt: "2026-12-01T04:10:00.000Z", actualAt: null,
      plannedWarehouseArrivalAt: planned, predictedWarehouseArrivalAt: "2026-12-01T04:00:00.000Z",
      predictedHandlingAt: "2026-12-01T04:35:00.000Z", predictionCalculatedAt: actual,
      deadlineAt: null, predictionSource: "VALHALLA_PUBLISHED_PLAN", risk: "UNKNOWN" }] }] };
  let includeLive = true;
  const auth = { user: { id: "user", role: "CUSTOMER" }, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const get = jest.fn(async (_owner: unknown, path: string) => {
    await new Promise(resolve => setTimeout(resolve, 40));
    if (path.startsWith("/hub/orders?")) return {page:1,pageSize:50,total:1,items:[consolidated]};
    if (path.startsWith("/warehouses/")) return { pageSize: 50, total: 0, items: [] };
    if (path === "/hub/orders/" + orderId) return consolidated;
    if (path === "/hub/orders/" + orderId + "/tracking") return { ...tracked, ...(includeLive ? { liveTracking } : {}) };
    throw Error(path);
  });
  const repository = createShopProductRepository({
    login: jest.fn().mockResolvedValue(auth), get,
    profile: jest.fn().mockResolvedValue({ name: "Shop", customers: [{ id: customerId, code: "SHOP-A", name: "Shop A" }] }),
  } as unknown as HubTransport);
  const session = await repository.signIn("shop", "test-value");
  if ("choose" in session) throw Error("Expected the single customer session");
  for(const op of ['home','list','cancelled','tracking'] as const){
    const t=Date.now(); get.mockClear();
    if(op==='home') await repository.home(session);
    if(op==='list') await repository.listOrders(session,{search:'',filter:'ALL'});
    if(op==='cancelled') {
      consolidated.status='CANCELLED';
      expect((await repository.orderDetail(session,orderId)).lifecycle).toBe("CANCELLED");
      consolidated.status='IN_TRANSIT';
    }
    if(op==='tracking') await Promise.all([repository.shipment(session,orderId,'eta',{tripId:trip.id}), repository.orderDetail(session,orderId)]);
    expect(get.mock.calls.length).toBe({home:1,list:1,cancelled:1,tracking:2}[op]);
    if(process.env.MOBILE_BENCH) console.log('BENCH' ,op,get.mock.calls.length,Date.now()-t);
  }
  consolidated.status="CANCELLED";
  expect((await repository.listOrders(session,{search:"",filter:"REVIEW"})).items).toHaveLength(0);
  expect((await repository.listOrders(session,{search:"",filter:"CANCELLED"})).items).toHaveLength(1);
});