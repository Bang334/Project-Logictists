import { act, render, renderHook, screen } from "@testing-library/react-native";
import { AppState } from "react-native";
import { detailSchema, listSchema, type AssignmentDetail } from "../contracts";
import { HomeScreen, type DriverViewState } from "../driver-readonly/screens";
import { operationalTask } from "../features/driver-v2/operational-task";
import { useForegroundRefresh } from "../features/driver-v2/use-foreground-refresh";
import { HubHttpError } from "../features/hub-live/transport";
import { assignment, date, detail, list, profile } from "./fixtures";

let mockFocus = true;
jest.mock("expo-router", () => ({
  useFocusEffect: (fn: () => void) => {
    const focused = mockFocus;
    jest.requireActual("react").useEffect(() => focused ? fn() : undefined, [fn, focused]);
  },
}));

const accepted = { ...assignment, status: "ACCEPTED" };
const state: DriverViewState = { authenticated: true, profile, restoring: false, busy: false, loadingList: false,
  loadingDetail: false, detail: null, notice: null, error: null, intent: null,
  list: listSchema.parse({ ...list, data: [accepted] }) };
const noop = jest.fn();
function projection(stage = "LOAD", route = "Kho A → Kho B") {
  const departed = stage === "TRAVEL";
  const operation = operationalTask({ assignment: accepted, tracking: stage === "EXPIRED" ? null : {},
    trip: { status: departed ? "IN_PROGRESS" : "DISPATCHED", actualStartTime: departed ? date : null, plannedStartTime: date },
    stops: [{ id: "1", sequence: 1, status: stage === "LOAD" ? "ARRIVED" : "COMPLETED", stopType: "PICKUP",
      locationId: "A", arrivedAt: date, departedAt: departed ? date : null, address: "Kho A",
      tasks: [{ id: "load", action: "LOAD", package: { id: "p" }, actualQuantity: stage === "LOAD" ? null : 1, plannedQuantity: 1 }] },
    { id: "2", sequence: 2, status: "PENDING", stopType: "DELIVERY", locationId: "B", arrivedAt: null, departedAt: null,
      address: "Kho B", tasks: [] }] });
  return { ...detailSchema.parse({ ...detail, status: "ACCEPTED" }), operation: { ...operation, route } };
}
function setup() {
  const pending: { signal: AbortSignal; resolve: (detail: AssignmentDetail) => void; reject: (error: Error) => void }[] = [];
  const read = (_: string, signal: AbortSignal) => new Promise<AssignmentDetail>((resolve, reject) => {
    pending.push({ resolve, reject, signal });
  });
  const home = (tick: number, view = state, focus = true) => <HomeScreen product state={view} loadedAt={String(tick)}
    onPage={noop} onSchedule={noop} onOpen={noop} onLogout={noop} onAccount={noop} onExecute={noop}
    readProgress={focus ? read : undefined} />;
  const ui = render(home(1));
  return { pending, ui, home, resolve: async (i: number, value = projection()) => {
    await act(async () => pending[i].resolve(value));
  }};
}

test("initial detail and three list refreshes retain the very same task card while awaiting detail", async () => {
  const { ui, pending, home, resolve } = setup();
  await resolve(0);
  const card = screen.getByText("Kho A → Kho B");
  for (let i = 1; i <= 3; i++) {
    ui.rerender(home(i + 1));
    expect(screen.getByText("Kho A → Kho B")).toBe(card);
    expect(screen.queryByText("TRIP-A")).toBeNull();
    await resolve(i);
    expect(screen.getByText("Kho A → Kho B")).toBe(card);
  }
  expect(pending).toHaveLength(4);
});

test.each([0, 408, 503])("transient failure %i keeps progress until the next success", async status => {
  const { ui, pending, home, resolve } = setup();
  await resolve(0);
  ui.rerender(home(2));
  await act(async () => pending[1].reject(new HubHttpError(status, "READ_ERROR")));
  expect(screen.getByText(/lần tải gần nhất/)).toBeTruthy();
  expect(screen.getByText("Kho A → Kho B")).toBeTruthy();
  ui.rerender(home(3));
  await resolve(2);
  expect(screen.queryByText(/lần tải gần nhất/)).toBeNull();
});

