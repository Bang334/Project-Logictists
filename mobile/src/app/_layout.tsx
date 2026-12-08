import React, { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Text, View } from "react-native";
import { Stack, usePathname, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { DriverContext } from "../DriverContext";
import { createStore } from "../runtime";
import { DriverStore } from "../store";
import { fixtureMode } from "../features/fixture-mode";

function SessionNavigator({ store }: { store: DriverStore }) {
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const router = useRouter(),
    path = usePathname();
  useEffect(() => {
    void store.restore();
    const listener = AppState.addEventListener("change", (next) => {
      if (next === "active") void store.restore();
    });
    return () => listener.remove();
  }, [store]);
  useEffect(() => {
    if (state.restoring) return;
    if ((!state.authenticated || !state.profile) && path !== "/")
      router.replace("/");
    if (state.authenticated && state.profile && path === "/")
      router.replace("/assignments");
  }, [path, router, state.authenticated, state.profile, state.restoring]);
  return (
    <DriverContext.Provider value={store}>
      <Stack screenOptions={{ headerShown: false, animation: "none" }}>
        <Stack.Protected guard={false}>
          <Stack.Screen name="shop" />
          <Stack.Screen name="driver-v2" />
          <Stack.Screen name="hub-live" />
        </Stack.Protected>
      </Stack>
    </DriverContext.Provider>
  );
}
function DriverRootLayout() {
  const [runtime] = useState(() => {
    try {
      return { store: createStore(), error: null };
    } catch (e) {
      return {
        store: null,
        error: e instanceof Error ? e.message : "Lỗi cấu hình",
      };
    }
  });
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: "#f1f5f9" }}>
        {runtime.store ? (
          <SessionNavigator store={runtime.store} />
        ) : (
          <View style={{ padding: 24 }}>
            <Text accessibilityRole="alert">{runtime.error}</Text>
          </View>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  const mode = fixtureMode();
  if (mode === "LEGACY") return <DriverRootLayout />;
  return <SafeAreaProvider>
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: "#F8FAFC" }}>
      {(mode === "DRIVER_LIVE" || mode === "SHOP_LIVE") && <StatusBar style="dark" />}
      <Stack screenOptions={{ headerShown: false, animation: "none" }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={mode === "HUB_LIVE"}><Stack.Screen name="hub-live" /></Stack.Protected>
        <Stack.Protected guard={mode === "SHOP" || mode === "SHOP_LIVE"}><Stack.Screen name="shop" /></Stack.Protected>
        <Stack.Protected guard={mode === "DRIVER_V2" || mode === "DRIVER_LIVE"}><Stack.Screen name="driver-v2" /></Stack.Protected>
        <Stack.Protected guard={false}>
          <Stack.Screen name="account" />
          <Stack.Screen name="schedule" />
          <Stack.Screen name="assignments/index" />
          <Stack.Screen name="assignments/[id]" />
        </Stack.Protected>
      </Stack>
    </SafeAreaView>
  </SafeAreaProvider>;
}
