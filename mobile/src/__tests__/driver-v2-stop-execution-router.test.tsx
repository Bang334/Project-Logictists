import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import V2Layout from "../app/driver-v2/_layout";
import V2Login from "../app/driver-v2/login";
import V2Home from "../app/driver-v2/index";
import V2Schedule from "../app/driver-v2/schedule";
import V2Account from "../app/driver-v2/account";
import V2Detail from "../app/driver-v2/assignments/[id]";
import V2Execution from "../app/driver-v2/execution/[id]";
import LoadingPlan from "../app/driver-v2/loading-plan/[id]";

const routes = {
  "driver-v2/_layout": V2Layout, "driver-v2/login": V2Login, "driver-v2/index": V2Home,
  "driver-v2/schedule": V2Schedule, "driver-v2/account": V2Account,
  "driver-v2/assignments/[id]": V2Detail, "driver-v2/execution/[id]": V2Execution,
  "driver-v2/loading-plan/[id]": LoadingPlan,
};
const original = { ...process.env };
beforeEach(() => {
  process.env.EXPO_PUBLIC_SHOP_FIXTURE = "0";
  process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE = "1";
});
afterEach(() => { process.env = { ...original }; });

async function login(name: string) {
  fireEvent.changeText(await screen.findByLabelText("Tên đăng nhập"), name);
  fireEvent.changeText(screen.getByLabelText("Mật khẩu"), "fixture");
  fireEvent.press(screen.getByRole("button", { name: "Đăng nhập" }));
  await screen.findByText("Chuyến của tôi");
}
const button = (name: string) => screen.getByRole("button", { name });
async function tap(name: string) { fireEvent.press(await screen.findByRole("button", { name })); }

test("driver fixture UI exposes pickup and load separately, and protects dependent actions during lost Arrive", async () => {
  renderRouter(routes, { initialUrl: "/driver-v2" });
  await login("dv3.uncertain");
  act(() => router.push("/driver-v2/assignments/dv1-asgn-plan-dv3"));
  await tap("Nhận chuyến");
  expect(await screen.findByText("Chuẩn bị chuyến")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Mở thực thi điểm dừng" })).toBeNull();
  await tap("Bắt đầu chuyến");
  await tap("Mở thực thi điểm dừng");
  expect(button("Hoàn thành chuyến")).toBeDisabled();
  await tap("Xác nhận đến điểm");
  expect(await screen.findByText(/Chưa rõ kết quả lệnh trước/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Tiếp nhận P-A" })).toBeNull();
  await tap("Kiểm tra lại lệnh DV3");
  await tap("Tiếp nhận P-A");
  await waitFor(() => expect(button("Xác nhận xếp P-A")).toBeEnabled());
  expect(button("Xác nhận rời điểm")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Xác nhận kho đã nhận" })).toBeNull();
  await tap("Xác nhận xếp P-A");
  expect(await screen.findByText("Đã xếp lên xe")).toBeTruthy();
});

test.each(["dv1.relief", "dv1.other"])("wrong actor %s cannot enter another driver's execution route", async username => {
  renderRouter(routes, { initialUrl: "/driver-v2" });
  await login(username);
  act(() => router.push("/driver-v2/execution/dv1-asgn-plan-dv3"));
  await screen.findByText("Thực thi DV1");
  expect(screen.queryByRole("button", { name: "Xác nhận đến điểm" })).toBeNull();
  expect(screen.queryByText("Hub Cổ Nhuế · Kho nguồn QA")).toBeNull();
});

test("refreshing the published plan unlocks the exact LOAD task without applying it", async () => {
  renderRouter(routes, { initialUrl: "/driver-v2" });
  await login("dv1.qa");
  act(() => router.push("/driver-v2/assignments/dv1-asgn-plan-dv3-stale"));
  await tap("Nhận chuyến");
  await tap("Bắt đầu chuyến");
  await tap("Mở thực thi điểm dừng");
  await tap("Xác nhận đến điểm");
  await tap("Tiếp nhận P-A");
  expect(await screen.findByRole("button", { name: "Xác nhận xếp P-A" })).toBeDisabled();
  await tap("Làm mới kế hoạch");
  await waitFor(() => expect(button("Xác nhận xếp P-A")).toBeEnabled());
  expect(screen.queryByText("Đã xếp lên xe")).toBeNull();
});
