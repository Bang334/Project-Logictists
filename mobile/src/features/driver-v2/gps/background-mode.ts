import { androidQaReleaseMode, fixtureMode, selectFixtureMode } from "../../fixture-mode";

export function selectBackgroundQa(development: boolean, enabled?: string, shop?: string, driver?: string) {
  return enabled === "1" && selectFixtureMode(development, shop, driver) === "DRIVER_V2";
}

export function backgroundQaEnabled() {
  return selectBackgroundQa(__DEV__, process.env.EXPO_PUBLIC_DRIVER_V2_BACKGROUND_QA,
    process.env.EXPO_PUBLIC_SHOP_FIXTURE, process.env.EXPO_PUBLIC_DRIVER_V2_FIXTURE);
}

export function productBackgroundEnabled() {
  return fixtureMode() === "DRIVER_LIVE" && (__DEV__ || androidQaReleaseMode() === "DRIVER_LIVE");
}

export async function loadBackgroundLocation() {
  return (await import("./native-background")).backgroundLocation;
}
