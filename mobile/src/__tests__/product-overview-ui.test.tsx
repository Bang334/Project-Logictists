import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ProductTripOverview } from "../features/driver-v2/product-overview";
import { compactReference } from "../shared/format-reference";
import { detail } from "./fixtures";
import { detailSchema } from "../contracts";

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
