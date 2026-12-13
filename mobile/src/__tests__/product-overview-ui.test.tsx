import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ProductTripOverview } from "../features/driver-v2/product-overview";
import { compactReference } from "../shared/format-reference";
import { detail } from "./fixtures";
import { detailSchema } from "../contracts";
import type { PublishedJourney } from "../features/driver-v2/journey-schedule";

const tripNumber = "TRIP-2E5E4262-2D44-44EE-BFE4-FC40EA0464C6";
const metrics = { frame: { x: 0, y: 0, width: 360, height: 760 }, insets: { top: 24, bottom: 24, left: 0, right: 0 } };

test("shows a compact trip reference and keeps the full value in details and accessibility", () => {
  expect(compactReference("DH-2026-39")).toBe("DH-2026-39");
  const onPlan = jest.fn();
  const onExecution = jest.fn();
  const onBack = jest.fn();
  render(<SafeAreaProvider initialMetrics={metrics}>
    <ProductTripOverview detail={detailSchema.parse({ ...detail, status: "ACCEPTED", trip: { ...detail.trip, tripNumber } })}
      loading={false} onBack={onBack} onRetry={jest.fn()} onPlan={onPlan} onMap={jest.fn()} onExecution={onExecution} />
  </SafeAreaProvider>);
  expect(screen.getByText("TRIP-2E5E4262…64C6")).toBeTruthy();
  expect(screen.getByLabelText(tripNumber)).toBeTruthy();
  expect(screen.queryByText("Mã chuyến đầy đủ " + tripNumber)).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Xem điểm dừng và mã chuyến" }));
  expect(screen.getByText("Mã chuyến đầy đủ " + tripNumber)).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Kế hoạch xếp hàng" }));
  fireEvent.press(screen.getByRole("button", { name: "Mở màn thực thi" }));
  expect(onPlan).toHaveBeenCalledTimes(1);
  expect(onExecution).toHaveBeenCalledTimes(1);
});

test("replaces the visible timeline when the published revision changes and falls back to actual stops", () => {
  const stamp = Date.parse("2026-12-12T16:30:00Z");
  const assignment = detailSchema.parse({ ...detail, status: "ACCEPTED" });
  const onRetry = jest.fn();
  const view = (journey: PublishedJourney | null) => <SafeAreaProvider initialMetrics={metrics}>
    <ProductTripOverview detail={assignment} journey={journey} loading={false}
      onBack={jest.fn()} onRetry={onRetry} onPlan={jest.fn()} onMap={jest.fn()} />
  </SafeAreaProvider>;
  const journey: PublishedJourney = { id: "plan", revision: 2, sourceTripVersion: 2, segments: [
    { sequence: 1, type: "REST_DAILY", legAfterSequence: 0, start: stamp, end: stamp + 3_600_000 },
  ] };
  const { rerender } = render(view(journey));
  fireEvent.press(screen.getByRole("button", { name: "Xem điểm dừng và mã chuyến" }));
  expect(screen.getByText("Ngày 2 · 13/12/2026")).toBeTruthy();
  expect(screen.getByText("23:30 → 00:00 (+1 ngày) · 30 phút")).toBeTruthy();
  expect(screen.getAllByText("Nghỉ theo giới hạn ngày")).toHaveLength(2);
  fireEvent.press(screen.getByRole("button", { name: "Tải lại hành trình" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  rerender(view({ ...journey, revision: 3, segments: [{ ...journey.segments[0], type: "DRIVE" }] }));
  expect(screen.queryByText("Nghỉ theo giới hạn ngày")).toBeNull();
  expect(screen.getByText(/^Bản kế hoạch 3/)).toBeTruthy();
  rerender(view(null));
  expect(screen.getByText("Chưa có lịch hành trình đã công bố để hiển thị.")).toBeTruthy();
  expect(screen.getByText("Điểm dừng · Dự kiến và thực tế")).toBeTruthy();
});
