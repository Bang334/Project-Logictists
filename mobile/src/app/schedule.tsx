import { useSyncExternalStore } from "react";
import { useRouter } from "expo-router";
import { ScheduleScreen } from "../driver-readonly/screens";
import { useDriverStore } from "../DriverContext";

export default function ScheduleRoute() {
  const store = useDriverStore();
  const router = useRouter();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  return (
    <ScheduleScreen
      state={state}
      onPage={(page) => void store.loadList(page)}
      onOpen={(id) => router.push({ pathname: "/assignments/[id]", params: { id } })}
      onBack={() => router.canGoBack() ? router.back() : router.replace("/assignments")}
    />
  );
}
