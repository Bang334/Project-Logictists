import { displayDay, groupByVietnamDay, stopStatusLabel, stopTypeLabel } from "../../../driver-readonly/model";
import { Sheet, Row } from "../../driver-v2/compact";
import { lazy, Suspense, useCallback, useState } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, TextInput, TurboModuleRegistry, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { compactReference } from "../../../shared/format-reference";
import { StitchIcon } from "../../../shared/components/StitchIcon";
import type { ShopFixtureSession } from "../fixture-repository";
import { formatOrderTime, orderNumber } from "../order-management/order-format";
import { validOrderId } from "../order-management/order-projections";
import { useOrderRead } from "../order-management/use-order-read";
import { useShopFixture } from "../shop-session";
import { ShopButton, ShopCard, ShopHeading, ShopPage, ShopReference, ShopRoute, styles } from "../shop-ui";
import { isShipmentView, shipmentViews } from "./shipment-model";
import type { Shipment, ShipmentView } from "./shipment-model";

const { colors, spacing, radius, touchTarget } = driverTheme;
const VehicleMap = lazy(() => import("./shop-vehicle-map"));
const tripLabels = {
  DISPATCHED: "Đã phân chuyến", IN_PROGRESS: "Đang vận chuyển", COMPLETED: "Chuyến đã kết thúc",
};
const freshnessLabels = {
  FRESH: "GPS còn mới", STALE: "GPS đã cũ", MISSING: "Chưa có GPS",
  FUTURE: "Thời gian GPS ở tương lai", INVALID: "GPS không hợp lệ",
};
const riskLabels = {
  ON_TRACK: "Trong hạn", AT_RISK: "Có nguy cơ giao trễ", LATE: "Đã ghi nhận trễ",
  UNKNOWN: "Chưa đủ dữ liệu đánh giá nguy cơ",
};
const exceptionLabels = {
  MISSING: "Thiếu kiện", DAMAGED: "Kiện hư hỏng", REJECTED: "Kho đích từ chối",
  HELD: "Chờ xử lý", RETURNED: "Trả về kho nguồn", WRONG_HUB: "Sai kho", UNKNOWN: "Chưa xác định",
};
const custodyLabels = {
  SOURCE: "Kho nguồn", TRIP: "Trên chuyến", DESTINATION: "Kho đích", OTHER_HUB: "Kho khác", UNKNOWN: "Chưa xác minh",
};
const deliveryLabels = {
  DELIVERED: "Đã giao", NOT_DELIVERED: "Chưa giao thành công", UNCONFIRMED: "Chưa xác nhận",
};

function formatMs(value?: number) {
  return value !== undefined && Number.isFinite(new Date(value).getTime())
    ? formatOrderTime(new Date(value).toISOString()) : undefined;
}

const settledShipment = (shipment: Shipment) => !!shipment.completed && shipment.packages.length > 0 &&
  shipment.packages.every(pkg => !!pkg.acceptedAt);
export function ShopShipmentScreen() {
  const { orderId, view, tripId, packageId } = useLocalSearchParams();
  const router = useRouter();
  const { repository } = useShopFixture();
  const validView = isShipmentView(view) ? view : undefined;
  const load = useCallback((session: ShopFixtureSession) => repository.shipment(session, orderId, view, {
    tripId, packageId,
  }), [repository, orderId, view, tripId, packageId]);
  const key = JSON.stringify([orderId, view, tripId, packageId]);
  const { loading, outcome, reload } = useOrderRead(key, load, repository.live && (validView === "tracking" || validView === "eta") ? 15_000 : undefined, false, undefined, settledShipment);
  const shipment = outcome && "data" in outcome ? outcome.data : undefined;
  const fallback = useCallback(() => {
    if (validOrderId(orderId)) router.replace({ pathname: "/shop/orders/[orderId]", params: { orderId } });
    else router.replace("/shop/orders");
  }, [router, orderId]);
  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (router.canGoBack()) return false;
      fallback();
      return true;
    });
    return () => subscription.remove();
  }, [router, fallback]));

  return <SafeAreaView edges={["bottom"]} style={styles.screen}>
    <ShopPage title={validView ? shipmentViews[validView] : "Tiến độ đơn hàng"}
      onBack={() => router.canGoBack() ? router.back() : fallback()}>
      {loading && <ActivityIndicator accessibilityLabel="Đang tải tiến độ" color={colors.primary} />}
      {!loading && outcome && "message" in outcome && <>
        <ScreenMessage message={outcome.message} />
        {!outcome.notFound && <ShopButton label="Thử tải lại" onPress={reload} />}
      </>}
      {shipment && validView && <ShipmentContent key={key} shipment={shipment} view={validView} />}
    </ShopPage>
  </SafeAreaView>;
}

