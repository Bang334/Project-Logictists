type Stop = {
  id: string; sequence: number; status: string; stopType: string; address?: string;
  arrivedAt: string | null; departedAt: string | null; locationId: string | null;
  plannedArrivalTime?: string | null; plannedDepartureTime?: string | null;
  gpsDeparture?: boolean; departureReadyAt?: string | null;
  tasks: readonly { id: string; action: string; package: { id: string } | null; actualQuantity: number | null; plannedQuantity: number }[];
};
type Snapshot = {
  stops: readonly Stop[];
  trip: { status: string; actualStartTime: string | null; plannedStartTime: string };
  assignment: { status: string; respondedAt?: string | null };
  readiness?: import("../hub-live/visit-readiness").Readiness;
  tracking: unknown;
};
export function settled(stop: Pick<Stop, "status" | "stopType" | "arrivedAt" | "departedAt">) {
  return stop.status === "COMPLETED" && Boolean(stop.stopType === "DEPOT_END" ? stop.arrivedAt : stop.departedAt);
}

export function operationalRoute<T extends { sequence: number; status: string; tasks?: readonly unknown[] }>(stops: readonly T[]) {
  return stops.filter(s => s.status !== "SKIPPED" || s.tasks?.length).sort((a, b) => a.sequence - b.sequence);
}

function describe(stop: Stop) {
  const packages = new Set(stop.tasks.flatMap(task => task.package ? [task.package.id] : []));
  return { ...stop, actions: [...new Set(stop.tasks.map(t => t.action))], packageCount: packages.size, pendingTasks: stop.tasks.filter(task =>
    task.actualQuantity !== task.plannedQuantity) };
}

