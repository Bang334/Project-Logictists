import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { OverviewScreen } from "../../driver-readonly/screens";
import { FullScreenLoader } from "../../shared/components/FullScreenLoader";
import { DriverApp } from "../../DriverApp";
import { useDriverStore } from "../../DriverContext";

export default function AssignmentRoute() {
  const store = useDriverStore();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const [executionId, setExecutionId] = useState<string | null>(null);
  const ready = !!state.profile && !state.restoring;
  useEffect(() => {
    if (ready && id) void store.open(id);
  }, [id, ready, store]);

  function backToList() {
    store.back();
    if (router.canGoBack()) router.back();
    else router.replace("/assignments");
  }

  if (!ready) return <FullScreenLoader />;
  if (id && executionId === id && (!state.detail || state.detail.id === id)) {
    return <DriverApp store={store} manageSession={false} onBack={backToList} />;
  }
  return (
    <OverviewScreen
      detail={state.detail?.id === id ? state.detail : null}
      loading={state.loadingDetail}
      error={id ? state.error : "Thiếu mã phân công."}
      onBack={backToList}
      onRetry={() => { if (id) void store.open(id); }}
      onExecution={() => setExecutionId(id)}
    />
  );
}
