import { useSyncExternalStore } from "react";
import { Redirect } from "expo-router";
import { Text } from "react-native";
import { fixtureMode } from "../features/fixture-mode";
import { LoginScreen } from "../driver-readonly/screens";
import { useDriverStore } from "../DriverContext";

export default function LoginRoute() {
  const mode = fixtureMode();
  if (mode === "SHOP") return <Redirect href="/shop/login" />;
  if (mode === "DRIVER_V2") return <Redirect href="/driver-v2" />;
  if (mode === "CONFLICT") return <Text accessibilityRole="alert">Tắt một trong hai cờ fixture Shop và Driver V2.</Text>;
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
