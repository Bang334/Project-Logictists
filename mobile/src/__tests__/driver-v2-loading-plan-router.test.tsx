import { act, fireEvent } from "@testing-library/react-native";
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
import Index from "../app/index";

const routes = {
  index: Index,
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
const show = (suffix: string) => act(() => router.push({
  pathname: "/driver-v2/loading-plan/[id]", params: { id: "dv1-asgn-" + suffix },
}));
const tap = (name: string) => fireEvent.press(screen.getByRole("button", { name }));

test("entry is available before Start, camera and zoom keep selection and step clears removed parcel", async () => {
  renderRouter(routes, { initialUrl: "/driver-v2" });
  await login("dv1.qa");
  act(() => router.push("/driver-v2/assignments/dv1-asgn-plan"));
  fireEvent.press(await screen.findByRole("button", { name: "Xem kế hoạch xếp hàng" }));
  await screen.findByText("3 kiện · 250 kg");
  tap("Chọn kiện P-C");
  expect(screen.getByText(/80 kg/)).toBeTruthy();
  tap("Nhìn cửa sau");
  tap("Phóng to");
  tap("Vừa khung");
  expect(screen.getByText(/80 kg/)).toBeTruthy();
  tap("Trình tự xếp");
  expect(screen.getByText(/Kiện cần xếp/)).toBeTruthy();
  tap("Trình tự dỡ");
  expect(screen.getByText("Kiện cần dỡ · P-C")).toBeTruthy();
  tap("Xem bố trí sau S2");
  expect(screen.getByText("2 kiện · 170 kg")).toBeTruthy();
  expect(screen.queryByText(/80 kg/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Chọn kiện P-C" })).toBeNull();
  tap("Quay lại");
  expect(await screen.findByRole("button", { name: "Nhận chuyến" })).toBeTruthy();
});

test("protected deep link denies RELIEF both another driver’s plan and its own plan", async () => {
  renderRouter(routes, { initialUrl: "/driver-v2/loading-plan/dv1-asgn-plan" });
  await login("dv1.relief");
  show("plan");
  expect(await screen.findByText("Không có quyền xem kế hoạch.")).toBeTruthy();
  show("plan-relief");
  expect(await screen.findByText("Không có quyền xem kế hoạch.")).toBeTruthy();
  expect(screen.queryByTestId("loading-plan-canvas")).toBeNull();
  expect(screen.queryByRole("button", { name: "Bắt đầu chuyến" })).toBeNull();
});

test("invalid and stale hide the image; refresh renders new revision, no explicit sequence has an empty state", async () => {
  renderRouter(routes, { initialUrl: "/driver-v2" });
  await login("dv1.qa");
  show("main");
  await screen.findByText("Không có dữ liệu kế hoạch xếp hàng.");
  show("plan-invalid");
  await screen.findByText(/hình học hoặc bước không hợp lệ/);
  expect(screen.queryByTestId("loading-plan-canvas")).toBeNull();
  show("plan-replan");
  await screen.findByText("Kế hoạch đã thay đổi.");
  tap("Làm mới kế hoạch");
  await screen.findByText(/Bản 2/);
  show("plan-no-sequence");
  await screen.findByText("3 kiện · 250 kg");
  tap("Trình tự xếp");
  expect(screen.getByText("Chưa có dữ liệu trình tự.")).toBeTruthy();
});
