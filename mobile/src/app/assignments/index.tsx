import { useCallback, useSyncExternalStore } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import { HomeScreen } from "../../driver-readonly/screens";
import { useDriverStore } from "../../DriverContext";

export default function AssignmentsRoute() {
  const store = useDriverStore();
  const router = useRouter();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  useFocusEffect(useCallback(() => {
    const { detail, loadingDetail } = store.snapshot();
    if (detail || loadingDetail) store.back();
  }, [store]));

  return (
    <HomeScreen
      state={state}
      onPage={(page) => void store.loadList(page)}
      onOpen={(id) => router.push({ pathname: "/assignments/[id]", params: { id } })}
      onSchedule={() => router.push("/schedule")}
      onAccount={() => router.push("/account")}
      onLogout={() => void store.logout()}
    />
  );
}
