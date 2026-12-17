import { requireNativeModule } from "expo";
import Constants from "expo-constants";
import { randomUUID } from "expo-crypto";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { PermissionsAndroid, Platform } from "react-native";
import { BackgroundCapture } from "./background-capture";
import { productBackgroundEnabled } from "./background-mode";
import { androidQaReleaseMode } from "../../fixture-mode";
import { locationPermission, supportsSyntheticAndroid, toCoordinates } from "./expo-foreground";
import type { Eligibility, Scope } from "./lifecycle";
import { gpsDeviceStore } from "./native-store";

const task = "smart-tms-driver-v2-dv5-background";
let capture: BackgroundCapture | undefined;
let initialization: Promise<BackgroundCapture> | undefined;
const listeners = new Set<(fromLocation: boolean) => void | Promise<void>>();
async function notify(fromLocation = false) { await Promise.allSettled([...listeners].map(async listener => listener(fromLocation))); }

async function stopNative() {
  if (await Location.hasStartedLocationUpdatesAsync(task)) await Location.stopLocationUpdatesAsync(task);
}

async function cleanupOrphanedTracking() {
  await stopNative();
  if (await TaskManager.isTaskRegisteredAsync(task)) throw new Error("DV5_LOCATION_TASK_STILL_REGISTERED");
  const bridge = requireNativeModule<{ stopOrphanedLocationServiceAsync(): Promise<boolean> }>("Dv5GpsCleanup");
  await bridge.stopOrphanedLocationServiceAsync();
}

async function available() {
  return (supportsSyntheticAndroid() || (productBackgroundEnabled() && Platform.OS === "android")) &&
    Constants.executionEnvironment !== "storeClient" &&
    (Constants.expoConfig?.android?.package === "com.smarttms.driver.dv5qa" || androidQaReleaseMode() === "DRIVER_LIVE") &&
    await TaskManager.isAvailableAsync();
}

async function initializeForeground() {
  if (!await available()) return;
  // Headless callbacks never initialize an owner or reconcile another runtime's lease.
  initialization ??= gpsDeviceStore().then(async store => {
    const next = new BackgroundCapture(source, store, Date.now, randomUUID);
    await next.initialize();
    await cleanupOrphanedTracking();
    capture = next;
    return next;
  }).catch(error => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}
async function notificationAllowed() {
  return Number(Platform.Version) < 33 || await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
}
const source = {
  async authorized() {
    try {
      return await available() && (await Location.getBackgroundPermissionsAsync()).granted &&
        (await Location.getForegroundPermissionsAsync()).granted && await Location.hasServicesEnabledAsync() &&
        await notificationAllowed();
    } catch {
      return false;
    }
  },
  async begin() {
    await stopNative();
    const product = productBackgroundEnabled();
    await Location.startLocationUpdatesAsync(task, {
      accuracy: Location.Accuracy.High,
      timeInterval: product ? 5000 : 1000,
      distanceInterval: product ? 5 : 0,
      foregroundService: {
        notificationTitle: "Smart TMS · Theo dõi vị trí QA",
        notificationBody: "Đang thu vị trí cho chuyến được phân công.",
        killServiceOnDestroy: true,
      },
    });
  },
  stop: cleanupOrphanedTracking,
};

if (!TaskManager.isTaskDefined(task)) {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(task, async ({ data, error }) => {
    // A headless runtime without the live owner has no write authority.
    const owner = capture;
    if (!owner) return;
    const guard = owner.callbackGuard();
    let fromLocation = false;
    try {
      if (error) { await guard.stop(); return; }
      if (!Array.isArray(data?.locations)) return;
      const callbackAt = Date.now();
      const count = await owner.receive(data.locations.map(toCoordinates));
      fromLocation = data.locations.length > 0;
      if (count > 0) console.info("DV5B_QA persisted", callbackAt, Date.now(), count);
    } catch {
      console.warn("DV5B_QA callback could not persist samples");
      await guard.stop().catch(() => undefined);
    } finally {
      await notify(fromLocation && guard.current());
    }
  });
}

export const backgroundLocation = {
  available,
  initializeForeground,
  async requestPermission() {
    if (!await available()) return false;
    if (await locationPermission(true) !== "FOREGROUND") return false;
    if (!await notificationAllowed() &&
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) !== PermissionsAndroid.RESULTS.GRANTED) return false;
    return (await Location.requestBackgroundPermissionsAsync()).granted;
  },
  async start(eligibility: () => Eligibility | undefined) {
    const owner = await initializeForeground();
    return owner ? owner.start(eligibility) : false;
  },
  async stop(scope?: Scope) {
    try { await capture?.stop(scope); } finally { void notify(); }
  },
  async extend(scope: Scope) { return await capture?.extend(scope) ?? false; },
  async registered() { return Location.hasStartedLocationUpdatesAsync(task); },
  async reconcile() { return await capture?.reconcile() ?? false; },
  isTracking(scope: Scope) { return capture?.isTracking(scope) ?? false; },
  async canUpload(scope: Scope) {
    return capture?.isTracking(scope) === true && await source.authorized() && capture?.isTracking(scope) === true;
  },
  subscribe(listener: (fromLocation: boolean) => void | Promise<void>) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
