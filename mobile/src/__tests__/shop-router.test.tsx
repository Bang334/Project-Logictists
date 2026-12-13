import { act, fireEvent, waitFor, within } from "@testing-library/react-native";
import { Alert, RefreshControl } from "react-native";
import { router } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import RootLayout from "../app/_layout";
import DriverLoginRoute from "../app/index";
import DriverAccount from "../app/account";
import Schedule from "../app/schedule";
import Assignments from "../app/assignments/index";
import Assignment from "../app/assignments/[id]";
import ShopLayout from "../app/shop/_layout";
import ShopLogin from "../app/shop/login";
import ShopTabs from "../app/shop/(tabs)/_layout";
import ShopHome from "../app/shop/(tabs)/index";
import ShopOrders from "../app/shop/(tabs)/orders";
import ShopDetail from "../app/shop/orders/[orderId]";
import ShopShipment from "../app/shop/orders/[orderId]/[view]";
import ShopCreate from "../app/shop/(tabs)/create";
import ShopAccount from "../app/shop/(tabs)/account";
import { createStore } from "../runtime";
import { harness } from "./fixtures";

jest.mock("../runtime", () => ({ createStore: jest.fn() }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));

const routes = {
  _layout: RootLayout, index: DriverLoginRoute, account: DriverAccount, schedule: Schedule,
  "assignments/index": Assignments, "assignments/[id]": Assignment,
  "shop/_layout": ShopLayout, "shop/login": ShopLogin, "shop/(tabs)/_layout": ShopTabs,
  "shop/(tabs)/index": ShopHome, "shop/(tabs)/orders": ShopOrders, "shop/orders/[orderId]": ShopDetail,
  "shop/orders/[orderId]/[view]": ShopShipment,
  "shop/(tabs)/create": ShopCreate, "shop/(tabs)/account": ShopAccount,
};
const priorFlag = process.env.EXPO_PUBLIC_SHOP_FIXTURE;
const priorDev = __DEV__;
beforeEach(() => {
  process.env.EXPO_PUBLIC_SHOP_FIXTURE = "1";
  jest.mocked(createStore).mockClear();
});
afterEach(() => {
  if (priorFlag === undefined) delete process.env.EXPO_PUBLIC_SHOP_FIXTURE;
  else process.env.EXPO_PUBLIC_SHOP_FIXTURE = priorFlag;
  Object.assign(globalThis, { __DEV__: priorDev });
  jest.useRealTimers();
});

async function login(name: string, password = "fixture") {
  fireEvent.changeText(await screen.findByLabelText("Tên đăng nhập"), name);
  fireEvent.changeText(screen.getByLabelText("Mật khẩu"), password);
  fireEvent.press(screen.getByRole("button", { name: "Đăng nhập" }));
}

test("Shop Home, four destinations and logout use Expo Router without creating Driver state", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.qa");
  await screen.findByText("Đang tải dữ liệu Shop…");
  await screen.findByText("REQ-001");
  expect(screen.getByText("Tổng số đơn · 9")).toBeTruthy();
  expect(screen.getByLabelText("Đang vận chuyển: 1 đơn")).toBeTruthy();
  expect(screen.getByLabelText("Tài xế báo bàn giao: 1 đơn")).toBeTruthy();
  expect(screen.getByLabelText("Kho đích đã nhận đủ: 1 đơn")).toBeTruthy();
  expect(within(screen.getByTestId("shop-order-REQ-001")).getByText(/3 kiện · 48,5 kg · 0,179 m³/)).toBeTruthy();
  expect(screen.queryByText("REQ-B001")).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Bắt đầu tạo yêu cầu" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/create"));
  expect(await screen.findByText("Bước 1/4 · Địa chỉ")).toBeTruthy();
  fireEvent.press(screen.getByTestId("shop-orders-tab"));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/orders"));
  expect(await screen.findByText("9 / 9 đơn")).toBeTruthy();
  fireEvent.press(screen.getByTestId("shop-account-tab"));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/account"));
  expect(await screen.findByText("Thành viên Shop (fixture)")).toBeTruthy();
  expect(screen.getByText("Phạm vi · Chỉ dữ liệu mẫu của SHP-001")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Đăng xuất" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  expect(screen.queryByText("Phạm vi · Chỉ dữ liệu mẫu của SHP-001")).toBeNull();
  expect(createStore).not.toHaveBeenCalled();
  await login("shop.b");
  await screen.findByText("REQ-B001");
  expect(screen.queryByText("REQ-001")).toBeNull();
});

