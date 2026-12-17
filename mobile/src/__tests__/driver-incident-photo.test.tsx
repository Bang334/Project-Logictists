import React from "react";
import { AppState } from "react-native";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { LiveEvidence } from "../features/hub-live/live-evidence";

jest.mock("../features/hub-live/photo-modules", () => ({
  loadCamera: async () => jest.requireMock("../features/hub-live/system-photo"),
  loadPhotoStore: async () => jest.requireMock("../features/hub-live/native-live-photo"),
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "command" }));
jest.mock("expo-camera", () => ({ Camera: { requestCameraPermissionsAsync: async () => ({ granted: true }) } }));
jest.mock("../features/hub-live/system-photo", () => ({
  restorePreview: async () => undefined,
  launchSystem: async () => ({ uri: "file:///qa.jpg", capturedAt: new Date().toISOString() }),
}));
jest.mock("../features/driver-v2/evidence/native-camera-draft", () => ({ deleteCameraDraft: jest.fn() }));
jest.mock("../features/hub-live/native-live-photo", () => ({
  livePhotoStore: async () => ({
    review: async () => false, pending: async () => null, hasPendingFromPriorExecution: async () => false,
    stage: async () => ({ key: "upload" }), form: async () => ({}), settle: async () => undefined,
  }),
}));

const target = { stopId: "stop", taskId: "task", packageId: "pkg", allocationId: "alloc", label: "QA" };
const execution = { id: "exec", assignmentId: "as", tripId: "trip", expiresAt: "2099-01-01T00:00:00Z" };
const proof = { ...target, id: "image", verifiedAt: "2026-12-17T05:00:00Z" };
const original = AppState.currentState;
beforeEach(() => { AppState.currentState = "active"; });
afterEach(() => { AppState.currentState = original; });

async function open(initial: typeof proof[]) {
  const api = {
    reportIncident: jest.fn(async (...args: unknown[]) => args),
    proofs: jest.fn(async () => initial),
    detail: async () => ({ trip: { id: "trip" }, assignment: { id: "as" }, tracking: execution,
      stops: [{ id: "stop", tasks: [{ id: "task", allocation: { id: "alloc", packageId: "pkg" } }] }] }),
    photo: jest.fn(async () => { initial = [proof]; return proof; }),
  };
  const props = { section: "INCIDENT", target, api, execution, authority: "qa", driverId: "driver",
    session: { user: { id: "u" } }, versions: { expectedTripVersion: 5, expectedAssignmentVersion: 2 },
    incidentVersion: 0, isCurrent: () => true, onError: jest.fn(), onIncident: jest.fn() };
  const ui = render(<LiveEvidence {...props as unknown as React.ComponentProps<typeof LiveEvidence>} />);
  await ui.findByText(/Chụp ảnh (hiện trạng|thay thế)/);
  fireEvent.changeText(ui.getByLabelText("Mô tả kiện hư hỏng"), "Móp");
  const send = () => fireEvent.press(ui.getByText("Báo kiện hư hỏng"));
  return { ui, api, send };
}

test("an existing proof must be explicitly selected or omitted", async () => {
  const { ui, api, send } = await open([proof]);
  send();
  expect(api.reportIncident).not.toHaveBeenCalled();
  fireEvent.press(ui.getByText("Đính kèm ảnh đã xác minh"));
  send();
  await ui.findByText("Máy chủ đã xác nhận.");
  expect(api.reportIncident.mock.calls[0][3]).toMatchObject({ proofId: "image", note: "Móp" });
});

test("report without a proof never implicitly attaches the current photo", async () => {
  const { ui, api, send } = await open([proof]);
  fireEvent.press(ui.getByText("Báo không kèm ảnh"));
  send();
  await ui.findByText("Máy chủ đã xác nhận.");
  expect(api.reportIncident.mock.calls[0][3]).not.toHaveProperty("proofId");
});

test("an image for another task on the same package is not offered", async () => {
  const { ui, api, send } = await open([{ ...proof, taskId: "other" }]);
  expect(ui.queryByText("Đính kèm ảnh đã xác minh")).toBeNull();
  send();
  await ui.findByText("Máy chủ đã xác nhận.");
  expect(api.reportIncident.mock.calls[0][3]).not.toHaveProperty("proofId");
});

test("preview does not submit, successful upload links the returned proof to a separate report", async () => {
  const { ui, api, send } = await open([]);
  fireEvent.press(ui.getByText("Chụp ảnh hiện trạng"));
  const confirm = await ui.findByText("Tải ảnh và đính kèm");
  send();
  expect(api.photo).not.toHaveBeenCalled();
  expect(api.reportIncident).not.toHaveBeenCalled();
  fireEvent.press(confirm);
  await ui.findByText("Sẽ gửi kèm ảnh đã xác minh của tác vụ này.");
  await waitFor(() => expect(ui.getByLabelText("Báo kiện hư hỏng")).toBeEnabled());
  expect(api.reportIncident).not.toHaveBeenCalled();
  send();
  await ui.findByText("Máy chủ đã xác nhận.");
  expect(api.reportIncident.mock.calls[0][3]).toMatchObject({ proofId: "image", note: "Móp" });
});
