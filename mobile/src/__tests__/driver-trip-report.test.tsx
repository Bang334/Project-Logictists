import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { TripReportPanel, type TripReports } from "../features/driver-v2/incidents/trip-report";

function setup(overrides: Partial<TripReports> = {}, canSend = () => true) {
  const model: TripReports = {
    ownerId: "driver", tripId: "trip", assignmentId: "assignment", executionId: "execution",
    command: "READY", refresh: jest.fn(), reconcile: jest.fn(),
    submit: jest.fn(async () => "RECORDED" as const), ...overrides,
  };
  const ui = render(<TripReportPanel model={model} canSend={canSend} />);
  return { model, ui };
}

test("report before departure needs neither a package nor a GPS sample or photo", async () => {
  const { model, ui } = setup();
  expect(ui.getByLabelText("Gửi báo cáo sự cố")).toBeDisabled();
  fireEvent.press(ui.getByText("Hỏng phương tiện"));
  fireEvent.press(ui.getByText("Phải dừng"));
  expect(ui.getByText(/Ưu tiên cao/)).toBeTruthy();
  fireEvent.changeText(ui.getByLabelText("Mô tả sự cố"), "  Không khởi động được xe  ");
  fireEvent.press(ui.getByText("Gửi báo cáo sự cố"));
  expect(await ui.findByText("Máy chủ đã ghi nhận báo cáo.")).toBeTruthy();
  expect(model.submit).toHaveBeenCalledWith({
    kind: "VEHICLE_BREAKDOWN", continuation: "STOP_REQUIRED", note: "Không khởi động được xe",
  });
  expect(ui.getByLabelText("Gửi báo cáo sự cố")).toBeDisabled();
});

test("expired scope does not send or discard text", () => {
  const { model, ui } = setup({}, () => false);
  fireEvent.press(ui.getByText("Tài xế cần hỗ trợ"));
  fireEvent.press(ui.getByText("Chưa xác định"));
  fireEvent.changeText(ui.getByLabelText("Mô tả sự cố"), "Cần hỗ trợ");
  fireEvent.press(ui.getByText("Gửi báo cáo sự cố"));
  expect(model.submit).not.toHaveBeenCalled();
  expect(ui.getByDisplayValue("Cần hỗ trợ")).toBeTruthy();
});

test("uncertain report offers reconciliation instead of another submit", () => {
  const { model, ui } = setup({ command: "UNCERTAIN" });
  expect(ui.getByLabelText("Gửi báo cáo sự cố")).toBeDisabled();
  fireEvent.press(ui.getByText("Đối soát báo cáo chưa rõ kết quả"));
  expect(model.reconcile).toHaveBeenCalledTimes(1);
  expect(model.submit).not.toHaveBeenCalled();
});

test("history distinguishes server receipt from dispatcher response and resolution", () => {
  const { ui } = setup({ executionId: undefined,
    reports: (["OPEN", "ACKNOWLEDGED", "RESOLVED"] as const).map(status => ({
      id: status, status, observedLabel: "12:15", kind: "ROAD_BLOCKED", note: "Đường ngập",
      continuation: "UNKNOWN", driverMessage: status === "ACKNOWLEDGED" ? "Đã liên hệ hỗ trợ" : undefined,
    })) });
  expect(ui.queryByText("Gửi báo cáo sự cố")).toBeNull();
  expect(ui.getByText(/Chờ điều phối/)).toBeTruthy();
  expect(ui.getByText("Điều phối đã tiếp nhận")).toBeTruthy();
  expect(ui.getByText(/Đã liên hệ hỗ trợ/)).toBeTruthy();
  expect(ui.getByText("Đã xử lý")).toBeTruthy();
});
