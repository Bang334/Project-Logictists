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
    version: 4, createdAt, serviceConfirmedAt: null, protectionFeeVnd: 50, packageDataStatus: "READY",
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
    current.reviewStatus = wire.method === "PATCH" ? null : "SUBMITTED";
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
