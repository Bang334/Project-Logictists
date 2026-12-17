import { KeyboardAvoidingView } from 'react-native';
import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { AssignmentList } from "../contracts";
import { assignmentCard, assignmentOnDay, driverHighlights, groupByVietnamDay } from "../driver-readonly/model";
import { ScheduleScreen, type DriverViewState } from "../driver-readonly/screens";
import { readAssignmentPages } from "../features/driver-v2/assignment-pages";
import { fitFullscreen, LoadingPlanViewer } from "../features/driver-v2/loading-plan/screens";
import { loadingFixture } from "../features/driver-v2/loading-plan/fixture";

const metrics = { frame: { x: 0, y: 0, width: 360, height: 760 }, insets: { top: 24, bottom: 24, left: 0, right: 0 } };

const row = (index: number, startTime: string, endTime: string, status: "DISPATCHED" | "IN_PROGRESS" | "COMPLETED") =>
  ({ id: "assignment-" + index, status: "ACCEPTED", version: 1, role: "PRIMARY",
    offeredAt: startTime, respondedAt: startTime, startTime, endTime, rejectionReason: null,
    trip: { id: "trip-" + index, status, tripNumber: "TRIP-" + index, version: 1, plannedStartTime: startTime,
      plannedEndTime: endTime, start: null, end: null, vehicle: { id: "v", model: "Xe", plateNumber: "QA" } } }) satisfies AssignmentList["data"][number];
const past = Array.from({ length: 25 }, (_, i) =>
  row(i, "2026-12-07T01:00:00Z", "2026-12-07T02:00:00Z", "COMPLETED"));
const active = row(25, "2026-12-12T16:40:00Z", "2026-12-14T19:00:00Z", "IN_PROGRESS");
const next = row(26, "2026-12-15T02:00:00Z", "2026-12-16T02:00:00Z", "DISPATCHED");

test("finds active and upcoming after the first page and crosses Vietnamese midnight", async () => {
  const first = { driver: { id: "driver" }, items: past, nextOffset: 25 };
  const fetchPage = jest.fn().mockResolvedValue({ ...first, items: [active, next], nextOffset: null });
  const all = (await readAssignmentPages(first, fetchPage, () => true))!;
  expect(fetchPage).toHaveBeenCalledWith(25);
  expect(driverHighlights(all.map(assignmentCard), Date.parse("2026-12-12T17:00:00Z"))).toMatchObject({
    active: [{ tripId: "trip-25" }], upcoming: { tripId: "trip-26" },
  });
  expect(["12", "13", "14", "15", "16"].map(day => assignmentOnDay(assignmentCard(active), "2026-12-" + day)))
    .toEqual([true, true, true, true, false]);
  expect(groupByVietnamDay([active.startTime, "2026-12-12T17:00:00Z"], value => value).map(([day]) => day))
    .toEqual(["2026-12-12", "2026-12-13"]);
});

test("stops a stale traversal and rejects mixed owners and duplicate rows between pages", async () => {
  const first = { driver: { id: "driver" }, items: past, nextOffset: 25 };
  let current = true;
  await expect(readAssignmentPages(first, async () => {
    current = false;
    return { ...first, items: [active], nextOffset: null };
  }, () => current)).resolves.toBeNull();
  await expect(readAssignmentPages(first, async () => ({ ...first, nextOffset: null }), () => true))
    .rejects.toThrow("DRIVER_ASSIGNMENT_PAGE_CHANGED");
  await expect(readAssignmentPages(first, async () => ({ driver: { id: "other" }, items: [active], nextOffset: null }),
    () => true)).rejects.toThrow("WRONG_DRIVER_SCOPE");
});

test("schedule can open a later-page trip and date changes do not reuse a page filter", () => {
  jest.useFakeTimers();
  try {
    jest.setSystemTime(new Date("2026-12-13T08:00:00Z"));
    const state: DriverViewState = { authenticated: true, busy: false, restoring: false, loadingList: false, loadingDetail: false,
      profile: { id: "d", fullName: "QA", phone: "", homeBranchId: "b", homeBranch: { id: "b", code: "b", name: "QA" } },
      list: { data: past, page: 1, limit: 25, hasNext: true }, detail: null, error: null, notice: null, intent: null };
    const open = jest.fn();
    render(<SafeAreaProvider initialMetrics={metrics}><ScheduleScreen state={state} product allAssignments={[...past, active, next]}
      onPage={jest.fn()} onOpen={open} onBack={jest.fn()} /></SafeAreaProvider>);
    expect(screen.getByText("TRIP-25")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("15/12/2026"));
    expect(screen.getByText("TRIP-26")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("16/12/2026"));
    expect(screen.queryByText("TRIP-25")).toBeNull();
    expect(screen.getByText("TRIP-26")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Xem TRIP-26" }));
    expect(open).toHaveBeenCalledWith(next.id);
  } finally { jest.useRealTimers(); }
});

test("jumps directly to step 78 and searches packages in the approved plan", () => {
  const scope = { assignmentId: "a", driverId: "driver", tripId: "trip", assignmentVersion: 1, tripVersion: 1 };
  const source = loadingFixture("plan", scope, false)!.plan;
  const plan = { ...source, steps: Array.from({ length: 78 }, (_, index) =>
    ({ ...source.steps[index === 77 ? 1 : 0], id: String(index + 1) })) };
  const { unmount } = render(<SafeAreaProvider initialMetrics={metrics}><LoadingPlanViewer plan={plan} live back={jest.fn()} /></SafeAreaProvider>);
  expect(screen.getByText("Bước 1 / 78")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Chọn lượt ghé, điểm và bước"));
  fireEvent.changeText(screen.getByLabelText("Số bước"), "78");
  fireEvent.press(screen.getByLabelText("Đến bước"));
  expect(screen.getByText("Bước 78 / 78")).toBeTruthy();
  fireEvent.press(screen.getByRole("button",{name:"Tìm kiện"}));
  expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe("height");
  expect(screen.getByTestId("plan-search-results").props.keyboardShouldPersistTaps).toBe("handled");
  fireEvent.changeText(screen.getByLabelText("Tìm mã kiện"), "P-C");
  fireEvent.press(screen.getByLabelText("Chọn kiện P-C"));
  expect(screen.getByText("Bước 1 / 78")).toBeTruthy();
  unmount();
});

it("uses the actual space left by controls, not the device height", () => {
  for (const camera of ["iso", "top", "side", "rear"] as const) {
    for (const [width,height] of [[360,507],[320,311],[360,226],[712,94],[0,0]]) {
      const fit = fitFullscreen(width,height,camera);
      expect(fit.width).toBeLessThanOrEqual(width);
      expect(fit.width * fit.rasterHeight / 480).toBeLessThanOrEqual(height + 0.001);
      if (height === 507) expect(fit.width).toBe(360);
      if (camera === "rear") expect(fit.rasterHeight).toBeLessThanOrEqual(480);
    }
  }
});
