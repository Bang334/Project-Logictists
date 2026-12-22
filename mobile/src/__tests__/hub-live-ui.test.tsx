import React from "react";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react-native";
import { HubLiveRoot } from "../features/hub-live/live-root";
import { dueGpsRows, persistedGpsSample, sendGpsRows } from "../features/hub-live/gps-sequence";
import { selectFixtureMode } from "../features/fixture-mode";
import type { Row } from "../features/driver-v2/gps/telemetry";
import { createHubTransport, HubHttpError } from "../features/hub-live/transport";
import { useOnlineCommand } from "../features/hub-live/live-controls";

jest.mock("expo-crypto", () => ({ randomUUID: () => "qa-command-0000001" }));

const date = "2026-12-07T00:00:00Z";
const expiry = "2099-12-07T00:00:00Z";
const verified = { accessToken: "test-token", expiresAt: expiry, user: { id: "u", role: "DRIVER", grants: [] } };
const driver = { id: "d", fullName: "Test Driver" };
const trip = { id: "trip", tripNumber: "QA-TRIP", status: "DISPATCHED", version: 1,
  plannedStartTime: date, plannedEndTime: date, actualStartTime: null, actualEndTime: null };
const assignment = { id: "a", role: "PRIMARY", driverId: driver.id, status: "ACCEPTED", version: 2, offeredAt: date, respondedAt: date,
  actualEndTime: null, completionEventId: null };
const result = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });

function login(ui: ReturnType<typeof render>) {
  fireEvent.changeText(ui.getByLabelText("Tài khoản"), "driver");
  fireEvent.changeText(ui.getByLabelText("Mật khẩu"), "password");
  fireEvent.press(ui.getByText("Đăng nhập"));
}

test("live auth errors stay in Hub mode and do not load a fixture repository", async () => {
  const request = jest.fn().mockResolvedValue(result({ code: "NO_SCOPE" }, 403));
  const ui = render(<HubLiveRoot transport={createHubTransport("http://127.0.0.1:4005", request)} />);
  login(ui);
  expect(await ui.findByText("Tài khoản chưa được cấp quyền trên Hub.")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(ui.queryByText("Công việc tài xế")).toBeNull();
  expect(selectFixtureMode(false, "1", "1", "1")).toBe("HUB_LIVE");
  expect(selectFixtureMode(true, "1", undefined, "1")).toBe("CONFLICT");
});

test.each([date, null])("driver opens assignment with respondedAt=%s without sending a decision", async respondedAt => {
  const current = { ...assignment, respondedAt };
  const requests = jest.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/auth/login") return result(verified);
    if (path === "/auth/profile") return result({ ...verified.user, fullName: driver.fullName });
    if (path.endsWith("/explicit-start")) return result({ code: "TRACKING_SESSION_STORAGE_REQUIRED" }, 501);
    if (path.endsWith("/package-incidents")) return result([]);
    if (path.endsWith("/assignments")) return result({ driver, items: [{ trip, assignment: current }], nextOffset: null });
    if (path.endsWith("/assignments/trip")) return result({ driver, trip, assignment: current, stops: [],
      tracking: { availability: "BLOCKED_BY_SCHEMA", session: null } });
    throw new Error("Unexpected route " + path);
  });
  const ui = render(<HubLiveRoot transport={createHubTransport("http://127.0.0.1:4005", requests as unknown as typeof fetch)} />);
  login(ui);
  fireEvent.press(await ui.findByText("Mở QA-TRIP"));
  expect(await ui.findByText("Đã phân công, chưa mở phiên")).toBeTruthy();
  expect(ui.queryByText("Nhận chuyến")).toBeNull();
  expect(ui.queryByText("Từ chối chuyến")).toBeNull();
  expect(requests.mock.calls.some(([url]) => /\/(response|accept|explicit-start)$/.test(url))).toBe(false);
  fireEvent.press(ui.getByText("Bắt đầu phiên thực hiện"));
  expect(await ui.findByText("Máy chủ chưa lưu được phiên thực hiện. GPS chưa được bật.")).toBeTruthy();
  expect(ui.queryByText("Xe đã rời kho nguồn")).toBeNull();
  expect(requests.mock.calls.map(call => call[0]).some(url => url.includes("/warehouses/"))).toBe(false);
});

test("DV5 wire uses only persisted scoped sequence and does not renumber on retry", () => {
  const scope = { ownerId: "u", assignmentId: "a", tripId: "t", executionId: "e", generation: 1 };
  const row: Row = { sequence: Number.MAX_SAFE_INTEGER, receivedAt: 3000, sample: { scope, id: "sample", measuredAt: 1000,
    capturedAt: 2000, latitude: 1, longitude: 2, accuracy: 4, speed: null, heading: null, assignmentVersion: 1, tripVersion: 1 } };
  const saved = JSON.parse(JSON.stringify(row)) as Row;
  expect(persistedGpsSample(row, scope)).toEqual(persistedGpsSample(saved, scope));
  expect(persistedGpsSample(row, scope)).toMatchObject({ sequence: "9007199254740991",
    measuredAt: "1970-01-01T00:00:01.000Z", capturedAt: "1970-01-01T00:00:02.000Z", receivedAt: "1970-01-01T00:00:03.000Z" });
  expect(() => persistedGpsSample(saved, {...scope, executionId: "new"})).toThrow("WRONG_GPS_EXECUTION");
  expect(() => persistedGpsSample({...saved, sequence: Number.MAX_SAFE_INTEGER + 1}, scope)).toThrow("UNSAFE_PERSISTED_SEQUENCE");
});

