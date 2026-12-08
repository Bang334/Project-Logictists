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
