import { getBackgroundPermissionsAsync } from "expo-location";
import type { GpsSummary } from "../driver-v2/gps/sqlite";
import { Fold, ux } from "../driver-v2/compact";
import { gpsDisplay, type CollectorStatus } from "./gps-display";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import { AppState, Linking, View, Text } from "react-native";
import { TrackingCollector } from "../driver-v2/gps/collector";
import { liveNativeForeground, locationPermission } from "../driver-v2/gps/expo-foreground";
import { gpsDeviceStore } from "../driver-v2/gps/native-store";
import { type Eligibility, type Permission } from "../driver-v2/gps/lifecycle";
import { productBackgroundEnabled } from "../driver-v2/gps/background-mode";
import { Action, Card, styles } from "../../driver-readonly/ui";
import { HubHttpError, type HubSession } from "./transport";
import type { LiveExecution, createDriverHubAdapter } from "./driver-adapter";
import { batchUploadAllowed, dueGpsRows, gpsRetryAt, gpsUploadInFlight, persistedGpsSample, sendGpsRows, temporaryGpsError } from "./gps-sequence";

export function InactiveGps() {
  const [permission,setPermission] = useState<Permission>();
  useEffect(() => {
    let active = true;
    void locationPermission().then(value => { if (active) setPermission(value); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return <Card>
    <Text style={styles.heading}>Chưa có phiên GPS khả dụng</Text>
    <Text style={ux.body}>Vị trí · {permission === "FOREGROUND" ? "Đã cấp khi dùng" :
      permission === "SERVICES_DISABLED" ? "Dịch vụ đã tắt" : permission ? "Chưa cấp" : "Chưa xác minh"}</Text>
    <Text style={ux.meta}>Chưa xác minh trạng thái thu, mẫu đo và lần gửi cuối. Kiểm tra phiên trước khi bật GPS.</Text>
  </Card>;
}

export function LiveGps({ api, authority, session, execution, assignmentVersion, isCurrent, onError, onExpired, onRenew,
  summaryOnly = false, canControl = true, allowBackground = false, visible = true }: {
  api: ReturnType<typeof createDriverHubAdapter>; session: HubSession; execution: LiveExecution; assignmentVersion: number;
  authority: string; isCurrent(session: HubSession): boolean; onError(error: unknown): void; onExpired(): void; onRenew(execution: LiveExecution): void;
  summaryOnly?: boolean; canControl?: boolean; allowBackground?: boolean;
  visible?: boolean;
}) {
  const [mode, setMode] = useState<"OFF" | "FOREGROUND" | "BACKGROUND">("OFF");
  const [message, setMessage] = useState<string>();
  const [position, setPosition] = useState<Awaited<ReturnType<typeof api.latestGps>>>();
  const [snapshot, setSnapshot] = useState<GpsSummary>();
  const [access, setAccess] = useState<Permission>();
  const [background, setBackground] = useState<boolean>();
  const collectorStatus = useRef<() => CollectorStatus>(() => "OFF");
  const [actual, setActual] = useState<CollectorStatus>("OFF");
  const [now, setNow] = useState(Date.now);
  const latestLease = useRef(execution);
  useEffect(() => { latestLease.current = execution; }, [execution]);
  const { id: executionId, assignmentId, tripId } = execution;

  // Inspect even with collection off. Do not request permissions or start a watcher.
  useEffect(() => {
    if (!visible) return;
    const scope = { ownerId: JSON.stringify([authority, session.user.id]), assignmentId, tripId, executionId, generation: 0 };
    let open = true, reading = false;
    const valid = () => open && isCurrent(session) && AppState.currentState === "active";
    const inspect = async () => {
      if (reading || !valid()) return;
      reading = true;
      try {
        const [permission, bg, summary] = await Promise.all([
          locationPermission().catch(() => undefined),
          getBackgroundPermissionsAsync().then(p => p.granted).catch(() => undefined),
          gpsDeviceStore().then(db => db.summary(scope)).catch(() => undefined),
        ]);
        if (!valid()) return;
        setAccess(permission);
        setBackground(bg);
        setSnapshot(summary);
        setActual(collectorStatus.current());
        setNow(Date.now());
      } finally { reading = false; }
    };
    void inspect();
    if (valid()) void api.latestGps(session, latestLease.current).then(result => {
      if (valid()) setPosition(old => old && (!result || Date.parse(old.measuredAt) > Date.parse(result.measuredAt)) ? old : result);
    }).catch(() => undefined);
    const timer = setInterval(() => void inspect(), 5000);
    const listener = AppState.addEventListener("change", state => { if (state === "active") void inspect(); });
    return () => { open = false; clearInterval(timer); listener.remove(); };
  }, [visible, api, authority, assignmentId, executionId, tripId, session, isCurrent, mode]);

  useEffect(() => {
    const scope = { ownerId: JSON.stringify([authority, session.user.id]), assignmentId, tripId, executionId, generation: 0 };
    let lease = latestLease.current;
    let running = true, allowed = true, renewing = false;
    let attemptedRows: ReturnType<typeof dueGpsRows> | undefined;
    let upload: { controller: AbortController; deadline: number } | undefined;
    let failures = 0, retryAt = 0;
    let permission: Permission = "UNREQUESTED";
    let collector: TrackingCollector | undefined;
    let native: typeof import("../driver-v2/gps/native-background")["backgroundLocation"] | undefined;
    collectorStatus.current = () => native?.isTracking(scope) ? "BACKGROUND" :
      collector?.status() === "RUNNING" ? "FOREGROUND" : "OFF";
    let unsubscribe: (() => void) | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const uploadScope = JSON.stringify([authority, executionId]);
    const active = () => running && allowed && isCurrent(session) &&
      Date.parse(session.expiresAt) > Date.now() && Date.parse(lease.expiresAt) > Date.now();
    const foreground = () => AppState.currentState === "active";
    const canUpload = (nativeSample: boolean) => active() && batchUploadAllowed(AppState.currentState, mode, allowBackground, nativeSample);
    const authorizeUpload = async (nativeSample: boolean) => canUpload(nativeSample) &&
      (mode !== "BACKGROUND" || await native?.canUpload(scope) === true) && canUpload(nativeSample);
    const state = (): Eligibility | undefined => active() ? { active: true, actor: "PRIMARY", primaryCount: 1,
      accepted: true, start: "CONFIRMED", complete: "NONE", expiresAt: Date.parse(lease.expiresAt), scope,
      versions: { assignmentVersion, tripVersion: lease.tripVersion } } : undefined;
    const stop = () => {
      allowed = false;
      upload?.controller.abort();
      void collector?.close();
      void native?.stop(scope).catch(() => undefined);
      if (running && isCurrent(session)) onExpired();
    };
    const resetExpiry = () => {
      clearTimeout(expiryTimer);
      expiryTimer = setTimeout(stop, Math.max(0, Math.min(Date.parse(lease.expiresAt), Date.parse(session.expiresAt)) - Date.now()));
    };
    const failed = (error: unknown) => {
      if (!running || !isCurrent(session)) return;
      if (error instanceof HubHttpError && [401, 403, 404].includes(error.status)) {
        onError(error);
        stop();
      } else setMessage("Chưa kiểm tra được kết nối GPS. Xem hàng đợi bên dưới.");
    };
    let flush: (nativeSample?: boolean) => Promise<void> = async () => {};
    const initial = async () => {
      if (!active() || !foreground()) return;
      try { permission = await locationPermission(true); }
      catch { if (active()) setMessage("Không thể kiểm tra quyền GPS trên thiết bị."); return; }
      if (!active()) return;
      if (permission !== "FOREGROUND") {
        setMessage("Cần bật dịch vụ vị trí và cấp quyền khi dùng ứng dụng.");
        setMode("OFF");
        return;
      }
      const store = await gpsDeviceStore().catch(() => null);
      if (!store) { if (active()) setMessage("Không mở được bộ nhớ SQLite GPS trên thiết bị."); return; }
      if (!active()) return;
      flush = async (nativeSample = false) => {
        if (!canUpload(nativeSample)) return;
        const now = Date.now();
        // A GPS callback can run before the delayed background timeout.
        if (upload && now >= upload.deadline) upload.controller.abort();
        if (gpsUploadInFlight.has(uploadScope) || now < retryAt) return;
        gpsUploadInFlight.add(uploadScope);
        try {
          if (!await authorizeUpload(nativeSample)) return;
          const rows = await store.list(scope, true);
          if (!canUpload(nativeSample)) return;
          attemptedRows ??= dueGpsRows(rows, Date.now(), nativeSample ? 0 : 5_000);
          if (!attemptedRows.length) { attemptedRows = undefined; return; }
          let interrupted = false;
          await sendGpsRows(attemptedRows, async batch => {
            const samples = batch.map(row => {
              const sample = persistedGpsSample(row, scope);
              return { sequence: sample.sequence, measuredAt: sample.measuredAt,
                latitude: Number(sample.latitude.toFixed(7)), longitude: Number(sample.longitude.toFixed(7)),
                ...(sample.accuracyM === null ? {} : { accuracyM: Number(sample.accuracyM.toFixed(2)) }) };
            });
            const key = await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([executionId, samples]));
            if (!await authorizeUpload(nativeSample)) { interrupted = true; return; }
            const request = new AbortController();
            upload = { controller: request, deadline: Date.now() + 8_000 };
            const timeout = setTimeout(() => request.abort(), 8_000);
            let ack: Awaited<ReturnType<typeof api.uploadGps>>;
            try { ack = await api.uploadGps(session, lease, samples, key, request.signal); }
            finally { clearTimeout(timeout); upload = undefined; }
            if (!active()) { interrupted = true; return; }
            const ids = new Map(samples.map((sample, index) => [sample.sequence, batch[index].sample.id]));
            await store.acknowledge(scope, ack.map(entry => {
              const id = ids.get(entry.sequence);
              if (!id) throw new Error("GPS_ACK_SCOPE");
              return { id, receivedAt: Date.parse(entry.receivedAt) };
            }));
            if (process.env.EXPO_PUBLIC_ANDROID_QA_ROLE === "driver") {
              console.info("Driver GPS QA ACK", ack.map(entry => entry.sequence).join(","));
            }
          }, (row, reason) => store.quarantine(scope, row.sample.id, reason), () => !interrupted && canUpload(nativeSample));
          if (interrupted || !canUpload(nativeSample)) return;
          attemptedRows = undefined;
          failures = 0;
          retryAt = 0;
          if (!foreground()) return;
          const next = await api.latestGps(session, lease);
          const summary = await store.summary(scope);
          if (active()) {
            setPosition(next);
            setNow(Date.now());
            setSnapshot(summary);
          }
        } catch (error) {
          if (attemptedRows) {
            const retryable = temporaryGpsError(error);
            retryAt = retryable ? gpsRetryAt(++failures, Date.now()) : Infinity;
            if (process.env.EXPO_PUBLIC_ANDROID_QA_ROLE === "driver") {
              console.info("Driver GPS QA retry", retryable, failures, Number.isFinite(retryAt) ? retryAt : null);
            }
          }
          failed(error);
        } finally { gpsUploadInFlight.delete(uploadScope); }
      };
      if (mode === "BACKGROUND") {
        const { backgroundLocation } = await import("../driver-v2/gps/native-background");
        native = backgroundLocation;
        const granted = await native.requestPermission();
        if (!active() || !foreground()) return;
        if (!granted || !await native.start(state)) {
          if (active()) { setMode("OFF"); setMessage("Chưa thể thu vị trí nền. Kiểm tra quyền vị trí luôn cho phép và thông báo."); }
          return;
        }
        if (!active()) { await native.stop(scope); return; }
        // A native wake can retry an existing batch even when the latest fix was already persisted.
        // The live session, lease, collector scope and permissions are still checked before each request.
        unsubscribe = native.subscribe(fromLocation => fromLocation ? flush(true) : undefined);
        setActual(collectorStatus.current());
        void flush();
        return;
      }
      const source = { watch: (mode: "FOREGROUND" | "BACKGROUND", receive: Parameters<typeof liveNativeForeground.watch>[1]) =>
        liveNativeForeground.watch(mode, sample => {
          if (sample.measuredAt >= Date.parse(lease.startedAt) && sample.measuredAt <= Date.now()) receive(sample);
        }) };
      collector = new TrackingCollector(source, store, () => ({ eligibility: state(), permission,
        now: Date.now(), runtime: "FOREGROUND", foreground: foreground() }), randomUUID, () => { void flush(); },
      () => { if (active()) setMessage("Không thể thu hoặc lưu vị trí GPS."); });
      await collector.reconcile();
      if (active()) setActual(collectorStatus.current());
    };
    const app = AppState.addEventListener("change", next => {
      if (next !== "active") { void collector?.reconcile(); return; }
      if (!active()) { stop(); return; }
      failures = 0;
      retryAt = 0;
      setNow(Date.now());
      const backgroundWasRunning = native?.isTracking(scope);
      if (native && backgroundWasRunning) void native.reconcile().then(kept => {
        if (active() && !kept) { setMode("OFF"); setMessage("Quyền thu vị trí nền đã bị thu hồi."); }
      }).catch(failed);
      if (collector) void locationPermission().then(current => {
        if (!active()) return;
        permission = current;
        return collector?.reconcile();
      }).catch(failed);
      void flush();
    });
    const heartbeat = setInterval(() => {
      if (!active() || !foreground() || renewing) return;
      renewing = true;
      void api.renew(session, lease, randomUUID()).then(async next => {
        if (!active()) return;
        const extendBackground = foreground() && native?.isTracking(scope);
        lease = next;
        onRenew(next);
        resetExpiry();
        if (extendBackground && native && await native.reconcile()) {
          // Only a foreground server renewal may authorize the next local collection window.
          await native.stop(scope);
          if (active() && foreground()) await native.start(state);
        }
        void flush();
      }).catch(failed).finally(() => { renewing = false; });
    }, 60_000);
    const uploader = setInterval(() => { if (foreground()) setNow(Date.now()); void flush(); }, 10_000);
    resetExpiry();
    if (mode !== "OFF") void initial().catch(failed);
    return () => {
      running = false;
      upload?.controller.abort();
      clearInterval(heartbeat);
      clearInterval(uploader);
      clearTimeout(expiryTimer);
      app.remove();
      unsubscribe?.();
      void native?.stop(scope).catch(() => undefined);
      void collector?.close();
    };
  }, [api, authority, session, executionId, assignmentId, tripId, assignmentVersion, isCurrent, onError, onExpired, onRenew, mode, allowBackground]);

  if (!visible) return null;
  const info = gpsDisplay(mode === actual ? actual : "OFF", snapshot, position, now);
  if (summaryOnly) return <View style={ux.group}>
    <Text style={ux.bold}>{info.collector}</Text>
    <Text style={ux.meta}>{info.queue}</Text>
    {message && <Text style={ux.body}>{message}</Text>}
  </View>;
  const settings = access === "RESTRICTED" || access === "SERVICES_DISABLED";
  const eligible = canControl && !!access && !settings && isCurrent(session) &&
    now < Math.min(Date.parse(session.expiresAt), Date.parse(execution.expiresAt));
  return <Card>
    <Text style={styles.heading}>{info.collector}</Text>
    <Text style={styles.body}>Quyền vị trí · {access === "FOREGROUND" ? "Đã cấp khi dùng" : access === "SERVICES_DISABLED" ?
      "Dịch vụ vị trí đã tắt" : access ? "Chưa cấp" : "Chưa kiểm tra"} · Nền {background == null ? "chưa rõ" : background ? "đã cấp" : "chưa cấp"}</Text>
    <Text style={styles.body}>Đo trên máy · {info.local}</Text>
    <Text style={styles.body}>Máy chủ nhận · {info.received}</Text>
    <Text style={styles.meta}>{info.queue}</Text>
    <Fold title="Phiên và chi tiết gửi vị trí">
      <Text style={ux.meta}>Thời hạn gửi · {new Date(execution.expiresAt).toLocaleString("vi-VN")}</Text>
      <Text style={ux.body}>Giờ đo của mẫu đã gửi · {info.server}</Text>
      <Text style={ux.meta}>Xác nhận cục bộ · {info.ack}</Text>
    </Fold>
    {message && <Text accessibilityRole="alert" style={styles.body}>{message}</Text>}
    {mode !== "OFF" ? <Action label="Dừng GPS trên thiết bị" onPress={() => { setMessage(undefined); setMode("OFF"); }} /> :
      settings && canControl ? <Action label="Mở cài đặt vị trí" onPress={() => void (access === "SERVICES_DISABLED" ?
        Linking.sendIntent("android.settings.LOCATION_SOURCE_SETTINGS") : Linking.openSettings()).catch(() => setMessage("Hãy mở Cài đặt Android."))} /> :
      eligible && <Action primary label={access === "FOREGROUND" ? "Bật GPS khi mở chuyến" : "Cấp quyền và bật GPS"}
        onPress={() => { setMessage(undefined); setMode("FOREGROUND"); }} />}
    {eligible && mode === "OFF" && access === "FOREGROUND" && allowBackground && productBackgroundEnabled() &&
      <Action label="Bật thu GPS nền" onPress={() => { setMessage(undefined); setMode("BACKGROUND"); }} />}
  </Card>;
}
