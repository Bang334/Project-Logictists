import { groupPackages } from "../features/shop/order-management/order-projections";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState } from "react-native";
import { HubHttpError, type HubTransport, type Wire } from "../features/hub-live/transport";
import { createShopProductRepository } from "../features/shop/product-repository";
import { Wizard } from "../features/shop/create-order/wizard-screen";
import { ShopOrderDetailScreen } from "../features/shop/order-management/order-screens";
import { selectAndroidQaRelease } from "../features/fixture-mode";

const mockRouter = { canGoBack: () => true };
let mockScope: unknown;
let mockFocus = true;
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter, useLocalSearchParams: () => ({ orderId: "ORDER-A" }),
  useFocusEffect: (fn: () => void) => {
    const focus = mockFocus;
    jest.requireActual("react").useEffect(() => focus ? fn() : undefined, [fn, focus]);
  },
}));
jest.mock("../features/shop/shop-session", () => ({ useShopFixture: () => mockScope, useOptionalShopRepository: () => ({ live: true }) }));
jest.mock("expo-crypto", () => { let key = 0; return { randomUUID: () => "random-test-key-" + ++key }; });
const id = (n: number) => "bbbbbbbb-bbbb-4bbb-8bbb-" + String(n).padStart(12, "0");
const createdAt = "2026-10-01T00:00:00.000Z";
async function setup() {
  const contact = { address: "Địa chỉ kho", contactName: "Liên hệ cũ", contactPhone: "0900000000", serviceDurationMinutes: 10 };
  const current = { id: "ORDER-A", orderNumber: "HUB-01", customerId: id(1), status: "DRAFT",
    version: 4, createdAt, serviceConfirmedAt: null as string | null, protectionFeeVnd: 50, packageDataStatus: "READY",
    hubEstimatedAmountVnd: null as number | null, hubFinalAmountVnd: null as number | null,
    reviewStatus: "NEEDS_INFORMATION" as string | null, reviewNote: "Bổ sung số điện thoại",
    stops: [ { ...contact, type: "PICKUP", serviceDurationMinutes: 0, locationId: id(2) }, { ...contact, type: "DELIVERY", locationId: id(3) } ],
    items: [{ id: id(4), packageType: "Thùng", description: "Sách", packages: [{
      id: id(5), orderId: "ORDER-A", status: "DRAFT", packageCode: "PKG", lengthMm: 305, heightMm: 400, widthMm: 300,
      weightG: "1210", allowUpperTier: false, currentLocationId: null, currentTripId: null, positionObservedAt: null,
    }] }] };
  const get = jest.fn(async (_: unknown, path: string) => {
    if (path === "/hub/orders/ORDER-A") return { ...current };
    const items = path.startsWith("/warehouses/network") ? [2, 3].map(n => ({ id: id(n), name: "Kho " + n, code: "K" + n,
      address: "Địa chỉ kho", provinceCode: null, managingBranchId: "branch", latitude: 10, longitude: 106,
      timezone: "Asia/Ho_Chi_Minh", workStartTime: null, workEndTime: null })) :
      [{ id: "route", sourceLocationId: id(2), destinationLocationId: id(3), active: true, effectiveFrom: createdAt, effectiveTo: null }];
    return { items, total: items.length, page: 1, pageSize: 50 };
  });
  let lost = false;
  const command = jest.fn(async (_: unknown, wire: Wire) => {
    if (lost && wire.method === "POST") { lost = false; throw Error("offline"); }
    current.version++;
    if (wire.path.endsWith("/confirm-service")) {
      current.serviceConfirmedAt = createdAt;
      current.status = "CONFIRMED";
    } else current.reviewStatus = wire.method === "PATCH" ? null : "SUBMITTED";
    return { ...current };
  });
  const repo = createShopProductRepository({ login: async () => ({ user: { id: "user", role: "CUSTOMER" },
    expiresAt: new Date(Date.now() + 600000).toISOString() }), profile: async () => ({ name: "Shop", customers: [
      { id: id(1), code: "S", name: "Shop" }] }), get, command, logout: async () => {} } as unknown as HubTransport);
  const session = await repo.signIn("shop", "test");
  if ("choose" in session) throw Error();
  mockScope = { repository: repo, state: { phase: "ACTIVE", session }, expire: jest.fn() };
  await repo.orderDetail(session, "ORDER-A");
  const draft = repo.editDraft!(session, "ORDER-A", 4);
  return { repo, session, current, command, get, draft, lose: () => { lost = true; },
    send: () => repo.submitDraft(session, "send", draft) };
}
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); mockFocus = true; });
it("keeps Shop Review QA separate from the frozen app", () => {
  const url = "http://127.0.0.1:4028";
  expect(selectAndroidQaRelease(false, "shop", "shop", "com.smarttms.shop.reviewqa", url, url, "review", "review")).toBe("SHOP_LIVE");
});
it("submits the quoted freight amount that the customer sees", async () => {
  const { current, command } = await setup();
  current.reviewStatus = "APPROVED";
  current.hubEstimatedAmountVnd = 12345;
  render(<ShopOrderDetailScreen />);
  expect(await screen.findByText(/Cước dự kiến · 12\.345/)).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText("Đồng ý phí và xác nhận dịch vụ")); });
  const request = command.mock.calls.at(-1)?.[1];
  expect(request?.path).toBe("/hub/orders/ORDER-A/confirm-service");
  expect(JSON.parse(request?.body ?? "{}")).toEqual({ version: 4, acceptedProtectionFeeVnd: 50, acceptedEstimatedAmountVnd: 12345 });
});
it("advances without warehouse inputs and posts the OrderStop defaults only on create", async () => {
  const { repo, session, draft, command, current } = await setup();
  const { sender, buyer, lines, selection } = draft;
  const fresh = { ...repo.createDraft(session), sender, buyer, lines, selection };
  jest.spyOn(repo, "createDraft").mockReturnValue(fresh);
  current.version = 0;
  current.reviewStatus = null;
  const view = render(<Wizard session={session} />);
  for (let step = 1; step <= 4; step++) {
    expect(screen.getByText(new RegExp("Bước " + step + "/4"))).toBeTruthy();
    expect(screen.queryByText(/Thời lượng phục vụ|Thời gian xử lý/)).toBeNull();
    expect(screen.queryByLabelText(/Thời gian xử lý/)).toBeNull();
    if (step === 2) {
      expect(screen.getAllByText("Đã chọn")).toHaveLength(1);
      expect(screen.getAllByText("Kho 2")).toHaveLength(1);
      expect(screen.getAllByText("Kho 3")).toHaveLength(1);
    }
    if (step < 4) await act(async () => { fireEvent.press(screen.getByText("Tiếp tục")); });
  }
  await act(async () => { fireEvent.press(screen.getByText("Gửi yêu cầu vận chuyển")); });
  const calls = command.mock.calls.map(c => c[1]);
  expect(calls.map(c => [c.method, c.path])).toEqual([["POST", "/hub/orders"], ["POST", "/hub/orders/ORDER-A/submit"]]);
  expect(JSON.parse(calls[0].body)).toMatchObject({ pickupServiceDurationMinutes: 15, deliveryServiceDurationMinutes: 15 });
  expect(JSON.parse(calls[1].body)).toEqual({ version: 1 });
  expect(screen.getByText("Chờ điều phối duyệt")).toBeTruthy();
  mockFocus = false;
  view.rerender(<Wizard session={session} />);
  current.reviewStatus = "APPROVED";
  mockFocus = true;
  view.rerender(<Wizard session={session} />);
  await act(async () => {});
  expect(screen.getByText("Chờ xác nhận dịch vụ")).toBeTruthy();
  expect(screen.queryByText("Chờ điều phối duyệt")).toBeNull();
  expect(command).toHaveBeenCalledTimes(2);
});
it("keeps distinct trip allocations, custody and exceptions out of shared groups", async () => {
  const { repo, session } = await setup();
  const detail = await repo.orderDetail(session, "ORDER-A");
  const item = { ...detail.packages[0], tripIds: ["A"] };
  const groups = groupPackages([item, { ...item, packageId: "2", code: "two" },
    { ...item, packageId: "3", tripIds: ["B"] }, { ...item, packageId: "4", currentTripId: "B" },
    { ...item, packageId: "5", received: true }, { ...item, packageId: "6", exception: "damage" }]);
  expect(groups.map(group => group.map(pkg => pkg.packageId))).toEqual([[item.packageId, "2"], ["3"], ["4"], ["5"], ["6"]]);
});
it("retains identity, units and versions through patch, lost submit and replay", async () => {
  const ctx = await setup();
  expect(ctx.draft).toMatchObject({ selection: { pair: { sourceId: id(2), destinationId: id(3) } },
    lines: [{ length: "30.5", weight: "1.21", packageType: "Thùng" }] });
  ctx.lose();
  await expect(ctx.send()).rejects.toMatchObject({ code: "SENT_UNCERTAIN" });
  expect((await ctx.send()).order).toMatchObject({ id: "ORDER-A", number: "HUB-01", live: { version: 6, label: "Chờ điều phối duyệt" } });
  const calls = ctx.command.mock.calls.map(c => c[1]);
  expect(calls.map(c => [c.method,c.path,JSON.parse(c.body).version])).toEqual([
    ["PATCH","/hub/orders/ORDER-A",4],["POST","/hub/orders/ORDER-A/submit",5],["POST","/hub/orders/ORDER-A/submit",5]]);
  expect(JSON.parse(calls[0].body)).toMatchObject({ pickupServiceDurationMinutes: 0, deliveryServiceDurationMinutes: 10 });
  expect(JSON.parse(calls[0].body).items[0]).toMatchObject({ id: id(4), packages: [{ id: id(5), lengthMm:305, weightG:"1210", allowUpperTier:false }] });
  expect(calls[1]).toEqual(calls[2]);
});
it.each([[401,"SESSION_EXPIRED"],[403,"NO_SHOP_ACCESS"],[404,"ORDER_NOT_FOUND"],[409,"REJECTED"]])("stops on %s", async (status, code) => {
  const ctx = await setup();
  ctx.command.mockRejectedValueOnce(new HubHttpError(Number(status), "VERSION_CONFLICT"));
  await expect(ctx.send()).rejects.toMatchObject({ code });
  expect(ctx.command).toHaveBeenCalledTimes(1);
});
it("does not send stale versions or reuse drafts across scopes", async () => {
  const ctx = await setup();
  ctx.lose();
  await expect(ctx.send()).rejects.toThrow();
  ctx.current.version++;
  await expect(ctx.send()).rejects.toMatchObject({ code: "REJECTED" });
  expect(ctx.command).toHaveBeenCalledTimes(2);
  await expect(ctx.repo.submitDraft(ctx.session, "bad", { ...ctx.draft, shopId: id(7) })).rejects.toThrow();
  ctx.repo.logout(ctx.session);
  await expect(ctx.send()).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
});
it("polls only foreground focused detail and updates approval without reopening", async () => {
  jest.useFakeTimers();
  const ctx = await setup();
  const watch = jest.spyOn(AppState, "addEventListener").mockClear();
  const view = render(<ShopOrderDetailScreen />);
  await act(async () => {});
  expect(screen.getByText("Bổ sung số điện thoại")).toBeTruthy();
  const change = watch.mock.calls.find(c => c[0] === "change")![1] as (s: string) => void;
  const n = ctx.get.mock.calls.length;
  await act(async () => { change("background"); jest.advanceTimersByTime(30000); });
  expect(ctx.get).toHaveBeenCalledTimes(n);
  await act(async () => change("active"));
  expect(ctx.get).toHaveBeenCalledTimes(n+1);
  mockFocus = false;
  view.rerender(<ShopOrderDetailScreen />);
  await act(async () => jest.advanceTimersByTime(30000));
  expect(ctx.get).toHaveBeenCalledTimes(n+1);
  mockFocus = true;
  view.rerender(<ShopOrderDetailScreen />);
  await act(async () => {});
  expect(ctx.get).toHaveBeenCalledTimes(n+2);
  ctx.current.reviewStatus = "APPROVED";
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.getByText("Xác nhận dịch vụ")).toBeTruthy();
});
it("keeps edited contact while the detail is paused", async () => {
  jest.useFakeTimers();
  const ctx = await setup();
  render(<ShopOrderDetailScreen />);
  await act(async () => {});
  fireEvent.press(screen.getByText("Sửa và gửi lại"));
  const input = screen.getByLabelText("Liên hệ người gửi");
  expect(input.props.value).toEqual("Liên hệ cũ");
  fireEvent.changeText(input, "Tên mới");
  const n = ctx.get.mock.calls.length;
  await act(async () => jest.advanceTimersByTime(30000));
  expect(ctx.get).toHaveBeenCalledTimes(n);
  expect(input.props.value).toEqual("Tên mới");
});

