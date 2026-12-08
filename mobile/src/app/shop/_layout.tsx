import { Redirect, Stack } from "expo-router";
import { useState } from "react";
import { Text } from "react-native";
import { fixtureMode } from "../../features/fixture-mode";
import { createHubTransport } from "../../features/hub-live/transport";
import { shopFixtureEnabled } from "../../features/shop/fixture-entry";
import { ShopFixtureProvider, useShopFixture } from "../../features/shop/shop-session";
import { createShopProductRepository } from "../../features/shop/product-repository";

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
  if (fixtureMode() === "SHOP_LIVE") return <LiveShopRoutes />;
  if (!shopFixtureEnabled()) return <Redirect href="/" />;
  return <ShopFixtureProvider><ShopSessionRoutes /></ShopFixtureProvider>;
}

function LiveShopRoutes() {
  const [repository] = useState(() => {
    try { return createShopProductRepository(createHubTransport(process.env.EXPO_PUBLIC_API_URL ?? "")); }
    catch { return null; }
  });
  return repository ? <ShopFixtureProvider repository={repository}><ShopSessionRoutes /></ShopFixtureProvider>
    : <Text accessibilityRole="alert">Chưa cấu hình máy chủ Smart TMS.</Text>;
}