function ShipmentContent({ shipment, view }: { shipment: Shipment; view: ShipmentView }) {
  return <>
    <ShopCard>
      <ShopReference code={shipment.number ?? shipment.id} />
      <ShopRoute source={shipment.source.name} destination={shipment.destination.name} />
      <Text style={styles.meta}>{shipment.totals.quantity} kiện · {orderNumber.format(shipment.totals.weightKg)} kg · {orderNumber.format(shipment.totals.volumeM3)} m³</Text>
    </ShopCard>
    {view === "tracking" || view === "eta" ? <Tracking shipment={shipment} etaOnly={view === "eta"} /> :
      view === "timeline" ? <Timeline shipment={shipment} /> :
      view === "receipt" ? <Receipt shipment={shipment} /> :
      view === "handover" ? <Handover shipment={shipment} /> : <Exceptions shipment={shipment} />}
  </>;
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress}
    style={[local.choice, selected && local.selected]}>
    <Text style={[styles.meta, selected && local.selectedText]}>{compactReference(label)}</Text>
  </Pressable>;
}

function RouteDiagram({ shipment, routeState }: { shipment: Shipment; routeState: Shipment["trips"][number]["routeState"] }) {
  return <View style={styles.timeline}>
    <Text style={styles.heading}>Sơ đồ liên kho · Minh họa</Text>
    <Text style={styles.body}>● Kho nguồn · {shipment.source.name}</Text>
    <View style={local.connector} />
    <Text style={styles.body}>● Kho đích · {shipment.destination.name}</Text>
    <Text style={styles.meta}>{routeState === "MISMATCH" ? "Tuyến không khớp phiên bản phát hành." :
      routeState === "MISSING" ? "Chưa có tuyến phát hành." : "Có kế hoạch tuyến trong dữ liệu mẫu."}</Text>
  </View>;
}

