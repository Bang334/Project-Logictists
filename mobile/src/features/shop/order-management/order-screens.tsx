import { IntakeCard } from "./intake-card";
import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { randomUUID } from "expo-crypto";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { compactReference } from "../../../shared/format-reference";
import { StitchIcon } from "../../../shared/components/StitchIcon";
import { ShopFixtureError } from "../fixture-repository";
import type { ShopFixtureSession } from "../fixture-repository";
import { orderLabels } from "../read-model";
import { useShopFixture } from "../shop-session";
import { OrderBadge, ShopButton, ShopCard, ShopHeading, ShopPage, ShopReference, ShopRoute, styles } from "../shop-ui";
import { groupPackages, orderFilters } from "./order-projections";
import type { OrderFilter, ShopOrderDetail, ShopOrderList } from "./order-projections";
import { formatOrderTime, orderNumber, orderTimingLabel } from "./order-format";
import { Wizard } from "../create-order/wizard-screen";
import type { ShopDraft } from "../create-order/draft";
import { useOrderRead } from "./use-order-read";
import { shipmentViews } from "../shipment/shipment-model";
import type { ShipmentView } from "../shipment/shipment-model";

const { colors, radius, spacing, touchTarget } = driverTheme;

function Status({ order }: { order: ShopOrderList["items"][number] }) {
  return <View style={local.badges}>
    <OrderBadge lifecycle={order.lifecycle} label={order.live?.label ?? (order.lifecycle === "COMPLETED" ? "Hoàn thành" : orderLabels[order.lifecycle])} />
    {order.hasException && <Text style={[styles.badge, local.warning]}>Có ngoại lệ</Text>}
  </View>;
}

function HubPair({ order }: { order: ShopOrderList["items"][number] }) {
  return <ShopRoute source={order.source.name} destination={order.destination.name} />;
}

