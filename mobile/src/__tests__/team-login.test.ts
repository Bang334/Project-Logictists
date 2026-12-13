import Constants from "expo-constants";
import { teamSession } from "../features/hub-live/team-session";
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

jest.mock("expo-constants", () => ({ expoConfig: {} }));
const mockMemory = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItem: (key: string) => mockMemory.get(key),
  setItem: (key: string, value: string) => mockMemory.set(key, value),
}));
it("classifies a native request rejection independently of error type, not invalid JSON", async () => {
  const offline = createHubTransport(url, jest.fn().mockRejectedValue(new Error("connection refused")));
  await expect(offline.login("shop", "test")).rejects.toMatchObject({ status: 0, code: "NETWORK" });
  await expect(offline.profile(session("CUSTOMER"))).rejects.toMatchObject({ status: 0 });
  expect(loginFailure(new HubHttpError(0, "NETWORK"), true)).toBe("NETWORK");
  const invalid = createHubTransport(url, jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  await expect(invalid.login("shop", "test")).rejects.toThrow("OBJECT_REQUIRED");
});

it.each(["CUSTOMER", "DRIVER"] as const)("restores only a validated %s session, rejects another owner and clears on logout", async role => {
  const previous = Constants.expoConfig;
  Constants.expoConfig = { name: "Team", slug: "team", extra: { androidQaChannel: "team" },
    android: { package: role === "CUSTOMER" ? "com.smarttms.shop" : "com.smarttms.driver" } };
  try {
    const store = teamSession(role, url);
    const auth = session(role);
    store.save(auth, "scope");
    const saved = store.read()!;
    expect(saved.scopeId).toBe("scope");
    const profile = { ...auth.user, fullName: "Sample", username: "user" };
    const request = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => profile })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...profile, id: "other" }) });
    const transport = createHubTransport(url, request);
    expect((await transport.resume(saved)).auth.user.id).toBe("u");
    expect(request.mock.calls[0][0]).toBe(url + "/auth/profile");
    await expect(transport.resume(saved)).rejects.toThrow("WRONG_OWNER");
    await expect(transport.resume({ ...saved, expiresAt: new Date(0).toISOString() })).rejects.toMatchObject({ status: 401 });
    expect(request).toHaveBeenCalledTimes(2);
    store.clear();
    expect(store.read()).toBeUndefined();
    store.save({ ...auth, expiresAt: new Date(0).toISOString() }, "scope");
    expect(store.read()).toBeUndefined();
    store.save(auth, "scope");
    expect(teamSession(role, "https://other.invalid").read()).toBeUndefined();
  } finally {
    Constants.expoConfig = previous;
    mockMemory.clear();
  }
});