// Mirror hub-execution.service arrival/departure guards. Never authorize a command here.
export function operationalTask({ stops, trip, assignment, tracking, readiness }: Snapshot, _serverNow?: string) {
  const route = operationalRoute(stops);
  const end = route.at(-1);
  const completed = route.map((stop, i) => {
    if (settled(stop)) return true;
    // Warehouse confirms departure at the end of the visit, after all its handovers.
    const next = route[i + 1];
    return stop.status === "COMPLETED" && Boolean(stop.arrivedAt && stop.locationId &&
      next?.arrivedAt && next.locationId === stop.locationId && stop.departedAt === next.departedAt) &&
      stop.tasks.every(task => task.actualQuantity === task.plannedQuantity);
  });
  const index = completed.indexOf(false);
  const closed = ["COMPLETED", "CANCELLED"].includes(trip.status);
  const current = !closed && index >= 0 ? describe(route[index]) : undefined;
  const next = current && route[index + 1] ? describe(route[index + 1]) : undefined;
  const finishCandidate = assignment.status === "ACCEPTED" && trip.status === "IN_PROGRESS" &&
    Boolean(trip.actualStartTime && index < 0 && end?.stopType === "DEPOT_END" && end.locationId);
  // A legacy single-stop arrival may only cover the start of a physical visit.
  let visitStart = index;
  while (visitStart > 0 && !route[visitStart - 1].departedAt &&
    route[visitStart - 1].locationId === current?.locationId) visitStart--;
  const partialVisit = Boolean(current?.arrivedAt && !current.departedAt && current.locationId &&
    next && next.locationId === current.locationId && next.status === "PENDING" &&
    !next.arrivedAt && !next.departedAt &&
    !(next.stopType === "DEPOT_END" && route[visitStart].stopType === "DEPOT_START"));
  const scheduledDeparture = !partialVisit && current?.status === "COMPLETED" && current.stopType !== "DEPOT_END" &&
    current.arrivedAt && !trip.actualStartTime ? trip.plannedStartTime : undefined;
  const gpsDeparture = current?.gpsDeparture === true;
  const readyAt = gpsDeparture && current ? route.find(stop => stop.locationId === current.locationId
    && stop.arrivedAt && !stop.departedAt && stop.departureReadyAt)?.departureReadyAt : undefined;
  const base = { readiness, current, next, partialVisit, scheduledDeparture, finishCandidate, gpsDeparture, departureReadyAt: readyAt, started: Boolean(trip.actualStartTime), sessionOpen: Boolean(tracking),
    completed: completed.filter(Boolean).length, total: route.length };
  function state<P extends string>(phase: P, actor: "DRIVER" | "WAREHOUSE" | "SERVER", missing: string) {
    return { ...base, phase, actor, missing };
  }
  if (closed) return state("CLOSED", "SERVER", "Chuyến đã kết thúc");
  if (assignment.status !== "ACCEPTED") return state("ASSIGNMENT", "SERVER", "Phân công chưa có hiệu lực");
  if (assignment.respondedAt === null && !tracking && readiness?.action)
    return state("NO_SESSION", "DRIVER", "Mở phiên thực hiện trước khi xác nhận tại kho");
  if (readiness) {
    if (readiness.canFinish) return state("FINISH_CHECK", "DRIVER", "Có thể hoàn thành chuyến");
    if (readiness.action === "arrive") return state("ARRIVE", "DRIVER", readiness.visit?.isFinal ? "Xác nhận đã đến điểm kết thúc" : "Xác nhận đến kho");
    if (readiness.action === "depart") return state("DEPART", "DRIVER", "Rời kho");
    switch (readiness.reasonCode) {
      case "HUB_HANDOFF_PENDING":
      case "HUB_CANCEL_UNLOAD_PENDING":
        return state("HANDOVER", "WAREHOUSE", readiness.reason);
      case "HUB_TRIP_DEPARTURE_TOO_EARLY":
        return state("TOO_EARLY", "SERVER", readiness.reason);
      case "HUB_GPS_DEPARTURE_REQUIRED":
        return state("DEPART", "SERVER", readyAt
          ? "Kho đã bàn giao · GPS tự ghi nhận khi xe rời kho"
          : "Rời kho tự động bằng GPS · Kiểm tra bàn giao và trạng thái GPS");
      default:
        return state("INCOMPLETE", "SERVER", readiness.reason);
    }
  }
  if (finishCandidate) return state("FINISH_CHECK", "DRIVER", "Có thể yêu cầu hoàn thành. Máy chủ kiểm tra hàng còn trên xe.");
  if (!tracking) return state("NO_SESSION", "DRIVER", "Chưa mở phiên thực hiện");
  if (!current || current.status === "SKIPPED" || (current.status === "COMPLETED" && !current.arrivedAt))
    return state("INCOMPLETE", "SERVER", "Chưa đủ xác nhận điểm dừng để hoàn thành");
  if (partialVisit) return state("RESUME_VISIT", "WAREHOUSE", "Chờ kho tiếp tục lượt ghé cho điểm " + next?.sequence);
  if (current.arrivedAt && current.pendingTasks.length) {
    const unloading = current.pendingTasks.some(t => t.action === "UNLOAD");
    return state("HANDOVER", "WAREHOUSE", unloading ? "Chờ kho xác nhận dỡ hàng" : "Chờ kho xác nhận xếp hàng");
  }
  if (current.status === "COMPLETED") {
    if (gpsDeparture) return state("DEPART", "SERVER", readyAt
      ? "Được phép rời kho · GPS sẽ tự ghi nhận"
      : "Đã bàn giao · Chờ đủ điều kiện rời kho");
    return state("DEPART", "WAREHOUSE", "Chờ kho xác nhận rời");
  }
  if (current.arrivedAt || current.status === "ARRIVED")
    return state("HANDOVER", "WAREHOUSE", "Chờ kho hoàn tất nhiệm vụ");
  const previous = route[index - 1];
  if (previous?.departedAt && previous.locationId && current.locationId && previous.locationId !== current.locationId)
    return state("TRANSIT", "DRIVER", "Đến điểm tiếp theo để kho xác nhận đến");
  return state("ARRIVE", "WAREHOUSE", "Chờ kho xác nhận đến");
}

export type OperationalTask = ReturnType<typeof operationalTask> & { route?: string };
export function taskHint(task: OperationalTask) {
  return [task.missing, task.current?.status === "COMPLETED" ? "" : cargoHint(task.current)].filter(Boolean).join(" · ");
}
export function cargoHint(stop: OperationalTask["current"]) {
  if (!stop?.tasks.length) return "";
  const actions = stop.actions.map(action => action === "LOAD" ? "Xếp" : "Dỡ");
  return actions.join("/") + " · " + (stop.tasks.every(t => t.package) ? stop.packageCount + " kiện" : stop.tasks.length + " nhiệm vụ");
}