it("never overlaps a slow read and ignores results arriving after blur", async () => {
  jest.useFakeTimers();
  const ctx = await setup();
  let finish!: () => void;
  ctx.get.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ...ctx.current, reviewNote: "Old response" });
  }));
  const view = render(<ShopOrderDetailScreen />);
  const calls = ctx.get.mock.calls.length;
  await act(async () => jest.advanceTimersByTime(45000));
  expect(ctx.get).toHaveBeenCalledTimes(calls);
  mockFocus = false;
  view.rerender(<ShopOrderDetailScreen />);
  await act(async () => finish());
  expect(screen.queryByText("Old response")).toBeNull();
  mockFocus = true;
  view.rerender(<ShopOrderDetailScreen />);
  await act(async () => {});
  expect(screen.getByText(ctx.current.reviewNote)).toBeTruthy();
});
it("reconciles a committed submit with a lost response without a second command", async () => {
  const ctx = await setup();
  ctx.command.mockImplementationOnce(async () => {
    ctx.current.version++;
    ctx.current.reviewStatus = null;
    return { ...ctx.current };
  }).mockImplementationOnce(async () => {
    ctx.current.reviewStatus = "SUBMITTED";
    ctx.current.version++;
    throw Error("response lost");
  });
  const pending = ctx.send();
  await expect(ctx.send()).rejects.toMatchObject({ code: "SENT_UNCERTAIN" });
  await expect(pending).resolves.toMatchObject({ order: { number: "HUB-01", live: { version: 6 } } });
  expect(ctx.command).toHaveBeenCalledTimes(2);
});
it("does not render another customer on scope mismatch or send after logout during patch", async () => {
  const ctx = await setup();
  ctx.get.mockResolvedValueOnce({ ...ctx.current, customerId: id(9) });
  await expect(ctx.repo.orderDetail(ctx.session, ctx.current.id)).rejects.toMatchObject({ code: "ORDERS_UNAVAILABLE" });
  ctx.command.mockImplementationOnce(async () => {
    ctx.repo.logout(ctx.session);
    return { ...ctx.current, version: 5, reviewStatus: null };
  });
  await expect(ctx.send()).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  expect(ctx.command).toHaveBeenCalledTimes(1);
});

