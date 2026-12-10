import type { Eligibility } from "../features/driver-v2/gps/lifecycle";

const mockEvents: string[] = [];
let mockRegistered: boolean;
type TaskBody = { data: null; error: null };
let mockCallback: ((body: TaskBody) => Promise<void>) | undefined;
const mockStopService = jest.fn(async () => false);
const mockUnregister = jest.fn(async () => { mockEvents.push("unregister"); mockRegistered = false; });
const mockStartLocation = jest.fn(async () => { mockEvents.push("start"); mockRegistered = true; });
const mockArm = jest.fn(async () => { mockEvents.push("arm"); });
const mockReconcile = jest.fn(async () => { mockEvents.push("reconcile"); });

jest.mock("expo", () => ({
  requireNativeModule: () => ({ stopOrphanedLocationServiceAsync: mockStopService }),
}));
jest.mock("expo-constants", () => ({
  executionEnvironment: "bare", expoConfig: { android: { package: "com.smarttms.driver.dv5qa" } },
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "new-lease" }));
jest.mock("expo-location", () => ({
  Accuracy: { High: 4 },
  hasStartedLocationUpdatesAsync: async () => mockRegistered,
  stopLocationUpdatesAsync: mockUnregister,
  startLocationUpdatesAsync: mockStartLocation,
  getBackgroundPermissionsAsync: async () => ({ granted: true }),
  getForegroundPermissionsAsync: async () => ({ granted: true }),
  hasServicesEnabledAsync: async () => true,
}));
jest.mock("expo-task-manager", () => ({
  isAvailableAsync: async () => true,
  isTaskDefined: () => false,
  isTaskRegisteredAsync: async () => {
    mockEvents.push("verify registration");
    return mockRegistered;
  },
  defineTask: (_name: string, callback: (body: TaskBody) => Promise<void>) => { mockCallback = callback; },
}));
jest.mock("react-native", () => ({ Platform: { Version: 32 } }));
jest.mock("../features/driver-v2/gps/expo-foreground", () => ({ supportsSyntheticAndroid: () => true }));
jest.mock("../features/driver-v2/gps/native-store", () => ({
  gpsDeviceStore: async () => ({
    armBackground: mockArm,
    revokeOrphanedBackground: mockReconcile,
    revokeBackground: async () => { mockEvents.push("revoke"); },
  }),
}));

const eligible = (): Eligibility => ({
  scope: { ownerId: "driver", assignmentId: "assignment", tripId: "trip", executionId: "execution", generation: 1 },
  active: true, actor: "PRIMARY", primaryCount: 1, accepted: true, start: "CONFIRMED", complete: "NONE",
  expiresAt: Date.now() + 60_000, versions: { assignmentVersion: 2, tripVersion: 3 },
});
const loadRuntime = () => jest.requireActual<typeof import("../features/driver-v2/gps/native-background")>(
  "../features/driver-v2/gps/native-background",
);

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  mockEvents.length = 0;
  mockRegistered = true;
  mockCallback = undefined;
  mockStopService.mockImplementation(async () => { mockEvents.push("bridge"); return false; });
});

test("reconciles SQLite, verifies Expo unregistration and waits for native cleanup before concurrent Start", async () => {
  let release!: (stopped: boolean) => void;
  let entered!: () => void;
  const cleaning = new Promise<void>(resolve => { entered = resolve; });
  mockStopService.mockImplementationOnce(() => new Promise(resolve => {
    mockEvents.push("bridge"); release = resolve; entered();
  }));
  const { backgroundLocation } = loadRuntime();
  const first = backgroundLocation.start(eligible);
  const second = backgroundLocation.start(eligible);
  await cleaning;
  expect(mockEvents).toEqual(["reconcile", "unregister", "verify registration", "bridge"]);
  expect(mockArm).not.toHaveBeenCalled();
  await mockCallback?.({ data: null, error: null });
  expect(mockUnregister).toHaveBeenCalledTimes(1);
  release(true);
  await expect(Promise.all([first, second])).resolves.toEqual([true, false]);
  await backgroundLocation.initializeForeground();
  expect(mockEvents.slice(-2)).toEqual(["arm", "start"]);
  expect(mockStopService).toHaveBeenCalledTimes(1);
  expect(mockStartLocation).toHaveBeenCalledTimes(1);
});

test("a headless callback without an owner runs neither startup cleanup nor unregistration", async () => {
  loadRuntime();
  expect(mockCallback).toBeDefined();
  await mockCallback?.({ data: null, error: null });
  expect(mockEvents).toEqual([]);
  expect(mockRegistered).toBe(true);
});

test("a failed native cleanup leaves Start closed and permits a subsequent initialization", async () => {
  mockStopService.mockRejectedValueOnce(new Error("cleanup failed"));
  const { backgroundLocation } = loadRuntime();
  await expect(backgroundLocation.start(eligible)).rejects.toThrow("cleanup failed");
  expect(mockArm).not.toHaveBeenCalled();
  expect(mockStartLocation).not.toHaveBeenCalled();
  await expect(backgroundLocation.start(eligible)).resolves.toBe(true);
  expect(mockStopService).toHaveBeenCalledTimes(2);
  expect(mockStartLocation).toHaveBeenCalledTimes(1);
});

test("a task still registered blocks the bridge and collector", async () => {
  mockUnregister.mockImplementationOnce(async () => {});
  const { backgroundLocation } = loadRuntime();
  await expect(backgroundLocation.start(eligible)).rejects.toThrow("DV5_LOCATION_TASK_STILL_REGISTERED");
  expect(mockStopService).not.toHaveBeenCalled();
  expect(mockArm).not.toHaveBeenCalled();
});

test("releases the native service after revoking the live grant and unregistering the task", async () => {
  const { backgroundLocation } = loadRuntime();
  await expect(backgroundLocation.start(eligible)).resolves.toBe(true);
  await backgroundLocation.stop(eligible().scope);
  expect(backgroundLocation.isTracking(eligible().scope)).toBe(false);
  expect(mockEvents.slice(-4)).toEqual(["revoke", "unregister", "verify registration", "bridge"]);
});