test("Shop protected deep link, invalid credentials and denied Shop do not reveal data", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop/account" });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  await login("shop.qa", "wrong");
  expect(await screen.findByText("Sai tên đăng nhập hoặc mật khẩu.")).toBeTruthy();
  await login("shop.denied");
  expect(await screen.findByText("Tài khoản chưa có quyền truy cập Shop.")).toBeTruthy();
  expect(screen.queryByTestId("shop-home-tab")).toBeNull();
  expect(screen.queryByText("REQ-001")).toBeNull();
});

test("Shop home handles fixture load error and explicit retry", async () => {
  renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.error");
  expect(await screen.findByText("Không tải được dữ liệu Shop. Vui lòng thử lại.")).toBeTruthy();
  expect(screen.queryByText("REQ-001")).toBeNull();
  expect(screen.getAllByText("Thử tải lại")).toHaveLength(1);
  fireEvent.press(screen.getByRole("button", { name: "Thử tải lại" }));
  expect(await screen.findByText("REQ-001")).toBeTruthy();
});

test("Shop shows empty state after loading and hides all home data when a session expires", async () => {
  jest.useFakeTimers();
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.empty");
  expect(await screen.findByText("Shop chưa có đơn liên kho.")).toBeTruthy();
  expect(screen.queryByText("Tổng số đơn · 0")).toBeNull();
  expect(screen.getAllByText("Shop chưa có đơn liên kho.")).toHaveLength(1);
  expect(screen.queryByText("Thử tải lại")).toBeNull();
  fireEvent.press(screen.getByTestId("shop-account-tab"));
  fireEvent.press(await screen.findByRole("button", { name: "Đăng xuất" }));
  await login("shop.expired");
  await screen.findByText("REQ-001");
  await act(async () => { jest.advanceTimersByTime(10_000); });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  expect(await screen.findByText("Phiên đã hết hạn. Vui lòng đăng nhập lại.")).toBeTruthy();
  expect(screen.queryByText("REQ-001")).toBeNull();
});

test("production ignores the fixture flag and routes Shop deep links back to Driver login", async () => {
  Object.assign(globalThis, { __DEV__: false });
  jest.mocked(createStore).mockReturnValue(harness(null).store);
  const rendered = renderRouter(routes, { initialUrl: "/shop/account" });
  await waitFor(() => expect(rendered.getPathname()).toBe("/"));
  expect(await screen.findByText("Smart TMS Driver")).toBeTruthy();
  expect(screen.queryByText("FIXTURE QA")).toBeNull();
  expect(screen.queryByTestId("shop-account-tab")).toBeNull();
});

test("Shop fixture mode blocks direct links to Driver assignments", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/assignments/a" });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  expect(screen.queryByText("Smart TMS Driver")).toBeNull();
  expect(createStore).not.toHaveBeenCalled();
});


async function openReview(useAlternate = false) {
  await screen.findByText("Bước 1/4 · Địa chỉ");
  fireEvent.press(screen.getByRole("button", { name: "Dùng mẫu 48 Cầu Giấy, Hà Nội" }));
  fireEvent.press(screen.getByRole("button", { name: "Dùng mẫu 20 Dĩ An, Bình Dương" }));
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  const source = useAlternate ? "Hub Cầu Giấy" : "Hub Cổ Nhuế";
  fireEvent.press(await screen.findByRole("button", { name: "Chọn " + source + " → Hub Sóng Thần" }));
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  fireEvent.press(await screen.findByRole("button", { name: "Nạp 3 dòng mẫu" }));
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  await screen.findByText("Bước 4/4 · Xác nhận");
}

