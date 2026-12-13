import { packageProjection } from "../features/hub-live/shop";
import { createShopHubAdapter } from "../features/hub-live/shop-adapter";
import { assignmentWire, confirmAssignment, createDriverHubAdapter, driverLifecycle } from "../features/hub-live/driver-adapter";
import { createHubTransport, responseAction, type HubSession } from "../features/hub-live/transport";

const command = assignmentWire({ key: "key-for-test-00000", ownerId: "u", driverId: "d", tripId: "t", assignmentId: "a",
  expectedAssignmentVersion: 1, expectedTripVersion: 3, decision: "ACCEPT" });
const date = "2026-12-07T10:00:00Z";
const receipt = { commandId: "c", trip: { id: "t", tripNumber: "trip", status: "DISPATCHED", version: 3, actualStartTime: null,
  actualEndTime: null, plannedStartTime: date, plannedEndTime: date },
  assignment: { id: "a", driverId: "d", role: "PRIMARY", status: "ACCEPTED", version: 2, respondedAt: date, offeredAt: date,
    actualEndTime: null, completionEventId: null } };
const session = { user: { id: "u", role: "DRIVER", grants: [] }, accessToken: "test-only", expiresAt: "2099-01-01T00:00:00Z" } satisfies HubSession;

test("validates durable assignment receipts and rejects wrong owner or version", () => {
  expect(confirmAssignment(receipt, command).assignment.version).toBe(2);
  expect(() => confirmAssignment({ ...receipt, assignment: { ...receipt.assignment, driverId: "other" } }, command)).toThrow("WRONG_DRIVER_SCOPE");
  expect(() => confirmAssignment({ ...receipt, trip: { ...receipt.trip, version: 4 } }, command)).toThrow("BAD_ASSIGNMENT_RECEIPT");
});

test("keeps assignment paging independent from Presence and carries the original Presence key", async () => {
  const warehouse = { id: "w", name: "Kho QA", code: "WH-QA" };
  const confirmation = { id: "confirmed", confirmedAt: date, warehouse };
  const fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ driver: { id: "d", fullName: "Driver" }, items: [], nextOffset: null }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ status: "AVAILABLE", shift: null, confirmation: null, warehouses: [warehouse] }) })
    .mockRejectedValueOnce(new Error("response lost"))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ confirmation }) });
  const client = createDriverHubAdapter(createHubTransport("http://127.0.0.1:4005", fetch));
  const key = "presence-key-for-test-0000";
  await expect(client.list(session, 100, 100)).resolves.toMatchObject({ driver: { id: "d" }, nextOffset: null });
  await expect(client.presence(session, "WH QA")).resolves.toMatchObject({ warehouses: [warehouse] });
  await expect(client.confirmPresence(session, "shift", warehouse.id, key)).rejects.toThrow();
  await expect(client.confirmPresence(session, "shift", warehouse.id, key)).resolves.toEqual(confirmation);
  expect(fetch.mock.calls[0][0]).toMatch(/assignments\?offset=100&limit=100$/);
  expect(fetch.mock.calls[1][0]).toMatch(/presence\?search=WH%20QA$/);
  const [first, retry] = fetch.mock.calls.slice(2).map(([, data]) => data);
  expect(retry.body).toBe(first.body);
  expect(retry.headers["Idempotency-Key"]).toBe(key);
  expect(first.headers["Idempotency-Key"]).toBe(key);
});

test("HTTP 201 with missing receipt is unconfirmed and leaves the immutable wire unchanged", async () => {
  const fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  const client = createDriverHubAdapter(createHubTransport("http://127.0.0.1:4005", fetch));
  await expect(client.respond(session, command)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:4005" + command.path, expect.objectContaining({ body: command.body,
    headers: expect.objectContaining({ "Idempotency-Key": command.key }) }));
  expect(Object.isFrozen(command)).toBe(true);
  expect(responseAction(409, "VERSION_CONFLICT")).toBe("REFRESH_KEEP_ORIGINAL");
});

