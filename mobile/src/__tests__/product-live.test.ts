import { selectAndroidQaRelease, selectFixtureMode } from "../features/fixture-mode";
import { projectPublishedPlan } from "../features/driver-v2/loading-plan/product-plan";
import type { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import { createShopProductRepository } from "../features/shop/product-repository";
import type { HubTransport } from "../features/hub-live/transport";

jest.mock("expo-crypto", () => ({ randomUUID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }));

it("keeps product, fixture and diagnostic modes mutually exclusive", () => {
  expect(selectFixtureMode(true, undefined, undefined, undefined, "1")).toBe("SHOP_LIVE");
  expect(selectFixtureMode(true, undefined, undefined, undefined, undefined, "1")).toBe("DRIVER_LIVE");
  expect(selectFixtureMode(true, undefined, "1", undefined, "1")).toBe("CONFLICT");
  expect(selectFixtureMode(true, undefined, undefined, undefined, "1", "1")).toBe("CONFLICT");
});

it("binds the Android QA release to its embedded role, package and loopback API", () => {
  const origin = "http://127.0.0.1:4000";
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.shop.releaseqa", origin, origin)).toBe("SHOP_LIVE");
  expect(selectAndroidQaRelease(false, "driver", "driver", "com.smarttms.driver.releaseqa", origin, origin)).toBe("DRIVER_LIVE");
  expect(selectAndroidQaRelease(true, "driver", "driver", "com.smarttms.driver.releaseqa", origin, origin)).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, "shop", "driver", "com.smarttms.driver.releaseqa", origin, origin)).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.driver.releaseqa", origin, origin)).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, undefined, "shop", "com.smarttms.shop.releaseqa", origin, origin)).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.shop.releaseqa", origin, "http://127.0.0.1:4005")).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, "driver", "driver", "com.smarttms.driver.releaseqa",
    "https://example.com", "https://example.com")).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, undefined, undefined, "com.smarttms.driver.dv5qa", origin, undefined)).toBeUndefined();
  expect(selectAndroidQaRelease(false, "driver", "driver", "com.smarttms.driver.v6qa", origin, origin, "v6", "v6")).toBe("DRIVER_LIVE");
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.shop.v6qa", origin, origin, "v6", "v6")).toBe("SHOP_LIVE");
  expect(selectAndroidQaRelease(false, "driver", "driver", "com.smarttms.driver.releaseqa", origin, origin, "v6", "v6")).toBe("CONFLICT");
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.shop.v6qa", origin, origin, undefined, "v6")).toBe("CONFLICT");
});

it("does not fall back to a fixture for a live account without a customer binding", async () => {
  const auth = { user: { id: "user", role: "CUSTOMER" }, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const logout = jest.fn().mockResolvedValue(undefined);
  const repository = createShopProductRepository({
    login: jest.fn().mockResolvedValue(auth), profile: jest.fn().mockResolvedValue({ customers: [] }), logout,
  } as unknown as HubTransport);
  await expect(repository.signIn("customer", "value")).rejects.toMatchObject({ code: "NO_SHOP_ACCESS" });
  expect(logout).toHaveBeenCalledWith(auth);
});

it("projects real Shop itinerary timestamps without guessing a package arrival or deadline", async () => {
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
  const result = await repository.shipment(session, orderId, "eta", { tripId: trip.id });
  expect(result.trips[0]).toMatchObject({
    packageIds: [pack.id],
    liveTracking: { ...liveTracking.trips[0], asOf: actual },
    destinationArrivals: [
      { stopId: "destination", sequence: 2, plannedAt: planned, actualAt: actual },
      { stopId: "later", sequence: 3, plannedAt: undefined, actualAt: undefined },
    ],
    risk: "UNKNOWN", estimate: undefined, deadline: undefined, measuredAtMs: undefined,
  });
  expect(result.trips[0].stops?.map(row => row.sequence)).toEqual([1, 2, 3, 4, 5]);
  expect((await repository.shipment(session, orderId, "eta", { packageId: pack.id })).trips[0].destinationArrivals).toEqual([]);
  await expect(repository.shipment(session, orderId, "eta", { packageId: "other-order-package" }))
    .rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  includeLive = false;
  expect((await repository.shipment(session, orderId, "tracking", { tripId: trip.id })).trips[0].liveTracking).toBeUndefined();
  expect(get.mock.calls.some(([, path]) => path.startsWith("/hub/driver/"))).toBe(false);
});

it("preserves axis, orientation and task identity on a published Driver plan", () => {
  type Detail = Awaited<ReturnType<ReturnType<typeof createDriverHubAdapter>["detail"]>>;
  const detail = { trip: { id: "trip", version: 5 }, assignment: { id: "a", driverId: "d", version: 2, status: "ACCEPTED" },
    stops: [{ id: "stop", sequence: 1, address: "Kho", tasks: [{ id: "load", action: "LOAD", order: { id: "order" },
      package: { id: "pkg", code: "PKG", lengthMm: 400, widthMm: 300, heightMm: 200, weightG: "1000" } }] }] } as unknown as Detail;
  const response = { tripId: "trip", plan: { id: "plan", revision: 2, sourceTripVersion: 3,
    cargoBay: { doorPosition: "REAR", lengthMm: 3000, widthMm: 2000, heightMm: 2000 },
    steps: [{ stepNumber: 0, taskIds: ["load"], placements: [{ packageId: "pkg", xMm: 120, yMm: 70, zMm: 0,
      effectiveLengthMm: 300, effectiveWidthMm: 400, effectiveHeightMm: 200, orientation: "ROTATED_90", supportPackageId: null }] }] } };
  expect(projectPublishedPlan(response, detail)).toMatchObject({ publishedVersion: 4, parcels: [{ code: "PKG" }],
    steps: [{ taskIds: ["load"], placements: [{ originMm: [120, 70, 0], effectiveMm: [300, 400, 200], originalMm: [400, 300, 200] }] }] });
  expect(() => projectPublishedPlan({ ...response, tripId: "other" }, detail)).toThrow("WRONG_PLAN_SCOPE");
  expect(projectPublishedPlan({ tripId: "trip", plan: null }, detail)).toBeNull();
});
