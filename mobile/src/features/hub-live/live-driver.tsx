import { evidenceTargets } from "../driver-v2/evidence-choices";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Text } from "react-native";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { ShopButton, ShopCard, styles } from "../shop/shop-ui";
import { assignmentWire, createDriverHubAdapter, driverLifecycle, type LiveExecution } from "./driver-adapter";
import { LiveField, LivePage, QueryState, useLiveQuery, useOnlineCommand } from "./live-controls";
import { HubHttpError, type HubSession, type HubTransport } from "./transport";

import type { CommandScope, LiveCommandRow } from "./command-journal";
import { sendLiveAssignment } from "./assignment-recovery";
import { LiveGps } from "./live-gps";
import { LiveEvidence } from "./live-evidence";

interface LiveProps { transport: HubTransport; session: HubSession; onError(error: unknown): void; account: ReactNode; isCurrent(session: HubSession): boolean }
type Adapter = ReturnType<typeof createDriverHubAdapter>;
type Detail = Awaited<ReturnType<Adapter["detail"]>>;

export function LiveDriver({transport, session, onError, account, isCurrent}: LiveProps) {
  const api = useMemo(() => createDriverHubAdapter(transport), [transport]);
  const [view, setView] = useState<"HOME" | "SCHEDULE" | "ACCOUNT">("HOME");
  const [offset, setOffset] = useState(0);
  const [selected, select] = useState<{tripId: string; driverId: string}>();
  const query = useLiveQuery(useCallback(() => api.list(session, offset), [api, session, offset]), onError);
  if (selected) return <LiveAssignment key={selected.tripId} api={api} session={session} transport={transport} isCurrent={isCurrent} {...selected}
    onError={onError} onBack={() => { select(undefined); query.refresh(); }} />;
  return <LivePage title={view === "ACCOUNT" ? "Tài khoản tài xế" : view === "SCHEDULE" ? "Lịch phân công" : "Công việc tài xế"}>
    <ShopButton label="Trang chủ" onPress={() => { setView("HOME"); setOffset(0); }} />
    <ShopButton label="Lịch phân công" onPress={() => setView("SCHEDULE")} />
    <ShopButton label="Tài khoản" onPress={() => setView("ACCOUNT")} />
    {view === "ACCOUNT" ? account : <QueryState query={query}>{data => <>
      <Text style={styles.heading}>{data.driver.fullName}</Text>
      {!data.items.length && <Text>Không có phân công trong trang này.</Text>}
      {data.items.map(({trip, assignment}) => <ShopCard key={trip.id}>
        <Text style={styles.heading}>{trip.tripNumber}</Text>
        <Text>{view === "SCHEDULE" ? new Date(trip.plannedStartTime).toLocaleString("vi-VN") : assignment.status}</Text>
        <ShopButton label={"Mở " + trip.tripNumber} onPress={() => select({ tripId: trip.id, driverId: data.driver.id })} />
      </ShopCard>)}
      {offset > 0 && <ShopButton label="Trang trước" onPress={() => setOffset(Math.max(0, offset - 25))} />}
      {data.nextOffset !== null && <ShopButton label="Trang tiếp" onPress={() => setOffset(data.nextOffset!)} />}
    </>}</QueryState>}
  </LivePage>;
}

function confirmedCompletion(detail: Detail) {
  return detail.trip.status === "COMPLETED" && detail.assignment.status === "ACCEPTED" &&
    Boolean(detail.assignment.completionEventId && detail.trip.actualEndTime && detail.assignment.actualEndTime &&
      Date.parse(detail.trip.actualEndTime) === Date.parse(detail.assignment.actualEndTime));
}

const labels: Record<ReturnType<typeof driverLifecycle>, string> = {
  AWAITING_ASSIGNMENT_RESPONSE: "Chờ phản hồi phân công", ACCEPTED_NOT_STARTED: "Đã nhận, chưa Start",
  AWAITING_WAREHOUSE_DEPART: "Chờ kho xác nhận rời", IN_PROGRESS: "Xe đã rời kho nguồn",
  AWAITING_WAREHOUSE_ACCEPTANCE: "Chờ kho xác nhận bàn giao", FINISH_PENDING: "Chờ xác nhận hoàn thành",
  COMPLETE_CONFIRMED: "Đã xác nhận hoàn thành", CANCELLED: "Đã hủy",
  ASSIGNMENT_REJECTED: "Đã từ chối phân công", UNKNOWN: "Chưa xác minh được trạng thái",
};

