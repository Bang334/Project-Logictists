import { createShopFixtureRepository } from "../features/shop/fixture-repository";
import { shopOrders } from "../features/shop/fixtures";
import type { ShopOrder } from "../features/shop/read-model";
import { projectOrderDetail, projectOrderList } from "../features/shop/order-management/order-projections";

const order = (id: string) => shopOrders.find(item => item.id === id)!;
const repo = () => createShopFixtureRepository({ wait: () => Promise.resolve() });

test("S3 repository scopes before querying and sorts in stable order", async () => {
  const harness = repo();
  const a = await harness.signIn("shop.qa", "fixture");
  const b = await harness.signIn("shop.b", "fixture");
  expect((await harness.listOrders(a, { search: " req-b001 ", filter: "ALL" })).items).toEqual([]);
  expect((await harness.listOrders(b, { search: " REQ-b001 ", filter: "ALL" })).items).toMatchObject([{ id: "REQ-B001" }]);
  expect((await harness.listOrders(a, { search: "  ", filter: "ALL" })).total).toBe(9);
  const orders = ["REQ-Z", "REQ-A"].map(id => ({ ...order("REQ-001"), id }));
  expect(projectOrderList(orders, { search: "", filter: "ALL" }).items.map(item => item.id)).toEqual(["REQ-A", "REQ-Z"]);
});

test("S3 filter separates lifecycle from exception, origin receipts and completion", () => {
  const a = shopOrders.filter(item => item.shopId === "SHP-001");
  const expected = {
    REVIEW: ["REQ-002"], RECEIPT: ["REQ-003"], RECEIVED: ["REQ-004"], PLANNING: ["REQ-005"],
    IN_TRANSIT: ["REQ-001"], AT_DESTINATION: ["REQ-006", "REQ-007", "REQ-009"],
    COMPLETED: ["REQ-008"], EXCEPTION: ["REQ-009"],
  } as const;
  for (const filter of Object.keys(expected) as (keyof typeof expected)[]) {
    expect(projectOrderList(a, { search: "", filter }).items.map(item => item.id)).toEqual(expected[filter]);
  }
  expect(projectOrderDetail(order("REQ-003"))).toMatchObject({ approved: true, received: 1, lifecycle: "RECEIPT" });
});

test("S3 detail exposes only current package allocations; Trip and Driver report cannot complete delivery", () => {
  const detail = projectOrderDetail(order("REQ-001"));
  expect(detail.totals).toMatchObject({ quantity: 3, weightKg: 48.5 });
  expect(detail.totals.volumeM3).toBeCloseTo(0.1785);
  expect(detail.trips).toEqual([
    { tripId: "TRP-01", status: "COMPLETED", packageIds: ["PKG-01", "PKG-02"] },
    { tripId: "TRP-02", status: "IN_PROGRESS", packageIds: ["PKG-03"] },
  ]);
  expect(detail).toMatchObject({ lifecycle: "IN_TRANSIT", completed: false });
  const reported = projectOrderDetail(order("REQ-006"));
  expect(reported).toMatchObject({ lifecycle: "DRIVER_REPORTED", accepted: 0 });
  expect(reported.packages[0]).toMatchObject({ reported: true, accepted: false });
  expect(reported.packages[1].tripIds).toEqual([]);
  expect(projectOrderDetail(order("REQ-009"))).toMatchObject({ lifecycle: "PARTIALLY_ACCEPTED", hasException: true });
});

test("S3 completion requires valid destination acceptance per package and explicit confirmation", () => {
  const complete = order("REQ-008");
  expect(projectOrderDetail(complete)).toMatchObject({ lifecycle: "COMPLETED", completed: true, accepted: 3 });
  expect(projectOrderDetail({ ...complete, completion: undefined })).toMatchObject({
    lifecycle: "AWAITING_COMPLETION", completed: false, completionAt: undefined,
  });
  for (const row of [
    { ...complete.destinationAcceptances[0], hubId: "WRONG" },
    { ...complete.destinationAcceptances[0], event: { at: "invalid" } },
    { ...complete.destinationAcceptances[0], packageId: "FOREIGN-PACKAGE" },
  ]) {
    const changed: ShopOrder = { ...complete, destinationAcceptances: [row, ...complete.destinationAcceptances.slice(1)] };
    expect(projectOrderDetail(changed)).toMatchObject({ lifecycle: "PARTIALLY_ACCEPTED", completed: false, accepted: 2 });
  }
  expect(projectOrderDetail({ ...complete, packages: [] })).toMatchObject({ completed: false });
});

test("S3 repository treats malformed, missing and other owners uniformly and rejects reads after expiry", async () => {
  let now = 100;
  let hold = false;
  let release = () => {};
  const harness = createShopFixtureRepository({ now: () => now,
    wait: () => hold ? new Promise<void>(done => { release = done; }) : Promise.resolve() });
  const a = await harness.signIn("shop.expired", "fixture");
  const b = await harness.signIn("shop.b", "fixture");
  for (const id of ["REQ-001", "MISSING", "../REQ-001", ["REQ-B001"], undefined]) {
    await expect(harness.orderDetail(b, id)).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
  }
  expect((await harness.orderDetail(a, "REQ-001")).id).toBe("REQ-001");
  hold = true;
  const pending = harness.orderDetail(a, "REQ-001");
  now = a.expiresAt;
  release();
  await expect(pending).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  hold = false;
  expect((await harness.orderDetail(b, "REQ-B001")).id).toBe("REQ-B001");
});

test("S3 logout fences an old pending detail even when another owner signs in", async () => {
  let hold = false;
  let release = () => {};
  const harness = createShopFixtureRepository({
    wait: () => hold ? new Promise<void>(done => { release = done; }) : Promise.resolve(),
  });
  const a = await harness.signIn("shop.qa", "fixture");
  hold = true;
  const pending = harness.orderDetail(a, "REQ-001");
  harness.logout(a);
  hold = false;
  const b = await harness.signIn("shop.b", "fixture");
  release();
  await expect(pending).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  await expect(harness.orderDetail(b, "REQ-001")).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
});
