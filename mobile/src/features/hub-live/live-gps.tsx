import { deviceGap, guidance } from "./gps-gap";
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
import { loadBackgroundLocation, productBackgroundEnabled } from "../driver-v2/gps/background-mode";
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

type GpsProps = {
  api: ReturnType<typeof createDriverHubAdapter>; session: HubSession; execution: LiveExecution; assignmentVersion: number;
  authority: string; isCurrent(session: HubSession): boolean; onError(error: unknown): void; onExpired(): void; onRenew(execution: LiveExecution): void;
  summaryOnly?: boolean; canControl?: boolean; allowBackground?: boolean;
  legStart?: number; serverGap?: boolean; visible?: boolean;
};
export function LiveGps(props: GpsProps) {
  return useGpsRuntime(props);
}

export function useGpsRuntime({ api, authority, session, execution, assignmentVersion, isCurrent, onError, onExpired, onRenew,
  legStart, serverGap, summaryOnly = false, canControl = true, allowBackground = false, visible = true }: GpsProps) {
  const [mode, setMode] = useState<"OFF" | "FOREGROUND" | "BACKGROUND">("OFF");
  const [message, setMessage] = useState<string>();
  const [position, setPosition] = useState<Awaited<ReturnType<typeof api.latestGps>>>();
  const [snapshot, setSnapshot] = useState<GpsSummary>();
  const [access, setAccess] = useState<Permission>();
  const [background, setBackground] = useState<boolean>();
  const deny = useRef<(error: HubHttpError) => void>(() => {});
  const collectorStatus = useRef<() => CollectorStatus>(() => "OFF");
  const [actual, setActual] = useState<CollectorStatus>("OFF");
  const [now, setNow] = useState(Date.now);
  const diagnostics = useRef<{ wake?: number; upload?: number; ack?: number; error?: string; registered?: boolean }>({});
  const [diagnosticView, setDiagnosticView] = useState<typeof diagnostics.current>({});
  const visibleRef = useRef(visible);
  useEffect(() => { visibleRef.current = visible; }, [visible]);
  const version = useRef(assignmentVersion);
  useEffect(() => { version.current = assignmentVersion; }, [assignmentVersion]);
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
        const before = collectorStatus.current();
        const [permission, bg, summary, registered] = await Promise.all([
          locationPermission().catch(() => undefined),
          getBackgroundPermissionsAsync().then(p => p.granted).catch(() => undefined),
          gpsDeviceStore().then(db => db.summary(scope)).catch(() => undefined),
          allowBackground && productBackgroundEnabled() ? loadBackgroundLocation()
            .then(port => port.registered()).catch(() => undefined) : undefined,
        ]);
        if (!valid()) return;
        const observed = collectorStatus.current();
        // Registration can complete while the permission/SQLite reads are in flight.
        const stable = before === observed;
        if (stable) diagnostics.current.registered = registered;
        setDiagnosticView({ ...diagnostics.current });
        setAccess(permission);
        setBackground(bg);
        setSnapshot(summary);
        const missingTask = stable && observed === "BACKGROUND" && registered === false;
        setActual(missingTask ? "OFF" : observed);
        if (missingTask) {
          setMessage("Tác vụ nền không còn chạy. Kiểm tra quyền và bật lại nếu cần.");
          setMode("OFF");
        }
        setNow(Date.now());
      } finally { reading = false; }
    };
    void inspect();
    if (valid()) void api.latestGps(session, latestLease.current).then(result => {
      if (valid()) setPosition(old => old && (!result || Date.parse(old.measuredAt) > Date.parse(result.measuredAt)) ? old : result);
    }).catch(error => {
      if (valid() && error instanceof HubHttpError && [401,403,404].includes(error.status)) deny.current(error);
    });
    const timer = setInterval(() => void inspect(), 5000);
    const listener = AppState.addEventListener("change", state => { if (state === "active") void inspect(); });
    return () => { open = false; clearInterval(timer); listener.remove(); };
  }, [visible, allowBackground, api, authority, assignmentId, executionId, tripId, session, isCurrent, mode]);

  useEffect(() => {
    const scope = { ownerId: JSON.stringify([authority, session.user.id]), assignmentId, tripId, executionId, generation: 0 };
    let lease = latestLease.current;
    const diag = diagnostics.current;
    const renewal = new AbortController();
    let renewFailures = 0;
    let renewDue = Math.min(Date.now() + 60_000, Date.parse(lease.expiresAt) - 60_000);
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
      versions: { assignmentVersion: version.current, tripVersion: lease.tripVersion } } : undefined;
    const stop = () => {
      if (!running || !allowed) return;
      allowed = false;
      renewal.abort();
      clearTimeout(expiryTimer);
      setActual("OFF");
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
      if (!running || !allowed || !isCurrent(session)) return;
      diag.error = error instanceof HubHttpError ? "HTTP " + error.status : "Kết nối hoặc lưu trữ";
      if (error instanceof HubHttpError && [401, 403, 404].includes(error.status)) {
        onError(error);
        stop();
      } else setMessage("Chưa kiểm tra được kết nối GPS. Xem hàng đợi bên dưới.");
    };
    deny.current = failed;
    let flush: (nativeSample?: boolean) => Promise<void> = async () => {};
    const initial = async () => {
      if (!active()) return;
      if (!foreground()) { setMode("OFF"); return; }
      try { permission = await locationPermission(true); }
      catch { if (active()) { setMode("OFF"); setMessage("Không thể kiểm tra quyền GPS trên thiết bị."); } return; }
      if (!active()) return;
      if (permission !== "FOREGROUND") {
        setMessage("Cần bật dịch vụ vị trí và cấp quyền khi dùng ứng dụng.");
        setMode("OFF");
        return;
      }
      const store = await gpsDeviceStore().catch(() => null);
      if (!store) { if (active()) { setMode("OFF"); setMessage("Không mở được bộ nhớ SQLite GPS trên thiết bị."); } return; }
      if (!active()) return;
      flush = async (nativeSample = false) => {
        if (!canUpload(nativeSample)) return;
        const now = Date.now();
        // A GPS callback can run before the delayed background timeout.
        if (upload && now >= upload.deadline) upload.controller.abort();
        if (gpsUploadInFlight.has(uploadScope) || now < retryAt) return;
        gpsUploadInFlight.add(uploadScope);
        let savingReceipt = false;
        try {
          if (!await authorizeUpload(nativeSample)) return;
          const rows = await store.pendingBatch(scope, now);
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
            diag.upload = Date.now();
            try { ack = await api.uploadGps(session, lease, samples, key, request.signal); }
            finally { clearTimeout(timeout); upload = undefined; }
            if (!active()) { interrupted = true; return; }
            const ids = new Map(samples.map((sample, index) => [sample.sequence, batch[index].sample.id]));
            const receipts = ack.map(entry => {
              const id = ids.get(entry.sequence);
              if (!id) throw new Error("GPS_ACK_SCOPE");
              return { id, receivedAt: Date.parse(entry.receivedAt) };
            });
            savingReceipt = true;
            await store.acknowledge(scope, receipts);
            savingReceipt = false;
            if (active()) {
              diag.ack = Date.now();
              diag.error = undefined;
              setMessage(undefined);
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
            setPosition(old => old && (!next || Date.parse(old.measuredAt) > Date.parse(next.measuredAt)) ? old : next);
            setNow(Date.now());
            setSnapshot(summary);
          }
        } catch (error) {
          if (attemptedRows && active()) {
            const retryable = savingReceipt || temporaryGpsError(error);
            retryAt = retryable ? gpsRetryAt(++failures, Date.now()) : Infinity;
            // After the bounded burst, probe at most once per minute while still authorized.
            if (retryable && !Number.isFinite(retryAt)) retryAt = Date.now() + 60_000;
            if (process.env.EXPO_PUBLIC_ANDROID_QA_ROLE === "driver") {
              console.info("Driver GPS QA retry", retryable, failures, Number.isFinite(retryAt) ? retryAt : null);
            }
          }
          failed(error);
        } finally { gpsUploadInFlight.delete(uploadScope); }
      };
      if (mode === "BACKGROUND") {
        native = await loadBackgroundLocation();
        if (!active()) return;
        if (!foreground()) { setMode("OFF"); return; }
        const granted = await native.requestPermission();
        if (!active()) return;
        if (!foreground()) { setMode("OFF"); return; }
        if (!granted || !await native.start(state)) {
          if (active()) { setMode("OFF"); setMessage("Chưa thể thu vị trí nền. Kiểm tra quyền vị trí luôn cho phép và thông báo."); }
          return;
        }
        if (!active()) return;
        diag.registered = await native.registered().catch(() => undefined);
        if (!active()) return;
        // A native wake can retry an existing batch even when the latest fix was already persisted.
        // The live session, lease, collector scope and permissions are still checked before each request.
        unsubscribe = native.subscribe(async fromLocation => {
          if (!active()) return;
          if (!native?.isTracking(scope)) {
            setMode("OFF");
            setMessage("Thu vị trí nền đã dừng. Kiểm tra quyền và bật lại nếu cần.");
            return;
          }
          if (!fromLocation) return;
          diag.wake = Date.now();
          await renew(true);
          if (active()) await flush(true);
        });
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
      if (next !== "active") { void collector?.reconcile().catch(failed); return; }
      if (!active()) { if (allowed) stop(); return; }
      failures = 0;
      retryAt = 0;
      setNow(Date.now());
      const backgroundWasRunning = native?.isTracking(scope);
      if (native && backgroundWasRunning) void native.reconcile().then(kept => {
        if (active() && !kept) { setMode("OFF"); setMessage("Quyền thu vị trí nền đã bị thu hồi."); }
      }).catch(failed);
      if (collector) void locationPermission().then(current => {
        if (!active()) return;
        if (current !== "FOREGROUND") { setMode("OFF"); setMessage("Kiểm tra quyền và dịch vụ vị trí."); }
        permission = current;
        return collector?.reconcile();
      }).catch(failed);
      void renew(false);
      void flush();
    });
    const renew = async (wake: boolean) => {
      if (!active() || renewing || Date.now() < renewDue || (!visibleRef.current && mode === "OFF")) return;
      if (!foreground() && (!wake || !allowBackground || mode !== "BACKGROUND")) return;
      renewing = true;
      const request = new AbortController();
      const cancel = () => request.abort();
      renewal.signal.addEventListener("abort", cancel);
      const timeout = setTimeout(cancel, 10_000);
      try {
        if (wake && !await native?.canUpload(scope)) return;
        if (!active() || request.signal.aborted || (!wake && !foreground())) return;
        const next = await api.renew(session, lease, randomUUID(), request.signal);
        if (!active() || request.signal.aborted) return;
        if (Date.parse(next.expiresAt) <= Date.now()) { stop(); return; }
        lease = next;
        latestLease.current = next;
        renewDue = Date.now() + 60_000;
        renewFailures = 0;
        onRenew(next);
        resetExpiry();
        if (mode === "BACKGROUND" && native && native.isTracking(scope)) {
          const extended = await native.extend(scope);
          if (!extended && active()) {
            setMode("OFF");
            setMessage("Chưa xác minh được quyền thu GPS nền. Kiểm tra lại trước khi bật.");
          }
        }
      } catch (error) {
        renewDue = Date.now() + Math.min(30_000, 5_000 * 2 ** Math.min(3, renewFailures++));
        failed(error);
      } finally {
        clearTimeout(timeout);
        renewal.signal.removeEventListener("abort", cancel);
        renewing = false;
      }
    };
    // The JS timer is foreground-only. Native wakes are the only background renewal trigger.
    const heartbeat = setInterval(() => {
      if (!active()) { stop(); return; }
      if (foreground()) void renew(false);
    }, 5_000);
    const uploader = setInterval(() => {
      if (!active()) return;
      if (foreground()) setNow(Date.now());
      void flush();
    }, 10_000);
    resetExpiry();
    if (mode !== "OFF") void initial().catch(error => {
      failed(error);
      if (active()) setMode("OFF");
    });
    return () => {
      running = false;
      renewal.abort();
      upload?.controller.abort();
      clearInterval(heartbeat);
      clearInterval(uploader);
      clearTimeout(expiryTimer);
      app.remove();
      unsubscribe?.();
      void native?.stop(scope).catch(() => undefined);
      void collector?.close();
    };
  }, [api, authority, session, executionId, assignmentId, tripId, isCurrent, onError, onExpired, onRenew, mode, allowBackground]);

  if (!visible) return null;
  const diag = diagnosticView;
  const stamp = (ms?: number) => ms ? new Date(ms).toLocaleString("vi-VN") : "Chưa xác minh";
  const backlog = (snapshot?.pending ?? 0) > 20;
  const info = gpsDisplay(mode === actual ? actual : "OFF", snapshot, position, now);
  const gap = !serverGap && deviceGap(legStart, now, snapshot, position?.measuredAt);
  const advice = (gap || serverGap) ? <View style={ux.group}>
    {!!gap && <Text style={ux.bold}>{gap} · Chỉ kiểm tra khi đã dừng xe an toàn.</Text>}
    <Text style={ux.body}>{guidance(now >= Date.parse(execution.expiresAt), access, snapshot?.pending ?? 0,
      actual === "FOREGROUND" || actual === "BACKGROUND")}</Text>
  </View> : null;
  if (summaryOnly) return <View style={ux.group}>
    {advice}
    <Text style={ux.bold}>{info.collector}</Text>
    <Text style={ux.meta}>{info.queue}</Text>
    {message && <Text style={ux.body}>{message}</Text>}
  </View>;
  const settings = access === "RESTRICTED" || access === "SERVICES_DISABLED";
  const eligible = canControl && !!access && !settings && isCurrent(session) &&
    now < Math.min(Date.parse(session.expiresAt), Date.parse(execution.expiresAt));
  return <Card>
    {advice}
    <View style={ux.group}>
      <Text style={styles.heading}>{info.collector}</Text>
      <Text style={ux.bold}>{info.queue}</Text>
    </View>
    <Text style={styles.body}>Quyền vị trí · {access === "FOREGROUND" ? "Đã cấp khi dùng" : access === "SERVICES_DISABLED" ?
      "Dịch vụ vị trí đã tắt" : access ? "Chưa cấp" : "Chưa kiểm tra"} · Nền {background == null ? "chưa rõ" : background ? "đã cấp" : "chưa cấp"}</Text>
    {backlog && <Text style={styles.meta}>Đang chờ nhiều đợt gửi. Mỗi đợt tối đa 20 mẫu, giữ nguyên giờ đo.</Text>}
    {!!snapshot?.pending && <Text style={styles.body}>Giữ kết nối. Khi đang thu và phiên còn hiệu lực, ứng dụng sẽ thử gửi lại.</Text>}
    {now >= Date.parse(execution.expiresAt) && <Text accessibilityRole="alert" style={styles.body}>Phiên thực hiện đã hết hạn. Kiểm tra chuyến trước khi tiếp tục.</Text>}
    {!!diag.error && <Text style={styles.body}>Chưa xác minh được kết quả gửi gần nhất. Kiểm tra kết nối và chi tiết bên dưới.</Text>}
    <Text style={styles.body}>Đo trên máy · {info.local}</Text>
    <Text style={styles.body}>Máy chủ nhận · {info.received}</Text>
    {message && <Text accessibilityRole="alert" style={styles.body}>{message}</Text>}
    {mode !== "OFF" ? <Action label="Dừng GPS trên thiết bị" onPress={() => { setMessage(undefined); setMode("OFF"); }} /> :
      settings && canControl ? <Action label="Mở cài đặt vị trí" onPress={() => void (access === "SERVICES_DISABLED" ?
        Linking.sendIntent("android.settings.LOCATION_SOURCE_SETTINGS") : Linking.openSettings()).catch(() => setMessage("Hãy mở Cài đặt Android."))} /> :
      eligible && <Action primary label={access === "FOREGROUND" ? "Bật GPS khi mở chuyến" : "Cấp quyền và bật GPS"}
        onPress={() => { setMessage(undefined); setMode("FOREGROUND"); }} />}
    {eligible && mode === "OFF" && access === "FOREGROUND" && allowBackground && productBackgroundEnabled() &&
      <Action label="Bật thu GPS nền" onPress={() => { setMessage(undefined); setMode("BACKGROUND"); }} />}
    <Fold title="Phiên và chi tiết gửi vị trí">
    <Text style={styles.meta}>Kết nối máy chủ · {diag.error ? "Cần kiểm tra" : diag.ack ? "Đã nhận phản hồi trong lần chạy này" : "Chưa xác minh"}</Text>
    <Text style={styles.body}>Phiên này · {snapshot?.synchronized == null ? "Chưa xác minh số mẫu" : snapshot.synchronized + " mẫu đã xác nhận"}</Text>
      <Text style={ux.meta}>Đăng nhập · {isCurrent(session) && now < Date.parse(session.expiresAt) ? "Còn hạn" : "Cần kiểm tra"} · Phiên thực hiện · {now < Date.parse(execution.expiresAt) ? "Còn hạn" : "Hết hạn"}</Text>
      <Text style={ux.meta}>Lựa chọn · {{ OFF: "Tắt", FOREGROUND: "Khi mở ứng dụng", BACKGROUND: "Cả khi chạy nền" }[mode]}</Text>
      <Text style={ux.meta}>Dịch vụ vị trí · {access === "SERVICES_DISABLED" ? "Tắt" : access === "FOREGROUND" ? "Bật" : "Chưa rõ"}</Text>
      <Text style={ux.meta}>Đăng ký tác vụ nền · {diag.registered == null ? "Chưa xác minh" : diag.registered ? "Đã đăng ký" : "Không"}</Text>
      <Text style={ux.meta}>Tác vụ vị trí gần nhất · {stamp(diag.wake)}</Text>
      <Text style={ux.meta}>Lần thử gửi · {stamp(diag.upload)}</Text>
      <Text style={ux.meta}>Lưu biên nhận trong lần chạy này · {stamp(diag.ack)}</Text>
      {!!diag.error && <Text style={ux.meta}>Lỗi gần nhất · {diag.error}</Text>}
      <Text style={ux.meta}>Thời hạn gửi · {new Date(execution.expiresAt).toLocaleString("vi-VN")}</Text>
      <Text style={ux.body}>Giờ đo của mẫu đã gửi · {info.server}</Text>
      <Text style={ux.meta}>Xác nhận cục bộ · {info.ack}</Text>
    </Fold>
  </Card>;
}
