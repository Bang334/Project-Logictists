import { useSyncExternalStore } from "react";
import { Redirect } from "expo-router";
import { Text } from "react-native";
import { fixtureMode } from "../features/fixture-mode";
import { LoginScreen } from "../driver-readonly/screens";
import { useDriverStore } from "../DriverContext";

export default function LoginRoute() {
  const mode = fixtureMode();
  if (mode === "HUB_LIVE") return <Redirect href="/hub-live" />;
  if (mode === "SHOP" || mode === "SHOP_LIVE") return <Redirect href="/shop/login" />;
  if (mode === "DRIVER_V2" || mode === "DRIVER_LIVE") return <Redirect href="/driver-v2" />;
  if (mode === "CONFLICT") return <Text accessibilityRole="alert">{process.env.EXPO_PUBLIC_ANDROID_QA_ROLE !== undefined
    ? "Cấu hình bản Android QA không hợp lệ."
    : process.env.EXPO_PUBLIC_HUB_LIVE === "1"
    ? "Chỉ bật một chế độ Hub live, Shop fixture hoặc Driver fixture."
    : "Tắt một trong hai cờ fixture Shop và Driver V2."}</Text>;
  return <DriverLoginRoute />;
}

function DriverLoginRoute() {
  const store = useDriverStore();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  return (
    <LoginScreen
      state={state}
      onLogin={(username, password) => void store.login(username, password)}
      onRestore={() => void store.restore()}
      onLogout={() => void store.logout()}
    />
  );
}