test("S2 edit address and packages from review, back preserves draft, receipt updates home", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop/create?step=REVIEW&success=1" });
  await login("shop.qa");
  fireEvent.press(await screen.findByRole("button", { name: "Bắt đầu tạo yêu cầu" }));
  await openReview(true);
  fireEvent.press(screen.getByRole("button", { name: "Sửa địa chỉ" }));
  expect(screen.getByDisplayValue("48 Cầu Giấy, Hà Nội")).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText("Liên hệ người gửi"), "Đã sửa liên hệ");
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  expect(await screen.findByText(/Đã sửa liên hệ/)).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Sửa khai báo kiện" }));
  fireEvent.changeText(screen.getByLabelText("Số lượng kiện, nhóm 1"), "2");
  fireEvent.press(screen.getByRole("button", { name: "Thêm nhóm hàng" }));
  fireEvent.press(screen.getByRole("button", { name: "Xóa nhóm 4" }));
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  expect(await screen.findByText("4 kiện · 66,5 kg · 0,275 m³")).toBeTruthy();
  expect(screen.getByText("Hub Cầu Giấy")).toBeTruthy();
  expect(screen.getByText("Hub Sóng Thần")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  expect(screen.getByDisplayValue("2")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  const send = screen.getByRole("button", { name: "Gửi yêu cầu vận chuyển" });
  fireEvent.press(send);
  expect(await screen.findByText("REQ-FIX-001")).toBeTruthy();
  expect(screen.getByText("Chờ duyệt")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Xem chi tiết đơn" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/orders/REQ-FIX-001"));
  expect(await screen.findByText("Đơn chưa có chuyến.")).toBeTruthy();
  expect(screen.getByText("Kho nguồn đã nhận 0/4 kiện")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  expect(await screen.findByText("Đã gửi yêu cầu vận chuyển")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Về trang chủ" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop"));
  await screen.findByText("Tổng số đơn · 10");
  expect(screen.getByLabelText("Chờ duyệt: 2 đơn")).toBeTruthy();
  expect(await screen.findByText("REQ-FIX-001")).toBeTruthy();
  fireEvent.press(screen.getByTestId("shop-orders-tab"));
  expect(await screen.findByText("10 / 10 đơn")).toBeTruthy();
  expect(screen.getAllByText("REQ-FIX-001")).toHaveLength(1);
}, 20000);

test("S2 uncertain response keeps the same request; final receipt and metrics appear once", async () => {
  renderRouter(routes, { initialUrl: "/" });
  await login("shop.uncertain");
  fireEvent.press(await screen.findByTestId("shop-create-tab"));
  await openReview();
  fireEvent.press(screen.getByRole("button", { name: "Gửi yêu cầu vận chuyển" }));
  expect(await screen.findByText(/Chưa rõ kết quả gửi/)).toBeTruthy();
  expect(screen.queryByText("Đã gửi yêu cầu vận chuyển")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sửa khai báo kiện" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Kiểm tra lại cùng mã gửi" }));
  await screen.findByText("REQ-FIX-001");
  fireEvent.press(screen.getByRole("button", { name: "Về trang chủ" }));
  await screen.findByText("Tổng số đơn · 10");
}, 20000);

test("S2 stale pair after package change returns to Hub without auto-selecting another pair", async () => {
  renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.qa");
  fireEvent.press(await screen.findByTestId("shop-create-tab"));
  await openReview();
  fireEvent.press(screen.getByRole("button", { name: "Sửa khai báo kiện" }));
  fireEvent.changeText(screen.getByLabelText("Khối lượng mỗi kiện (kg), nhóm 1"), "31");
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  expect(await screen.findByText(/không còn phù hợp sau khi khai kiện/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Tiếp tục" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Đã chọn" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Chọn Hub Cầu Giấy → Hub Sóng Thần" }));
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  expect(await screen.findByText("Bước 4/4 · Xác nhận")).toBeTruthy();
  expect(screen.getByText(/31 kg\/kiện/)).toBeTruthy();
}, 20000);


test("S2 abandoning a populated draft confirms discard and starts a clean draft", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.qa");
  fireEvent.press(await screen.findByTestId("shop-create-tab"));
  fireEvent.press(screen.getByRole("button", { name: "Tiếp tục" }));
  expect(screen.getAllByText("Nhập địa chỉ từ 5 đến 160 ký tự.")).toHaveLength(2);
  fireEvent.press(screen.getByRole("button", { name: "Dùng mẫu 48 Cầu Giấy, Hà Nội" }));
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  try {
    fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
    expect(alert).toHaveBeenCalled();
    expect(screen.getByDisplayValue("48 Cầu Giấy, Hà Nội")).toBeTruthy();
    act(() => alert.mock.calls[0][2]?.find(action => action.text === "Bỏ bản nháp")?.onPress?.());
    await waitFor(() => expect(rendered.getPathname()).toBe("/shop"));
    fireEvent.press(await screen.findByTestId("shop-create-tab"));
    expect(screen.queryByDisplayValue("48 Cầu Giấy, Hà Nội")).toBeNull();
  } finally { alert.mockRestore(); }
});

test("S2 expiry closes the active draft, and a different owner starts at step 1", async () => {
  jest.useFakeTimers();
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.expired");
  fireEvent.press(await screen.findByTestId("shop-create-tab"));
  fireEvent.press(screen.getByRole("button", { name: "Dùng mẫu 48 Cầu Giấy, Hà Nội" }));
  await act(async () => { jest.advanceTimersByTime(10_000); });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  await login("shop.b");
  await screen.findByText("REQ-B001");
  fireEvent.press(screen.getByTestId("shop-create-tab"));
  expect(await screen.findByText("Bước 1/4 · Địa chỉ")).toBeTruthy();
  expect(screen.queryByDisplayValue("48 Cầu Giấy, Hà Nội")).toBeNull();
}, 20000);


test("S3 list search, independent exception filter, refresh and detail back preserve query", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.qa");
  fireEvent.press(await screen.findByTestId("shop-orders-tab"));
  await screen.findByText("9 / 9 đơn");
  fireEvent.changeText(screen.getByLabelText("Tìm mã đơn"), "  req-009  ");
  fireEvent.press(screen.getByRole("button", { name: "Lọc: Ngoại lệ" }));
  await screen.findByText("1 / 9 đơn");
  expect(screen.getByText("Kho đích nhận một phần")).toBeTruthy();
  expect(screen.getByText("Có ngoại lệ")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Chi tiết REQ-009" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/orders/REQ-009"));
  expect(await screen.findByText("Kho đích đã nhận 1/3 kiện")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  expect(await screen.findByText("1 / 9 đơn")).toBeTruthy();
  expect(screen.getByDisplayValue("  req-009  ")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Lọc: Ngoại lệ" })).toBeSelected();
  const refresh = () => within(screen.getByTestId("shop-orders-scroll")).UNSAFE_getByType(RefreshControl);
  fireEvent(refresh(), "refresh");
  expect(refresh().props.refreshing).toBe(true);
  await waitFor(() => expect(refresh().props.refreshing).toBe(false));
  expect(await screen.findByText("1 / 9 đơn")).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText("Tìm mã đơn"), "other");
  expect(await screen.findByText("Không có đơn khớp tìm kiếm hoặc bộ lọc.")).toBeTruthy();
}, 20000);

