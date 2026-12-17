import { directions, directionsUrl } from "../../../shared/directions";
import Constants from "expo-constants";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Component, lazy, Suspense, useCallback, useState, type PropsWithChildren } from "react";
import { AppState, Platform, ScrollView, StyleSheet, Text, TurboModuleRegistry, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { displayTime } from "../../../driver-readonly/model";
import { Action, Card, styles as ui } from "../../../driver-readonly/ui";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { androidQaReleaseMode, fixtureMode } from "../../fixture-mode";
import { gpsDeviceStore } from "../gps/native-store";
import { FixtureError, type Session } from "../repository";
import { useDriverV2Session } from "../session";
import { readDriverMap } from "./read-map";
import { useDriverProduct } from "../product-read";
import { canLoadMapRenderer } from "./renderer-gate";
import { DriverEntry, DriverHeader, DriverSection } from "../product-ui";
import { StitchIcon } from "../../../shared/components/StitchIcon";

const NativeMap = lazy(() => import("./native-map"));
type Projection = Awaited<ReturnType<typeof readDriverMap>>;
type ReadState = { session: Session; id: string; refresh: number; projection?: Projection; error?: string; telemetryUnavailable?: boolean };
const routeLabels = { READY: "Tuyến đã công bố", STALE: "Tuyến cần cập nhật",
  INVALID: "Hình học tuyến không hợp lệ", MISSING: "Chưa có hình học tuyến đã công bố" };
const gpsLabels = { FRESH: "GPS mới", STALE: "GPS đã cũ", MISSING: "Chưa có GPS",
  INVALID: "Mẫu GPS không hợp lệ", FUTURE: "Thời điểm đo GPS không hợp lệ", WRONG_SCOPE: "Không có GPS đúng chuyến" };
const stopLabels = { COMPLETED: "Đã rời điểm", CURRENT: "Điểm hiện tại", REMAINING: "Chưa hoàn tất" };

class RendererBoundary extends Component<PropsWithChildren, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <Text accessibilityRole="alert" style={ui.body}>Không mở được MapLibre. Xem danh sách điểm dừng bên dưới.</Text>
      : this.props.children;
  }
}

export function DriverMapScreen() {
  const product = useDriverProduct();
  return product ? <ProductMap read={product.readMap} readPosition={product.readMapPosition} report={product.handleExecutionError} /> : <FixtureMap />;
}

function ProductMap({ read, readPosition, report }: {
  read: NonNullable<ReturnType<typeof useDriverProduct>>["readMap"];
  readPosition: NonNullable<ReturnType<typeof useDriverProduct>>["readMapPosition"];
  report(error: unknown): void;
}) {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [result, setResult] = useState<{ id: string; attempt: number; projection?: Projection; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [position, setPosition] = useState<{ id: string; readback?: Awaited<ReturnType<typeof readPosition>> }>();
  useFocusEffect(useCallback(() => {
    if (typeof id !== "string") return;
    let active = true;
    void read(id).then(projection => {
      if (active) setResult({ id, attempt, projection });
    }, error => {
      if (active) { setResult({ id, attempt, error: "Không đọc được bản đồ chuyến." }); report(error); }
    });
    return () => { active = false; };
  }, [attempt, id, read, report]));
  useFocusEffect(useCallback(() => {
    if (typeof id !== "string") return;
    let active = true, busy = false;
    setPosition(undefined);
    async function update(tripId: string) {
      if (!active || busy || AppState.currentState !== "active") return;
      busy = true;
      try {
        const readback = await readPosition(tripId);
        if (active) setPosition({ id: tripId, readback });
      } catch (error) {
        if (active) { setPosition({ id: tripId }); report(error); }
      } finally { busy = false; }
    }
    void update(id);
    const timer = setInterval(() => void update(id), 10_000);
    const app = AppState.addEventListener("change", state => { if (state === "active") void update(id); });
    return () => { active = false; clearInterval(timer); app.remove(); };
  }, [id, readPosition, report]));
  const visible = result?.id === id && result.attempt === attempt ? result : undefined;
  const projection = visible?.projection;
  const gps = position?.id === id ? position?.readback : undefined;
  const scoped = projection && gps && gps.tripId === projection.tripId && gps.assignmentId === projection.assignmentId &&
    gps.tripVersion >= projection.tripVersion;
  return <MapWorkspace visible={visible && { ...visible,
    projection: scoped ? { ...projection, gps: gps.gps, stops: gps.stops } : projection,
    telemetryUnavailable: position?.id === id && !gps,
  }} live loading={Boolean(id)} refreshRoute={() => setAttempt(n => n + 1)} />;
}

function FixtureMap() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session, repository, isCurrent } = useDriverV2Session();
  const [state, setState] = useState<ReadState>();
  const [refresh, setRefresh] = useState(0);
  const refreshRoute = () => setRefresh(value => value + 1);

  useFocusEffect(useCallback(() => {
    if (!session || typeof id !== "string") return;
    let active = true;
    let busy = false;
    async function read(owner: Session, assignmentId: string) {
      if (busy || !active) return;
      busy = true;
      let telemetryUnavailable = false;
      try {
        const projection = await readDriverMap(repository, owner, assignmentId, isCurrent, async scope => {
          if (Platform.OS !== "android") return [];
          try { return await (await gpsDeviceStore()).list(scope); }
          catch { telemetryUnavailable = true; return []; }
        });
        if (active && isCurrent(owner)) setState({ session: owner, id: assignmentId, refresh, projection, telemetryUnavailable });
      } catch (error) {
        if (active && isCurrent(owner)) setState({ session: owner, id: assignmentId, refresh,
          error: error instanceof FixtureError ? "Không có quyền xem bản đồ chuyến này." : "Không đọc được bản đồ chuyến." });
      } finally { busy = false; }
    }
    void read(session, id);
    const timer = setInterval(() => void read(session, id), 3000);
    return () => { active = false; clearInterval(timer); };
  }, [id, isCurrent, refresh, repository, session]));

  const visible = session && isCurrent(session) && session === state?.session && state?.id === id && state.refresh === refresh ? state : undefined;
  return <MapWorkspace visible={visible} loading={typeof id === "string" && Boolean(session)} refreshRoute={refreshRoute} />;
}