export function ShopOrderListScreen() {
  const { repository } = useShopFixture();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<OrderFilter>("ALL");
  const [page, setPage] = useState(1);
  const term = search.trim().toUpperCase();
  function changeSearch(value: string) { setSearch(value); setPage(1); }
  function changeFilter(value: OrderFilter) { setFilter(value); setPage(1); }
  const load = useCallback((session: ShopFixtureSession) => repository.listOrders(session,
    { search: term, filter, page }), [repository, term, filter, page]);
  const { loading, outcome, reload } = useOrderRead(JSON.stringify([term, filter, page]), load);
  const result = outcome && "data" in outcome ? outcome.data : undefined;
  const pagination = result?.pagination;

  return <ShopPage title="Đơn hàng" testID="shop-orders-scroll" onRefresh={reload}
    refreshing={loading && Boolean(result)}>
    <View style={local.search}>
      <StitchIcon name="search" />
      <TextInput accessibilityLabel="Tìm mã đơn" placeholder="Tìm mã đơn" style={local.searchInput}
        returnKeyType="search" maxLength={64} value={search} onChangeText={changeSearch} autoCapitalize="characters" autoCorrect={false} />
      {search.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Xóa tìm kiếm"
        onPress={() => changeSearch("")} style={local.searchClear}><Text style={styles.heading}>×</Text></Pressable>}
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      contentContainerStyle={local.filters}>
      {orderFilters.map(option => <Pressable key={option.id} accessibilityRole="button"
        accessibilityLabel={"Lọc: " + option.label} accessibilityState={{ selected: option.id === filter }}
        onPress={() => changeFilter(option.id)} style={[local.filter, option.id === filter && local.selected]}>
        <Text style={[styles.meta, option.id === filter && local.selectedText]}>{option.label}</Text>
      </Pressable>)}
    </ScrollView>
    {loading && !result && <ActivityIndicator accessibilityLabel="Đang tải đơn hàng" color={colors.primary} />}
    {!loading && outcome && "message" in outcome && <>
      <ScreenMessage message={outcome.message} />
      <ShopButton label="Thử tải lại" onPress={reload} />
    </>}
    {result && <>
      {result.items.length > 0 && <Text accessibilityLiveRegion="polite" style={styles.meta}>{result.pagination?.localFilter
        ? `${result.items.length} đơn khớp trên trang ${result.pagination.page}`
        : `${result.items.length} / ${result.total} đơn`}</Text>}
      {!loading && result.items.length === 0 && <ShopCard>
        <Text style={styles.body}>{result.total === 0 && !term && filter === "ALL" ? "Shop chưa có đơn hàng."
          : result.pagination?.localFilter || page > 1 ? "Không có đơn khớp trên trang này." : "Không có đơn khớp tìm kiếm hoặc bộ lọc."}</Text>
        {result.total === 0 && !term && filter === "ALL"
          ? <ShopButton label="Tạo yêu cầu mới" onPress={() => router.navigate("/shop/create")} />
          : <ShopButton label="Xóa tìm kiếm và bộ lọc" onPress={() => { changeSearch(""); changeFilter("ALL"); }} />}
      </ShopCard>}
      {result.items.map(order => {
        const created = formatOrderTime(order.createdAt), updated = formatOrderTime(order.updatedAt);
        const timing = orderTimingLabel(order.timing);
        const open = () => router.push({ pathname: "/shop/orders/[orderId]", params: { orderId: order.id } });
        const label = "Chi tiết " + (order.number ?? order.id);
        return <ShopCard key={order.id} testID={"order-row-" + order.id} label={label} onPress={repository.live ? open : undefined}>
          <View style={styles.headingRow}>
            <View style={styles.iconTile}><StitchIcon name="orders" /></View>
            <View style={styles.headerText}><ShopReference code={order.number ?? order.id} /></View>
            {repository.live && <StitchIcon name="chevron" size={16} />}
          </View>
          <Status order={order} /><HubPair order={order} />
          <Text style={styles.body}>{order.totals.quantity} kiện · {orderNumber.format(order.totals.weightKg)} kg</Text>
          {order.received > 0 && <Text style={styles.meta}>Kho nguồn nhận {order.received}/{order.totals.quantity} kiện</Text>}
          {order.accepted > 0 && <Text style={styles.meta}>Kho đích nhận {order.accepted}/{order.totals.quantity} kiện</Text>}
          {created && !repository.live && <Text style={styles.meta}>Tạo · {created}</Text>}
          {updated && <Text style={styles.meta}>Cập nhật · {updated}</Text>}
          {timing && <Text style={styles.meta}>{timing}</Text>}
          {!repository.live && <ShopButton label={label} displayLabel="Xem chi tiết đơn" onPress={open} />}
        </ShopCard>;
      })}
      {pagination && (page > 1 || pagination.hasNext) && <View style={local.filters}>
        <ShopButton label="Trang trước" disabled={page <= 1 || loading}
          onPress={() => setPage(Math.max(1, Math.min(page - 1, Math.ceil(result.total / pagination.pageSize))))} />
        <Text style={styles.meta}>Trang {page}</Text>
        <ShopButton label="Trang sau" disabled={!pagination.hasNext || loading} onPress={() => setPage(page + 1)} />
      </View>}
    </>}
  </ShopPage>;
}

const tripLabels = {
  DISPATCHED: "Đã phân chuyến",
  IN_PROGRESS: "Đang thực hiện",
  COMPLETED: "Chuyến đã kết thúc",
};

const retainIntake = (order: ShopOrderDetail) => !!order.live?.intake;