export function LiveAssignment({api, transport, session, tripId, driverId, onError, onBack, isCurrent}: {
  api: Adapter; transport: HubTransport; session: HubSession; tripId: string; driverId: string;
  onError(error: unknown): void; onBack(): void; isCurrent(session: HubSession): boolean;
}) {
  const query = useLiveQuery(useCallback(() => api.detail(session, tripId, driverId), [api, session, tripId, driverId]), onError);
  const incidents = useLiveQuery(useCallback(() => api.incidents(session, tripId), [api, session, tripId]), onError);
  const leaseId = query.data?.tracking?.id;
  const permissions = useLiveQuery(useCallback(async()=>leaseId ? api.proofReadiness(session,tripId) : null,[leaseId,api,session,tripId]),onError);
  const assignmentId = query.data?.assignment.id;
  const scope = useMemo((): CommandScope | null => assignmentId
    ? { authority: transport.authority, ownerId: session.user.id, driverId, tripId, assignmentId }
    : null, [transport.authority, session.user.id, driverId, tripId, assignmentId]);
  const recovery = useLiveQuery(useCallback(async () => {
    if (!scope) return null;
    const { liveCommandStore } = await import("./native-command-journal");
    return (await (await liveCommandStore()).pending(scope)) ?? null;
  }, [scope]), onError);
  const action = useOnlineCommand(onError, () => { query.refresh(); recovery.refresh(); });
  async function send(command: ReturnType<typeof assignmentWire> | LiveCommandRow) {
    if (!scope) throw new Error("WRONG_LIVE_COMMAND_SCOPE");
    const { liveCommandStore } = await import("./native-command-journal");
    try {
      return await sendLiveAssignment(scope, command, {
        store: await liveCommandStore(),
        fingerprint: bytes => digestStringAsync(CryptoDigestAlgorithm.SHA256, bytes),
        async verifyCurrent(current) {
          await transport.profile(session);
          const fresh = await api.detail(session, current.tripId, current.driverId);
          if (fresh.assignment.id !== current.assignmentId) throw new Error("WRONG_LIVE_COMMAND_SCOPE");
          return { expectedTripVersion: fresh.trip.version, expectedAssignmentVersion: fresh.assignment.version };
        },
        request: wire => api.respond(session, wire),
        isCurrent: () => isCurrent(session),
        now: Date.now,
      });
    } finally { if (isCurrent(session)) recovery.refresh(); }
  }
  const [reason, setReason] = useState("");
  const [starting, setStarting] = useState(false);
  const [startNotice, setStartNotice] = useState<string>();
  const [renewed, setRenewed] = useState<LiveExecution>();
  const [purpose, setPurpose] = useState<"PHOTO"|"INCIDENT">("PHOTO");
  const [pickedTask, pickTask] = useState<string>();
  const startRequest = useRef<{ assignmentId: string; tripVersion: number; assignmentVersion: number; key: string } | null>(null);
  const finishAction = useOnlineCommand(onError, query.refresh);
  async function start(detail: Detail) {
    if (starting) return;
    setStarting(true);
    setStartNotice(undefined);
    const request = startRequest.current ??= { assignmentId: detail.assignment.id, tripVersion: detail.trip.version,
      assignmentVersion: detail.assignment.version, key: randomUUID() };
    try {
      await api.explicitStart(session, tripId, request.assignmentId, request.tripVersion, request.assignmentVersion, request.key);
      startRequest.current = null;
      if (isCurrent(session)) query.refresh();
    } catch (failure) {
      if (!isCurrent(session)) return;
      onError(failure);
      setStartNotice(failure instanceof HubHttpError && failure.code === "TRACKING_SESSION_STORAGE_REQUIRED"
        ? "Máy chủ chưa lưu được phiên thực hiện. GPS chưa được bật."
        : "Máy chủ chưa xác nhận phiên thực hiện. GPS chưa được bật.");
      if (failure instanceof HubHttpError && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status)) {
        startRequest.current = null;
      }
      if (failure instanceof HubHttpError && failure.status === 409) query.refresh();
    } finally { setStarting(false); }
  }
  function respond(detail: Detail, decision: "ACCEPT" | "REJECT") {
    const wire = assignmentWire({ ownerId: session.user.id, driverId, tripId, assignmentId: detail.assignment.id,
      expectedAssignmentVersion: detail.assignment.version, expectedTripVersion: detail.trip.version,
      decision, key: randomUUID(), ...(decision === "REJECT" ? {reason: reason.trim()} : {}) });
    action.start({ key: wire.key, send: () => send(wire) });
  }
  return <LivePage title="Chi tiết phân công">
    <ShopButton label="Về danh sách" disabled={action.state.phase === "SENDING" || finishAction.state.phase === "SENDING" || starting} onPress={onBack} />
    {action.state.message && <Text accessibilityRole="alert">{action.state.message}</Text>}
    {action.conflicts.map(key => <Text key={key} style={styles.meta}>Mã thao tác cần đối soát {key}</Text>)}
    {action.state.phase === "UNCERTAIN" && <ShopButton label="Thử lại cùng thao tác" onPress={action.retry} />}
    {recovery.error && <Text accessibilityRole="alert">Không đọc được nhật ký thao tác Hub trên thiết bị.</Text>}
    {recovery.data && !action.locked && <ShopButton label="Đối soát và gửi lại thao tác gốc"
      onPress={() => { const row = recovery.data; if (row) action.start({ key: row.key, send: () => send(row) }); }} />}
    {startNotice && <Text accessibilityRole="alert">{startNotice}</Text>}
    {finishAction.state.phase !== "CONFIRMED" && finishAction.state.message && <Text accessibilityRole="alert">{finishAction.state.message}</Text>}
    {finishAction.state.phase === "UNCERTAIN" && <ShopButton label="Đối soát yêu cầu hoàn thành" onPress={finishAction.retry} />}
    <QueryState query={query}>{detail => {
      const lease = detail.tracking && renewed?.id === detail.tracking.id && Date.parse(renewed.expiresAt) > Date.parse(detail.tracking.expiresAt)
        ? renewed : detail.tracking;
      const targets = evidenceTargets(detail, permissions.error ? undefined : permissions.data ?? undefined);
      const target = targets.find(row => row.taskId === pickedTask);
      return <>
      <Board detail={detail} locked={action.locked || starting || recovery.loading || Boolean(recovery.data || recovery.error)} reason={reason}
        onReason={setReason} onRespond={decision => respond(detail, decision)} onStart={() => void start(detail)} startLocked={action.locked || starting} />
      {lease && !finishAction.locked && <>
        <LiveGps key={lease.id} api={api} authority={transport.authority} session={session} execution={lease}
          assignmentVersion={detail.assignment.version} isCurrent={isCurrent} onError={onError} onExpired={query.refresh} onRenew={setRenewed} />
        {target ? <>
          <ShopButton label="Đổi kiện hàng" onPress={() => pickTask(undefined)} />
          <ShopButton label={purpose==="PHOTO" ? "Báo kiện hư hỏng" : "Ảnh bàn giao"} onPress={()=>setPurpose(purpose==="PHOTO" ? "INCIDENT":"PHOTO")} />
          {["DISPATCHED","IN_PROGRESS"].includes(detail.trip.status) && <LiveEvidence section={purpose} key={lease.id + "/" + target.taskId + purpose} api={api} authority={transport.authority} session={session} execution={lease}
            refreshRights={permissions.refreshInBackground} target={target} driverId={detail.assignment.driverId} versions={{ expectedTripVersion: permissions.data?.expectedTripVersion ?? detail.trip.version, expectedAssignmentVersion: permissions.data?.expectedAssignmentVersion ?? detail.assignment.version }}
            incidentVersion={incidents.data?.find(row => row.stopId === target.stopId && row.packageId === target.packageId)?.version ?? 0}
            isCurrent={isCurrent} onError={onError} onIncident={incidents.refresh} />}
        </> : targets.map(row => <ShopButton key={row.taskId} label={"Ảnh và sự cố · " + row.label} onPress={() => pickTask(row.taskId)} />)}
      </>}
      <ShopButton label="Tải trạng thái chuyến" onPress={query.refresh} />
      {detail.trip.status === "IN_PROGRESS" && detail.assignment.status === "ACCEPTED" && <ShopButton label="Hoàn thành chuyến"
        disabled={finishAction.locked || starting} onPress={() => {
          const key = randomUUID();
          finishAction.start({ key, send: () => api.finish(session, tripId, detail.trip.version, key) });
        }} />}
      </>;
    }}</QueryState>
    <Text style={styles.heading}>Sự cố kiện hàng</Text>
    <QueryState query={incidents}>{rows => rows.length ? rows.map(row => <ShopCard key={row.id}>
      <Text>{row.packageId} · {row.kind} · {row.status}</Text>
    </ShopCard>) : <Text>Chưa có sự cố kiện hàng.</Text>}</QueryState>
  </LivePage>;
}