function MapWorkspace({ visible, loading, refreshRoute, live = false }: {
  visible?: Pick<ReadState, "projection" | "error" | "telemetryUnavailable">;
  loading: boolean; refreshRoute(): void;
  live?: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<{ revision: number; id: string }>();
  const [collapsed,setCollapsed] = useState(false);
  const [showStops, setShowStops] = useState(false);
  const projection = visible?.projection;
  const mode = fixtureMode();
  const nativeAvailable = Boolean(projection) && canLoadMapRenderer({
    driverFixture: mode === "DRIVER_V2" || mode === "DRIVER_LIVE",
    driverQaRelease: mode === "DRIVER_LIVE" && androidQaReleaseMode() === "DRIVER_LIVE",
    android: Platform.OS === "android",
    storeClient: Constants.executionEnvironment === "storeClient", applicationId: Constants.expoConfig?.android?.package,
    hasNativeMap: () => Boolean(TurboModuleRegistry.get("MLRNMapViewModule")),
  });
  const selectedStop = selected?.revision === projection?.revision
    ? projection?.stops.find(stop => stop.id === selected?.id) : undefined;
  const current = selectedStop ?? projection?.stops.find(stop => stop.status === "CURRENT");
  const selectStop = (stopId: string) => {
    setCollapsed(false);
    if (projection?.stops.some(stop => stop.id === stopId)) setSelected({ revision: projection.revision, id: stopId });
  };
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");

  return <SafeAreaView style={styles.screen} edges={["bottom", "left", "right"]}>
    {live ? <DriverHeader title="Bản đồ chuyến" reference={projection?.tripNumber} onBack={back} /> : <View style={styles.header}>
      <Text accessibilityRole="header" style={ui.title}>Bản đồ chuyến</Text>
      <Action label="Quay lại" onPress={back} />
    </View>}
    {!projection ? <View style={styles.feedback}>
      <Text accessibilityLiveRegion="polite" style={ui.body}>{visible?.error ??
        (loading ? "Đang đọc bản đồ chuyến…" : "Không tìm thấy chuyến.")}</Text>
      {visible?.error && <Action label="Thử lại" onPress={refreshRoute} />}
    </View> : <>
      <View style={styles.summary}>
        {!live && <Text style={ui.heading}>{projection.tripNumber}</Text>}
        <View style={styles.chips}>
        <View style={styles.statusChip}><StitchIcon name="map" size={15} /><Text style={styles.chipText}>{routeLabels[projection.route.state]}{projection.route.state === "READY"
          ? " · Phiên bản " + projection.route.revision : ""}</Text>
        </View>
        <View style={styles.statusChip}><StitchIcon name="pin" size={15} /><Text style={styles.chipText}>{visible.telemetryUnavailable ? "Vị trí GPS hiện không khả dụng" : gpsLabels[projection.gps.state]}
          {projection.gps.measuredAt !== undefined ? " · " + displayTime(new Date(projection.gps.measuredAt).toISOString()) +
            " · " + (projection.gps.delivery === "PENDING" ? "Đã lưu · Chờ gửi" : live ? "Vị trí từ máy chủ" : "Đã đồng bộ") : ""}</Text></View>
        </View>
      </View>
      <View style={[styles.viewport, !live && styles.fixtureViewport]}>
        {nativeAvailable ? <RendererBoundary key={projection.tripId + ":" + projection.revision}>
          <Suspense fallback={<Text style={ui.meta}>Đang mở MapLibre…</Text>}>
            <NativeMap projection={projection} selectedId={current?.id} selectStop={selectStop} allowRouteFallback={live} />
          </Suspense>
        </RendererBoundary> : <Text style={ui.body}>MapLibre không khả dụng trên bản này. Xem điểm dừng bên dưới.</Text>}
      </View>
      {live && collapsed && current && <View style={{paddingHorizontal:16,paddingTop:8}}>
        <Text style={ui.meta}>Điểm đang xem · {current.sequence} · {stopLabels[current.status]}</Text>
        <Text style={ui.body} numberOfLines={2}>{current.address}</Text>
      </View>}
      {live && <Action label={collapsed ? "Xem chi tiết điểm" : "Thu gọn để xem bản đồ"}
        onPress={() => setCollapsed(value => !value)} />}
      {!collapsed && <ScrollView style={live ? styles.liveStops : styles.stops} contentContainerStyle={styles.stopContent}>
        {!live && <Action label="Cập nhật tuyến" onPress={refreshRoute} />}
        {(!live || current) && <Card>
          <Text style={ui.heading}>{current ? current.sequence + ". " + current.address : "Điểm dừng"}</Text>
          {live && current && <Text style={ui.meta}>{stopLabels[current.status]} · Chỉ đường sẽ mở Google Maps</Text>}
          {live && projection.gps.state !== "FRESH" && <Text style={ui.meta}>Kiểm tra vị trí trong mục GPS của chuyến. Bạn vẫn có thể xem tuyến đã công bố.</Text>}
          {current?.plannedArrivalTime && <Text style={ui.meta}>Dự kiến theo kế hoạch · {displayTime(current.plannedArrivalTime)}</Text>}
          {current?.actualArrivalAt !== undefined && <Text style={ui.meta}>Đã đến · {displayTime(new Date(current.actualArrivalAt).toISOString())}</Text>}
          {live && current?.position && directionsUrl({latitude: current.position[1],longitude: current.position[0]}) &&
            <Action label="Chỉ đường bằng Google Maps" onPress={() => {
              if (current.position) void directions({latitude: current.position[1],longitude:current.position[0]});
            }} />}
          {!live && <Text style={ui.meta}>Chưa có ETA dự báo.</Text>}
        </Card>}
        {live && <DriverSection title="Hành trình">
          <DriverEntry title={showStops ? "Thu gọn điểm dừng" : "Xem điểm dừng"} detail={projection.stops.length + " điểm"} icon="orders"
            onPress={() => setShowStops(value => !value)} />
        </DriverSection>}
        {(!live || showStops) && projection.stops.map(stop => <Action key={stop.id} selected={stop.id === current?.id}
          label={stop.sequence + ". " + stop.address + " · " + stopLabels[stop.status] +
            (stop.position ? "" : " · Chưa có tọa độ")} onPress={() => selectStop(stop.id)} />)}
        {live && showStops && <Action label="Cập nhật tuyến" onPress={refreshRoute} />}
      </ScrollView>}
    </>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: driverTheme.colors.background },
  header: { paddingHorizontal: 12, flexDirection: "row", flexWrap: "wrap", alignItems: "center",
    justifyContent: "space-between", gap: 4 },
  summary: { paddingHorizontal: 12, paddingVertical: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  statusChip: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%",
    paddingVertical: 4, paddingHorizontal: 8, backgroundColor: "#E8EDFF", borderRadius: 12 },
  chipText: { ...driverTheme.type.label, flexShrink: 1, color: driverTheme.colors.primary },
  viewport: { flex: 1, minHeight: 0, paddingHorizontal: 12 },
  fixtureViewport: { flex: 3, minHeight: 258 },
  stops: { flex: 2 },
  liveStops: { flexGrow: 0, flexShrink: 0, maxHeight: "32%" },
  stopContent: { padding: 12, gap: 8 },
  feedback: { padding: 16, gap: 8 },
});