export function ShopOrderDetailScreen() {
  const { orderId } = useLocalSearchParams<{ orderId?: string | string[] }>();
  const id = typeof orderId === "string" ? orderId : undefined;
  const { repository } = useShopFixture();
  const router = useRouter();
  const load = useCallback((session: ShopFixtureSession) => repository.orderDetail(session, id), [repository, id]);
  const { state } = useShopFixture();
  const [editor, setEditor] = useState<{ session: ShopFixtureSession; draft: ShopDraft }>();
  const [command, setCommand] = useState<{ session: ShopFixtureSession; id: string }>();
  const confirming = state.phase === "ACTIVE" && command?.session === state.session && command.id === id;
  const editing = state.phase === "ACTIVE" && editor?.session === state.session && editor.draft.editing?.id === id;
  const { loading, outcome, reload, stale } = useOrderRead(id ?? "", load, repository.live ? 15000 : undefined, editing || confirming, retainIntake);
  const order = outcome && "data" in outcome ? outcome.data : undefined;

  useFocusEffect(useCallback(() => {
    if (editing) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (router.canGoBack()) return false;
      router.replace("/shop/orders");
      return true;
    });
    return () => subscription.remove();
  }, [router, editing]));

  if (editing && editor) return <SafeAreaView style={styles.screen}>
    <Wizard session={editor.session} initial={editor.draft} close={() => { setEditor(undefined); reload(); }} />
  </SafeAreaView>;

  function back() {
    if (router.canGoBack()) router.back();
    else router.replace("/shop/orders");
  }

  return <SafeAreaView edges={["bottom"]} style={styles.screen}><ShopPage title="Chi tiết đơn hàng" onBack={back}>
    {loading && !order && <ActivityIndicator accessibilityLabel="Đang tải chi tiết đơn" color={colors.primary} />}
    {!loading && outcome && "message" in outcome && <>
      <ScreenMessage message={outcome.message} />
      {!outcome.notFound && <ShopButton label="Thử tải lại" onPress={reload} />}
    </>}
    {order && <DetailContent outdated={loading || !!stale} stale={!!stale} confirming={confirming} setConfirming={busy => {
      if (state.phase !== "ACTIVE") return;
      setCommand(current => busy ? { session: state.session, id: order.id }
        : current?.session === state.session && current.id === order.id ? undefined : current);
    }} onEdit={(session, draft) => setEditor({ session, draft })} key={order.id} order={order} reload={reload} />}
  </ShopPage></SafeAreaView>;
}

function PackageSummary({ order }: { order: ShopOrderDetail }) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const counts = new Map<string, number>();
  for (const item of order.packages) {
    const status = item.accepted ? "Kho đích đã nhận" : item.reported ? "Đã báo bàn giao"
      : item.currentTripId ? "Đã gắn chuyến" : item.received ? "Kho nguồn đã nhận" : "Chờ tiếp nhận";
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return <>
    <Text accessibilityRole="header" style={styles.heading}>Danh sách kiện hàng</Text>
    {[...counts].map(([status, count]) => <Text key={status} style={styles.meta}>{status} · {count} kiện</Text>)}
    {groupPackages(order.packages).map(group => {
      const item = group[0];
      const id = item.packageId;
      const open = expanded.includes(id);
      return <ShopCard key={id}>
        <Text style={styles.heading}>{item.name} · {group.length} kiện</Text>
        <Text style={styles.meta}>{item.dimensionsCm.map(value => orderNumber.format(value)).join(" × ")} cm · {orderNumber.format(item.weightKg)} kg/kiện</Text>
        {item.custody && <Text style={styles.meta}>Kho đang giữ kiện · {item.custody}</Text>}
        {(!item.currentTripId || item.tripIds.some(id => id !== item.currentTripId)) && <Text style={styles.meta}>{item.tripIds.length
          ? "Chuyến · " + item.tripIds.map(key => compactReference(order.trips.find(trip => trip.tripId === key)?.number ?? key)).join(", ")
          : "Chưa phân chuyến"}</Text>}
        {item.currentTripId && <Text style={styles.meta}>Chuyến hiện tại · {compactReference(order.trips.find(trip => trip.tripId === item.currentTripId)?.number ?? item.currentTripId)}</Text>}
        {item.exception && <Text style={local.warningText}>{item.exception}</Text>}
        {group.length > 1 && <ShopButton label={open ? "Thu gọn" : "Xem " + group.length + " mã kiện"}
          onPress={() => setExpanded(old => open ? old.filter(key => key !== id) : [...old, id])} />}
        {(group.length === 1 || open) && <>
          <Text style={styles.meta}>{item.received ? "Kho nguồn đã nhận" : "Chưa ghi nhận tiếp nhận tại kho nguồn"}</Text>
          {item.reported && <Text style={styles.meta}>Tài xế báo bàn giao kiện</Text>}
          <Text style={styles.meta}>{item.accepted ? "Kho đích đã xác nhận kiện" : "Chưa có xác nhận của kho đích"}</Text>
          {group.map(pkg => <View key={pkg.packageId} testID={"package-" + pkg.packageId}>
            <ShopReference code={pkg.code ?? pkg.packageId} />
          </View>)}
        </>}
      </ShopCard>;
    })}
  </>;
}

