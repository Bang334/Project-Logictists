import { useCallback, useState } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Action, Card, Screen } from "../../../driver-readonly/ui";
import { LoadingPlanScreen, LoadingPlanViewer } from "../../../features/driver-v2/loading-plan/screens";
import type { LoadingPlan } from "../../../features/driver-v2/loading-plan/model";
import { useDriverProduct } from "../../../features/driver-v2/product-read";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";

export default function LoadingPlanRoute() {
  const product = useDriverProduct();
  return product ? <ProductPlan read={product.readPlan} /> : <LoadingPlanScreen />;
}

function ProductPlan({ read }: { read: (id: string) => Promise<LoadingPlan | null> }) {
  const { id, sequence } = useLocalSearchParams();
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ id: string; attempt: number; plan?: LoadingPlan; message?: string }>();
  useFocusEffect(useCallback(() => {
    if (typeof id !== "string") return;
    let current = true;
    setResult(undefined);
    void read(id).then(plan => {
      if (current) setResult(plan ? { id, attempt, plan } : { id, attempt, message: "Chưa có kế hoạch xếp hàng đã phát hành." });
    }, () => {
      if (current) setResult({ id, attempt, message: "Chưa thể xác minh kế hoạch xếp hàng." });
    });
    return () => { current = false; };
  }, [attempt, id, read]));
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");
  const active = result?.id === id && result?.attempt === attempt ? result : undefined;
  if (active?.plan) return <LoadingPlanViewer initialSequence={Number(sequence)}
    key={active.plan.id + ":" + active.plan.revision + ":" + active.plan.publishedVersion} plan={active.plan} back={back}
    refresh={() => setAttempt(n => n + 1)} live />;
  return <Screen title="Kế hoạch xếp hàng">
    <Action label="Quay lại" onPress={back} />
    <Card><ScreenMessage message={typeof id !== "string" ? "Thiếu thông tin chuyến." :
      active?.message ?? "Đang tải kế hoạch…"} /></Card>
    {active?.message && <Action label="Thử tải lại" onPress={() => setAttempt(n => n + 1)} />}
  </Screen>;
}