it.each(["APPROVED", null])("pauses reads during service confirmation or saved submission (%s)", async status => {
  jest.useFakeTimers();
  const ctx = await setup();
  ctx.current.reviewStatus = status;
  let release!: () => void;
  ctx.command.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { release = resolve; });
    return { ...ctx.current };
  });
  render(<ShopOrderDetailScreen />);
  await act(async () => {});
  await act(async () => { fireEvent.press(screen.getByText(status ? "Đồng ý phí và xác nhận dịch vụ" : "Gửi duyệt đơn hiện tại")); });
  expect(ctx.command).toHaveBeenCalledTimes(1);
  const n = ctx.get.mock.calls.length;
  await act(async () => jest.advanceTimersByTime(30000));
  expect(ctx.get).toHaveBeenCalledTimes(n);
  await act(async () => release());
  expect(ctx.get.mock.calls.length).toBeGreaterThan(n);
});

it("preserves the draft and asks to reload after PATCH conflict", async () => {
  const ctx = await setup();
  ctx.command.mockRejectedValueOnce(new HubHttpError(409, "VERSION_CONFLICT"));
  render(<ShopOrderDetailScreen />);
  await act(async () => {});
  fireEvent.press(screen.getByText("Sửa và gửi lại"));
  expect(screen.queryByLabelText(/Thời gian xử lý/)).toBeNull();
  fireEvent.changeText(screen.getByLabelText("Liên hệ người gửi"), "Tên đã sửa");
  for (let i = 0; i < 3; i++) {
    await act(async () => { fireEvent.press(screen.getByText("Tiếp tục")); });
  }
  await act(async () => { fireEvent.press(screen.getByText("Gửi lại yêu cầu")); });
  expect(screen.getByText(/Tải lại đơn để kiểm tra/)).toBeTruthy();
  fireEvent.press(screen.getByText("Sửa địa chỉ"));
  expect(screen.getByLabelText("Liên hệ người gửi").props.value).toBe("Tên đã sửa");
  expect(ctx.command).toHaveBeenCalledTimes(1);
});

