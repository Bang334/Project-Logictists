import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { randomUUID } from "expo-crypto";
import type { AssignmentList } from "../../contracts";
import type { createDriverHubAdapter } from "../hub-live/driver-adapter";
import { HubHttpError, type HubSession } from "../hub-live/transport";
import { Row, Sheet, ux } from "./compact";

type Api = Pick<ReturnType<typeof createDriverHubAdapter>, "gpsAlert" | "seenGpsAlert">;
type Reminder = NonNullable<Awaited<ReturnType<Api["gpsAlert"]>>>;
type Phase = "unread" | "opening" | "sending" | "retry" | "seen";
type Props = {
  session?: HubSession; assignments?: AssignmentList["data"]; adapter: Api;
  isCurrent(s: HubSession): boolean; onError(error: unknown): void; children: ReactNode;
};
const ReminderTrip = createContext<string | undefined>(undefined);
export const useReminderTrip = () => useContext(ReminderTrip);
const identity = (r: Reminder) => JSON.stringify([r.alertId, r.lastReminderAt]);

// Reuse the UUID on retry, including after navigating away and back in the same login.
const intents = new WeakMap<HubSession, { intent: string; key: string }>();
function seenKey(session: HubSession, assignment: string, alert: Reminder) {
  const intent = JSON.stringify([assignment, alert.tripId, identity(alert), alert.version]);
  const saved = intents.get(session);
  if (saved?.intent === intent) return saved.key;
  const key = randomUUID();
  intents.set(session, { intent, key });
  return key;
}

