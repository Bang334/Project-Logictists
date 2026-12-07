import { allowsShopFixture } from "../features/shop/fixture-entry";
import { createShopFixtureRepository } from "../features/shop/fixture-repository";
import { mainOrder, shopA, shopB, shopOrders } from "../features/shop/fixtures";
import { classifyOrder, projectHome, summarizePackages } from "../features/shop/read-model";

const immediate = () => Promise.resolve();

test("S1 manifest totals, individual Package IDs and split allocations match the fixture", () => {
  const totals = summarizePackages(mainOrder.packages);
  expect(totals.quantity).toBe(3);
  expect(totals.weightKg).toBe(48.5);
  expect(totals.volumeM3).toBeCloseTo(0.1785, 8);
  expect(mainOrder.allocations).toEqual([
    { tripId: "TRP-01", packageIds: ["PKG-01", "PKG-02"] },
    { tripId: "TRP-02", packageIds: ["PKG-03"] },
  ]);
  expect(new Set(mainOrder.packages.map(p => p.draftLineId)).size).toBe(3);
});

test("operational counts come only from the active Shop, with mutually exclusive snapshots", () => {
  const a = projectHome(shopA.id, shopOrders);
  const b = projectHome(shopB.id, shopOrders);
  expect(a.total).toBe(9);
  expect(Object.values(a.metrics)).toEqual(Array(9).fill(1));
  expect(a.recent.map(order => order.id)).toEqual(["REQ-001", "REQ-002", "REQ-003"]);
  expect(b.total).toBe(1);
  expect(b.recent.map(order => order.id)).toEqual(["REQ-B001"]);
  expect(projectHome("unknown", shopOrders).recent).toEqual([]);
});

test("a driver report or single acceptance is not full destination acceptance", () => {
  expect(classifyOrder(shopOrders[5])).toBe("DRIVER_REPORTED");
  expect(classifyOrder(shopOrders[6])).toBe("PARTIALLY_ACCEPTED");
  expect(classifyOrder(shopOrders[7])).toBe("COMPLETED");
  expect(classifyOrder(shopOrders[8])).toBe("EXCEPTION");
  const base = shopOrders[5];
  expect(classifyOrder({ ...base, destinationAcceptances: [
    { packageId: "FOREIGN", event: { at: base.createdAt } },
  ] })).toBe("DRIVER_REPORTED");
});

test("fixture mode needs both development and a local opt-in", () => {
  expect(allowsShopFixture(true, "1")).toBe(true);
  expect(allowsShopFixture(true, "true")).toBe(false);
  expect(allowsShopFixture(true, undefined)).toBe(false);
  expect(allowsShopFixture(false, "1")).toBe(false);
});

test("fixture sessions isolate the Shop and reject forged, expired and logged-out sessions", async () => {
  let now = 100;
  const repo = createShopFixtureRepository({ now: () => now, wait: immediate });
  await expect(repo.signIn("shop.qa", "invalid")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  await expect(repo.signIn("shop.denied", "fixture")).rejects.toMatchObject({ code: "NO_SHOP_ACCESS" });
  const a = await repo.signIn(" shop.qa ", "fixture");
  const b = await repo.signIn("shop.b", "fixture");
  expect((await repo.home(a)).total).toBe(9);
  expect((await repo.home(b)).recent.map(x => x.id)).toEqual(["REQ-B001"]);
  await expect(repo.home({ ...a, member: b.member })).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  const short = await repo.signIn("shop.expired", "fixture");
  now = short.expiresAt;
  await expect(repo.home(short)).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  repo.logout(a);
  await expect(repo.home(a)).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  expect((await repo.home(b)).total).toBe(1);
});

test("logout during a pending read rejects it before data can be returned", async () => {
  let unblock: () => void = () => {};
  let delay = false;
  const repo = createShopFixtureRepository({ wait: () => delay ? new Promise(resolve => { unblock = resolve; }) : immediate() });
  const a = await repo.signIn("shop.qa", "fixture");
  delay = true;
  const pending = repo.home(a);
  repo.logout(a);
  unblock();
  await expect(pending).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
});