// Exercise the live detail screen through its authenticated repository and DTO parser.
async function intakeSetup() {
  jest.useFakeTimers();
  const ctx = await setup();
  const review = { state: "AWAITING_CUSTOMER", declaredCount: 2, receivedCount: 1, damagedCount: 0,
    missingPackageIds: [id(6)], extraPackageIds: [] as string[], priorAmountVnd: "250000" as string | null,
    amountVnd: 180000 as number | null, receiptId: id(8) };
  const order = { ...ctx.current, status: "CONFIRMED", serviceConfirmedAt: createdAt, reviewStatus: "APPROVED",
    reviewNote: undefined, packageDataStatus: "INTAKE_REVIEW", hubIntakeReview: review,
    items: [{ ...ctx.current.items[0], packages: [
      { ...ctx.current.items[0].packages[0], status: "READY", currentLocationId: id(2) },
      { ...ctx.current.items[0].packages[0], id: id(6), packageCode: "PKG2" },
    ] }] };
  const get = async (_: unknown, path: string) => path.endsWith("/tracking")
    ? { id: order.id, status: order.status, reviewStatus: "APPROVED", packages: [], itinerary: [], events: [],
      itineraryLimit: 10, eventLimitPerStream: 10 } : order;
  (ctx.get as jest.Mock).mockImplementation(get);
  return { ...ctx, review, order };
}
const pressIntake = async (text: string) => {
  await act(async () => { fireEvent.press(screen.getByText(text)); });
};
const showIntake = async () => {
  render(<ShopOrderDetailScreen />);
  await act(async () => {});
};
const acceptIntake = "Đồng ý vận chuyển số kiện thực nhận";
const sendIntake = "Xác nhận quyết định";