// Only the focused execution route supplies an assignment. No execution lease needed.
export function DriverGpsAlerts({ session, assignments, adapter, isCurrent, onError, children }: Props) {
  const active = assignments?.filter(a => a.role === "PRIMARY" && a.status === "ACCEPTED" &&
    !("actualEndTime" in a && a.actualEndTime) && a.trip.status === "IN_PROGRESS" && !a.trip.actualEndTime);
  const row = active?.length === 1 ? active[0] : undefined;
  const tripId = row?.trip.id;
  const assignmentId = row?.id;
  const vehicleId = row?.trip.vehicle.id;
  const scope = useMemo(() => session && assignmentId && tripId && vehicleId ?
    { session, assignmentId, tripId, vehicleId, marker: {} } : undefined, [session, assignmentId, tripId, vehicleId]);
  const [view, setView] = useState<{marker: object; alert: Reminder; phase: Phase}>();
  const actions = useRef<{ open(): void; seen(): void; close(): void } | undefined>(undefined);

  useEffect(() => {
    if (!scope) return;
    const { session: auth, tripId: trip, marker, assignmentId: assignment } = scope;
    let disposed = false;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: Reminder | undefined;
    let acknowledged: string | undefined;
    let retryAt = 0;
    let phase: Phase = "unread";
    const valid = () => !disposed && isCurrent(auth) && AppState.currentState === "active";
    const publish = () => setView(current ? { marker, alert: current, phase } : undefined);
    const schedule = (ms = 15000) => {
      clearTimeout(timer);
      if (valid()) timer = setTimeout(() => void poll(), ms);
    };
    const clear = () => { current = undefined; phase = "unread"; publish(); };
    async function poll() {
      if (!valid() || request) return;
      if (retryAt > Date.now()) { schedule(Math.min(2_000_000_000, retryAt - Date.now())); return; }
      const token = request = new AbortController();
      let delay = 15000;
      try {
        const next = await adapter.gpsAlert(auth, trip, token.signal);
        if (!valid() || token.signal.aborted) return;
        if (!next?.lastReminderAt || next.driverSeenAt || next.reason === "SCOPE_UNKNOWN" ||
            identity(next) === acknowledged) {
          if (phase !== "seen" || !next || !current || identity(next) !== identity(current)) clear();
          return;
        }
        if (!current || identity(next) !== identity(current) || next.version !== current.version) phase = "unread";
        current = next;
        publish();
      } catch (e) {
        if (!valid() || token.signal.aborted) return;
        clear();
        if (e instanceof HubHttpError && [403,404,429].includes(e.status)) delay = 60000;
        if (e instanceof HubHttpError && e.status === 429) retryAt = Date.now() + (e.retryAfterMs ?? delay);
        if (e instanceof HubHttpError && e.status === 401) onError(e);
      } finally {
        if (request === token) { request = undefined; schedule(delay); }
      }
    }

    async function seen() {
      if (!valid() || !current || request || (phase !== "opening" && phase !== "retry")) return;
      const alert = current;
      phase = "sending";
      publish();
      clearTimeout(timer);
      const token = request = new AbortController();
      const deadline = setTimeout(() => token.abort(), 12000);
      let delay = 15000;
      try {
        const key = seenKey(auth, assignment, alert);
        if (!valid() || request !== token || token.signal.aborted) throw new Error("STALE");
        await adapter.seenGpsAlert(auth, trip, alert.alertId, alert.version, key, token.signal);
        if (!valid() || request !== token) return;
        acknowledged = identity(alert);
        phase = "seen";
        publish();
      } catch (e) {
        if (!valid() || request !== token) return;
        if (e instanceof HubHttpError && [401,403,404,409,429].includes(e.status)) {
          clear();
          delay = e.status === 409 ? 0 : 60000;
          if (e.status === 429) retryAt = Date.now() + (e.retryAfterMs ?? delay);
          if (e.status === 401) onError(e);
        } else { phase = "retry"; publish(); }
      } finally {
        clearTimeout(deadline);
        if (request === token) { request = undefined; schedule(delay); }
      }
    }
    function stop() {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    actions.current = {
      open() {
        if (!valid() || !current || phase !== "unread") return;
        stop();
        phase = "opening";
        publish();
      },
      seen: () => void seen(),
      close() {
        if (phase === "sending") { stop(); clear(); schedule(0); return; }
        if (phase === "seen") clear();
        else { phase = "unread"; publish(); }
        schedule();
      },
    };
    const listener = AppState.addEventListener("change", state => {
      if (state === "active") void poll();
      else { stop(); clear(); }
    });
    void poll();
    return () => { disposed = true; stop(); listener.remove(); actions.current = undefined; };
  }, [scope, adapter, isCurrent, onError]);

  const item = view && view.marker === scope?.marker && session && isCurrent(session) ? view : undefined;
  const alert = item?.alert;
  return <ReminderTrip.Provider value={item?.alert.tripId}>
    {children}
    {item && alert && (item.phase === "unread" ?
      <SafeAreaView edges={["bottom"]} style={{backgroundColor: alert.level === "HIGH" ? "#FEE2E2" : "#FEF3C7"}}>
        <Row title={(alert.level === "HIGH" ? "Ưu tiên · " : "") + "Nhắc kiểm tra GPS · " + row?.trip.tripNumber}
          hint="Chỉ mở khi đã dừng xe an toàn" press={() => actions.current?.open()} />
      </SafeAreaView> :
      <Sheet title="Kiểm tra GPS" close={() => actions.current?.close()} onShow={() => actions.current?.seen()}>
        <Text style={ux.bold}>{row?.trip.tripNumber} · {Math.floor(alert.ageSec/60)} phút {alert.reason === "NO_SAMPLE"
          ? "chưa có vị trí trong chặng" : "chưa cập nhật vị trí"}</Text>
        <Text style={ux.body}>Khi đã dừng xe an toàn, mở GPS và đồng bộ trong chuyến. {["SESSION_EXPIRED","SESSION_REVOKED","NO_SESSION"].includes(alert.reason ?? "")
          ? "Kiểm tra phiên thực hiện trước khi bật thu." : "Kiểm tra quyền vị trí, chế độ thu và kết nối mạng."}</Text>
        {item.phase === "retry" ? <Row title="Thử lại xác nhận đã xem" hint="Chưa nhận phản hồi từ máy chủ"
          press={() => actions.current?.seen()} /> :
          <Text style={ux.meta}>{item.phase === "seen" ? "Đã xác nhận xem lời nhắc. GPS được kiểm tra riêng." : "Đang xác nhận đã xem…"}</Text>}
      </Sheet>)}
  </ReminderTrip.Provider>;
}
