import { useSyncExternalStore } from "react";
import { useRouter } from "expo-router";
import { AccountScreen } from "../driver-readonly/screens";
import { useDriverStore } from "../DriverContext";

export default function AccountRoute() {
  const store = useDriverStore();
  const router = useRouter();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  return (
    <AccountScreen
      state={state}
      onBack={() => router.canGoBack() ? router.back() : router.replace("/assignments")}
      onLogout={() => void store.logout()}
    />
  );
}
