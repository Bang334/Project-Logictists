import { act, fireEvent } from "@testing-library/react-native";
import { router } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import { AppState } from "react-native";
import { DriverProductLayout, DriverProductLogin, DriverProductWorkspace, useDriverProduct } from "../features/driver-v2/product-read";

function LoginRoute() {
  const product = useDriverProduct();
  return product && <DriverProductLogin product={product} />;
}

function HomeRoute() {
  const product = useDriverProduct();
  return product && <DriverProductWorkspace product={product} kind="home" />;
}

function AccountRoute() {
  const product = useDriverProduct();
  return product && <DriverProductWorkspace product={product} kind="account" />;
}

test.each(["poll while open", "refresh when returning from account"])("shows a newly published trip: %s", async scenario => {
  jest.useFakeTimers();
  const previousState = AppState.currentState;
  AppState.currentState = "active";
  const previous = process.env.EXPO_PUBLIC_API_URL;
  process.env.EXPO_PUBLIC_API_URL = "http://127.0.0.1:4000";
  const time = "2026-12-08T07:12:18.638Z";
  let published = false;
  let listReads = 0;
  const driver = { id: "driver", fullName: "QA Driver", homeBranch: { id: "branch", code: "QA", name: "QA Branch" } };
  const trip = { id: "new-trip", tripNumber: "QA-NEW", status: "DISPATCHED", version: 3, plannedStartTime: time, plannedEndTime: time,
    actualStartTime: null, actualEndTime: null, vehicle: { id: "vehicle", plateNumber: "QA-NEW-PLATE", model: "QA Vehicle" } };
  const assignment = { id: "new-assignment", role: "PRIMARY", driverId: driver.id, status: "ASSIGNED", version: 1,
    offeredAt: time, startTime: time, endTime: time, respondedAt: null, actualEndTime: null, completionEventId: null };
  const fetchSpy = jest.spyOn(global, "fetch").mockImplementation(async input => {
    const { pathname } = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (pathname === "/auth/login") return json({ accessToken: "test-token", expiresAt: "2099-12-08T07:12:18.638Z",
      user: { id: "user", role: "DRIVER", grants: [{ scopeType: "COMPANY", role: "DRIVER", branchId: null, permissions: [] }] } });
    if (pathname === "/hub/driver/assignments") {
      listReads++;
      return json({ driver, items: published ? [{ trip, assignment }] : [], nextOffset: null });
    }
    return json({ code: "NOT_FOUND" }, 404);
  });
  try {
    renderRouter({ "driver-v2/_layout": DriverProductLayout, "driver-v2/login": LoginRoute, "driver-v2/index": HomeRoute,
      "driver-v2/account": AccountRoute },
      { initialUrl: "/driver-v2/login" });
    fireEvent.changeText(await screen.findByLabelText("Tên đăng nhập"), "qa");
    fireEvent.changeText(screen.getByLabelText("Mật khẩu"), "test-value");
    fireEvent.press(screen.getByRole("button", { name: "Đăng nhập" }));
    await screen.findByText("Chuyến của tôi");
    expect(screen.queryByRole("button", { name: "Xem QA-NEW" })).toBeNull();
    const readsBeforePublication = listReads;
    if (scenario === "refresh when returning from account") {
      fireEvent.press(screen.getByRole("tab", { name: "Tài khoản" }));
      await screen.findByRole("tab", { name: "Tài khoản", selected: true });
      published = true;
      await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
      expect(listReads).toBe(readsBeforePublication);
      await act(async () => { router.back(); });
      expect(listReads).toBe(readsBeforePublication + 1);
      expect(screen.getByRole("button", { name: "Xem QA-NEW" })).toBeTruthy();
    } else {
      published = true;
      await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    }
    await screen.findByRole("button", { name: "Xem QA-NEW" });
    expect(listReads).toBe(readsBeforePublication + 1);
  } finally {
    fetchSpy.mockRestore();
    AppState.currentState = previousState;
    jest.useRealTimers();
    if (previous === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = previous;
  }
});
