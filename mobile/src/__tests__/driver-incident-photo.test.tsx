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
    damage:async()=>undefined, lastIncidentPhoto:async()=>undefined, reserve:jest.fn(), resolve:jest.fn(),
    review: async () => false, pending: async () => null, hasPendingFromPriorExecution: async () => false,
    stage: async () => ({ key: "upload" }), form: async () => ({}), settle: async () => undefined,
  }),
}));

const rights = { canReportDamage:true,canUploadIncidentPhoto:true,canUploadHandoverPhoto:false,canReplaceHandoverPhoto:false };
const target = { action:"LOAD", rights, stopId: "stop", taskId: "task", packageId: "pkg", allocationId: "alloc", label: "QA" };
const execution = { id: "exec", assignmentId: "as", tripId: "trip", expiresAt: "2099-01-01T00:00:00Z" };
const proof = { ...target, id: "image", verifiedAt: "2026-12-17T05:00:00Z" };
const original = AppState.currentState;
beforeEach(() => { AppState.currentState = "active"; });
afterEach(() => { AppState.currentState = original; });

async function open(initial: typeof proof[], allowed = true) {
  const api = {
    reportIncident: jest.fn(async (...args: unknown[]) => args),
    proofs: jest.fn(async () => initial),
    proofReadiness: async()=>({expectedTripVersion:5,expectedAssignmentVersion:2,items:[target]}),
    detail: async () => ({ trip: { version:5,status:"IN_PROGRESS", id: "trip" }, assignment: { version:2,status:"ACCEPTED", id: "as" }, tracking: execution,
      stops: [{ id: "stop", departedAt:"2026-12-17T05:00:00Z", tasks: [{ package:{id:"pkg"}, rights, action:"LOAD", id: "task", allocation: { id: "alloc", packageId: "pkg" } }] }] }),
    photo: jest.fn(async () => { initial = [proof]; return proof; }),
  };
  const props = { section: "INCIDENT", target:{...target,rights:{...rights,canReportDamage:allowed}}, api, execution, authority: "qa", driverId: "driver",
    session: { user: { id: "u" } }, versions: { expectedTripVersion: 5, expectedAssignmentVersion: 2 },
    incidentVersion: 0, isCurrent: () => true, onError: jest.fn(), onIncident: jest.fn() };
  const ui = render(<LiveEvidence {...props as unknown as React.ComponentProps<typeof LiveEvidence>} />);
  if (allowed) await ui.findByText(/Chụp ảnh (hiện trạng|thay thế)/);
  else await ui.findByText(/chưa cho phép báo hư/);
  fireEvent.changeText(ui.getByLabelText("Mô tả kiện hư hỏng"), "Móp");
  const send = () => fireEvent.press(ui.getByText("Báo kiện hư hỏng"));
  return { ui, api, send };
}

test("a driver can explicitly omit the incident photo just uploaded", async () => {
  const { ui, api, send } = await open([proof]);
  expect(ui.queryByText("Đính kèm ảnh đã xác minh")).toBeNull();
  fireEvent.press(ui.getByText("Chụp ảnh hiện trạng"));
  fireEvent.press(await ui.findByText("Tải ảnh và đính kèm"));
  fireEvent.press(await ui.findByText("Báo không kèm ảnh"));
  send();
  await ui.findByText("Máy chủ đã xác nhận.");
  expect(api.reportIncident.mock.calls[0][3]).not.toHaveProperty("proofId");
});

test("a historical photo is never preselected", async () => {
  const {ui, api, send} = await open([{...proof,id:"old"}]);
  expect(ui.queryByText("Đính kèm ảnh đã xác minh")).toBeNull();
  fireEvent.press(ui.getByText("Chụp ảnh hiện trạng"));
  fireEvent.press(await ui.findByText("Tải ảnh và đính kèm"));
  await ui.findByText("Sẽ gửi kèm ảnh đã xác minh của tác vụ này.");
  fireEvent.press(ui.getByText("Báo không kèm ảnh"));
  fireEvent.press(ui.getByText("Đính kèm ảnh đã xác minh"));
  expect(api.reportIncident).not.toHaveBeenCalled();
  send();
  await ui.findByText("Máy chủ đã xác nhận.");
  expect(api.reportIncident.mock.calls[0][3]).toMatchObject({ proofId: "image", note: "Móp" });
});

test("report without a proof never implicitly attaches the current photo", async () => {
  const { ui, api, send } = await open([proof]);
  expect(ui.queryByText("Đính kèm ảnh đã xác minh")).toBeNull();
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

test("blocked task shows a reason even after the driver fills the description", async () => {
  const {ui,api,send} = await open([],false);
  expect(ui.getByLabelText("Báo kiện hư hỏng")).toBeDisabled();
  expect(ui.queryByText("Chụp ảnh hiện trạng")).toBeNull();
  send();
  expect(api.reportIncident).not.toHaveBeenCalled();
});