test("S3 Home recent detail shows two scoped trips and back returns Home", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.qa");
  fireEvent.press(await screen.findByRole("button", { name: "Chi tiết REQ-001" }));
  expect(await screen.findByText("Chuyến đã kết thúc")).toBeTruthy();
  expect(screen.getByText("Kiện của đơn · PKG-01, PKG-02")).toBeTruthy();
  expect(screen.getByText("Kiện của đơn · PKG-03")).toBeTruthy();
  expect(screen.queryByText(/REQ-006-PKG-01/)).toBeNull();
  expect(screen.queryByText("Đã xác nhận hoàn thành")).toBeNull();
  expect(screen.getByText("Đang vận chuyển")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop"));
  fireEvent.press(await screen.findByRole("button", { name: "Xem tất cả đơn hàng" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/orders"));
  fireEvent.press(await screen.findByRole("button", { name: "Chi tiết REQ-008" }));
  expect(await screen.findByText("Đã xác nhận hoàn thành")).toBeTruthy();
  expect(screen.getByText("Hub Sóng Thần đã thực nhận 3/3 kiện.")).toBeTruthy();
}, 20000);

test("S3 protected nested path cannot bypass login; Shop B sees the same generic not found", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop/orders/REQ-001" });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  await login("shop.b");
  await screen.findByText("REQ-B001");
  for (const orderId of ["REQ-001", "DOES-NOT-EXIST", "bad$id"]) {
    act(() => router.push({ pathname: "/shop/orders/[orderId]", params: { orderId } }));
    expect(await screen.findByText("Không tìm thấy đơn hàng.")).toBeTruthy();
    expect(screen.queryByText("PKG-01")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
    await waitFor(() => expect(rendered.getPathname()).toBe("/shop"));
  }
}, 20000);

test("S3 list errors retry and an empty Shop can open Create", async () => {
  renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.list-error");
  fireEvent.press(await screen.findByTestId("shop-orders-tab"));
  await screen.findByLabelText("Đang tải đơn hàng");
  expect(await screen.findByText("Không tải được đơn hàng. Vui lòng thử lại.")).toBeTruthy();
  expect(screen.getAllByText("Thử tải lại")).toHaveLength(1);
  fireEvent.press(screen.getByRole("button", { name: "Thử tải lại" }));
  expect(await screen.findByText("9 / 9 đơn")).toBeTruthy();
  fireEvent.press(screen.getByTestId("shop-account-tab"));
  fireEvent.press(await screen.findByRole("button", { name: "Đăng xuất" }));
  await login("shop.empty");
  fireEvent.press(await screen.findByTestId("shop-orders-tab"));
  expect(await screen.findAllByText("Shop chưa có đơn hàng.")).toHaveLength(1);
  expect(screen.queryByText("Thử tải lại")).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Tạo yêu cầu mới" }));
  expect(await screen.findByText("Bước 1/4 · Địa chỉ")).toBeTruthy();
}, 20000);

test("S3 detail transient errors retry and an expired Detail closes without leaking data", async () => {
  jest.useFakeTimers();
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.detail-error");
  fireEvent.press(await screen.findByRole("button", { name: "Chi tiết REQ-001" }));
  expect(await screen.findByText("Không tải được đơn hàng. Vui lòng thử lại.")).toBeTruthy();
  expect(screen.getAllByText("Thử tải lại")).toHaveLength(1);
  fireEvent.press(screen.getByRole("button", { name: "Thử tải lại" }));
  await screen.findByText("TRP-01");
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  fireEvent.press(await screen.findByTestId("shop-account-tab"));
  fireEvent.press(await screen.findByRole("button", { name: "Đăng xuất" }));
  await login("shop.expired");
  fireEvent.press(await screen.findByRole("button", { name: "Chi tiết REQ-001" }));
  await act(async () => { jest.advanceTimersByTime(10_000); });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  expect(screen.queryByText("TRP-01")).toBeNull();
}, 20000);

test("S4 opens tracking, changes Trip without leaking other packages, and opens ETA then returns", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop" });
  await login("shop.qa");
  fireEvent.press(await screen.findByRole("button", { name: "Chi tiết REQ-001" }));
  fireEvent.press(await screen.findByRole("button", { name: "Theo dõi vận chuyển" }));
  await screen.findByText("Kiện của chuyến TRP-01");
  expect(screen.getByText(/PKG-01 · Thùng/)).toBeTruthy();
  expect(screen.queryByText(/REQ-006-PKG-01/)).toBeNull();
  expect(screen.queryByText(/PKG-03 · Ví/)).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "TRP-02" }));
  expect(await screen.findByText(/PKG-03 · Ví/)).toBeTruthy();
  expect(screen.queryByText(/PKG-01 · Thùng/)).toBeNull();
  expect(screen.getByText(/GPS còn mới/)).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Xem ETA và nguy cơ trễ" }));
  expect(await screen.findByText("Dự báo vượt hạn 2 phút.")).toBeTruthy();
  expect(screen.getByText(/Dự báo · 10:27/)).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/orders/REQ-001/tracking"));
  expect(await screen.findByText("Kiện của chuyến TRP-02")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Xem timeline chuyến" }));
  expect(await screen.findByText("Kế hoạch đã phát hành")).toBeTruthy();
  expect(screen.queryByText("Đã gửi yêu cầu")).toBeNull();
}, 20000);

