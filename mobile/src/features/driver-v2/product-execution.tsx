import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { Text } from "react-native";
import { Action, Card, Screen, StatusLabels, styles } from "../../driver-readonly/ui";
import { stopStatusLabel, tripStatusLabel } from "../../driver-readonly/model";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { type LiveExecution, type createDriverHubAdapter } from "../hub-live/driver-adapter";
import { liveError, useLiveQuery } from "../hub-live/live-controls";
import { executionWire, sendLiveExecution, type ExecutionKind } from "../hub-live/execution-recovery";
import type { CommandScope, LiveCommandStore } from "../hub-live/command-journal";
import { LiveGps } from "../hub-live/live-gps";
import { LiveEvidence } from "../hub-live/live-evidence";
import { HubHttpError, type HubSession } from "../hub-live/transport";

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
  onMap?(): void;
  openJournal(kind: ExecutionKind): Promise<LiveCommandStore>;
};

function completed(detail: Detail) {
  return detail.trip.status === "COMPLETED" && detail.assignment.status === "ACCEPTED" &&
    Boolean(detail.assignment.completionEventId && detail.assignment.actualEndTime && detail.trip.actualEndTime &&
      Date.parse(detail.assignment.actualEndTime) === Date.parse(detail.trip.actualEndTime));
}

export function ProductTripExecution(props: Props) {
  const [opened, setOpened] = useState(false);
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setOpened(true); setFocused(true); return () => setFocused(false); }, []));
  return <Screen title="Thực thi chuyến">
    <Action label="Quay lại" onPress={props.onBack} />
    {opened && <ExecutionContent {...props} focused={focused} />}
  </Screen>;
}

