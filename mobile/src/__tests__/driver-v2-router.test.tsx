import { act, fireEvent } from "@testing-library/react-native";
import { router } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import Root from "../app/_layout";
import Index from "../app/index";
import ShopLayout from "../app/shop/_layout";
import ShopLogin from "../app/shop/login";
import V2Layout from "../app/driver-v2/_layout";
import V2Login from "../app/driver-v2/login";
import V2Home from "../app/driver-v2/index";
import V2Schedule from "../app/driver-v2/schedule";
import V2Account from "../app/driver-v2/account";
import V2Detail from "../app/driver-v2/assignments/[id]";
import V2Execution from "../app/driver-v2/execution/[id]";
import V2Map from "../app/driver-v2/map/[id]";
import V2Queue from "../app/driver-v2/queue";
import { openDriverQueue } from "../features/driver-v2/offline-queue/native-store";
import { createStore } from "../runtime";
import { harness } from "./fixtures";

jest.mock("../runtime", () => ({ createStore: jest.fn() }));
jest.mock("../features/driver-v2/offline-queue/native-store", () => ({ openDriverQueue: jest.fn() }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));

const routes = {
  _layout: Root, index: Index, "shop/_layout": ShopLayout, "shop/login": ShopLogin,
  "driver-v2/_layout": V2Layout, "driver-v2/login": V2Login, "driver-v2/index": V2Home,
  "driver-v2/schedule": V2Schedule, "driver-v2/account": V2Account,
  "driver-v2/assignments/[id]": V2Detail, "driver-v2/execution/[id]": V2Execution, "driver-v2/queue": V2Queue,
  "driver-v2/map/[id]": V2Map,
};
const old = { dev: __DEV__, shop: process.env.EXPO_PUBLIC_SHOP_FIXTURE, dv1: process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE };
beforeEach(() => {
  Object.assign(globalThis, { __DEV__: true });
  process.env.EXPO_PUBLIC_SHOP_FIXTURE = "0";
  process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE = "1";
  jest.mocked(createStore).mockClear();
});
afterEach(() => {
  Object.assign(globalThis, { __DEV__: old.dev });
  if (old.shop === undefined) delete process.env.EXPO_PUBLIC_SHOP_FIXTURE;
  else process.env.EXPO_PUBLIC_SHOP_FIXTURE = old.shop;
  if (old.dv1 === undefined) delete process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE;
  else process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE = old.dv1;
});

async function login(username: string) {
  fireEvent.changeText(await screen.findByLabelText("Tên đăng nhập"), username);
  fireEvent.changeText(screen.getByLabelText("Mật khẩu"), "fixture");
  fireEvent.press(screen.getByRole("button", { name: "Đăng nhập" }));
  await screen.findByText("Chuyến của tôi");
}

test("production V2 deep link falls back to Legacy Driver", async () => {
  Object.assign(globalThis, { __DEV__: false });
  jest.mocked(createStore).mockReturnValue(harness(null).store);
  renderRouter(routes, { initialUrl: "/driver-v2/map/dv1-asgn-main" });
  expect(await screen.findByText("Smart TMS Driver")).toBeTruthy();
  expect(screen.queryByText("Đăng nhập Driver V2")).toBeNull();
});

test("conflicting dev flags block both fixture modes and Legacy runtime", async () => {
  process.env.EXPO_PUBLIC_SHOP_FIXTURE = "1";
  renderRouter(routes, { initialUrl: "/shop/login" });
  expect(await screen.findByRole("alert")).toHaveTextContent("Tắt một trong hai cờ fixture Shop và Driver V2.");
  expect(createStore).not.toHaveBeenCalled();
});

test("uncertain Start keeps the pre-trip UI until exact receipt, then opens execution without Legacy", async () => {
  renderRouter(routes, { initialUrl: "/" });
  await login("dv1.uncertain");
  fireEvent.press(await screen.findByRole("button", { name: "Xem DV1 · Chuyến QA" }));
  fireEvent.press(await screen.findByRole("button", { name: "Nhận chuyến" }));
  expect(await screen.findByText("Chuẩn bị chuyến")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mở màn thực thi DV1" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Bắt đầu chuyến" }));
  expect(await screen.findByText(/Chưa rõ kết quả Start/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mở màn thực thi DV1" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Kiểm tra lại cùng mã gửi" }));
  fireEvent.press(await screen.findByRole("button", { name: "Mở màn thực thi DV1" }));
  expect(await screen.findByText("Thực thi DV1")).toBeTruthy();
  expect(screen.getByText("GPS chưa tích hợp trong DV1.")).toBeTruthy();
  expect(createStore).not.toHaveBeenCalled();
});

test.each(["relief", "secondary", "unknown-role"])("%s cannot browse assignments, deep-link or open queue storage", async role => {
  jest.mocked(openDriverQueue).mockClear();
  const id = "dv1-asgn-" + role;
  renderRouter(routes, { initialUrl: "/driver-v2/execution/" + id });
  await login("dv1." + role);
  expect(screen.getByText("Chưa có phân công.")).toBeTruthy();
  act(() => router.push("/driver-v2/schedule"));
  expect(await screen.findByText("Lịch phân công")).toBeTruthy();
  expect(screen.queryByText("QA negative")).toBeNull();
  for (const route of ["assignments", "execution"]) {
    act(() => router.push("/driver-v2/" + route + "/" + id));
    expect(await screen.findByText("Không tìm thấy phân công.")).toBeTruthy();
    expect(screen.queryByText("QA negative")).toBeNull();
    expect(screen.queryByText("GPS DV5 · Fixture")).toBeNull();
  }
  act(() => router.push("/driver-v2/queue"));
  expect(await screen.findByText("Không có quyền xem hàng đợi.")).toBeTruthy();
  expect(openDriverQueue).not.toHaveBeenCalled();
});


test("Map entry opens the assigned trip in fallback mode without starting it", async () => {
  renderRouter(routes, { initialUrl: "/" });
  await login("dv1.qa");
  act(() => router.push("/driver-v2/assignments/dv1-asgn-plan-dv3"));
  fireEvent.press(await screen.findByRole("button", { name: "Mở bản đồ chuyến" }));
  expect(await screen.findByText(/MapLibre không khả dụng/)).toBeTruthy();
  expect(screen.getByText(/Tuyến đã công bố · Phiên bản/)).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Quay lại" }));
  expect(await screen.findByRole("button", { name: "Nhận chuyến" })).toBeTruthy();
});

test("wrong owner cannot see map data via deep link", async () => {
  renderRouter(routes, { initialUrl: "/driver-v2/map/dv1-asgn-plan-dv3" });
  await login("dv1.other");
  act(() => router.push("/driver-v2/map/dv1-asgn-plan-dv3"));
  expect(await screen.findByText("Không có quyền xem bản đồ chuyến này.")).toBeTruthy();
  expect(screen.queryByText(/Tuyến đã công bố/)).toBeNull();
});