test("LOAD, departure and expired execution session replace only the current task", async () => {
  const { ui, home, resolve } = setup();
  await resolve(0);
  expect(screen.getByText("Chờ kho xác nhận xếp hàng")).toBeTruthy();
  ui.rerender(home(2));
  await resolve(1, projection("LOADED"));
  expect(screen.getByText("Chờ kho xác nhận rời")).toBeTruthy();
  ui.rerender(home(3));
  await resolve(2, projection("TRAVEL"));
  expect(screen.getByText(/Đến điểm tiếp theo/)).toBeTruthy();
  ui.rerender(home(4));
  await resolve(3, projection("EXPIRED"));
  expect(screen.getByText("Cần kiểm tra phiên thực hiện")).toBeTruthy();
});

test("late details cannot overwrite newer responses; blur and unmount cancel requests", async () => {
  const { ui, home, pending, resolve } = setup();
  ui.rerender(home(2));
  expect(pending[0].signal.aborted).toBe(true);
  await resolve(1, projection("LOADED"));
  await resolve(0);
  expect(screen.getByText("Chờ kho xác nhận rời")).toBeTruthy();
  ui.rerender(home(3));
  ui.rerender(home(3, state, false));
  expect(pending[2].signal.aborted).toBe(true);
  ui.rerender(home(3));
  expect(pending).toHaveLength(3);
  ui.rerender(home(4));
  ui.unmount();
  expect(pending[3].signal.aborted).toBe(true);
});

test.each([401, 403, 404])("no stale action on rejected scope %i", async status => {
  const { ui, home, pending, resolve } = setup();
  await resolve(0);
  ui.rerender(home(2));
  await act(async () => pending[1].reject(new HubHttpError(status, "DENIED")));
  expect(screen.queryByText("Kho A → Kho B")).toBeNull();
  expect(screen.queryByRole("button", { name: "Xem TRIP-A" })).toBeNull();
});

test("clear the previous assignment even on the same trip, on logout and on a fresh login", async () => {
  const { ui, home, resolve } = setup();
  await resolve(0);
  const changed = { ...state, list: listSchema.parse({ ...list, data: [{ ...accepted, id: "b" }] }) };
  ui.rerender(home(2, changed));
  expect(screen.queryByText("Kho A → Kho B")).toBeNull();
  await resolve(1);
  expect(screen.queryByText("Kho A → Kho B")).toBeNull();
  ui.rerender(home(3, { ...state, authenticated: false, profile: null, list: null }));
  ui.rerender(home(4, { ...state, profile: { ...profile, id: "driver-b" } }));
  expect(screen.queryByText("Kho A → Kho B")).toBeNull();
});

test("one 15s timer across renders, stops on blur and resumes once on focus", () => {
  jest.useFakeTimers();
  const initial = AppState.currentState;
  AppState.currentState = "active";
  const refresh = jest.fn();
  try {
    const hook = renderHook(() => useForegroundRefresh(true, s => refresh(s), true));
    hook.rerender({});
    act(() => jest.advanceTimersByTime(45000));
    expect(refresh).toHaveBeenCalledTimes(4);
    mockFocus = false;
    hook.rerender({});
    expect(refresh.mock.calls[0][0].aborted).toBe(true);
    act(() => jest.advanceTimersByTime(30000));
    expect(refresh).toHaveBeenCalledTimes(4);
    mockFocus = true;
    hook.rerender({});
    expect(refresh).toHaveBeenCalledTimes(5);
    hook.unmount();
    act(() => jest.advanceTimersByTime(30000));
    expect(refresh).toHaveBeenCalledTimes(5);
  } finally {
    mockFocus = true;
    AppState.currentState = initial;
    jest.useRealTimers();
  }
});