it("double tap sends one exact intake quote, then reads back accepted state", async () => {
  const { command, order, review } = await intakeSetup();
  await showIntake();
  expect(screen.getByText(/Kho nhận thiếu 1/)).toBeTruthy();
  expect(screen.queryByText("Sửa và gửi lại")).toBeNull();
  await pressIntake(acceptIntake);
  expect(screen.getByText(/Vận chuyển 1 kiện với tổng cước 180.000/)).toBeTruthy();
  (command as jest.Mock).mockImplementationOnce(async () => {
    review.state = "ACCEPTED"; order.version++; order.packageDataStatus = "COMPLETE";
    return order;
  });
  const button = screen.getByText(sendIntake);
  await act(async () => { fireEvent.press(button); fireEvent.press(button); });
  expect(command).toHaveBeenCalledTimes(1);
  const wire = command.mock.calls[0][1];
  expect(wire.path).toBe("/hub/orders/ORDER-A/intake/decision");
  expect(JSON.parse(wire.body)).toEqual({ version: 4, decision: "ACCEPT", acceptedAmountVnd: 180000 });
  expect(screen.getByText("Đã xác nhận cước đối soát")).toBeTruthy();
  expect(screen.queryByText("Hủy đơn")).toBeNull();
});

it("retains the card on poll and temporary failure but invalidates an open confirmation on repricing", async () => {
  const { get, command, order, review } = await intakeSetup();
  await showIntake();
  await pressIntake(acceptIntake);
  const card = screen.getByText("Đối soát tại kho nguồn");
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.getByText(sendIntake)).toBeTruthy();
  get.mockRejectedValueOnce(new HubHttpError(503, "ERROR"));
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.getByText("Đối soát tại kho nguồn")).toBe(card);
  await pressIntake(sendIntake);
  expect(command).not.toHaveBeenCalled();
  order.version++; review.amountVnd = 190000;
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.queryByText(sendIntake)).toBeNull();
  expect(screen.getByText(/Tổng cước mới: 190.000/)).toBeTruthy();
  expect(screen.getByText(/Vui lòng xem lại/)).toBeTruthy();
});

