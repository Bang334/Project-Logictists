import Constants from "expo-constants";

export type FixtureMode = "LEGACY" | "SHOP" | "SHOP_LIVE" | "DRIVER_V2" | "DRIVER_LIVE" | "CONFLICT" | "HUB_LIVE";

export function selectAndroidQaRelease(development: boolean, bundleRole: unknown, nativeRole: unknown,
  packageName: unknown, bundleOrigin: unknown, nativeOrigin: unknown, bundleChannel?: unknown,
  nativeChannel?: unknown): "SHOP_LIVE" | "DRIVER_LIVE" | "CONFLICT" | undefined {
  const nativeQa = typeof packageName === "string" && /^com\.smarttms\.(shop|driver)(\.(releaseqa|v6qa|reviewqa))?$/.test(packageName);
  if (bundleRole === undefined && nativeRole === undefined && bundleChannel === undefined && nativeChannel === undefined && !nativeQa) return undefined;
  const team = nativeChannel === "team";
  const review = nativeChannel === "review" && nativeRole === "shop";
  const suffix = review ? "reviewqa" : nativeChannel === "v6" ? "v6qa" : "releaseqa";
  if (development || (bundleRole !== "shop" && bundleRole !== "driver") ||
      nativeRole !== bundleRole || nativeChannel !== bundleChannel ||
      (nativeChannel !== undefined && nativeChannel !== "v6" && !review && !team) ||
      packageName !== (team ? `com.smarttms.${bundleRole}` : `com.smarttms.${bundleRole}.${suffix}`) ||
      typeof bundleOrigin !== "string" || bundleOrigin !== nativeOrigin ||
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(bundleOrigin) ||
      Number(bundleOrigin.split(":").at(-1)) > 65535) return "CONFLICT";
  return bundleRole === "driver" ? "DRIVER_LIVE" : "SHOP_LIVE";
}

export function androidQaReleaseMode() {
  const config = Constants.expoConfig;
  return selectAndroidQaRelease(__DEV__, process.env.EXPO_PUBLIC_ANDROID_QA_ROLE, config?.extra?.androidQaRole,
    config?.android?.package, process.env.EXPO_PUBLIC_API_URL, config?.extra?.androidQaOrigin,
    process.env.EXPO_PUBLIC_ANDROID_QA_CHANNEL, config?.extra?.androidQaChannel);
}

export function selectFixtureMode(development: boolean, shop?: string, driverV2?: string, hubLive?: string, shopLive?: string, driverLive?: string): FixtureMode {
  if (driverLive === "1") return shopLive === "1" || hubLive === "1" ||
    (development && (shop === "1" || driverV2 === "1")) ? "CONFLICT" : "DRIVER_LIVE";
  if (shopLive === "1") return hubLive === "1" || (development && (shop === "1" || driverV2 === "1")) ? "CONFLICT" : "SHOP_LIVE";
  if (hubLive === "1") {
    return development && (shop === "1" || driverV2 === "1") ? "CONFLICT" : "HUB_LIVE";
  }
  if (!development) return "LEGACY";
  if (shop === "1" && driverV2 === "1") return "CONFLICT";
  if (shop === "1") return "SHOP";
  if (driverV2 === "1") return "DRIVER_V2";
  return "LEGACY";
}

export function fixtureMode() {
  const qaRelease = androidQaReleaseMode();
  if (qaRelease !== undefined) {
    return [process.env.EXPO_PUBLIC_HUB_LIVE, process.env.EXPO_PUBLIC_SHOP_LIVE, process.env.EXPO_PUBLIC_DRIVER_LIVE,
      process.env.EXPO_PUBLIC_SHOP_FIXTURE, process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE,
      process.env.EXPO_PUBLIC_DRIVER_V2_BACKGROUND_QA, process.env.EXPO_PUBLIC_DRIVER_V2_EVIDENCE_HTTP_QA].includes("1")
      ? "CONFLICT" : qaRelease;
  }
  return selectFixtureMode(__DEV__, process.env.EXPO_PUBLIC_SHOP_FIXTURE, process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE,
    process.env.EXPO_PUBLIC_HUB_LIVE, process.env.EXPO_PUBLIC_SHOP_LIVE, process.env.EXPO_PUBLIC_DRIVER_LIVE);
}
