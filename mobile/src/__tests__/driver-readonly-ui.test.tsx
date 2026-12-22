
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { renderRouter } from "expo-router/testing-library";
import RootLayout from "../app/_layout";
import AccountRoute from "../app/account";
import AssignmentRoute from "../app/assignments/[id]";
import AssignmentsRoute from "../app/assignments/index";
import LoginRoute from "../app/index";
import ScheduleRoute from "../app/schedule";
import { HomeScreen } from "../driver-readonly/screens";
import { listSchema } from "../contracts";
import { createStore } from "../runtime";
import { assignment, detail, harness, list, reply } from "./fixtures";

jest.mock("../runtime", () => ({ createStore: jest.fn() }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));

const routes = {
  _layout: RootLayout, index: LoginRoute,
  "assignments/index": AssignmentsRoute, "assignments/[id]": AssignmentRoute,
  schedule: ScheduleRoute, account: AccountRoute,
};

test("overview uses assignment route ID and opens master execution without a mutation", async () => {
  const h = harness("token-a");
  jest.mocked(createStore).mockReturnValue(h.store);
  const rendered = renderRouter(routes);
  fireEvent.press(await screen.findByRole("button", { name: "Xem TRIP-A" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/assignments/a"));
  await screen.findByText("Đơn ORDER-A");
  fireEvent.press(screen.getByRole("button", { name: "Mở màn thực thi" }));
  expect(screen.getByRole("button", { name: "Nhận chuyến" })).toBeTruthy();
  expect(h.fetcher.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
});

test("schedule and account use the master session and logout clears it", async () => {
  const h = harness("token-a");
  jest.mocked(createStore).mockReturnValue(h.store);
  const rendered = renderRouter(routes);
  fireEvent.press(await screen.findByRole("button", { name: "Lịch phân công" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/schedule"));
  expect(await screen.findByRole("button", { name: "7 ngày sau" })).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Về danh sách" }));
  fireEvent.press(await screen.findByRole("button", { name: "Tài khoản" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/account"));
  expect(await screen.findByText("Chi nhánh A · A")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Đăng xuất" }));
  await waitFor(() => expect(rendered.getPathname()).toBe("/"));
  await screen.findByLabelText("Tên đăng nhập");
  expect(h.saved()).toBeNull();
});

test("pagination calls master store with the next server page", async () => {
  const h = harness("token-a");
  jest.mocked(createStore).mockReturnValue(h.store);
  h.fetcher.mockResolvedValueOnce(reply({ id: "driver-a", fullName: "Tài xế", phone: "000", homeBranchId: "branch-a", homeBranch: { id: "branch-a", code: "A", name: "Chi nhánh A" } }))
    .mockResolvedValueOnce(reply({ ...list, total: 21 }))
    .mockResolvedValueOnce(reply({ ...list, total: 21, page: 2, data: [] }));
  renderRouter(routes);
  fireEvent.press(await screen.findByRole("button", { name: "Trang sau" }));
  await screen.findByText("Chưa có phân công.");
  expect(h.fetcher.mock.calls.some(([url]) => String(url).endsWith("page=2&limit=20"))).toBe(true);
});

test("invalid detail on a direct assignment link is retryable through Zod and store", async () => {
  const h = harness("token-a");
  jest.mocked(createStore).mockReturnValue(h.store);
  const fallback = h.fetcher.getMockImplementation();
  let detailReads = 0;
  h.fetcher.mockImplementation(async (url, options) => {
    if (String(url).endsWith("/assignments/a") && detailReads++ === 0) {
      return reply({ ...detail, trip: { ...detail.trip, stops: [null] } });
    }
    if (!fallback) throw new Error("No test fetch implementation");
    return fallback(url, options);
  });
  renderRouter(routes, { initialUrl: "/assignments/a" });
  await screen.findByText("Dữ liệu máy chủ không hợp lệ. Vui lòng thử tải lại.");
  expect(screen.queryByRole("button", { name: "Mở màn thực thi" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Thử tải lại" }));
  await screen.findByRole("button", { name: "Mở màn thực thi" });
});

test("Home separates assignment labels from trip status and preserves loading and retry", async () => {
  const h = harness("token-a");
  await h.store.restore();
  const state = h.store.snapshot();
  const onPage = jest.fn();
  const noop = jest.fn();
  const props = { onPage, onOpen: noop, onSchedule: noop, onAccount: noop, onLogout: noop };
  const rendered = render(<HomeScreen {...props} state={{ ...state, list: null, loadingList: true }} />);
  expect(screen.queryByText("Có mặt tại kho")).toBeNull();
  expect(screen.getByLabelText("Đang tải phân công")).toBeTruthy();
  expect(screen.queryByText("Chưa có phân công.")).toBeNull();
  rendered.rerender(<HomeScreen {...props} state={{ ...state, error: "Mất kết nối" }} />);
  fireEvent.press(screen.getByRole("button", { name: "Thử tải lại" }));
  expect(onPage).toHaveBeenCalledWith(1);
  rendered.rerender(<HomeScreen {...props} state={{
    ...state,
    list: listSchema.parse({ ...list, data: [
      assignment,
      { ...assignment, id: "b", status: "ACCEPTED", trip: { ...assignment.trip, status: "IN_PROGRESS" } },
      { ...assignment, id: "c", status: "REJECTED", trip: { ...assignment.trip, status: "COMPLETED" } },
    ] }),
  }} />);
  expect(screen.getByText("Chưa có hiệu lực")).toBeTruthy();
  expect(screen.getByText("Đã phân công")).toBeTruthy();
  expect(screen.getByLabelText("Phân công: Đã phân công")).toBeTruthy();
  expect(screen.getByText("Đã từ chối")).toBeTruthy();
  expect(screen.getByText("Đang thực hiện")).toBeTruthy();
  expect(screen.getByLabelText("Chuyến: Đang thực hiện")).toBeTruthy();
});

test("product Home distinguishes an empty schedule, an unavailable schedule and a new offer without a check-in",async () => {
  const h = harness("token-a");
  await h.store.restore();
  const state = h.store.snapshot();
  const props = { product:true,onPage:jest.fn(),onOpen:jest.fn(),onSchedule:jest.fn(),onAccount:jest.fn(),onLogout:jest.fn() };
  const empty = listSchema.parse({...list,data:[],total:0,hasNext:false});
  const ui = render(<HomeScreen {...props} state={{...state,list:empty}}/>);
  expect(screen.getByText("Chưa có chuyến cần thực hiện.")).toBeTruthy();
  expect(screen.queryByText(/Có mặt tại kho|Đang rảnh/)).toBeNull();
  ui.rerender(<HomeScreen {...props} state={{...state,error:"Mất kết nối",list:empty}}/>);
  expect(screen.queryByText("Chưa có chuyến cần thực hiện.")).toBeNull();
  expect(screen.getByText("Thử tải lại")).toBeTruthy();
  const offer = listSchema.parse({...list,data:[{...assignment,status:"ASSIGNED",trip:{...assignment.trip,status:"DISPATCHED"}}]});
  ui.rerender(<HomeScreen {...props} state={{...state,list:offer}}/>);
  fireEvent.press(screen.getByText("Xem chi tiết phân công"));
  expect(props.onOpen).toHaveBeenCalledWith(assignment.id);
});
