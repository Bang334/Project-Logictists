import { useEffect, useState } from "react";
import { FixtureError } from "../repository";
import { useDriverV2Session } from "../session";
import { LoadingPlanError, type LoadingPlan } from "./model";

interface State {
  plan?: LoadingPlan;
  message?: string;
  retry?: boolean;
}
export function useLoadingPlan(assignmentId: string | undefined, tripId?: string, versionKey?: string) {
  const { session, repository, isCurrent } = useDriverV2Session();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; state: State }>();
  const key = JSON.stringify([session?.generation, assignmentId, tripId, versionKey, attempt]);
  useEffect(() => {
    if (!session || !assignmentId) return;
    let live = true;
    const update = (state: State) => {
      if (live && isCurrent(session)) setResult({ key, state });
    };
    void repository.readLoadingPlan(session, assignmentId, { tripId, refresh: attempt > 0 }).then(plan => {
      update(plan ? { plan } : { message: "Không có dữ liệu kế hoạch xếp hàng." });
    }, error => {
      if (error instanceof LoadingPlanError) {
        update({ message: error.code === "STALE" ? "Kế hoạch đã thay đổi." :
          error.code === "INVALID" ? "Kế hoạch có dữ liệu hình học hoặc bước không hợp lệ." :
            "Không có quyền xem kế hoạch.", retry: error.code !== "UNAVAILABLE" });
      } else if (error instanceof FixtureError) {
        update({ message: "Không có quyền xem kế hoạch." });
      } else {
        update({ message: "Chưa thể tải kế hoạch.", retry: true });
      }
    });
    return () => { live = false; };
  }, [assignmentId, attempt, isCurrent, key, repository, session, tripId]);
  const state = !assignmentId ? { message: "Không có quyền xem kế hoạch." } :
    result?.key === key ? result.state : undefined;
  return { state, refresh: () => setAttempt(value => value + 1) };
}
