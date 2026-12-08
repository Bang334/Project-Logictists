import * as Location from "expo-location";
import { Platform } from "react-native";
import type { NativeCollector } from "./collector";
import type { Permission } from "./lifecycle";

// This fixture accepts emulator input only. Physical-device collection is outside DV5 QA.
export function supportsSyntheticAndroid() {
  return Platform.OS === "android" && /sdk_gphone|generic|emulator/i.test(
    typeof Platform.constants.Fingerprint === "string" ? Platform.constants.Fingerprint : "",
  );
}
export async function locationPermission(request = false): Promise<Permission> {
  const result = await (request ? Location.requestForegroundPermissionsAsync() : Location.getForegroundPermissionsAsync());
  if (result.status === "undetermined") return "UNREQUESTED";
  if (!result.granted) return result.canAskAgain ? "DENIED" : "RESTRICTED";
  return await Location.hasServicesEnabledAsync() ? "FOREGROUND" : "SERVICES_DISABLED";
}
export function toCoordinates({ coords, timestamp }: Location.LocationObject) {
  return {
    latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy,
    speed: coords.speed !== null && coords.speed >= 0 ? coords.speed : null,
    heading: coords.heading !== null && coords.heading >= 0 ? coords.heading : null,
    measuredAt: timestamp,
  };
}
export const nativeForeground: NativeCollector = {
  async watch(mode, receive) {
    if (mode !== "FOREGROUND" || !supportsSyntheticAndroid()) throw new Error("UNSUPPORTED_LOCATION_RUNTIME");
    const subscription = await Location.watchPositionAsync({
      accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 0,
    }, location => receive(toCoordinates(location)));
    return () => subscription.remove();
  },
};

export const liveNativeForeground: NativeCollector = {
  async watch(mode, receive) {
    if (mode !== "FOREGROUND" || Platform.OS !== "android") throw new Error("UNSUPPORTED_LOCATION_RUNTIME");
    const subscription = await Location.watchPositionAsync({
      accuracy: Location.Accuracy.High, timeInterval: 5000, distanceInterval: 5,
    }, location => receive(toCoordinates(location)));
    return () => subscription.remove();
  },
};