it("replays uncertain decisions with the same wire and forces fresh consent on 409", async () => {
  const { command, order, review } = await intakeSetup();
  command.mockRejectedValueOnce(Error("response lost")).mockImplementationOnce(async () => {
    order.version++; review.amountVnd = 220000;
    throw new HubHttpError(409, "HUB_INTAKE_PRICE_CHANGED");
  }).mockRejectedValueOnce(new HubHttpError(409, "ORDER_VERSION_CONFLICT"));
  await showIntake();
  await pressIntake(acceptIntake);
  await pressIntake(sendIntake);
  await pressIntake(sendIntake);
  expect(command).toHaveBeenCalledTimes(2);
  expect(command.mock.calls[1][1]).toEqual(command.mock.calls[0][1]);
  expect(screen.getByText(/Đối soát đã thay đổi/)).toBeTruthy();
  expect(screen.queryByText(sendIntake)).toBeNull();
  await pressIntake(acceptIntake);
  await pressIntake(sendIntake);
  expect(command.mock.calls[2][1].key).not.toEqual(command.mock.calls[0][1].key);
  expect(JSON.parse(command.mock.calls[2][1].body)).toEqual({ decision: "ACCEPT", version: 5, acceptedAmountVnd: 220000 });
});

it("supports supplemental receipt without releasing all READY packages before final consent", async () => {
  const { order, command, review } = await intakeSetup();
  (command as jest.Mock).mockImplementationOnce(async () => {
    order.version++; review.state = "AWAITING_SUPPLEMENT"; review.amountVnd = null;
    return order;
  });
  await showIntake();
  await pressIntake("Bổ sung kiện còn thiếu");
  await pressIntake(sendIntake);
  expect(JSON.parse(command.mock.calls[0][1].body)).toEqual({ version: 4, decision: "SUPPLEMENT" });
  expect(screen.getByText(/Tiến độ nhận bổ sung: 1\/2/)).toBeTruthy();
  Object.assign(order.items[0].packages[1], { status: "READY", currentLocationId: id(2) });
  order.version++; review.state = "AWAITING_FINAL_QUOTE"; review.receivedCount++; review.missingPackageIds = [];
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.getByText("Đã nhận đủ kiện, chờ cước cuối")).toBeTruthy();
  expect(screen.queryByText(/sẵn sàng lập chuyến/)).toBeNull();
  expect(screen.queryByText("Xác nhận cước cuối")).toBeNull();
  order.version++; review.state = "AWAITING_FINAL_CUSTOMER"; review.amountVnd = 250000;
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.getByText("Xác nhận cước cuối")).toBeTruthy();
  expect(screen.queryByText("Bổ sung kiện còn thiếu")).toBeNull();
});

