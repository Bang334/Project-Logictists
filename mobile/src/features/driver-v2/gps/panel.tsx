import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFocusEffect, usePathname } from "expo-router";
import { randomUUID } from "expo-crypto";
import { AppState, Text } from "react-native";
import { Action, Card, styles } from "../../../driver-readonly/ui";
import { useDriverV2Session } from "../session";
import { TrackingCollector } from "./collector";
import { backgroundQaEnabled } from "./background-mode";
import { locationPermission, nativeForeground, supportsSyntheticAndroid } from "./expo-foreground";
import { gpsFixtureClient } from "./fixture-client";
import { evaluateFreshness, fixtureTiming, type Permission } from "./lifecycle";
import { gpsDeviceStore } from "./native-store";
import { isForegroundTrackingRoute, trackingEligibility } from "./scope";
import { TelemetrySync, telemetrySummary } from "./telemetry";

const states: Record<Permission, string> = {
  UNREQUESTED: "Chưa xin quyền vị trí", DENIED: "Quyền vị trí bị từ chối",
  RESTRICTED: "Quyền vị trí bị hạn chế trong cài đặt", SERVICES_DISABLED: "Dịch vụ vị trí đang tắt",
  FOREGROUND: "Đã cấp quyền khi dùng ứng dụng", BACKGROUND: "Đã cấp quyền truy cập nền",
};
const fresh = { FRESH: "Vị trí còn mới", STALE: "Vị trí đã cũ", MISSING: "Chưa có mẫu",
  INVALID: "Mẫu không hợp lệ", FUTURE: "Mốc đo ở tương lai" };
type Display = ReturnType<typeof telemetrySummary>;
interface Runtime {
  permission(request: boolean): Promise<void>;
  reconcile(): Promise<void>;
  enableBackground(): Promise<void>;
  disableBackground(): Promise<void>;
  setOnline(next: boolean): void;
  sync(): Promise<void>;
  readback(): Promise<void>;
}