function Tracking({ shipment, etaOnly }: { shipment: Shipment; etaOnly: boolean }) {
  const router = useRouter();
  const [tripId, setTripId] = useState(shipment.requestedTripId ?? shipment.trips[0]?.tripId);
  const [packageId, setPackageId] = useState(shipment.requestedPackageId);
  const [showReceipts,setShowReceipts] = useState(false);
  const [pickPackage,setPickPackage] = useState(false);
  const trip = shipment.trips.find(item => item.tripId === tripId) ?? shipment.trips[0];
  if (!trip) return <ShopCard><Text style={styles.body}>Đơn chưa có chuyến.</Text></ShopCard>;
  const packages = shipment.packages.filter(item => trip.packageIds.includes(item.packageId));
  const chosen = packages.find(item => item.packageId === packageId);
  const shownPackages = chosen ? [chosen] : packages;
  const received = shipment.packages.filter(item => item.acceptedAt).length;
  const acceptedHere = shownPackages.filter(item => item.acceptanceTripId === trip.tripId && item.acceptedAt);

  return <>
    <ShopCard>
      {shipment.live && !shipment.requestedTripId && !shipment.requestedPackageId && <View style={styles.timeline}>
        <Text style={styles.heading}>Kho đích đã nhận {received}/{shipment.packages.length} kiện</Text>
        {shipment.packages.filter(p => p.damaged || p.intact || (p.missingAtDestination && !p.acceptedAt)).map(p =>
          <Text key={p.packageId} style={styles.body}>{compactReference(p.code ?? p.packageId)} · {p.intact ? "Nguyên vẹn" : p.damaged ? "Kiện hư hỏng" : "Thiếu kiện tại kho đích"}</Text>)}
        {received > 0 && received < shipment.packages.length && <>
          {shipment.packages.some(p => !p.acceptedAt && !p.missingAtDestination) && <Text style={styles.body}>Còn chờ kho nhận · {shipment.packages.filter(p => !p.acceptedAt && !p.missingAtDestination).slice(0,3).map(p => compactReference(p.code ?? p.packageId)).join(", ")}{shipment.packages.filter(p => !p.acceptedAt && !p.missingAtDestination).length > 3 ? "…" : ""}</Text>}
          <Text style={styles.meta}>Nếu thiếu hoặc hư hỏng, liên hệ kho nhận và cung cấp mã đơn, mã kiện để đối chiếu.</Text>
        </>}
      </View>}
      <ShopHeading icon="truck" title="Chuyến của đơn" />
      <View style={local.choices}>{shipment.trips.map(item => <Choice key={item.tripId} label={item.number ?? item.tripId}
        selected={trip.tripId === item.tripId} onPress={() => { setTripId(item.tripId); setPackageId(undefined); }} />)}</View>
      {shipment.live && packages.length > 4 && <>
        <Row title={chosen ? compactReference(chosen.code ?? chosen.packageId) : "Tất cả kiện của chuyến"}
          hint={"Lọc trong " + packages.length + " kiện"} press={() => setPickPackage(true)} />
        {pickPackage && <Sheet title="Chọn kiện theo dõi" close={() => setPickPackage(false)}>
          <Row title="Tất cả kiện của chuyến" selected={!chosen} press={() => {setPackageId(undefined);setPickPackage(false);}} />
          {packages.map(item => <Row key={item.packageId} title={item.code ?? item.packageId}
            hint={item.acceptedAt && item.acceptanceTripId === trip.tripId ? "Đã tiếp nhận · "+formatOrderTime(item.acceptedAt) : undefined}
            selected={item.packageId === chosen?.packageId} press={() => {setPackageId(item.packageId);setPickPackage(false);}} />)}
        </Sheet>}
      </>}
      {shipment.live && packages.length > 1 && packages.length <= 4 && <View style={local.choices}>
        <Choice label="Tất cả kiện của chuyến" selected={!chosen} onPress={() => setPackageId(undefined)} />
        {packages.map(item => <Choice key={item.packageId} label={item.code ?? item.packageId}
          selected={chosen?.packageId === item.packageId} onPress={() => setPackageId(item.packageId)} />)}
      </View>}
      <Text style={styles.badge}>{shipment.live && "Chuyến xe · "}{trip.status ? tripLabels[trip.status] : "Chưa có trạng thái chuyến"}</Text>
      {trip.status === "COMPLETED" && !shipment.completed && (!shipment.live || received === shipment.packages.length) &&
        <Text style={styles.meta}>Chuyến đã kết thúc. Đơn còn chờ xác nhận hoàn thành.</Text>}
    </ShopCard>
    {shipment.live && shownPackages.length > 0 && <Text style={styles.body}>
      Kho đích đã tiếp nhận trên chuyến này · {acceptedHere.length}/{shownPackages.length} kiện
      {shownPackages.length === 1 && acceptedHere[0]?.acceptedAt ? " · " + formatOrderTime(acceptedHere[0].acceptedAt) : ""}
    </Text>}
    {shipment.live && acceptedHere.length > 0 && shownPackages.length > 1 && <>
      <Row title="Biên nhận theo kiện" hint="Xem thời gian kho tiếp nhận" press={()=>setShowReceipts(!showReceipts)}/>
      {showReceipts && acceptedHere.map(p=><Text key={p.packageId} style={styles.body}>
        {p.code ?? p.packageId} · {formatOrderTime(p.acceptedAt)}
      </Text>)}
    </>}
    {shipment.live ? <LiveArrivalSummary trip={trip} expanded={etaOnly} packageId={chosen?.packageId}
      received={shownPackages.length > 0 && acceptedHere.length === shownPackages.length} />
      : <EtaSummary trip={trip} expanded={etaOnly} />}
    {!etaOnly && <ShopCard>
      <Text style={styles.heading}>Các mốc của xe</Text>
      {shipment.live ? groupByVietnamDay(trip.stops ?? [], stop => stop.plannedArrival ?? stop.actualArrival ??
        stop.actualDeparture).map(([day, stops]) => <View key={day ?? "undated"}>
        <Text accessibilityRole="header" style={styles.heading}>{day ? displayDay(day) : "Mốc chưa có ngày"}</Text>
        {stops.map((stop, index) => <TrackingMilestone key={stop.id}
          number={stop.sequence} done={stop.status === "COMPLETED"} last={index === stops.length - 1}>
          <Text style={styles.heading}>{stop.location ?? stopTypeLabel(stop.type)}</Text>
          <Text style={styles.meta}>{stopStatusLabel(stop.status)}</Text>
          {stop.plannedArrival && <Text style={styles.meta}>Dự kiến theo lịch · {formatOrderTime(stop.plannedArrival)}</Text>}
          {stop.actualArrival && <Text style={styles.meta}>Đã đến · {formatOrderTime(stop.actualArrival)}</Text>}
          {stop.actualDeparture && <Text style={styles.meta}>Đã rời kho · {formatOrderTime(stop.actualDeparture)}</Text>}
        </TrackingMilestone>)}
      </View>) : <RouteDiagram shipment={shipment} routeState={trip.routeState} />}
    </ShopCard>}
    {!etaOnly && <>
      {!!shownPackages.length && <ShopCard>
        <ShopReference prefix="Kiện của chuyến " code={trip.number ?? trip.tripId} />
        {shownPackages.map(item => (
          <View key={item.packageId} style={styles.timeline}>
            <Text style={styles.body}>{compactReference(item.code ?? item.packageId)} · {item.name}</Text>
            {item.custody && <Text style={styles.meta}>Kho đang giữ kiện · {item.custody}</Text>}
            <Text style={styles.meta}>{acceptedHere.includes(item) ? "Kho đích đã thực nhận" :
              item.currentTripId === trip.tripId ? "Kiện đang trên xe · Chờ kho đích tiếp nhận" :
                item.reportedAt ? "Tài xế đã báo bàn giao · Chờ kho đích" :
                item.receiptAt ? "Kho nguồn đã tiếp nhận" : "Chưa xác nhận tiếp nhận"}</Text>
          </View>
        ))}
      </ShopCard>}
      {(!shipment.live || !shownPackages.length || acceptedHere.length < shownPackages.length) && <ShopButton label="Xem ETA và nguy cơ trễ" onPress={() => router.push({
        pathname: "/shop/orders/[orderId]/[view]", params: { orderId: shipment.id, view: "eta", tripId: trip.tripId,
          ...(chosen ? { packageId: chosen.packageId } : {}) },
      })} />}
      <ShopButton label="Xem timeline chuyến" onPress={() => router.push({
        pathname: "/shop/orders/[orderId]/[view]", params: { orderId: shipment.id, view: "timeline", tripId: trip.tripId,
          ...(chosen ? { packageId: chosen.packageId } : {}) },
      })} />
    </>}
  </>;
}