function Board({detail, locked, reason, onReason, onRespond, onStart, startLocked}: {
  detail: Detail; locked: boolean; startLocked: boolean; reason: string; onReason(value: string): void; onRespond(decision: "ACCEPT" | "REJECT"): void; onStart(): void;
}) {
  const { trip, assignment, stops } = detail;
  const pending = stops.some(stop => stop.tasks.some(task => {
    const packageId = task.package?.id ?? task.allocation?.packageId;
    return task.action === "UNLOAD" && packageId && !stop.warehouseReceipts.some(receipt =>
      receipt.items.some(item => item.packageId === packageId && item.result === "RECEIVED"));
  }));
  const state = driverLifecycle({ assignment: assignment.status, tripStatus: trip.status,
    authorizedTracking: detail.tracking !== null, warehouseAcceptancePending: pending, finishPending: false, authoritativeCompletion: confirmedCompletion(detail) });
  return <>
    <ShopCard><Text style={styles.heading}>{trip.tripNumber}</Text><Text>{
      state === "AWAITING_WAREHOUSE_DEPART" && detail.stops.some(stop => stop.gpsDeparture)
        ? detail.stops.some(stop => stop.departureReadyAt && !stop.departedAt)
          ? "Được phép rời kho · GPS sẽ tự ghi nhận"
          : "Chờ hoàn tất bàn giao và đủ điều kiện rời kho"
        : labels[state]
    }</Text>
      <Text>Phiên bản chuyến {trip.version} · Phân công {assignment.version}</Text>
      {assignment.status === "ASSIGNED" && trip.status === "DISPATCHED" && <>
        <ShopButton label="Nhận chuyến" disabled={locked} primary onPress={() => onRespond("ACCEPT")} />
        {!locked && <LiveField label="Lý do từ chối" value={reason} onChange={onReason} />}
        <ShopButton label="Từ chối chuyến" disabled={locked || !reason.trim() || reason.trim().length > 1000} onPress={() => onRespond("REJECT")} />
      </>}
      {assignment.status === "ACCEPTED" && ["DISPATCHED", "IN_PROGRESS"].includes(trip.status) && !detail.tracking &&
        <ShopButton label="Bắt đầu phiên thực hiện" disabled={startLocked} onPress={onStart} />}
    </ShopCard>
    {stops.map(stop => <ShopCard key={stop.id}>
      <Text style={styles.heading}>Điểm {stop.sequence} · {stop.stopType}</Text>
      <Text>{stop.departedAt ? "Kho đã ghi nhận rời điểm" : stop.status}</Text>
      {stop.tasks.map(task => <Text key={task.id}>{task.action} · {task.package?.code ?? "Chưa có mã kiện"} · {task.actualQuantity ?? "—"}/{task.plannedQuantity}</Text>)}
      {stop.warehouseReceipts.map(receipt => <Text key={receipt.id}>Kho xác nhận {new Date(receipt.receivedAt).toLocaleString("vi-VN")} · {receipt.items.length} kiện</Text>)}
    </ShopCard>)}
  </>;
}
