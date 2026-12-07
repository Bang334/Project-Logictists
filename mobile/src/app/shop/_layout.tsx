import { Redirect, Stack } from "expo-router";
import { shopFixtureEnabled } from "../../features/shop/fixture-entry";
import { ShopFixtureProvider, useShopFixture } from "../../features/shop/shop-session";

function ShopSessionRoutes() {
  const { state } = useShopFixture();
  return <Stack screenOptions={{ headerShown: false, animation: "none" }}>
    <Stack.Protected guard={state.phase !== "ACTIVE"}><Stack.Screen name="login" /></Stack.Protected>
    <Stack.Protected guard={state.phase === "ACTIVE"}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="orders/[orderId]" />
      <Stack.Screen name="orders/[orderId]/[view]" />
    </Stack.Protected>
  </Stack>;
}

export default function ShopLayout() {
  if (!shopFixtureEnabled()) return <Redirect href="/" />;
  return <ShopFixtureProvider><ShopSessionRoutes /></ShopFixtureProvider>;
}