function planDifference(plan?: string, reference?: string) {
  if (!plan || !reference) return;
  const minutes = Math.floor((Date.parse(reference) - Date.parse(plan)) / 60000);
  if (minutes > 0) return minutes < 60 ? minutes + " phút"
    : Math.floor(minutes / 60) + " giờ" + (minutes % 60 ? " " + minutes % 60 + " phút" : "");
}

function etaReason(freshness: keyof typeof freshnessLabels, reason?: string) {
  if (freshness === "STALE") return "Vị trí đã cũ. Chờ GPS mới để dự báo.";
  if (freshness !== "FRESH") return "Chưa có vị trí hợp lệ để dự báo.";
  if (reason && ["NO_SUITABLE_EDGE", "ROUTE_NOT_FOUND", "ROUTING_REQUEST_REJECTED", "INVALID_ROUTING_LOCATION", "ROUTING_UNAVAILABLE"].includes(reason))
    return "Chưa tính được tuyến đường từ vị trí mới nhất.";
  if (reason === "REST_TIMING_UNCERTAIN") return "Chưa xác định được thời gian nghỉ còn lại.";
  if (reason === "EXECUTION_PROGRESS_UNCERTAIN" || reason === "REMAINING_SERVICE_UNKNOWN")
    return "Chờ cập nhật tiến độ phục vụ tại kho.";
  return "Chưa đủ dữ liệu để dự báo giờ đến.";
}

