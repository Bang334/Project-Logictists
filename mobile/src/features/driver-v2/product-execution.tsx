import { randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Text } from "react-native";
import { Action, Card, Screen, StatusLabels, styles } from "../../driver-readonly/ui";
import { stopStatusLabel, tripStatusLabel } from "../../driver-readonly/model";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { type LiveExecution, type createDriverHubAdapter } from "../hub-live/driver-adapter";
import { useLiveQuery, useOnlineCommand } from "../hub-live/live-controls";
import { LiveGps } from "../hub-live/live-gps";
import { LiveEvidence } from "../hub-live/live-evidence";
import type { HubSession } from "../hub-live/transport";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
type Detail = Awaited<ReturnType<Adapter["detail"]>>;
type Props = {
  tripId: string;
  read(id: string): Promise<{ detail: Detail; session: HubSession }>;
  adapter: Adapter;
  authority: string;
  isCurrent(session: HubSession): boolean;
  onError(error: unknown): void;
  onBack(): void;
};

function completed(detail: Detail) {
  return detail.trip.status === "COMPLETED" && detail.assignment.status === "ACCEPTED" &&
    Boolean(detail.assignment.completionEventId && detail.assignment.actualEndTime && detail.trip.actualEndTime &&
      Date.parse(detail.assignment.actualEndTime) === Date.parse(detail.trip.actualEndTime));
}

export function ProductTripExecution(props: Props) {
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  return <Screen title="Thực thi chuyến">
    <Action label="Quay lại" onPress={props.onBack} />
    {focused && <ExecutionContent {...props} />}
  </Screen>;
}

