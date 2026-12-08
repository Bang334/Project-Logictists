import { randomUUID } from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import { AppState, Text } from "react-native";
import { TrackingCollector } from "../driver-v2/gps/collector";
import { liveNativeForeground, locationPermission } from "../driver-v2/gps/expo-foreground";
import { gpsDeviceStore } from "../driver-v2/gps/native-store";
import type { Eligibility, Permission } from "../driver-v2/gps/lifecycle";
import { ShopButton, ShopCard } from "../shop/shop-ui";
import { HubHttpError, type HubSession } from "./transport";
import type { LiveExecution, createDriverHubAdapter } from "./driver-adapter";
import { persistedGpsSample } from "./gps-sequence";

export function LiveGps({ api, authority, session, execution, assignmentVersion, isCurrent, onError, onExpired, onRenew }: {
  api: ReturnType<typeof createDriverHubAdapter>; session: HubSession; execution: LiveExecution; assignmentVersion: number;
  authority: string; isCurrent(session: HubSession): boolean; onError(error: unknown): void; onExpired(): void; onRenew(execution: LiveExecution): void;
}) {
  const [enabled, enable] = useState(false);
  const [message, setMessage] = useState<string>();
  const [position, setPosition] = useState<Awaited<ReturnType<typeof api.latestGps>>>();
  const [pending, setPending] = useState(0);
  const [heartbeatAt, setHeartbeatAt] = useState(0);
  const latestLease = useRef(execution);
  useEffect(() => { latestLease.current = execution; }, [execution]);
  const { id: executionId, assignmentId, tripId } = execution;

  useEffect(() => {
    const scope = { ownerId: JSON.stringify([authority, session.user.id]), assignmentId, tripId, executionId, generation: 0 };
    let lease = latestLease.current;
    let running = true, allowed = true, sending = false, renewing = false;
    let permission: Permission = "UNREQUESTED";
    let collector: TrackingCollector | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const active = () => running && allowed && isCurrent(session) && Date.parse(lease.expiresAt) > Date.now();
    const foreground = () => AppState.currentState === "active";
    const state = (): Eligibility | undefined => active() ? { active: true, actor: "PRIMARY", primaryCount: 1,
      accepted: true, start: "CONFIRMED", complete: "NONE", expiresAt: Date.parse(lease.expiresAt), scope,
      versions: { assignmentVersion, tripVersion: lease.tripVersion } } : undefined;
    const stop = () => {
      allowed = false;
      void collector?.close();
      if (running && isCurrent(session)) onExpired();
    };
    const resetExpiry = () => {
      clearTimeout(expiryTimer);
      expiryTimer = setTimeout(stop, Math.max(0, Date.parse(lease.expiresAt) - Date.now()));
    };
    const failed = (error: unknown) => {
      if (!running || !isCurrent(session)) return;
      if (error instanceof HubHttpError && [401, 403, 404].includes(error.status)) {
        onError(error);
        stop();
      } else setMessage("GPS chưa đồng bộ. Các mẫu vẫn được giữ trên thiết bị.");
    };
    let flush = async () => {};
    const initial = async () => {
      if (!active() || !foreground()) return;
      try { permission = await locationPermission(true); }
      catch { if (active()) setMessage("Không thể kiểm tra quyền GPS trên thiết bị."); return; }
      if (!active()) return;
      if (permission !== "FOREGROUND") {
        setMessage("Cần bật dịch vụ vị trí và cấp quyền khi dùng ứng dụng.");
        enable(false);
        return;
      }
      const store = await gpsDeviceStore().catch(() => null);
      if (!store) { if (active()) setMessage("Không mở được bộ nhớ SQLite GPS trên thiết bị."); return; }
      if (!active()) return;
      flush = async () => {
        if (sending || !active() || !foreground()) return;
        sending = true;
        try {
          const rows = (await store.list(scope, true)).slice(0, 20);
          if (!active() || !foreground()) return;
          setPending(rows.length);
          if (!rows.length) return;
          const samples = rows.map(row => {
            const sample = persistedGpsSample(row, scope);
            return { sequence: sample.sequence, measuredAt: sample.measuredAt,
              latitude: Number(sample.latitude.toFixed(7)), longitude: Number(sample.longitude.toFixed(7)),
              ...(sample.accuracyM === null ? {} : { accuracyM: Number(sample.accuracyM.toFixed(2)) }) };
          });
          const ack = await api.uploadGps(session, lease, samples, randomUUID());
          if (!active()) return;
          const ids = new Map(samples.map((sample, index) => [sample.sequence, rows[index].sample.id]));
          await store.acknowledge(scope, ack.map(entry => ({ id: ids.get(entry.sequence)!, receivedAt: Date.parse(entry.receivedAt) })));
          const next = await api.latestGps(session, lease);
          if (active()) { setPosition(next); setPending((await store.list(scope, true)).length); setMessage(undefined); }
        } catch (error) { failed(error); }
        finally { sending = false; }
      };
      const source = { watch: (mode: "FOREGROUND" | "BACKGROUND", receive: Parameters<typeof liveNativeForeground.watch>[1]) =>
        liveNativeForeground.watch(mode, sample => {
          if (sample.measuredAt >= Date.parse(lease.startedAt) && sample.measuredAt <= Date.now()) receive(sample);
        }) };
      collector = new TrackingCollector(source, store, () => ({ eligibility: state(), permission,
        now: Date.now(), runtime: "FOREGROUND", foreground: foreground() }), randomUUID, () => { void flush(); },
      () => { if (active()) setMessage("Không thể thu hoặc lưu vị trí GPS."); });
      await collector.reconcile();
      if (active()) setMessage("Đang thu vị trí khi mở màn hình chuyến.");
    };
    const app = AppState.addEventListener("change", state => {
      if (state === "active" && !active()) stop();
      else void collector?.reconcile();
    });
    const heartbeat = setInterval(() => {
      if (!active() || !foreground() || renewing) return;
      setHeartbeatAt(Date.now());
      renewing = true;
      void api.renew(session, lease, randomUUID()).then(next => {
        if (!active()) return;
        lease = next;
        onRenew(next);
        resetExpiry();
        void flush();
      }).catch(failed).finally(() => { renewing = false; });
    }, 60_000);
    const uploader = setInterval(() => { void flush(); }, 10_000);
    resetExpiry();
    if (enabled) void initial().catch(failed);
    return () => {
      running = false;
      clearInterval(heartbeat);
      clearInterval(uploader);
      clearTimeout(expiryTimer);
      app.remove();
      void collector?.close();
    };
  }, [api, authority, session, executionId, assignmentId, tripId, assignmentVersion, isCurrent, onError, onExpired, onRenew, enabled]);

  return <ShopCard>
    <Text>{message ?? "Có phiên GPS được máy chủ xác nhận."}</Text>
    {position && <Text>{position.freshness === "FRESH" && heartbeatAt - Date.parse(position.measuredAt) <= 120_000
      ? "Vị trí đã đồng bộ" : "Vị trí có thể đã cũ"} · {new Date(position.measuredAt).toLocaleTimeString("vi-VN")}</Text>}
    {pending > 0 && <Text>{pending} mẫu đang chờ đồng bộ.</Text>}
    <ShopButton label={enabled ? "Dừng GPS trên thiết bị" : "Bật GPS tiền cảnh"} onPress={() => { setMessage(undefined); enable(!enabled); }} />
  </ShopCard>;
}