function LiveArrivalSummary({ trip, expanded, packageId, received }: {
  trip: Shipment["trips"][number]; expanded: boolean; packageId?: string; received: boolean;
}) {
  const candidate = trip.liveTracking;
  const tracking = candidate?.tripId === trip.tripId && (!packageId || candidate.packageIds.includes(packageId))
    ? candidate : undefined;
  if (received) return <ShopCard><Text style={styles.heading}>Đã kết thúc theo dõi kiện</Text>
    <Text style={styles.meta}>Kho đích đã tiếp nhận đủ trong phạm vi đang xem.</Text></ShopCard>;
  const position = tracking?.position;
  const arrivals = tracking?.arrivals.filter(row => !packageId || row.packageIds.includes(packageId)) ?? [];
  const age = position && tracking ? Date.parse(tracking.asOf) - Date.parse(position.measuredAt) : Number.NaN;
  let freshness: keyof typeof freshnessLabels = tracking?.freshness ?? "MISSING";
  if (freshness === "FRESH") {
    if (!position) freshness = "MISSING";
    else if (!Number.isFinite(age)) freshness = "INVALID";
    else if (age < 0) freshness = "FUTURE";
    else if (age > 120_000) freshness = "STALE";
  }
  return <ShopCard>
    <ShopHeading icon="clock" title="ETA và vị trí GPS" />
    <Text style={styles.body}>{freshnessLabels[freshness]}</Text>
    {position && tracking && (freshness === "FRESH" || freshness === "STALE") && <>
      <Text style={styles.meta}>Vị trí GPS gần nhất · Đo lúc {formatOrderTime(position.measuredAt)}</Text>
      {position.receivedAt && <Text style={styles.meta}>Máy chủ nhận GPS lúc {formatOrderTime(position.receivedAt)}</Text>}
      {TurboModuleRegistry.get("MLRNMapViewModule") && <Suspense fallback={<Text style={styles.meta}>Đang tải bản đồ…</Text>}>
        <VehicleMap key={trip.tripId} position={position} stale={freshness === "STALE"} />
      </Suspense>}
    </>}
    {tracking && <Text style={styles.meta}>Tổng hợp theo dõi lúc {formatOrderTime(tracking.asOf)}</Text>}
    {arrivals.map(arrival => {
      const arrived = arrival.actualWarehouseArrivalAt ?? arrival.actualAt;
      const canForecast = freshness === "FRESH" && !arrived && !arrival.predictionUnavailableReason;
      const warehouse = canForecast && arrival.predictedWarehouseArrivalAt;
      const handling = canForecast && !arrival.handlingUnavailableReason && arrival.predictedHandlingAt;
      const predictedAt = canForecast && arrival.predictionSource ? arrival.predictedAt : null;
      const risk = arrival.deadlineAt && (arrival.actualAt || predictedAt) ? arrival.risk : "UNKNOWN";
      const planned = arrival.plannedWarehouseArrivalAt;
      const delta = planDifference(planned, arrived || warehouse || tracking?.asOf);
      const forecast = warehouse || handling || predictedAt;
      return <View key={arrival.stopId} style={styles.timeline}>
      <Text style={styles.heading}>Điểm {arrival.sequence} · Kho nhận</Text>
      {arrived ? <ArrivalTime label="Xe đã đến kho" value={formatOrderTime(arrived) ?? "Chưa rõ giờ"} tone="actual" />
        : <Text style={styles.body}>Chưa ghi nhận xe đến kho</Text>}
      {warehouse && <ArrivalTime label="Dự kiến xe đến kho" value={formatOrderTime(warehouse)!} tone="forecast" />}
      {handling && <ArrivalTime label="Dự kiến đến lượt xử lý hàng" value={formatOrderTime(handling)!} tone="forecast" />}
      {!warehouse && !handling && predictedAt && <ArrivalTime label="Dự báo tại điểm" value={formatOrderTime(predictedAt)!} tone="forecast" />}
      {!arrived && !forecast && <Text style={styles.meta}>{etaReason(freshness, arrival.predictionUnavailableReason)}</Text>}
      {(warehouse || arrived) && !handling && !arrival.actualAt &&
        <Text style={styles.meta}>Chưa xác định được giờ đến lượt xử lý hàng.</Text>}
      {arrival.actualAt && arrival.actualWarehouseArrivalAt && arrival.actualAt !== arrived &&
        <Text style={styles.meta}>Ghi nhận tại điểm · {formatOrderTime(arrival.actualAt)}</Text>}
      {planned && <ArrivalTime label="Kế hoạch đến kho" value={formatOrderTime(planned)!} tone="plan" />}
      {arrival.plannedAt && arrival.plannedAt !== planned &&
        <ArrivalTime label="Kế hoạch tại điểm" value={formatOrderTime(arrival.plannedAt)!} tone="plan" />}
      {delta && <Text style={styles.meta}>{arrived ? "Xe đến muộn" : warehouse ? "Dự kiến đến muộn" : "Đã quá giờ đến kho theo kế hoạch"} · {delta}</Text>}
      {forecast && <Text style={styles.meta}>Dự báo theo tuyến Valhalla, chưa có dữ liệu giao thông trực tiếp.</Text>}
      {forecast && arrival.predictionCalculatedAt && <Text style={styles.meta}>Tính dự báo lúc {formatOrderTime(arrival.predictionCalculatedAt)}</Text>}
      {forecast && arrival.restBasis && arrival.includedRestSec !== undefined && <Text style={styles.meta}>
        {arrival.restBasis === "DRIVER_REPORTED" ? "Ước tính nghỉ còn lại theo ghi nhận tài xế"
          : "Ước tính nghỉ còn lại theo kế hoạch"} · {orderNumber.format(arrival.includedRestSec / 60)} phút
      </Text>}
      {arrival.deadlineAt ? <>
        <Text style={styles.meta}>Hạn cam kết · {formatOrderTime(arrival.deadlineAt)}</Text>
        <Text style={styles.badge}>{riskLabels[risk]}</Text>
      </> : <Text style={styles.meta}>Chưa có thời hạn cam kết để đánh giá nguy cơ trễ.</Text>}
    </View>;
    })}
    {expanded && !packageId && trip.destinationArrivals.filter(arrival => !arrivals.some(row => row.stopId === arrival.stopId))
      .map(arrival => <View key={arrival.stopId} style={styles.timeline}>
        <Text style={styles.heading}>Điểm {arrival.sequence} · Đến kho đích</Text>
        <ArrivalTime label="Theo kế hoạch" value={formatOrderTime(arrival.plannedAt ?? undefined) ?? "Chưa có"} tone="plan" />
        {arrival.actualAt ? <ArrivalTime label="Thực tế tại điểm" value={formatOrderTime(arrival.actualAt)!} tone="actual" />
          : <Text style={styles.meta}>Chưa ghi nhận xe đến điểm này.</Text>}
      </View>)}
    {!arrivals.length && <Text style={styles.meta}>Chưa có dự báo và đánh giá nguy cơ trong phạm vi này.</Text>}
  </ShopCard>;
}

