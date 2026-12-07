import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text } from "react-native";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { ShopButton, ShopCard, styles } from "../shop/shop-ui";
import { assignmentWire, createDriverHubAdapter, driverLifecycle } from "./driver-adapter";
import { LiveField, LivePage, QueryState, useLiveQuery, useOnlineCommand } from "./live-controls";
import { HubHttpError, type HubSession, type HubTransport } from "./transport";

import type { CommandScope, LiveCommandRow } from "./command-journal";
import { sendLiveAssignment } from "./assignment-recovery";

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
  async function start(detail: Detail) {
    setStarting(true);
    setStartNotice(undefined);
    try {
      await api.explicitStart(session, tripId, detail.assignment.id, detail.trip.version, detail.assignment.version, randomUUID());
    } catch (failure) {
      onError(failure);
      setStartNotice(failure instanceof HubHttpError && failure.code === "TRACKING_SESSION_STORAGE_REQUIRED"
        ? "Máy chủ chưa lưu được phiên thực hiện. GPS chưa được bật."
        : "Máy chủ chưa xác nhận phiên thực hiện. GPS chưa được bật.");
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
    <ShopButton label="Về danh sách" disabled={action.state.phase === "SENDING" || starting} onPress={onBack} />
    {action.state.message && <Text accessibilityRole="alert">{action.state.message}</Text>}
    {action.conflicts.map(key => <Text key={key} style={styles.meta}>Mã thao tác cần đối soát {key}</Text>)}
    {action.state.phase === "UNCERTAIN" && <ShopButton label="Thử lại cùng thao tác" onPress={action.retry} />}
    {recovery.error && <Text accessibilityRole="alert">Không đọc được nhật ký thao tác Hub trên thiết bị.</Text>}
    {recovery.data && !action.locked && <ShopButton label="Đối soát và gửi lại thao tác gốc"
      onPress={() => { const row = recovery.data; if (row) action.start({ key: row.key, send: () => send(row) }); }} />}
    {startNotice && <Text accessibilityRole="alert">{startNotice}</Text>}
    <QueryState query={query}>{detail => <Board detail={detail} locked={action.locked || starting || recovery.loading || Boolean(recovery.data || recovery.error)} reason={reason}
      onReason={setReason} onRespond={decision => respond(detail, decision)} onStart={() => void start(detail)} startLocked={action.locked || starting} />}</QueryState>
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
    authorizedTracking: false, warehouseAcceptancePending: pending, finishPending: false, authoritativeCompletion: confirmedCompletion(detail) });
  return <>
    <ShopCard><Text style={styles.heading}>{trip.tripNumber}</Text><Text>{labels[state]}</Text>
      <Text>Phiên bản chuyến {trip.version} · Phân công {assignment.version}</Text>
      {assignment.status === "ASSIGNED" && trip.status === "DISPATCHED" && <>
        <ShopButton label="Nhận chuyến" disabled={locked} primary onPress={() => onRespond("ACCEPT")} />
        {!locked && <LiveField label="Lý do từ chối" value={reason} onChange={onReason} />}
        <ShopButton label="Từ chối chuyến" disabled={locked || !reason.trim() || reason.trim().length > 1000} onPress={() => onRespond("REJECT")} />
      </>}
      {state === "ACCEPTED_NOT_STARTED" && <ShopButton label="Bắt đầu phiên thực hiện" disabled={startLocked} onPress={onStart} />}
    </ShopCard>
    {stops.map(stop => <ShopCard key={stop.id}>
      <Text style={styles.heading}>Điểm {stop.sequence} · {stop.stopType}</Text>
      <Text>{stop.departedAt ? "Kho đã ghi nhận rời điểm" : stop.status}</Text>
      {stop.tasks.map(task => <Text key={task.id}>{task.action} · {task.package?.code ?? "Chưa có mã kiện"} · {task.actualQuantity ?? "—"}/{task.plannedQuantity}</Text>)}
      {stop.warehouseReceipts.map(receipt => <Text key={receipt.id}>Kho xác nhận {new Date(receipt.receivedAt).toLocaleString("vi-VN")} · {receipt.items.length} kiện</Text>)}
    </ShopCard>)}
  </>;
}
