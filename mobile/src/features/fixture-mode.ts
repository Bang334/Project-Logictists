export type FixtureMode = "LEGACY" | "SHOP" | "DRIVER_V2" | "CONFLICT" | "HUB_LIVE";

export function selectFixtureMode(development: boolean, shop?: string, driverV2?: string, hubLive?: string): FixtureMode {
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
  return selectFixtureMode(__DEV__, process.env.EXPO_PUBLIC_SHOP_FIXTURE, process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE, process.env.EXPO_PUBLIC_HUB_LIVE);
}