test("S4 tracks retry, blocks wrong Shop deep links, and displays receipt and handover variants", async () => {
  const rendered = renderRouter(routes, { initialUrl: "/shop/orders/REQ-001/tracking" });
  await waitFor(() => expect(rendered.getPathname()).toBe("/shop/login"));
  await login("shop.tracking-error");
  fireEvent.press(await screen.findByRole("button", { name: "Chi tiết REQ-001" }));
  fireEvent.press(await screen.findByRole("button", { name: "Theo dõi vận chuyển" }));
  expect(await screen.findByText("Không tải được đơn hàng. Vui lòng thử lại.")).toBeTruthy();
  expect(screen.getAllByText("Thử tải lại")).toHaveLength(1);
  fireEvent.press(screen.getByRole("button", { name: "Thử tải lại" }));
  await screen.findByText("Kiện của chuyến TRP-01");
  const open = (orderId: string, view: string) => act(() => router.push({
    pathname: "/shop/orders/[orderId]/[view]", params: { orderId, view },
  }));
  open("REQ-003", "receipt");
  expect(await screen.findByText("Kho nguồn thực nhận 1/3 kiện")).toBeTruthy();
  open("REQ-009", "handover");
  expect(await screen.findByText("Kho đích thực nhận 1/3 kiện trong phạm vi")).toBeTruthy();
  expect(screen.getByText("Chưa có tệp để xem.")).toBeTruthy();
  expect(screen.getByText("Có chứng từ giới hạn quyền xem.")).toBeTruthy();
  open("REQ-009", "exceptions");
  expect(await screen.findByText("Nơi giữ hàng · Chưa xác minh")).toBeTruthy();
  open("REQ-008", "handover");
  expect(await screen.findByText("Đơn đã xác nhận hoàn thành")).toBeTruthy();
  act(() => router.navigate("/shop/account"));
  fireEvent.press(await screen.findByRole("button", { name: "Đăng xuất" }));
  await login("shop.b");
  await screen.findByText("REQ-B001");
  open("REQ-001", "tracking");
  expect(await screen.findByText("Không tìm thấy đơn hàng.")).toBeTruthy();
  expect(screen.queryByText("TRP-01")).toBeNull();
}, 20000);
