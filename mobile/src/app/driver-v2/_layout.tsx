import { Redirect, Stack } from "expo-router";
import { fixtureMode } from "../../features/fixture-mode";
import { DriverV2SessionProvider, useDriverV2Session } from "../../features/driver-v2/session";

import { DriverProductLayout } from "../../features/driver-v2/product-read";

function Routes() {
  const { session } = useDriverV2Session();
  return <Stack screenOptions={{ headerShown: false, animation: "none" }}>
    <Stack.Protected guard={!session}><Stack.Screen name="login" /></Stack.Protected>
    <Stack.Protected guard={Boolean(session)}>
      <Stack.Screen name="index" />
      <Stack.Screen name="schedule" />
      <Stack.Screen name="account" />
      <Stack.Screen name="queue" />
      <Stack.Screen name="assignments/[id]" />
      <Stack.Screen name="execution/[id]" />
      <Stack.Screen name="loading-plan/[id]" />
      <Stack.Screen name="map/[id]" />
      <Stack.Screen name="evidence/[id]" />
      <Stack.Screen name="incidents/[id]" />
    </Stack.Protected>
  </Stack>;
}

export default function DriverV2Layout() {
  if (fixtureMode() === "DRIVER_LIVE") return <DriverProductLayout />;
  if (fixtureMode() !== "DRIVER_V2") return <Redirect href="/" />;
  return <DriverV2SessionProvider><Routes /></DriverV2SessionProvider>;
}
