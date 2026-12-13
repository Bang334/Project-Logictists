import { createDriverHubAdapter } from "../features/hub-live/driver-adapter";
import { createShopHubAdapter } from "../features/hub-live/shop-adapter";
import { createHubTransport, HubHttpError, loginFailure } from "../features/hub-live/transport";
import { selectAndroidQaRelease } from "../features/fixture-mode";
import { canLoadMapRenderer } from "../features/driver-v2/map/renderer-gate";

const url = "http://127.0.0.1:4018";
const session = (role: string) => ({ accessToken: "test", expiresAt: new Date(Date.now() + 60000).toISOString(),
  user: { id: "u", role, grants: [] } });
it("requires a matching standalone role, native channel and API", () => {
  for (const role of ["shop", "driver"]) {
    expect(selectAndroidQaRelease(false, role, role, "com.smarttms." + role, url, url, "team", "team"))
      .toBe(role === "shop" ? "SHOP_LIVE" : "DRIVER_LIVE");
    expect(selectAndroidQaRelease(false, role, role, "com.smarttms." + role, url, url, "team", "v6")).toBe("CONFLICT");
  }
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.driver", url, url, "team", "team")).toBe("CONFLICT");
  expect(canLoadMapRenderer({ driverFixture: false, driverQaRelease: true, applicationId: "com.smarttms.driver",
    android: true, storeClient: false, hasNativeMap: () => true })).toBe(true);
});
it("distinguishes a network failure, invalid login, expired session, scope and service errors", () => {
  expect(loginFailure(new TypeError("Network request failed"), false)).toBe("NETWORK");
  expect(loginFailure(new HubHttpError(401, "INVALID_CREDENTIALS"), false)).toBe("INVALID_CREDENTIALS");
  expect(loginFailure(new HubHttpError(401, "SESSION_INVALID"), true)).toBe("SESSION_EXPIRED");
  expect(loginFailure(new HubHttpError(403, "NO_SCOPE"), true)).toBe("NO_ACCESS");
  expect(loginFailure(new HubHttpError(500, "ERROR"), true)).toBe("SERVER");
});
it("accepts an empty customer order page and a driver without assignments", async () => {
  const transport = createHubTransport(url);
  transport.get = jest.fn().mockResolvedValueOnce({ page: 1, pageSize: 50, items: [], total: 0 })
    .mockResolvedValueOnce({ driver: { id: "d", fullName: "Driver", homeBranch: { id: "b", name: "Branch", code: "B" } },
      items: [], nextOffset: null });
  expect((await createShopHubAdapter(transport).list(session("CUSTOMER"), "customer", 1, 50)).items).toEqual([]);
  expect((await createDriverHubAdapter(transport).list(session("DRIVER"))).items).toEqual([]);
});
