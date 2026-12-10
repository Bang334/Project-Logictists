import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { authResponse, customerBindings } from "../features/hub-live/auth";
import { reconcileCustomer } from "../features/hub-live/live-shop";
import { HubLiveRoot } from "../features/hub-live/live-root";
import { createHubTransport } from "../features/hub-live/transport";

const A = { id: "c0000001-0000-4000-8000-000000000001", code: "A", name: "Shop A" };
const B = { id: "c0000002-0000-4000-8000-000000000002", code: "B", name: "Shop B" };
const makeUser = (customers: readonly typeof A[]) => ({ id: "shop-user", role: "CUSTOMER", fullName: "Shop", grants: [], customers });
const token = (customers: readonly typeof A[]) => ({ accessToken: "test-token", expiresAt: "2099-01-01T00:00:00Z", user: makeUser(customers) });
const json = (payload: unknown, status = 200) => ({ ok: status < 300, status, json: async () => payload });
const order = (customerId: string, number: string) => ({ id: number, customerId, orderNumber: number, version: 1,
  status: "DRAFT", reviewStatus: null, serviceConfirmedAt: null, protectionFeeVnd: 0, packageDataStatus: "READY", items: [] });
const page = (item: ReturnType<typeof order>) => ({ total: 1, items: [item], page: 1, pageSize: 25 });

test("validates real Customer DTO and fails closed on malformed or duplicate ids", () => {
  expect(authResponse(token([A, B])).user.customers).toEqual([A, B]);
  expect(() => customerBindings([{ ...A, id: "x" }])).toThrow("INVALID_CUSTOMER_BINDING");
  expect(() => customerBindings([A, {...A, id: A.id.toUpperCase()}])).toThrow();
  expect(reconcileCustomer(undefined, [A])).toBe(A.id);
  expect(reconcileCustomer(undefined, [A, B])).toBeNull();
  expect(reconcileCustomer(A.id, [B])).toBeNull();
  expect(reconcileCustomer(B.id, [B])).toBe(B.id);
});

test("switch ignores late previous-customer response and refresh removes revoked selection", async () => {
  let available = [A, B];
  let completeA!: (value: ReturnType<typeof json>) => void;
  const lateA = new Promise<ReturnType<typeof json>>(resolve => { completeA = resolve; });
  const request = jest.fn(async (url: string) => {
    const p = new URL(url);
    if (p.pathname === "/auth/login" || p.pathname === "/auth/refresh") return json(token(available));
    if (p.pathname === "/auth/profile") return json(makeUser(available));
    if (p.pathname === "/hub/orders") {
      return p.searchParams.get("customerId") === A.id ? lateA : json(page(order(B.id, "B-ONLY")));
    }
    throw new Error("UNEXPECTED_REQUEST");
  });
  const ui = render(<HubLiveRoot transport={createHubTransport("http://127.0.0.1:4005", request as unknown as typeof fetch)} />);
  fireEvent.changeText(ui.getByLabelText("Tài khoản"), "shop");
  fireEvent.changeText(ui.getByLabelText("Mật khẩu"), "test");
  fireEvent.press(ui.getByText("Đăng nhập"));
  fireEvent.press(await ui.findByText("Shop A · A"));
  fireEvent.press(await ui.findByText("Tài khoản"));
  fireEvent.press(ui.getByText("Shop B · B"));
  expect(await ui.findByText("B-ONLY")).toBeTruthy();
  await act(async () => completeA(json(page(order(A.id, "A-LATE")))));
  expect(ui.queryByText("A-LATE")).toBeNull();
  available = [A];
  fireEvent.press(ui.getByText("Tài khoản"));
  fireEvent.press(ui.getByText("Xác thực lại phiên"));
  expect(await ui.findByText("Chọn hồ sơ Shop")).toBeTruthy();
  expect(ui.queryByText("B-ONLY")).toBeNull();
  expect(ui.queryByText("Shop B · B")).toBeNull();
  expect(ui.queryByLabelText("Mã khách hàng Hub")).toBeNull();
});

test("401 NO_SCOPE logs out revoked Customer without fallback or refresh loop", async () => {
  const request = jest.fn(async (url: string) => {
    if (url.endsWith("/auth/login")) return json(token([A]));
    if (url.endsWith("/auth/profile")) return json(makeUser([A]));
    return json({ code: "NO_SCOPE" }, 401);
  });
  const ui = render(<HubLiveRoot transport={createHubTransport("http://127.0.0.1:4005", request as unknown as typeof fetch)} />);
  fireEvent.changeText(ui.getByLabelText("Tài khoản"), "shop");
  fireEvent.changeText(ui.getByLabelText("Mật khẩu"), "test");
  fireEvent.press(ui.getByText("Đăng nhập"));
  expect(await ui.findByText("Tài khoản chưa được cấp quyền trên Hub.")).toBeTruthy();
  expect(ui.queryByLabelText("Mã khách hàng Hub")).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});
