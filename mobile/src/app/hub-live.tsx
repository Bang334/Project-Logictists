import { Redirect } from "expo-router";
import { fixtureMode } from "../features/fixture-mode";
import { ConfiguredHubLive } from "../features/hub-live/live-root";

export default function HubLiveRoute() {
  return fixtureMode() === "HUB_LIVE" ? <ConfiguredHubLive /> : <Redirect href="/" />;
}