function ArrivalTime({ label, value, tone }: { label: string; value: string; tone: "plan" | "forecast" | "actual" }) {
  const icon = { plan: "orders", forecast: "clock", actual: "check" } as const;
  return <View style={[local.arrivalTime, tone === "forecast" && local.forecastTime, tone === "actual" && local.actualTime]}>
    <StitchIcon name={icon[tone]} size={16} />
    <Text style={[styles.body, local.arrivalText]}>{label} · {value}</Text>
  </View>;
}

function EtaSummary({ trip, expanded }: { trip: Shipment["trips"][number]; expanded: boolean }) {
  const { estimate, deadline } = trip;
  const differenceMs = estimate?.kind === "PREDICTED" && deadline ? estimate.atMs - deadline.atMs : undefined;
  return <ShopCard>
    <Text accessibilityRole="header" style={styles.heading}>{expanded ? "Mốc thời gian vận chuyển" : "ETA và vị trí"}</Text>
    {estimate && <Text style={styles.meta}>Mốc {estimate.milestone === "ARRIVAL" ? "đến điểm giao" : "kho đích thực nhận"} · Kiện {estimate.scope.packageId}</Text>}
    <Text style={styles.body}>Theo kế hoạch · {formatMs(trip.plannedAtMs) ?? "Chưa có"}</Text>
    <Text style={styles.body}>Dự báo · {estimate?.kind === "PREDICTED" ? formatMs(estimate.atMs) : "Chưa có"}</Text>
    <Text style={styles.body}>Thực tế · {estimate?.kind === "ACTUAL" ? formatMs(estimate.atMs) : "Chưa có"}</Text>
    <Text style={styles.meta}>{freshnessLabels[estimate?.freshness ?? "MISSING"]} · Snapshot QA</Text>
    {trip.measuredAtMs !== undefined && <Text style={styles.meta}>GPS đo lúc {formatMs(trip.measuredAtMs)}</Text>}
    {estimate && <Text style={styles.meta}>Tổng hợp lúc {formatMs(estimate.asOfMs)}</Text>}
    {expanded && <>
      <Text style={styles.body}>Hạn theo cam kết mẫu · {formatMs(deadline?.atMs) ?? "Chưa có"}</Text>
      <Text style={styles.badge}>{riskLabels[trip.risk]}</Text>
      {differenceMs !== undefined && differenceMs > 0 &&
        <Text style={styles.body}>Dự báo vượt hạn {orderNumber.format(differenceMs / 60_000)} phút.</Text>}
      <Text style={styles.meta}>Dự báo từ dữ liệu mẫu, tính theo thời gian di chuyển và phục vụ còn lại.</Text>
    </>}
  </ShopCard>;
}

