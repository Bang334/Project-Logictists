import { createShopProductRepository } from "../features/shop/product-repository";
import { availablePairs, recommendForDraft, selectHubPair, validateDraft } from "../features/shop/create-order/hub-fixture";
import type { ShopDraft } from "../features/shop/create-order/draft";
import type { HubTransport } from "../features/hub-live/transport";
import catalog from "./fixtures/shop-catalog-http.json";

jest.mock("expo-crypto", () => ({ randomUUID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }));

const address = { address: "QA address", contact: "Shop QA", phone: "0900000123" };
const draft: ShopDraft = { draftId: "draft", shopId: "shop-a", sender: address, buyer: address,
  lines: [{ id: "one", name: "QA box", packageType: "BOX", quantity: "1", length: "30", width: "20",
    height: "15", weight: "12" }] };

async function open() {
  const auth = { user: { id: "user", role: "CUSTOMER" }, expiresAt: new Date(Date.now() + 60_000).toISOString() } as
    Awaited<ReturnType<HubTransport["login"]>>;
  const get = jest.fn<ReturnType<HubTransport["get"]>, Parameters<HubTransport["get"]>>();
  const repository = createShopProductRepository({
    login: jest.fn().mockResolvedValue(auth), get,
    logout: jest.fn().mockResolvedValue(undefined),
    profile: jest.fn().mockResolvedValue({ name: "QA Shop", customers: [{ id: "shop-a", code: "QA", name: "QA Shop" }] }),
  } as unknown as HubTransport);
  get.mockImplementation(async (_session, url) =>
    url.startsWith("/warehouses/network?") ? catalog.network : catalog.routes);
  const session = await repository.signIn("qa", "test");
  if ("choose" in session) throw Error("Expected the only authorized shop");
  return { get, repository, session };
}

it("projects the observed HTTP pages into a single directed Hub pair", async () => {
  const { get, repository, session } = await open();
  const result = repository.hubCatalog(session);
  const [route] = catalog.routes.items;
  const pair = { sourceId: route.sourceLocationId, destinationId: route.destinationLocationId };
  expect(result.catalog.hubs).toHaveLength(2);
  expect(availablePairs(recommendForDraft(draft, undefined, result))).toEqual([pair]);
  expect(validateDraft({ ...draft, selection: selectHubPair(draft, pair, result) }, result)).toMatchObject({
    from: { id: pair.sourceId }, to: { id: pair.destinationId },
  });
  expect(validateDraft({ ...draft, selection: selectHubPair(draft, {
    sourceId: pair.destinationId, destinationId: pair.sourceId,
  }, result) }, result)).toEqual({ error: "HUB_PAIR_STALE" });
  expect(get.mock.calls.map(([, url]) => url).sort()).toEqual([
    "/warehouses/network?page=1&pageSize=50", "/warehouses/service-routes?page=1&pageSize=50",
  ]);
});

it.each([50, 51, 200])("reads one authorized page at a time from a customer with %i orders", async total => {
  const { get, repository, session } = await open();
  const [pair] = catalog.routes.items;
  const row = (index: number, customerId = "shop-a") => ({
    id: "order-" + index, orderNumber: "QA-" + index, customerId, createdAt: "2026-12-12T09:00:00Z", version: 1,
    status: "IN_TRANSIT", reviewStatus: "APPROVED", serviceConfirmedAt: "2026-12-12T09:00:00Z",
    protectionFeeVnd: 0, packageDataStatus: "READY", items: [],
    stops: [{ type: "PICKUP", locationId: pair.sourceLocationId, address: "From", contactName: "QA", contactPhone: "0900000123" },
      { type: "DELIVERY", locationId: pair.destinationLocationId, address: "To", contactName: "QA", contactPhone: "0900000124" }],
  });
  get.mockClear();
  get.mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => row(i)), total, page: 1, pageSize: 50 });
  await expect(repository.listOrders(session, { search: "QA-", filter: "IN_TRANSIT" })).resolves.toMatchObject({
    total, items: expect.arrayContaining([expect.objectContaining({ id: "order-0" })]),
    pagination: { page: 1, hasNext: total > 50 },
  });
  expect(get).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0][1]).toContain("&customerId=shop-a&search=QA-&status=IN_TRANSIT");

  get.mockResolvedValueOnce({ items: [row(50)], total: total + 1, page: 2, pageSize: 50 });
  await expect(repository.listOrders(session, { search: "", filter: "ALL", page: 2 })).resolves.toMatchObject({
    total: total + 1, items: [expect.objectContaining({ id: "order-50" })],
  });
  expect(get).toHaveBeenCalledTimes(2);
  get.mockResolvedValueOnce({ items: [row(50, "shop-b")], total: total + 1, page: 2, pageSize: 50 });
  await expect(repository.listOrders(session, { search: "", filter: "ALL", page: 2 })).rejects.toMatchObject({
    code: "ORDERS_UNAVAILABLE",
  });

  let finish!: (data: unknown) => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const read = repository.listOrders(session, { search: "", filter: "ALL" });
  repository.logout(session);
  finish({ items: [row(1)], total, page: 1, pageSize: 50 });
  await expect(read).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
});

it("keeps the valid snapshot on a failed refresh and invalidates a choice when its route closes", async () => {
  const { get, repository, session } = await open();
  const original = repository.hubCatalog(session);
  const selection = selectHubPair(draft, original.allowlist.pairs[0], original);
  get.mockImplementation(async (_session, url) =>
    url.startsWith("/warehouses/network?") ? { ...catalog.network, items: [null] } : catalog.routes);
  if (!repository.refreshCatalog) throw Error("Expected a live catalog refresh");
  await expect(repository.refreshCatalog(session)).rejects.toMatchObject({ code: "ORDERS_UNAVAILABLE" });
  expect(repository.hubCatalog(session)).toBe(original);
  get.mockImplementation(async (_session, url) => url.startsWith("/warehouses/network?") ? catalog.network : {
    ...catalog.routes, items: catalog.routes.items.map(route => ({ ...route, active: false })),
  });
  const closed = await repository.refreshCatalog(session);
  expect(availablePairs(recommendForDraft(draft, undefined, closed))).toEqual([]);
  expect(validateDraft({ ...draft, selection }, closed)).toEqual({ error: "HUB_PAIR_STALE" });
});