function ExecutionContent({ tripId, read, adapter, authority, isCurrent, onError, onMap, openJournal, focused }: Props & { focused: boolean }) {
  const query = useLiveQuery(useCallback(() => read(tripId), [read, tripId]), onError);
  const { refresh } = query;
  const { detail, session } = query.data ?? {};
  const [renewed, setRenewed] = useState<LiveExecution>();
  const [targetId, setTargetId] = useState<string>();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState<ExecutionKind>();
  const [feedback, setFeedback] = useState<{ kind: ExecutionKind; message: string }>();
  const access = session?.user.grants.some(grant => grant.permissions.includes("driver.trips.execute"));
  const scope = useMemo<CommandScope | undefined>(() => access && detail && session ? ({ authority, ownerId: session.user.id,
    driverId: detail.assignment.driverId, tripId, assignmentId: detail.assignment.id }) : undefined, [access, authority, detail, session, tripId]);
  const journal = useLiveQuery(useCallback(async () => {
    if (!scope) return {};
    const START = await (await openJournal("START")).pending(scope);
    const FINISH = await (await openJournal("FINISH")).pending(scope);
    return { START, FINISH };
  }, [openJournal, scope]), onError);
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
  async function execute(kind: ExecutionKind, owner: HubSession, current: Detail, retry: boolean) {
    if (!scope || inFlight.current || !isCurrent(owner) || !focused) return;
    inFlight.current = true;
    setBusy(kind);
    setFeedback(undefined);
    try {
      const store = await openJournal(kind);
      const pending = await store.pending(scope);
      if (Boolean(pending) !== retry) throw new Error("LIVE_COMMAND_REVIEW_REQUIRED");
      const fingerprint = (value: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value);
      const authBinding = kind === "START" ? await fingerprint(owner.accessToken) : null;
      const wire = pending ?? executionWire(scope, { kind, key: randomUUID(), executionId: kind === "FINISH" ? lease?.id ?? null : null,
        authBinding, expectedTripVersion: current.trip.version, expectedAssignmentVersion: current.assignment.version });
      await sendLiveExecution(scope, wire, { store, kind, authBinding, fingerprint, now: Date.now, isCurrent: () => isCurrent(owner),
        async verifyCurrent() {
          const fresh = await read(tripId);
          if (fresh.session !== owner || fresh.detail.assignment.id !== scope.assignmentId ||
              fresh.detail.assignment.driverId !== scope.driverId) throw new HubHttpError(403, "WRONG_DRIVER_SCOPE");
          return { expectedTripVersion: fresh.detail.trip.version, expectedAssignmentVersion: fresh.detail.assignment.version };
        },
        async request(command) {
          if (command.kind === "START") return adapter.explicitStart(owner, tripId, scope.assignmentId, command.expectedTripVersion,
            command.expectedAssignmentVersion, command.key);
          await adapter.finish(owner, tripId, command.expectedTripVersion, command.key);
          const confirmed = await read(tripId);
          if (confirmed.session !== owner || confirmed.detail.assignment.id !== scope.assignmentId ||
              !completed(confirmed.detail)) throw new Error("FINISH_NOT_DURABLE");
          return { completionEventId: confirmed.detail.assignment.completionEventId, actualEndTime: confirmed.detail.trip.actualEndTime };
        },
      });
      if (isCurrent(owner)) refresh();
    } catch (error) {
      if (isCurrent(owner)) {
        onError(error);
        setFeedback({ kind, message: liveError(error) });
        if (error instanceof HubHttpError && error.code === "VERSION_CONFLICT") refresh();
      }
    } finally {
      inFlight.current = false;
      if (isCurrent(owner)) { setBusy(undefined); journal.refresh(); }
    }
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
      {access && journal.error && <><ScreenMessage message="Chưa đọc được nhật ký thao tác trên thiết bị." />
        <Action label="Thử đọc lại nhật ký" onPress={journal.refresh} /></>}
      {startable && journal.data && !journal.data.START && !journal.data.FINISH && <Action label="Bắt đầu phiên thực hiện"
        onPress={() => void execute("START", session, detail, false)} disabled={Boolean(busy)} primary />}
      {!verified && journal.data?.START && <Action label="Đối soát lệnh bắt đầu" disabled={Boolean(busy)}
        onPress={() => void execute("START", session, detail, true)} />}
      {feedback?.kind === "START" && <ScreenMessage message={feedback.message} />}
      <Action label="Tải lại trạng thái chuyến" onPress={refresh} disabled={Boolean(busy)} />
      {onMap && <Action label="Bản đồ chuyến" onPress={onMap} />}
    </Card>
    {detail.stops.map(stop => <Card key={stop.id}>
      <Text style={styles.heading}>{stop.sequence}. {stop.address ?? "Điểm dừng"}</Text>
      <Text style={styles.meta}>{stopStatusLabel(stop.status)}</Text>
      {stop.tasks.map(task => <Text key={task.id} style={styles.meta}>
        {task.action === "LOAD" ? "Xếp" : "Dỡ"} · {task.package?.code ?? "Kiện hàng"} · {task.actualQuantity ?? "Chưa ghi nhận"}/{task.plannedQuantity}
      </Text>)}
    </Card>)}
    {lease && busy !== "FINISH" && !journal.data?.FINISH && <>
      <LiveGps key={lease.id} allowBackground api={adapter} authority={authority} session={session} execution={lease} assignmentVersion={detail.assignment.version}
        isCurrent={isCurrent} onError={onError} onExpired={refresh} onRenew={setRenewed} />
      <Card>
        <Text accessibilityRole="header" style={styles.heading}>Ảnh và sự cố theo kiện</Text>
        {target ? <Action label="Chọn kiện khác" onPress={() => setTargetId(undefined)} /> :
          targets.map(item => <Action key={item.taskId} label={item.label} onPress={() => setTargetId(item.taskId)} />)}
      </Card>
      {focused && target && incidents.data && <LiveEvidence key={lease.id + "/" + target.taskId} api={adapter} authority={authority}
        session={session} execution={lease} target={target}
        versions={{ expectedTripVersion: detail.trip.version, expectedAssignmentVersion: detail.assignment.version }}
        incidentVersion={incidents.data.find(row => row.stopId === target.stopId && row.packageId === target.packageId)?.version ?? 0}
        isCurrent={isCurrent} onError={onError} onIncident={incidents.refresh} />}
      {target && incidents.error && <Card><ScreenMessage message={incidents.error} />
        <Action label="Thử tải lại kiện" onPress={incidents.refresh} /></Card>}
    </>}
    {accepted && access && (detail.trip.status === "IN_PROGRESS" || journal.data?.FINISH) && <Card>
      {journal.data?.FINISH ? <Action label="Đối soát yêu cầu hoàn thành" disabled={Boolean(busy)}
        onPress={() => void execute("FINISH", session, detail, true)} /> : journal.data &&
        <Action label="Hoàn thành chuyến" disabled={Boolean(busy)} primary onPress={() => void execute("FINISH", session, detail, false)} />}
      {feedback?.kind === "FINISH" && <ScreenMessage message={feedback.message} />}
    </Card>}
  </>;
}