test("isolates owner and surfaces server auth failure without fallback", async () => {
  const fetch = jest.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ code: "NO_SCOPE" }) });
  const client = createDriverHubAdapter(createHubTransport("http://127.0.0.1:4005", fetch));
  await expect(client.respond({ ...session, user: { ...session.user, id: "b" } }, command)).rejects.toThrow("WRONG_OWNER");
  expect(fetch).not.toHaveBeenCalled();
  await expect(client.list(session)).rejects.toMatchObject({ status: 403, code: "NO_SCOPE" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("a stalled read ends with a retryable timeout and aborts the transport", async () => {
  jest.useFakeTimers();
  try {
    const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "trip" }) } as Response);
    const client = createHubTransport("http://127.0.0.1:4005", request);
    const timedOut = expect(client.get(session, "/hub/trips/trip")).rejects.toMatchObject({ status: 408, code: "READ_TIMEOUT" });
    jest.advanceTimersByTime(12_000);
    await timedOut;
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await expect(client.get(session, "/hub/trips/trip")).resolves.toEqual({ id: "trip" });
  } finally {
    jest.useRealTimers();
  }
});

test("keeps Explicit Start, Warehouse Depart and durable completion distinct", () => {
  const state = { assignment: "ACCEPTED", tripStatus: "DISPATCHED", authorizedTracking: false,
    warehouseAcceptancePending: false, finishPending: false, authoritativeCompletion: false };
  expect(driverLifecycle(state)).toBe("ACCEPTED_NOT_STARTED");
  expect(driverLifecycle({ ...state, authorizedTracking: true })).toBe("AWAITING_WAREHOUSE_DEPART");
  expect(driverLifecycle({ ...state, tripStatus: "IN_PROGRESS", warehouseAcceptancePending: true })).toBe("AWAITING_WAREHOUSE_ACCEPTANCE");
  expect(driverLifecycle({ ...state, tripStatus: "COMPLETED", finishPending: true })).toBe("FINISH_PENDING");
  expect(driverLifecycle({ ...state, tripStatus: "COMPLETED", authoritativeCompletion: true })).toBe("COMPLETE_CONFIRMED");
});


test("Shop selects a customer page and rejects a mismatched backend owner", async () => {
  const row = { id: "order-1", orderNumber: "QA-1", customerId: "cust-a", version: 1,
    status: "DRAFT", reviewStatus: null, serviceConfirmedAt: null, protectionFeeVnd: 0, packageDataStatus: "READY", items: [] };
  const fetch = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ items: [row], total: 1, page: 2, pageSize: 10 }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...row, customerId: "cust-b" }) });
  const client = createShopHubAdapter(createHubTransport("http://127.0.0.1:4005", fetch));
  const shopSession = { ...session, user: { ...session.user, role: "CUSTOMER" } };
  await expect(client.list(shopSession, "cust-a", 2, 10)).resolves.toMatchObject({ items: [{ id: "order-1" }] });
  expect(fetch.mock.calls[0][0]).toContain("/hub/orders?page=2&pageSize=10&customerId=cust-a");
  await expect(client.detail(shopSession, "cust-a", "order-1")).rejects.toThrow("WRONG_OWNER");
});
it("bypasses Android's conditional cache for authenticated reads", async () => {
  const request = jest.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }) as Response);
  const client = createHubTransport("http://127.0.0.1:4005", request);
  await expect(client.get(session, "/hub/orders")).resolves.toEqual({ ok: true });
  expect(request).toHaveBeenCalledWith("http://127.0.0.1:4005/hub/orders", expect.objectContaining({
    method: "GET", headers: expect.objectContaining({ "Cache-Control": "no-cache, no-store" }),
  }));
});

it("preserves package weight strings within the signed PostgreSQL bigint range", () => {
  const pkg = { id: "p", packageCode: "PKG", status: "LOADED", lengthMm: 1, widthMm: 1, heightMm: 1,
    currentLocationId: null, currentTripId: "trip", positionObservedAt: null };
  expect(packageProjection({ ...pkg, weightG: "9223372036854775807" }).weightG).toBe("9223372036854775807");
  expect(() => packageProjection({ ...pkg, weightG: "9223372036854775808" })).toThrow("WEIGHT_RANGE");
});