function ExecutionContent({ tripId, read, adapter, authority, isCurrent, onError }: Props) {
  const query = useLiveQuery(useCallback(() => read(tripId), [read, tripId]), onError);
  const { refresh } = query;
  const { detail, session } = query.data ?? {};
  const [renewed, setRenewed] = useState<LiveExecution>();
  const [targetId, setTargetId] = useState<string>();
  const start = useOnlineCommand(onError, refresh);
  const finish = useOnlineCommand(onError, refresh);
  const access = session?.user.grants.some(grant => grant.permissions.includes("driver.trips.execute"));
  const lease = detail?.tracking && (renewed?.id === detail.tracking.id &&
    Date.parse(renewed.expiresAt) > Date.parse(detail.tracking.expiresAt) ? renewed : detail.tracking);
  const targets = useMemo(() => detail?.stops.flatMap(stop => stop.tasks.flatMap(task =>
    task.package && task.allocation?.packageId === task.package.id ?
      [{ stopId: stop.id, taskId: task.id, packageId: task.package.id, allocationId: task.allocation.id,
        label: task.package.code + " · Điểm " + stop.sequence }] : []
  )) ?? [], [detail]);
  const target = targets.find(row => row.taskId === targetId);
  const incidents = useLiveQuery(useCallback(async () => {
    if (!session || !target || !lease) return [];
    return adapter.incidents(session, tripId);
  }, [adapter, lease, session, target, tripId]), onError);

  if (!detail || !session) return <Card>
    <ScreenMessage message={query.error ?? "Đang tải trạng thái chuyến…"} />
    {query.error && <Action label="Thử tải lại" onPress={refresh} />}
  </Card>;
  const accepted = detail.assignment.status === "ACCEPTED";
  const startable = !lease && accepted && access && ["DISPATCHED", "IN_PROGRESS"].includes(detail.trip.status);
  const verified = completed(detail);
  function startTrip(current: Detail, session: HubSession) {
    const key = randomUUID();
    start.start({ key, send: async () => {
      if (!isCurrent(session)) throw new Error("SESSION_CHANGED");
      await adapter.explicitStart(session, tripId, current.assignment.id, current.trip.version, current.assignment.version, key);
    } });
  }
  function finishTrip(current: Detail, session: HubSession) {
    const key = randomUUID();
    finish.start({ key, send: async () => {
      if (!isCurrent(session)) throw new Error("SESSION_CHANGED");
      await adapter.finish(session, tripId, current.trip.version, key);
      const confirmed = await read(tripId);
      if (confirmed.session !== session || !completed(confirmed.detail)) throw new Error("FINISH_NOT_DURABLE");
    } });
  }
  return <>
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>{detail.trip.tripNumber}</Text>
      {detail.trip.status === "DISPATCHED" || detail.trip.status === "IN_PROGRESS" || detail.trip.status === "COMPLETED"
        ? <StatusLabels assignmentStatus={detail.assignment.status} tripStatus={detail.trip.status} />
        : <Text style={styles.meta}>{tripStatusLabel(detail.trip.status)}</Text>}
      <Text style={styles.body}>{verified ? "Máy chủ đã xác nhận hoàn thành chuyến." :
        detail.trip.status === "DISPATCHED" && lease ? "Đã mở phiên theo dõi. Chờ kho xác nhận rời." :
        "Kho phụ trách nhận, xếp, dỡ hàng và xác nhận rời kho."}</Text>
      {startable && <Action label="Bắt đầu phiên thực hiện" onPress={() => startTrip(detail, session)} disabled={start.locked} primary />}
      {start.state.phase === "UNCERTAIN" && <Action label="Đối soát lệnh bắt đầu" onPress={start.retry} />}
      {start.state.message && start.state.phase !== "CONFIRMED" && <ScreenMessage message={start.state.message} />}
      <Action label="Tải lại trạng thái chuyến" onPress={refresh} disabled={start.locked || finish.locked} />
    </Card>
    {detail.stops.map(stop => <Card key={stop.id}>
      <Text style={styles.heading}>{stop.sequence}. {stop.address ?? "Điểm dừng"}</Text>
      <Text style={styles.meta}>{stopStatusLabel(stop.status)}</Text>
      {stop.tasks.map(task => <Text key={task.id} style={styles.meta}>
        {task.action === "LOAD" ? "Xếp" : "Dỡ"} · {task.package?.code ?? "Kiện hàng"} · {task.actualQuantity ?? "Chưa ghi nhận"}/{task.plannedQuantity}
      </Text>)}
    </Card>)}
    {lease && !finish.locked && <>
      <LiveGps key={lease.id} api={adapter} authority={authority} session={session} execution={lease} assignmentVersion={detail.assignment.version}
        isCurrent={isCurrent} onError={onError} onExpired={refresh} onRenew={setRenewed} />
      <Card>
        <Text accessibilityRole="header" style={styles.heading}>Ảnh và sự cố theo kiện</Text>
        {target ? <Action label="Chọn kiện khác" onPress={() => setTargetId(undefined)} /> :
          targets.map(item => <Action key={item.taskId} label={item.label} onPress={() => setTargetId(item.taskId)} />)}
      </Card>
      {target && incidents.data && <LiveEvidence key={lease.id + "/" + target.taskId} api={adapter} authority={authority}
        session={session} execution={lease} target={target}
        versions={{ expectedTripVersion: detail.trip.version, expectedAssignmentVersion: detail.assignment.version }}
        incidentVersion={incidents.data.find(row => row.stopId === target.stopId && row.packageId === target.packageId)?.version ?? 0}
        isCurrent={isCurrent} onError={onError} onIncident={incidents.refresh} />}
      {target && incidents.error && <Card><ScreenMessage message={incidents.error} />
        <Action label="Thử tải lại kiện" onPress={incidents.refresh} /></Card>}
    </>}
    {accepted && access && detail.trip.status === "IN_PROGRESS" && <Card>
      <Action label="Hoàn thành chuyến" disabled={finish.locked} primary onPress={() => finishTrip(detail, session)} />
      {finish.state.phase === "UNCERTAIN" && <Action label="Đối soát yêu cầu hoàn thành" onPress={finish.retry} />}
      {finish.state.message && finish.state.phase !== "CONFIRMED" && <ScreenMessage message={finish.state.message} />}
    </Card>}
  </>;
}