function PackagePicker({ packages, value, onChange }: {
  packages: Shipment["packages"]; value?: string; onChange: (id?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(6);
  const selected = packages.find(item => item.packageId === value);
  const matches = packages.filter(item => (item.code ?? item.packageId).toLowerCase().includes(query.toLowerCase().trim()));
  if (!packages.length) return null;
  return <>
    <ShopButton label={selected ? "Kiện · " + (selected.code ?? selected.packageId) : "Lọc theo mã kiện"}
      onPress={() => { setOpen(!open); setQuery(""); setLimit(6); }} />
    {open && <>
      <TextInput style={styles.input} accessibilityLabel="Tìm mã kiện" placeholder="Tìm mã kiện"
        value={query} onChangeText={text => { setQuery(text); setLimit(6); }} />
      <Choice label="Tất cả kiện" selected={!selected} onPress={() => { onChange(); setOpen(false); }} />
      {!matches.length && <Text style={styles.meta}>Không tìm thấy kiện phù hợp.</Text>}
      {matches.slice(0, limit).map(item => <Choice key={item.packageId} label={item.code ?? item.packageId}
        selected={item.packageId === value} onPress={() => { onChange(item.packageId); setOpen(false); }} />)}
      {matches.length > limit && <ShopButton label="Xem thêm mã kiện" onPress={() => setLimit(limit + 6)} />}
    </>}
  </>;
}

function Timeline({ shipment }: { shipment: Shipment }) {
  const [tripId, setTripId] = useState(shipment.requestedTripId);
  const [packageId, setPackageId] = useState(shipment.requestedPackageId);
  const packages = shipment.packages.filter(item => !tripId || item.tripIds.includes(tripId));
  const events = shipment.events.filter(event =>
    (!tripId || event.tripId === tripId) && (!packageId || event.packageId === packageId));
  return <>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Phạm vi mốc vận chuyển</Text>
      <View style={local.choices}>
        <Choice label="Toàn đơn" selected={!tripId && !packageId} onPress={() => { setTripId(undefined); setPackageId(undefined); }} />
        {shipment.trips.map(trip => <Choice key={trip.tripId} label={trip.number ?? trip.tripId} selected={trip.tripId === tripId}
          onPress={() => { setTripId(trip.tripId); setPackageId(undefined); }} />)}
      </View>
      <PackagePicker key={tripId ?? "all"} packages={packages} value={packageId} onChange={setPackageId} />
    </ShopCard>
    {events.length === 0 && <ShopCard><Text style={styles.meta}>Chưa có mốc xác nhận trong phạm vi này.</Text></ShopCard>}
    {events.length > 0 && <ShopCard>
      {events.map((event, index) => <TrackingMilestone key={event.id} number={index + 1} done last={index === events.length - 1}>
        <Text style={styles.heading}>{event.label}</Text>
        {event.tripId && <Text style={styles.meta}>Chuyến · {compactReference(shipment.trips.find(item => item.tripId === event.tripId)?.number ?? event.tripId)}</Text>}
        {event.packageId && <Text style={styles.meta}>Kiện · {compactReference(shipment.packages.find(item => item.packageId === event.packageId)?.code ?? event.packageId)}</Text>}
        <Text style={styles.meta}>{formatOrderTime(event.at)}</Text>
      </TrackingMilestone>)}
    </ShopCard>}
  </>;
}

function TrackingMilestone({ number, done, last, children }: React.PropsWithChildren<{ number: number; done: boolean; last: boolean }>) {
  return <View style={local.milestone}>
    <View style={local.markerColumn}>
      <View style={[local.marker, done && local.markerDone]}>
        {done ? <StitchIcon name="check" size={14} color={colors.success} /> :
          <Text style={styles.eyebrow}>{number}</Text>}
      </View>
      {!last && <View style={local.milestoneLine} />}
    </View>
    <View style={local.milestoneBody}>{children}</View>
  </View>;
}

function Receipt({ shipment }: { shipment: Shipment }) {
  const received = shipment.packages.filter(item => item.receiptAt).length;
  return <>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>{shipment.source.name}</Text>
      <Text style={styles.body}>{shipment.approved ? "Admin đã duyệt" : "Chờ Admin duyệt"}</Text>
      <Text style={styles.badge}>Kho nguồn thực nhận {received}/{shipment.totals.quantity} kiện</Text>
      <Text style={styles.meta}>{received > 0 && received === shipment.totals.quantity ? "Đã tiếp nhận đủ." :
        "Chưa đủ kiện để lập kế hoạch theo luồng liên kho."}</Text>
    </ShopCard>
    {shipment.packages.map(item => <ShopCard key={item.packageId}>
      <ShopReference code={item.code ?? item.packageId} />
      <Text style={styles.body}>{item.name}</Text>
      <Text style={styles.meta}>{item.dimensionsCm.join(" × ")} cm · {orderNumber.format(item.weightKg)} kg · Khai báo</Text>
      <Text style={styles.meta}>{item.receiptAt ? "Đã tiếp nhận · " + formatOrderTime(item.receiptAt) : "Chưa tiếp nhận"}</Text>
    </ShopCard>)}
  </>;
}

function Handover({ shipment }: { shipment: Shipment }) {
  const [tripId, setTripId] = useState(shipment.requestedTripId);
  const packageId = shipment.requestedPackageId;
  const packages = shipment.packages.filter(item => (!tripId || item.tripIds.includes(tripId)) &&
    (!packageId || item.packageId === packageId))
    .map(item => ({ ...item, reportedAt: !tripId || item.reportTripId === tripId ? item.reportedAt : undefined,
      acceptedAt: !tripId || item.acceptanceTripId === tripId ? item.acceptedAt : undefined }));
  const accepted = packages.filter(item => item.acceptedAt);
  const evidence = shipment.evidence.filter(item => (!tripId || item.tripId === tripId) &&
    packages.some(pkg => pkg.packageId === item.packageId));
  const restricted = shipment.restrictedEvidence.some(item => (!tripId || item.tripId === tripId) &&
    packages.some(pkg => pkg.packageId === item.packageId));
  return <>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>{shipment.destination.name}</Text>
      <View style={local.choices}>
        <Choice label="Toàn đơn" selected={!tripId && !packageId} onPress={() => setTripId(undefined)} />
        {shipment.trips.filter(trip => !packageId || trip.packageIds.includes(packageId)).map(trip =>
          <Choice key={trip.tripId} label={trip.number ?? trip.tripId} selected={trip.tripId === tripId}
            onPress={() => setTripId(trip.tripId)} />)}
      </View>
      <Text style={styles.body}>Kho đích thực nhận {accepted.length}/{packages.length} kiện trong phạm vi</Text>
      <Text style={styles.meta}>{shipment.completed ? "Đơn đã xác nhận hoàn thành" :
        shipment.hasDriverReport ? "Có báo cáo bàn giao · Theo dõi xác nhận của kho đích" : "Chưa có báo cáo bàn giao"}</Text>
      {shipment.completed && shipment.completionAt &&
        <Text style={styles.meta}>Hoàn thành · {formatOrderTime(shipment.completionAt)}</Text>}
    </ShopCard>
    {packages.map(item => <ShopCard key={item.packageId}>
      <Text style={styles.heading}>{item.code ?? item.packageId}</Text>
      <Text style={styles.body}>{item.name}</Text>
      <Text style={styles.meta}>{item.reportedAt ? "Tài xế báo bàn giao · " + formatOrderTime(item.reportedAt) : "Chưa có báo cáo của tài xế"}</Text>
      <Text style={styles.meta}>{item.acceptedAt ? "Kho đích đã thực nhận · " + formatOrderTime(item.acceptedAt) : "Chưa xác nhận thực nhận"}</Text>
      {item.exception && <Text style={styles.meta}>Ngoại lệ · {item.exception}</Text>}
    </ShopCard>)}
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Chứng từ bàn giao</Text>
      {!evidence.length && !restricted && <Text style={styles.meta}>{shipment.live ? "Chưa có chứng từ cho phép hiển thị." : "Chưa có chứng từ trong dữ liệu mẫu."}</Text>}
      {restricted && <Text style={styles.meta}>Có chứng từ giới hạn quyền xem.</Text>}
      {evidence.map(item =>
        <View key={item.id} style={styles.timeline}>
          <Text style={styles.body}>{item.type === "PHOTO" ? "Ảnh bàn giao" : "Chữ ký"} · {item.id}</Text>
          <Text style={styles.meta}>{item.handoverId} · {item.packageId} · {formatOrderTime(item.at)}</Text>
          <Text style={styles.meta}>Chưa có tệp để xem.</Text>
        </View>)}
    </ShopCard>
  </>;
}

function Exceptions({ shipment }: { shipment: Shipment }) {
  const items = shipment.exceptions.filter(item =>
    (!shipment.requestedPackageId || item.packageId === shipment.requestedPackageId) &&
    (!shipment.requestedTripId || shipment.trips.some(trip => trip.tripId === shipment.requestedTripId &&
      trip.packageIds.includes(item.packageId))));
  return items.length ? items.map((item, index) => <ShopCard key={item.packageId + ":" + item.kind + ":" + index}>
    <Text style={styles.heading}>{exceptionLabels[item.kind]} · {item.packageId}</Text>
    <Text style={styles.body}>{item.description}</Text>
    <Text style={styles.meta}>Nơi giữ hàng · {custodyLabels[item.custody]}</Text>
    <Text style={styles.meta}>Kết quả giao · {deliveryLabels[item.outcome]}</Text>
    <Text style={styles.badge}>{item.state === "RESOLVED" ? "Đã xử lý" : "Đang chờ xử lý"}</Text>
    {item.recordedAt && <Text style={styles.meta}>Ghi nhận · {formatOrderTime(item.recordedAt)}</Text>}
  </ShopCard>) : <ShopCard><Text style={styles.meta}>Chưa ghi nhận ngoại lệ trong phạm vi này.</Text></ShopCard>;
}

const local = StyleSheet.create({
  arrivalTime: { flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 8, borderRadius: 10, backgroundColor: colors.neutralSurface },
  arrivalText: { flex: 1, minWidth: 0 },
  forecastTime: { backgroundColor: colors.infoSurface },
  actualTime: { backgroundColor: colors.successSurface },
  milestone: { flexDirection: "row", gap: spacing.sm, minHeight: 37 },
  markerColumn: { width: 30, alignItems: "center" },
  marker: { width: 28, minHeight: 28, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: "#DAE2FD" },
  markerDone: { backgroundColor: colors.successSurface },
  milestoneLine: { flex: 1, width: 2, backgroundColor: "#DAE2FD" },
  milestoneBody: { flex: 1, minWidth: 0, paddingBottom: spacing.md, gap: spacing.xs },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  choice: { minHeight: touchTarget, minWidth: touchTarget, justifyContent: "center",
    borderWidth: 1, borderColor: colors.border, borderRadius: radius.control, padding: spacing.sm },
  selected: { borderColor: colors.primary, backgroundColor: colors.primary },
  selectedText: { color: colors.surface, fontWeight: "700" },
  connector: { height: spacing.md, width: 2, marginLeft: 5, backgroundColor: colors.primary },
});