function DetailContent({ order, reload, onEdit, confirming, setConfirming, outdated, stale }: { stale: boolean; outdated: boolean; confirming: boolean; setConfirming: (busy: boolean) => void; onEdit: (session: ShopFixtureSession, draft: ShopDraft) => void; order: ShopOrderDetail; reload: () => void }) {
  const router = useRouter();
  const { state, repository, expire } = useShopFixture();
  const [confirmationError, setConfirmationError] = useState("");
  const confirmation = useRef<{ version: number; fee: number; estimate?: number; key: string } | undefined>(undefined);
  const sending = useRef(false);

  const submitKey = useRef<{ version: number; key: string } | undefined>(undefined);
  async function resume() {
    if (sending.current || state.phase !== "ACTIVE" || !order.live?.canResume || !repository.resumeSubmit) return;
    const session = state.session, version = order.live.version;
    if (submitKey.current?.version !== version) submitKey.current = { version, key: randomUUID() };
    sending.current = true;
    setConfirming(true);
    try {
      await repository.resumeSubmit(session, order.id, version, submitKey.current.key);
    } catch (error) {
      if (error instanceof ShopFixtureError && error.code === "SESSION_EXPIRED") expire(session);
      else setConfirmationError("Chưa gửi được. Kiểm tra phiên bản đơn trước khi thử lại.");
    } finally { sending.current = false; setConfirming(false); reload(); }
  }
  async function confirm() {
    if (sending.current || state.phase !== "ACTIVE" || !order.live?.canConfirmService || !repository.confirmService) return;
    const { session } = state;
    const { version, serviceFeeVnd: fee } = order.live;
    const estimate = order.live.estimatedFreightVnd ?? undefined;
    if (confirmation.current && (confirmation.current.version !== version || confirmation.current.fee !== fee || confirmation.current.estimate !== estimate)) {
      confirmation.current = undefined;
    }
    const request = confirmation.current ??= { version, fee, estimate, key: randomUUID() };
    sending.current = true;
    setConfirming(true);
    setConfirmationError("");
    try {
      await repository.confirmService(session, order.id, request.version, request.fee, request.key, request.estimate);
      reload();
    } catch (error) {
      if (error instanceof ShopFixtureError && error.code === "SESSION_EXPIRED") expire(session);
      else setConfirmationError("Chưa xác nhận được dịch vụ. Tải lại đơn để kiểm tra hoặc bấm thử lại.");
    } finally {
      sending.current = false;
      setConfirming(false);
    }
  }
  const updated = formatOrderTime(order.updatedAt), completion = formatOrderTime(order.completionAt);
  const timing = orderTimingLabel(order.timing);
  const views: ShipmentView[] = ["tracking", "timeline"];
  if (order.approved || order.received) views.push("receipt");
  if (order.accepted || order.packages.some(item => item.reported) ||
      order.lifecycle === "DRIVER_REPORTED") views.push("handover");
  if (order.hasException) views.push("exceptions");
  return <>
    <ShopCard>
      <ShopReference code={order.number ?? order.id} />
      <Status order={order} /><HubPair order={order} />
      <Text style={styles.body}>{order.totals.quantity} kiện · {orderNumber.format(order.totals.weightKg)} kg · {orderNumber.format(order.totals.volumeM3)} m³</Text>
      {updated && <Text style={styles.meta}>Cập nhật · {updated}</Text>}
      {timing && <Text style={styles.meta}>{timing}</Text>}
    </ShopCard>
    {order.live?.intake && state.phase === "ACTIVE" && <IntakeCard orderId={order.id}
      review={order.live.intake} version={order.live.version} session={state.session}
      busy={confirming} setBusy={setConfirming} outdated={outdated} stale={stale} reload={reload} />}
    {order.live?.reviewNote && <ShopCard>
      <Text style={styles.heading}>Ghi chú của điều phối</Text>
      <Text style={styles.body}>{order.live.reviewNote}</Text>
    </ShopCard>}
    {order.live?.needsInformation && repository.editDraft && <ShopButton label="Sửa và gửi lại" primary onPress={() => {
      if (state.phase !== "ACTIVE") return;
      try { onEdit(state.session, repository.editDraft!(state.session, order.id, order.live!.version)); }
      catch { setConfirmationError("Thông tin đơn chưa đủ hoặc đã thay đổi. Vui lòng tải lại."); reload(); }
    }} />}
    {order.live?.canResume && repository.resumeSubmit && <ShopButton label="Gửi duyệt đơn hiện tại" primary
      disabled={confirming} onPress={() => void resume()} />}
    {order.live && <ShopCard>
      <Text style={styles.body}>Cước dự kiến · {order.live.estimatedFreightVnd == null ? "Chưa có báo giá" : orderNumber.format(order.live.estimatedFreightVnd) + " ₫"}</Text>
      <Text style={styles.body}>Cước chính thức · {order.live.finalFreightVnd == null ? "Chờ kiểm đếm hoặc chốt cước" : orderNumber.format(order.live.finalFreightVnd) + " ₫"}</Text>
    </ShopCard>}
    {!order.live?.canConfirmService && confirmationError && <ScreenMessage message={confirmationError} />}
    {order.live?.canConfirmService && repository.confirmService && <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Xác nhận dịch vụ</Text>
      <Text style={styles.body}>Phí bảo vệ hàng · {orderNumber.format(order.live.serviceFeeVnd)} ₫</Text>
      {confirmationError && <ScreenMessage message={confirmationError} />}
      <ShopButton label={confirming ? "Đang xác nhận…" : "Đồng ý phí và xác nhận dịch vụ"} disabled={confirming}
        onPress={() => void confirm()} primary />
      {confirmationError && <ShopButton label="Tải lại đơn" onPress={reload} />}
    </ShopCard>}
    <ShopCard>
      <ShopHeading icon="map" title="Theo dõi tiến độ" />
      {views.map(view => <ShopButton key={view} label={shipmentViews[view]} primary={view === "tracking"}
        onPress={() => router.push({ pathname: "/shop/orders/[orderId]/[view]", params: { orderId: order.id, view } })} />)}
    </ShopCard>
    {order.completed && <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Đã xác nhận hoàn thành</Text>
      <Text style={styles.body}>{order.destination.name} đã thực nhận {order.accepted}/{order.totals.quantity} kiện.</Text>
      {completion && <Text style={styles.meta}>Xác nhận · {completion}</Text>}
    </ShopCard>}
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Thông tin yêu cầu</Text>
      {compactReference(order.number ?? order.id) !== (order.number ?? order.id) &&
        <Text selectable style={styles.meta}>Mã đầy đủ · {order.number ?? order.id}</Text>}
      {order.request ? <>
        <Text style={styles.body}>Địa chỉ gửi · {order.request.sender.address}</Text>
        <Text style={styles.meta}>{order.request.sender.contact} · {order.request.sender.phone}</Text>
        <Text style={styles.body}>Địa chỉ người mua · {order.request.buyer.address}</Text>
        <Text style={styles.meta}>{order.request.buyer.contact} · {order.request.buyer.phone}</Text>
      </> : <Text style={styles.meta}>{order.live ? "API chưa cung cấp địa chỉ ngoài kho cho đơn này." : "Chưa có thông tin địa chỉ trong dữ liệu mẫu."}</Text>}
      <Text style={styles.meta}>Địa chỉ khai báo chỉ phục vụ đề xuất kho. Hành trình vận chuyển bắt đầu tại kho nguồn và kết thúc tại kho đích.</Text>
    </ShopCard>
    <ShopCard>
      <ShopHeading icon="hub" title="Tiến độ tiếp nhận" />
      <Text style={styles.body}>{order.approved ? "Admin đã duyệt" : "Chờ Admin duyệt"}</Text>
      <Text style={styles.body}>Kho nguồn đã nhận {order.received}/{order.totals.quantity} kiện</Text>
      {order.lifecycle === "PLANNING" && <Text style={styles.meta}>Đã nhận đủ · Chờ phân chuyến</Text>}
      <Text style={styles.body}>Kho đích đã nhận {order.accepted}/{order.totals.quantity} kiện</Text>
      {order.exception && <Text style={local.warningText}>Ngoại lệ · {order.exception}</Text>}
    </ShopCard>
    <PackageSummary key={order.id} order={order} />
    <Text accessibilityRole="header" style={styles.heading}>Chuyến vận chuyển liên quan</Text>
    {order.trips.length === 0 && <ShopCard><Text style={styles.meta}>Đơn chưa có chuyến.</Text></ShopCard>}
    {order.trips.map(trip => <ShopCard key={trip.tripId}>
      <Text style={styles.heading} accessibilityLabel={trip.number ?? trip.tripId}>{compactReference(trip.number ?? trip.tripId)}</Text>
      {trip.status && <Text style={styles.meta}>{tripLabels[trip.status]}</Text>}
      <Text style={styles.body}>{order.live ? (trip.packageIds.length ? "Kiện gắn với chuyến · " + trip.packageIds.length
        : "API chưa xác nhận kiện nào thuộc chuyến này.") : "Kiện của đơn · " + trip.packageIds.join(", ")}</Text>
    </ShopCard>)}
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>Mốc đã ghi nhận</Text>
      {order.timeline.length === 0 && <Text style={styles.meta}>Chưa có mốc hợp lệ.</Text>}
      {order.timeline.map((event, index) => <Text key={event.label + event.at + index}
        style={styles.meta}>{event.label} · {formatOrderTime(event.at)}</Text>)}
    </ShopCard>
  </>;
}

const local = StyleSheet.create({
  badges: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  warning: { color: colors.warning, backgroundColor: colors.warningSurface },
  search: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingLeft: spacing.md,
    backgroundColor: colors.surface, borderRadius: radius.control, borderWidth: 1, borderColor: colors.border },
  searchInput: { flex: 1, minWidth: 0, minHeight: touchTarget, color: colors.text, fontSize: 15, paddingVertical: spacing.sm },
  searchClear: { minHeight: touchTarget, minWidth: touchTarget, alignItems: "center", justifyContent: "center" },
  warningText: { ...driverTheme.type.meta, color: colors.warning },
  filters: { gap: spacing.xs },
  filter: { minHeight: touchTarget, justifyContent: "center", borderWidth: 1, borderColor: colors.border,
    borderRadius: radius.control, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, backgroundColor: colors.surface },
  selected: { backgroundColor: colors.primary, borderColor: colors.primary },
  selectedText: { color: colors.surface, fontWeight: "700" },
});