export function DriverGpsPanel({ assignmentId, versionKey }: { assignmentId: string; versionKey: string }) {
  const { session, fixtureUsername, isCurrent, repository } = useDriverV2Session();
  const [permission, setPermission] = useState<Permission>("UNREQUESTED");
  const [runtime, setRuntime] = useState<Runtime>();
  const [status, setStatus] = useState("IDLE");
  const [backgroundAvailable, setBackgroundAvailable] = useState(false);
  const [online, setOnline] = useState(true);
  const [summary, setSummary] = useState<Display>();
  const [freshnessTime, setFreshnessTime] = useState(0);
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const focused = useRef(false);
  const trackingRoute = isForegroundTrackingRoute(usePathname(), assignmentId);
  const foregroundRoute = useRef(trackingRoute);
  const job = useRef(false);
  const supported = supportsSyntheticAndroid();
  const eligible = session && isCurrent(session) ? trackingEligibility(repository, session, assignmentId) : undefined;

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; };
  }, []));

  useLayoutEffect(() => {
    foregroundRoute.current = trackingRoute;
  }, [trackingRoute]);

  useEffect(() => {
    if (!session || !fixtureUsername || !supported) return;
    let live = true;
    let granted: Permission = "UNREQUESTED";
    let requested = false;
    let connected = true;
    let client: ReturnType<typeof gpsFixtureClient> | undefined;
    let collector: TrackingCollector | undefined;
    let background: typeof import("./native-background").backgroundLocation | undefined;
    let backgroundOn = false;
    let resume = async () => { if (requested) await refreshPermission(false); };
    let unsubscribe: (() => void) | undefined;
    let onBackgroundSample: (() => void) | undefined;
    const current = () => live && isCurrent(session);
    const authorization = () => current() ? trackingEligibility(repository, session, assignmentId) : undefined;
    const activeScope = () => {
      const e = authorization();
      return e?.active && e.complete === "NONE" ? e.scope : undefined;
    };
    const refreshPermission = async (ask: boolean) => {
      if (!current()) return;
      if (background && await background.reconcile()) {
        if (current()) setMessage("GPS nền đang thu. Hãy dừng GPS nền trước khi chuyển sang tiền cảnh.");
        return;
      }
      if (ask) requested = true;
      granted = await locationPermission(ask);
      if (current()) setPermission(granted);
      await collector?.reconcile();
    };
    const lifecycle = AppState.addEventListener("change", state => {
      if (state === "active") {
        void resume().catch(() => { if (current()) setMessage("Chưa kiểm tra được quyền vị trí hoặc đồng bộ GPS."); });
      } else {
        void collector?.reconcile();
      }
    });
    if (backgroundQaEnabled()) {
      void import("./native-background").then(async native => {
        if (await native.backgroundLocation.available() && current()) {
          background = native.backgroundLocation;
          unsubscribe = background.subscribe(() => onBackgroundSample?.());
          setBackgroundAvailable(true);
          await resume();
        }
      }).catch(() => { if (current()) setMessage("Runtime chưa hỗ trợ GPS nền QA."); });
    }
    void gpsDeviceStore().then(store => {
      if (!current()) return;
      const display = async () => {
        const e = authorization();
        if (!e) return;
        const rows = await store.list(e.scope);
        if (current()) {
          const now = Date.now();
          setSummary(telemetrySummary(rows, now, e.versions.routeVersion));
          setFreshnessTime(now);
        }
      };
      const changed = () => {
        if (!current()) return;
        setStatus(backgroundOn ? "BACKGROUND_REGISTERED" : collector?.status() ?? "IDLE");
        void display().catch(() => { if (current()) setMessage("Không đọc được telemetry SQLite."); });
      };
      function getClient() {
        const scope = activeScope();
        if (!scope) throw new Error("TRACKING_SCOPE_INACTIVE");
        client ??= gpsFixtureClient(fixtureUsername ?? "", scope, () => Boolean(activeScope()));
        return client;
      }
      const worker = new TelemetrySync(store,
        { send: (scope, samples) => getClient().transport.send(scope, samples) },
        activeScope, () => connected);
      collector = new TrackingCollector(nativeForeground, store, () => ({
        now: Date.now(), eligibility: requested ? authorization() : undefined, permission: granted,
        runtime: "FOREGROUND", foreground: foregroundRoute.current && AppState.currentState === "active",
      }), randomUUID, changed, type => {
        if (current()) setMessage(type === "NATIVE" ? "Không mở được vị trí native." : "Không lưu được mẫu vào SQLite.");
      });
      const reconcileBackground = async () => {
        if (!background) return;
        const wasOn = backgroundOn;
        const running = await background.reconcile();
        const scope = activeScope();
        backgroundOn = Boolean(running && scope && background.isTracking(scope));
        if (!current() || wasOn === backgroundOn) return;
        if (backgroundOn) {
          requested = false;
          await collector?.reconcile();
          setPermission("BACKGROUND");
        } else {
          setPermission(await locationPermission());
          setMessage("GPS nền đã dừng. Kiểm tra lại quyền, phiên và phân công.");
        }
      };
      onBackgroundSample = () => {
        if (current() && AppState.currentState === "active") {
          const scope = activeScope();
          if (backgroundOn && (!scope || !background?.isTracking(scope))) {
            void reconcileBackground().then(changed).catch(() => setMessage("Chưa kiểm tra được GPS nền."));
          } else changed();
        }
      };
      resume = async () => {
        if (requested) await refreshPermission(false);
        await reconcileBackground();
        if (backgroundOn) await worker.sync();
        changed();
      };
      setRuntime({
        permission: refreshPermission,
        async enableBackground() {
          if (!background || !activeScope() || !focused.current || AppState.currentState !== "active") return;
          if (!await background.requestPermission() || !activeScope()) {
            if (current()) setMessage("Cần quyền vị trí nền và thông báo để bật theo dõi. Bạn có thể dùng GPS tiền cảnh.");
            return;
          }
          requested = false;
          await collector?.reconcile();
          if (!activeScope() || AppState.currentState !== "active") {
            if (current()) setMessage("Hãy quay về màn thực thi và bật lại GPS nền.");
            return;
          }
          // The durable grant is bound to the signed-in session, not the screen lifetime.
          backgroundOn = await background.start(() => isCurrent(session) ?
            trackingEligibility(repository, session, assignmentId) : undefined);
          if (!backgroundOn) {
            if (current()) setMessage("Chưa đăng ký được GPS nền cho chuyến này.");
          } else if (current()) setPermission("BACKGROUND");
          changed();
        },
        async disableBackground() {
          await background?.stop();
          backgroundOn = false;
          if (current()) setPermission(await locationPermission());
          changed();
        },
        async reconcile() {
          await reconcileBackground();
          await collector?.reconcile();
          if (client && !activeScope()) {
            const closing = client;
            client = undefined;
            await closing.close().catch(() => undefined);
          }
          changed();
        },
        setOnline(next) { connected = next; },
        async sync() { await worker.sync(); await display(); },
        async readback() {
          const scope = activeScope();
          if (!scope) throw new Error("TRACKING_SCOPE_INACTIVE");
          await getClient().readback(await store.list(scope));
        },
      });
      changed();
    }).catch(() => { if (current()) setMessage("Không mở được kho SQLite GPS."); });
    return () => {
      live = false;
      lifecycle.remove();
      void collector?.close();
      unsubscribe?.();
      void client?.close().catch(() => undefined);
    };
  }, [assignmentId, fixtureUsername, isCurrent, repository, session, supported]);

  useEffect(() => {
    void runtime?.reconcile();
  }, [runtime, trackingRoute, versionKey]);

  const measuredAt = summary?.latestMeasuredAt;
  useEffect(() => {
    if (measuredAt === undefined) return;
    const expiresIn = measuredAt + fixtureTiming.maxAgeMs + 1 - Date.now();
    if (expiresIn <= 0) return;
    // This timer updates the display only. Native callbacks supply all GPS samples.
    const timer = setTimeout(() => setFreshnessTime(Date.now()), expiresIn);
    return () => clearTimeout(timer);
  }, [measuredAt]);

  async function act(work: () => Promise<void>, feedback?: string) {
    if (!session || job.current) return;
    job.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      await work();
      if (isCurrent(session) && focused.current && feedback) setMessage(feedback);
    } catch { if (isCurrent(session) && focused.current) setMessage("Thao tác chưa hoàn tất. Hãy kiểm tra fixture và quyền vị trí."); }
    finally {
      job.current = false;
      if (isCurrent(session) && focused.current) setBusy(false);
    }
  }

  return <Card>
    <Text accessibilityRole="header" style={styles.heading}>GPS DV5 · Fixture</Text>
    <Text style={styles.meta}>{backgroundAvailable ?
      "Chỉ lấy mẫu synthetic trên Android Emulator. GPS nền yêu cầu quyền vị trí riêng." :
      "Chỉ lấy mẫu synthetic trên Android Emulator trong màn thực thi hoặc bản đồ của cùng chuyến."}</Text>
    <Text style={styles.body}>{!supported ? "Runtime không hỗ trợ GPS QA" :
      !eligible?.active ? "GPS đã dừng" :
        status === "BACKGROUND_REGISTERED" ? "Dịch vụ GPS nền đã đăng ký" :
          status === "RUNNING" ? "Đang thu vị trí tiền cảnh" :
            status === "STARTING" ? "Đang mở bộ thu vị trí" : "GPS chưa bắt đầu"}</Text>
    <Text style={styles.meta}>{states[permission]} · {online ? "Fixture có kết nối" : "Fixture mất kết nối"}</Text>
    <Text style={styles.body}>Chờ gửi: {summary?.pending ?? 0} · Đã xác nhận: {summary?.synced ?? 0}</Text>
    <Text style={styles.meta}>{fresh[evaluateFreshness(measuredAt, freshnessTime)]}</Text>
    {summary?.latestMeasuredAt !== undefined && <Text style={styles.meta}>
      Lần đo · {new Date(summary.latestMeasuredAt).toLocaleTimeString("vi-VN")}{summary.accuracy !== null ? " · ±" + summary.accuracy + " m" : ""}
    </Text>}
    {summary?.latestReceivedAt !== undefined && <Text style={styles.meta}>
      Lần đồng bộ · {new Date(summary.latestReceivedAt).toLocaleTimeString("vi-VN")}
    </Text>}
    {eligible?.active && runtime && <>
      {status !== "BACKGROUND_REGISTERED" && <Action
        label={permission === "FOREGROUND" ? "Kiểm tra quyền vị trí" : "Cho phép GPS tiền cảnh"}
        disabled={busy} onPress={() => void act(() => runtime.permission(true))} />}
      {backgroundAvailable && (status === "BACKGROUND_REGISTERED" ?
        <Action label="Dừng GPS nền" disabled={busy} onPress={() => void act(runtime.disableBackground)} /> :
        <Action label="Cho phép GPS nền QA" disabled={busy} onPress={() => void act(runtime.enableBackground)} />)}
      <Action label={online ? "Giả lập mất mạng GPS" : "Khôi phục kết nối GPS"} disabled={busy}
        onPress={() => {
          runtime.setOnline(!online);
          setOnline(!online);
          if (!online) void act(() => runtime.sync());
        }} />
      <Action label="Đồng bộ mẫu GPS" disabled={!online || busy} onPress={() => void act(() => runtime.sync())} />
      <Action label="Ghi đối chiếu SQLite GPS" disabled={busy} onPress={() =>
        void act(() => runtime.readback(), "Đã ghi bằng chứng SQLite GPS.")} />
    </>}
    {message && <Text accessibilityLiveRegion="polite" style={styles.body}>{message}</Text>}
  </Card>;
}
