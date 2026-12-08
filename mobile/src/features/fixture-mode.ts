export type FixtureMode = "LEGACY" | "SHOP" | "SHOP_LIVE" | "DRIVER_V2" | "DRIVER_LIVE" | "CONFLICT" | "HUB_LIVE";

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
  return selectFixtureMode(__DEV__, process.env.EXPO_PUBLIC_SHOP_FIXTURE, process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE,
    process.env.EXPO_PUBLIC_HUB_LIVE, process.env.EXPO_PUBLIC_SHOP_LIVE, process.env.EXPO_PUBLIC_DRIVER_LIVE);
}