test("old-enough GPS samples retain wire identity when isolating a rejected sample", async () => {
  const scope = { ownerId: "u", assignmentId: "a", tripId: "t", executionId: "e", generation: 1 };
  const rows: Row[] = [1, 2, 3, 4].map(sequence => ({ sequence, sample: {
    scope, id: String(sequence), measuredAt: sequence * 1_000, capturedAt: sequence * 1_000,
    latitude: 1, longitude: 2, accuracy: 4, speed: null, heading: null, assignmentVersion: 1, tripVersion: 1,
  } }));
  const sent: number[][] = [];
  const quarantine = jest.fn();
  const send = async (batch: readonly Row[]) => {
    batch.forEach(row => expect(row).toBe(rows[row.sequence - 1]));
    sent.push(batch.map(row => row.sequence));
    if (batch.includes(rows[1])) throw new HubHttpError(400, "INVALID_GPS_SAMPLE");
  };
  await sendGpsRows(dueGpsRows(rows, 8_000), send, quarantine, () => true);
  expect(sent).toEqual([[1, 2, 3], [1], [2, 3], [2], [3]]);
  expect(quarantine).toHaveBeenCalledTimes(1);
  expect(quarantine).toHaveBeenCalledWith(rows[1], "INVALID_GPS_SAMPLE");
  const unavailable = new HubHttpError(403, "TRACKING_SCOPE_DENIED");
  await expect(sendGpsRows(rows, async () => { throw unavailable; }, quarantine, () => true)).rejects.toBe(unavailable);
  expect(quarantine).toHaveBeenCalledTimes(1);
});

test("online command exposes conflict to refresh without making it a confirmation or retrying the rejected wire", async () => {
  const error = new HubHttpError(409, "VERSION_CONFLICT");
  const rejected = jest.fn().mockRejectedValue(error);
  const changed = jest.fn();
  const hook = renderHook(() => useOnlineCommand(jest.fn(), changed));
  act(() => hook.result.current.start({ key: "original", send: rejected }));
  await waitFor(() => expect(hook.result.current.state.phase).toBe("CONFLICT"));
  expect(changed.mock.calls).toEqual([[error]]);
  expect(hook.result.current.conflicts).toEqual(["original"]);
  act(() => hook.result.current.retry());
  expect(rejected).toHaveBeenCalledTimes(1);
  const reviewed = jest.fn().mockResolvedValue(undefined);
  act(() => hook.result.current.start({ key: "reviewed", send: reviewed }));
  await waitFor(() => expect(hook.result.current.state.phase).toBe("CONFIRMED"));
  expect(changed.mock.calls).toEqual([[error], []]);
});


test("Shop live connects to customer-scoped list, order detail and tracking", async () => {
  const order = { id: "order", customerId: "12345678-1234-1234-1234-123456789abc", orderNumber: "QA-ORDER",
    version: 1, status: "DRAFT", reviewStatus: null, serviceConfirmedAt: null, protectionFeeVnd: 0,
    packageDataStatus: "READY", items: [] };
  const customer = { ...verified, user: { ...verified.user, role: "CUSTOMER",
    customers: [{ id: order.customerId, code: "QA-A", name: "Shop A" }] } };
  const requests = jest.fn(async (url: string) => {
    const target = new URL(url);
    if (target.pathname === "/auth/login") return result(customer);
    if (target.pathname === "/auth/profile") return result({ ...customer.user, fullName: "Shop" });
    if (target.pathname === "/hub/orders") {
      expect(target.searchParams.get("customerId")).toBe(order.customerId);
      return result({ items: [order], page: 1, pageSize: 25, total: 1 });
    }
    if (target.pathname === "/hub/orders/order") return result(order);
    if (target.pathname === "/hub/orders/order/tracking") return result({ id: "order", status: "DRAFT", reviewStatus: null,
      itinerary: [], packages: [], events: [], itineraryLimit: 100, eventLimitPerStream: 100 });
    throw new Error("Unexpected Hub route " + target.pathname);
  });
  const ui = render(<HubLiveRoot transport={createHubTransport("http://127.0.0.1:4005", requests as unknown as typeof fetch)} />);
  login(ui);
  expect(ui.queryByLabelText("Mã khách hàng Hub")).toBeNull();
  fireEvent.press(await ui.findByText("Mở QA-ORDER"));
  expect(await ui.findByText("Trạng thái đơn DRAFT")).toBeTruthy();
  expect(await ui.findByText("Chưa có hành trình được phân công.")).toBeTruthy();
  expect(ui.queryByText("Chấp nhận phí và xác nhận dịch vụ")).toBeNull();
});


test("version conflict keeps original wire in a session-only audit without replay", async () => {
  const request = jest.fn().mockResolvedValue(result({ code: "VERSION_CONFLICT" }, 409));
  const transport = createHubTransport("http://127.0.0.1:4005", request);
  const session = { ...verified };
  const wire = { key: "immutable-key-0001", method: "POST" as const,
    path: "/hub/driver/assignments/t/a/response", body: '{"expectedTripVersion":1,"expectedAssignmentVersion":2,"decision":"ACCEPT"}' };
  await expect(transport.command(session, wire)).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect(request).toHaveBeenCalledTimes(1);
  expect(transport.conflicts(session)).toEqual([wire]);
  expect(Object.isFrozen(transport.conflicts(session)[0])).toBe(true);
  expect(transport.conflicts({...session})).toEqual([]);
});
