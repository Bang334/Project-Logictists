import * as N from "expo-notifications";
import { listenDriverPush } from "../features/driver-v2/native-driver-push";
import type { PushOptions } from "../features/driver-v2/driver-push";

jest.mock("expo-application", () => ({ applicationId: "com.smarttms.driver.pushqa" }));
jest.mock("expo-constants", () => ({ expoConfig: { extra: { eas: { projectId: "project" } } } }));
jest.mock("expo-sqlite/kv-store", () => ({ getItemSync: jest.fn(), setItemSync: jest.fn() }));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { HIGH: 4 }, AndroidNotificationVisibility: { PRIVATE: 0 },
  setNotificationHandler: jest.fn(), DEFAULT_ACTION_IDENTIFIER: "tap",
  getLastNotificationResponse: jest.fn(), clearLastNotificationResponse: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  setNotificationChannelAsync: jest.fn(), addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  getPermissionsAsync: jest.fn(), requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: "unit-test-only" })),
}));
const n = jest.mocked(N);
const flush = () => new Promise(resolve => setImmediate(resolve));
function response(eventId: string) {
  return { actionIdentifier: "tap", notification: { date: Date.now(), request: { trigger: null, identifier: eventId, content: {
    title: null, subtitle: null, body: null, categoryIdentifier: null, sound: null, launchImageName: null,
    data: { eventId, type: "TRIP_PUBLISHED", tripId: "T", assignmentId: "A" },
  } } } } as N.NotificationResponse;
}
function setup(): PushOptions {
  return {
    scope: { driverId: "D", auth: { accessToken: "", expiresAt: new Date(Date.now() + 60000).toISOString(),
      user: { id: "U", role: "DRIVER", grants: [] } } },
    isCurrent: () => true, open: jest.fn(), binding: { replace: jest.fn(), revoke: jest.fn() },
    detail: async () => ({ trip: { id: "T", status: "DISPATCHED" },
      assignment: { driverId: "D", id: "A", status: "ASSIGNED", actualEndTime: null } }),
  };
}
beforeEach(() => { jest.clearAllMocks(); n.getLastNotificationResponse.mockReturnValue(null); });
it("validates cold and warm taps and never navigates from foreground display or after logout", async () => {
  const options = setup();
  n.getLastNotificationResponse.mockReturnValue(response("cold"));
  const stop = listenDriverPush({ ...options, binding: undefined })!;
  await flush();
  expect(options.open).toHaveBeenCalledWith("T");
  expect(n.getExpoPushTokenAsync).not.toHaveBeenCalled();
  const handler = n.setNotificationHandler.mock.calls[0][0]!;
  expect(await handler.handleNotification(response("warm").notification)).toMatchObject({ shouldShowBanner: true });
  expect(options.open).toHaveBeenCalledTimes(1);
  const tap = n.addNotificationResponseReceivedListener.mock.calls[0][0];
  tap(response("warm"));
  await flush();
  expect(options.open).toHaveBeenCalledTimes(2);
  await stop();
  tap(response("old"));
  await flush();
  expect(options.open).toHaveBeenCalledTimes(2);
});
it("creates the channel before asking and does not register on denial", async () => {
  n.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true } as N.NotificationPermissionsStatus);
  const stop = listenDriverPush(setup())!;
  await flush();
  expect(n.setNotificationChannelAsync.mock.invocationCallOrder[0]).toBeLessThan(n.requestPermissionsAsync.mock.invocationCallOrder[0]);
  expect(n.getExpoPushTokenAsync).not.toHaveBeenCalled();
  await stop();
});
it("uses the native application ID and EAS project, forwards device rotation and revokes", async () => {
  n.getPermissionsAsync.mockResolvedValue({ granted: true } as N.NotificationPermissionsStatus);
  const options = setup();
  const stop = listenDriverPush(options)!;
  await flush();
  const device = { type: "android" as const, data: "test-device" };
  n.addPushTokenListener.mock.calls[0][0](device);
  await flush();
  expect(n.getExpoPushTokenAsync).toHaveBeenLastCalledWith({ applicationId: "com.smarttms.driver.pushqa",
    projectId: "project", devicePushToken: device });
  expect(options.binding?.replace).toHaveBeenCalledTimes(1);
  await stop();
  expect(options.binding?.revoke).toHaveBeenCalledTimes(1);
});