it("allows extra package cancellation without a price in the wire and shows return custody", async () => {
  const { order, review, command } = await intakeSetup();
  Object.assign(order.items[0].packages[1], { status: "READY", currentLocationId: id(2) });
  Object.assign(review, { receivedCount: 2, declaredCount: 1, missingPackageIds: [], extraPackageIds: [id(6)] });
  (command as jest.Mock).mockImplementationOnce(async () => {
    order.version++; review.state = "CANCELLED"; order.status = "CANCELLED";
    order.items[0].packages.forEach(p => { p.status = "RETURN_HELD"; });
    return order;
  });
  await showIntake();
  expect(screen.queryByText("Bổ sung kiện còn thiếu")).toBeNull();
  expect(screen.getByText(acceptIntake)).toBeTruthy();
  await pressIntake("Hủy đơn");
  expect(command).not.toHaveBeenCalled();
  await pressIntake("Xác nhận hủy đơn");
  expect(JSON.parse(command.mock.calls[0][1].body)).toEqual({ decision: "CANCEL", version: 4 });
  expect(screen.getByText(/2 kiện chờ bạn nhận lại/)).toBeTruthy();
});

it("does not invent prices, expose damaged acceptance or allow non-confirmed orders", async () => {
  const { review, order } = await intakeSetup();
  review.amountVnd = null; review.priorAmountVnd = null;
  await showIntake();
  expect(screen.queryByText(acceptIntake)).toBeNull();
  expect(screen.queryByText(/Tổng cước mới/)).toBeNull();
  review.amountVnd = 90000; review.damagedCount = 1;
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.queryByText(acceptIntake)).toBeNull();
  order.status = "CANCELLED";
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.queryByText("Hủy đơn")).toBeNull();
});

it("uses a new key for a different decision, while replaying the same key across a detail remount", async () => {
  const { command } = await intakeSetup();
  command.mockRejectedValue(Error("response lost"));
  const first = render(<ShopOrderDetailScreen />);
  await act(async () => {});
  await pressIntake(acceptIntake);
  await pressIntake(sendIntake);
  first.unmount();
  await showIntake();
  await pressIntake(acceptIntake);
  await pressIntake(sendIntake);
  expect(command.mock.calls[0][1]).toEqual(command.mock.calls[1][1]);
  await pressIntake("Quay lại lựa chọn");
  await pressIntake("Hủy đơn");
  await pressIntake("Xác nhận hủy đơn");
  expect(command.mock.calls[2][1].key).not.toBe(command.mock.calls[0][1].key);
});

it.each([401, 403, 400])("never acknowledges an HTTP %i rejection", async status => {
  const { command } = await intakeSetup();
  command.mockRejectedValueOnce(new HubHttpError(status, "REJECTED"));
  await showIntake();
  await pressIntake(acceptIntake);
  await pressIntake(sendIntake);
  expect(screen.queryByText("Đã xác nhận cước đối soát")).toBeNull();
  if (status === 401) expect((mockScope as { expire: jest.Mock }).expire).toHaveBeenCalledTimes(1);
  if (status === 403) expect(screen.queryByText(acceptIntake)).toBeNull();
  if (status === 400) expect(screen.getByText(/Không thể gửi quyết định/)).toBeTruthy();
});

it("clears the quote when a customer loses access", async () => {
  const { get } = await intakeSetup();
  await showIntake();
  await pressIntake(acceptIntake);
  get.mockRejectedValueOnce(new HubHttpError(404, "NOT_FOUND"));
  await act(async () => jest.advanceTimersByTime(15000));
  expect(screen.queryByText(sendIntake)).toBeNull();
  expect(screen.queryByText("Đối soát tại kho nguồn")).toBeNull();
});
