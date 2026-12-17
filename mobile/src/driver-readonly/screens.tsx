import { HubHttpError } from "../features/hub-live/transport";
import { TripFocus } from "../features/driver-v2/task-first";
import type { OperationalTask } from "../features/driver-v2/operational-task";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from "react-native";
import type { State } from "../store";
import type { AssignmentDetail, AssignmentList } from "../contracts";
import { FullScreenLoader } from "../shared/components/FullScreenLoader";
import { ScreenMessage } from "../shared/components/ScreenMessage";
import {
  assignmentCard, assignmentOnDay, assignmentOverview, displayDay,
  displayTime, driverDay, driverHighlights, shiftDriverDay, stopStatusLabel, stopTypeLabel, type AssignmentCard,
} from "./model";
import { Action, AssignmentTile, Card, Screen, StatusLabels, styles } from "./ui";

export type DriverViewState = Omit<State, "list"> & {
  list: (Omit<AssignmentList, "total"> & { total?: number; hasNext?: boolean }) | null;
};

export function LoginScreen({ state, onLogin, onRestore, onLogout }: {
  state: DriverViewState;
  onLogin: (username: string, password: string) => void;
  onRestore: () => void;
  onLogout: () => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  if (state.restoring || state.profile) return <FullScreenLoader />;
  const submit = () => {
    onLogin(username, password);
    setPassword("");
  };
  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Screen title="Smart TMS Driver">
        {state.error && <ScreenMessage message={state.error} />}
        {state.notice && <Text style={styles.meta}>{state.notice}</Text>}
        <Card>
          {state.authenticated ? (
            <>
              <Text style={styles.heading}>Phiên chưa được xác minh</Text>
              <Action label="Kiểm tra lại phiên" onPress={onRestore} disabled={state.busy} primary />
              <Action label="Đăng xuất" onPress={onLogout} disabled={state.busy} />
            </>
          ) : (
            <>
              <Text accessibilityRole="header" style={styles.heading}>Đăng nhập</Text>
              <Text style={styles.body}>Tên đăng nhập</Text>
              <TextInput
                accessibilityLabel="Tên đăng nhập" style={styles.input} value={username}
                autoCapitalize="none" autoCorrect={false} autoComplete="username"
                onChangeText={setUsername} editable={!state.busy} maxLength={100}
              />
              <Text style={styles.body}>Mật khẩu</Text>
              <TextInput
                accessibilityLabel="Mật khẩu" style={styles.input} value={password}
                secureTextEntry autoComplete="current-password" editable={!state.busy}
                onChangeText={setPassword} maxLength={72} onSubmitEditing={submit}
              />
              <Action label={state.busy ? "Đang đăng nhập…" : "Đăng nhập"} onPress={submit} disabled={state.busy} primary />
            </>
          )}
        </Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}

type AssignmentScreenProps = {
  state: DriverViewState;
  onPage: (page: number) => void;
  onOpen: (assignmentId: string) => void;
  product?: boolean;
  allAssignments?: AssignmentList["data"];
  onRefresh?: () => void;
};

function AssignmentPage({ state, onPage, onOpen, items, empty, calendar = false, product, onRefresh }: AssignmentScreenProps & {
  items: AssignmentCard[];
  empty: string;
  calendar?: boolean;
}) {
  const list = state.list;
  const page = list?.page ?? 1;
  return (
    <>
      {state.error && <ScreenMessage message={state.error} />}
      <Action
        label={state.error ? "Thử tải lại" : "Tải lại danh sách"}
        onPress={onRefresh ?? (() => onPage(page))} disabled={state.loadingList || state.busy}
      />
      {state.loadingList && <ActivityIndicator accessibilityLabel="Đang tải phân công" />}
      {items.map((item) => (
        <AssignmentTile key={item.assignmentId} item={item} onOpen={onOpen} showAssignmentTime={calendar} compact={product} />
      ))}
      {list && !state.loadingList && !state.error && items.length === 0 && (
        <Card><Text style={styles.body}>{empty}</Text></Card>
      )}
      {list && (!product || page > 1 || list.hasNext) && (
        <View style={styles.row}>
          <Action label="Trang trước" onPress={() => onPage(page - 1)} disabled={page <= 1 || state.loadingList || state.busy} />
          <Text style={styles.meta}>Trang {page}{list.total !== undefined && " · " + list.total + " phân công"}</Text>
          <Action
            label="Trang sau" onPress={() => onPage(page + 1)}
            disabled={(list.total !== undefined ? page * list.limit >= list.total : !list.hasNext) || state.loadingList || state.busy}
          />
        </View>
      )}
    </>
  );
}

export function HomeScreen(props: AssignmentScreenProps & {
  shiftStatus?: ReactNode;
  onSchedule: () => void;
  onAccount: () => void;
  onLogout: () => void;
  loadedAt?: string;
  onExecute?: (id: string) => void;
  readProgress?: (id: string, signal: AbortSignal) => Promise<AssignmentDetail | null>;
}) {
  const { state, onOpen } = props;
  const items = state.list?.data.map(assignmentCard) ?? [];
  const [now, setNow] = useState(Date.now);
  const [snapshot, setSnapshot] = useState<{
    owner: DriverViewState["profile"]; tripId: string; assignmentId: string;
    operation?: OperationalTask; stale?: boolean; unavailable?: boolean;
  }>();
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(clock);
  }, []);
  const cards = props.allAssignments?.map(assignmentCard) ?? items;
  const { active, upcoming } = driverHighlights(cards, now);
  // A dispatched assignment does not disappear when its planned start passes.
  const offers = cards.filter(card => card.assignmentStatus === "ASSIGNED" && card.tripStatus === "DISPATCHED");
  const accepted = props.product && !active.length ? cards.filter(item =>
    item.tripStatus === "DISPATCHED" && item.assignmentStatus === "ACCEPTED")
    .sort((a, b) => Date.parse(a.plannedStartTime) - Date.parse(b.plannedStartTime))[0] : undefined;
  const featured = active.length === 1 ? active[0] : active.length === 0 ? accepted ?? (props.product && upcoming?.assignmentStatus === "ASSIGNED" ? undefined : upcoming) : undefined;
  const activeId = featured?.assignmentStatus === "ACCEPTED" ? featured.tripId : undefined;
  const { readProgress, loadedAt } = props;
  // The controller creates a new profile on each login, even for the same driver.
  const owner = state.authenticated ? state.profile : null;
  const assignmentId = featured?.assignmentId;
  const progress = owner && activeId && snapshot?.owner === owner && snapshot.tripId === activeId &&
    snapshot.assignmentId === assignmentId ? snapshot : undefined;
  // Discard the old scope before committing a different assignment to the UI.
  if (snapshot && !progress) setSnapshot(undefined);
  const lastList = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!activeId || !assignmentId || !owner) {
      lastList.current = undefined;
      return;
    }
    // Focus already triggers a list refresh. Avoid reading the pre-blur list twice.
    if (!readProgress) { lastList.current = loadedAt; return; }
    if (loadedAt && lastList.current === loadedAt) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = { owner, tripId: activeId, assignmentId };
    void readProgress(activeId, signal).then(detail => {
      if (signal.aborted) return;
      if (!detail || detail.trip.id !== activeId || detail.id !== assignmentId || detail.status !== "ACCEPTED" ||
          !["DISPATCHED", "IN_PROGRESS"].includes(detail.trip.status)) {
        setSnapshot({ ...scope, unavailable: true });
        return;
      }
      setSnapshot({ ...scope, operation: assignmentOverview(detail).operation });
    }, error => {
      if (signal.aborted) return;
      const transient = error instanceof HubHttpError &&
        ([0, 408, 429].includes(error.status) || error.status >= 500);
      setSnapshot(previous => transient && previous?.owner === owner && previous.tripId === activeId &&
        previous.assignmentId === assignmentId && previous.operation
        ? { ...previous, stale: true }
        : { ...scope, unavailable: true });
    });
    return () => controller.abort();
  }, [activeId, assignmentId, owner, loadedAt, readProgress]);
  const showUpcoming = props.product && upcoming && upcoming.assignmentStatus === "ACCEPTED" && upcoming.assignmentId !== featured?.assignmentId;
  if (!state.profile) return <FullScreenLoader />;
  return (
    <Screen title="Chuyến của tôi" page={state.list?.page} refreshing={state.loadingList}
      onRefresh={props.onRefresh ?? (() => props.onPage(state.list?.page ?? 1))}>
      {!props.product && <Card>
        <Text style={styles.heading}>{state.profile.fullName}</Text>
        <Text style={styles.meta}>{state.profile.homeBranch.name}</Text>
        {!props.product && <View style={styles.row}>
          <Action label="Lịch phân công" onPress={props.onSchedule} />
          <Action label="Tài khoản" onPress={props.onAccount} />
          <Action label="Đăng xuất" onPress={props.onLogout} disabled={state.busy} />
        </View>}
      </Card>}
      {props.product && <View style={styles.row}>
        <View style={{flex:1}}><Text style={styles.meta}>Xin chào tài xế</Text>
          <Text numberOfLines={2} style={styles.heading}>{state.profile.fullName}</Text></View>
        {props.shiftStatus}
        {state.loadingList && <ActivityIndicator accessibilityLabel="Đang cập nhật phân công" />}</View>}
      {props.product && state.error && <><ScreenMessage message={state.error} />
        {state.list && <Text style={styles.meta}>Đang xem dữ liệu cũ. Kiểm tra kết nối trước khi thao tác.</Text>}
        <Action label="Thử tải lại" onPress={props.onRefresh ?? (() => props.onPage(1))} /></>}
      {featured && (
        <>
          {(!props.product || (!progress?.operation && !progress?.unavailable)) && <Text accessibilityRole="header" style={styles.heading}>
            {props.product && active.length ? "Chuyến đang thực hiện" : accepted ? "Chuyến đã nhận" : props.product ? "Chuyến sắp tới"
              : active.length ? "Đang thực hiện trên trang này" : "Sắp tới trên trang này"}
          </Text>}
          {props.product && progress?.stale && <Text style={styles.meta}>Chưa cập nhật được nhiệm vụ · Đang hiển thị lần tải gần nhất.</Text>}
          {props.product && progress?.unavailable ? <ScreenMessage message="Chưa xác minh được phân công. Hãy tải lại danh sách." /> :
            props.product && progress?.operation && props.onExecute ?
            <TripFocus item={featured} operation={progress.operation} route={progress.operation.route ?? ""}
              open={() => props.onExecute?.(featured.tripId)} detail={() => onOpen(featured.assignmentId)} /> :
            <AssignmentTile item={featured} onOpen={onOpen} compact={props.product}
              emphasis={props.product ? active.length ? "current" : "upcoming" : undefined} />}
        </>
      )}
      {props.product && offers.length > 0 && <Card>
        <Text style={styles.heading}>{offers.length} phân công chờ phản hồi</Text>
        <Text style={styles.meta}>{offers[0].tripNumber} · {offers[0].vehicle.plateNumber}</Text>
        <Text style={styles.body}>{displayTime(offers[0].plannedStartTime)}</Text>
        <Action primary={!featured && active.length === 0} label={"Xem " + offers[0].tripNumber} displayLabel="Xem phân công mới" onPress={() => onOpen(offers[0].assignmentId)} />
      </Card>}
      {props.product && !state.error && !featured && !active.length && !offers.length &&
        (state.loadingList && !state.list ? <Text style={styles.meta}>Đang tải lịch…</Text> :
          state.list ? <Card><Text style={styles.heading}>Chưa có chuyến cần thực hiện.</Text>
            <Text style={styles.body}>Phân công mới sẽ xuất hiện tại đây. Bạn có thể xem lịch các ngày khác.</Text>
          </Card> : <ScreenMessage message="Chưa xác minh được lịch phân công." />)}
      {active.length > 1 && <Text style={styles.meta}>{props.product ? "Có nhiều chuyến đang thực hiện. Chọn chuyến để xem chi tiết." : "Trang này có nhiều chuyến đang thực hiện."}</Text>}
      {showUpcoming && <><Text accessibilityRole="header" style={styles.heading}>Chuyến sắp tới</Text>
        <AssignmentTile item={upcoming} onOpen={onOpen} compact emphasis="upcoming" /></>}
      {props.product ? <>
        {active.length > 1 && active.map(item => <AssignmentTile key={item.assignmentId} item={item} onOpen={onOpen} compact />)}
        <Action primary={!!state.list && !featured && !active.length && !offers.length && !state.error} label="Xem lịch phân công" onPress={props.onSchedule} />
      </> : <><Text accessibilityRole="header" style={styles.heading}>Danh sách phân công</Text>
      <AssignmentPage
        {...props} items={items.filter(item => item.assignmentId !== featured?.assignmentId &&
          (!showUpcoming || item.assignmentId !== upcoming.assignmentId))}
        empty={featured ? "Trang này không có phân công khác." : "Chưa có phân công."}
      /></>}
    </Screen>
  );
}

export function ScheduleScreen(props: AssignmentScreenProps & { onBack: () => void }) {
  const [weekStart, setWeekStart] = useState(() => driverDay(new Date()));
  const [selectedDay, setSelectedDay] = useState(weekStart);
  const [page, setPage] = useState(1);
  const dateStrip = useRef<ScrollView>(null);
  const all = (props.allAssignments ?? props.state.list?.data ?? []).map(assignmentCard);
  const [pendingOnly,setPendingOnly] = useState(false);
  const today = all.filter(item => assignmentOnDay(item, selectedDay));
  const ongoing = all.filter(item => item.tripStatus === "IN_PROGRESS" && item.assignmentStatus === "ACCEPTED" && !today.includes(item));
  const awaiting = today.filter(item => item.assignmentStatus === "ASSIGNED" && item.tripStatus === "DISPATCHED");
  const items = pendingOnly ? awaiting : today;
  const size = props.state.list?.limit ?? 25;
  const safePage = Math.min(page, Math.max(1, Math.ceil(items.length / size)));
  const { state } = props;
  const productState = props.product && state.list ? { ...state, list: { ...state.list, page: safePage,
    total: items.length, hasNext: safePage * size < items.length } } : state;
  function selectDay(day: string) {
    setSelectedDay(day);
    setPage(1);
  }
  function moveWeek(days: number) {
    const next = shiftDriverDay(weekStart, days);
    setWeekStart(next);
    selectDay(next);
    dateStrip.current?.scrollTo({ x: 0, animated: false });
  }
  if (!props.state.profile) return <FullScreenLoader />;
  return (
    <Screen title="Lịch phân công" refreshing={props.state.loadingList}
      onRefresh={props.onRefresh ?? (() => props.onPage(props.state.list?.page ?? 1))}>
      {props.product && ongoing.map(item => <Action key={item.assignmentId}
        label={"Đang chạy ngoài ngày chọn · " + item.vehicle.plateNumber} onPress={() => props.onOpen(item.assignmentId)} />)}
      {!props.product && <Action label="Về danh sách" onPress={props.onBack} />}
      <Card>
        {props.product && <Text accessibilityRole="header" style={styles.heading}>
          {displayDay(weekStart)} – {displayDay(shiftDriverDay(weekStart, 6))}
        </Text>}
        <Text style={styles.meta}>{props.product ? "Giờ Việt Nam (UTC+7)" : "Giờ Việt Nam (UTC+7) · Lọc trên trang phân công đang tải"}</Text>
        <View style={styles.row}>
          <Action label="7 ngày trước" displayLabel={props.product ? "‹ Tuần" : undefined} onPress={() => moveWeek(-7)} />
          {props.product && <Action label="Hôm nay" onPress={()=>{
            const day=driverDay(new Date()); setWeekStart(day); selectDay(day);
            dateStrip.current?.scrollTo({x:0,animated:false});
          }}/>}
          <Action label="7 ngày sau" displayLabel={props.product ? "Tuần ›" : undefined} onPress={() => moveWeek(7)} />
        </View>
        <ScrollView ref={dateStrip} horizontal contentContainerStyle={styles.dateStrip} accessibilityLabel="Bộ chọn ngày">
          {Array.from({ length: 7 }, (_, index) => shiftDriverDay(weekStart, index)).map(day => {
            const count = props.product ? all.filter(item => assignmentOnDay(item, day)).length : 0;
            return <View key={day}>
              <Action label={displayDay(day)} displayLabel={props.product ? displayDay(day).slice(0, 5) : undefined}
                selected={day === selectedDay} primary={day === selectedDay} onPress={() => selectDay(day)} />
              {count > 0 && <Text style={styles.meta}>{count} chuyến</Text>}
            </View>;
          })}
        </ScrollView>
      </Card>
      {props.product && <Text accessibilityRole="header" style={styles.heading}>Chuyến ngày {displayDay(selectedDay)}</Text>}
      {props.product && <View style={styles.row}>
        <Action segment label="Tất cả" selected={!pendingOnly} primary={!pendingOnly} onPress={() => {setPendingOnly(false);setPage(1);}}/>
        <Action segment label={"Cần phản hồi ("+awaiting.length+")"} selected={pendingOnly} primary={pendingOnly}
          onPress={() => {setPendingOnly(true);setPage(1);}}/>
      </View>}
      <AssignmentPage {...props} state={productState} onPage={props.product ? setPage : props.onPage}
        items={props.product ? items.slice((safePage - 1) * size, safePage * size) : items}
        empty={pendingOnly ? "Không còn phân công chờ phản hồi trong ngày." : props.product ? "Không có phân công trong ngày đã chọn." : "Trang này không có phân công trong ngày đã chọn."} calendar />
    </Screen>
  );
}

export function OverviewScreen({ detail, loading, error, onBack, onRetry, onExecution, tripActions, tripVersionLabel = "Kế hoạch" }: {
  detail: AssignmentDetail | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRetry: () => void;
  onExecution?: () => void;
  tripActions?: React.ReactNode;
  tripVersionLabel?: string;
}) {
  const trip = detail && assignmentOverview(detail);
  return (
    <Screen title="Chi tiết chuyến">
      <Action label="Về danh sách" onPress={onBack} />
      {loading && <ActivityIndicator accessibilityLabel="Đang tải chi tiết" />}
      {error && <ScreenMessage message={error} />}
      {!trip && !loading && <Action label="Thử tải lại" onPress={onRetry} />}
      {trip && (
        <>
          <Card>
            <Text accessibilityRole="header" style={styles.heading}>{trip.tripNumber}</Text>
            <StatusLabels assignmentStatus={trip.assignmentStatus} tripStatus={trip.tripStatus} />
            <Text style={styles.body}>Xe {trip.vehicle.plateNumber} · {trip.vehicle.model}</Text>
            <Text style={styles.meta}>{displayTime(trip.plannedStartTime)} → {displayTime(trip.plannedEndTime)}</Text>
            <Text style={styles.meta}>{tripVersionLabel} v{trip.tripVersion} · Phân công v{trip.assignmentVersion}</Text>
            <Text style={styles.body}>{trip.stops.length === 0 ? "Chưa có điểm dừng." :
              trip.unknownStopCount > 0 ? trip.completedStopCount + " điểm đã hoàn thành · Có điểm chưa rõ trạng thái" :
              trip.completedStopCount + "/" + trip.stops.length + " điểm đã hoàn thành"}</Text>
            {onExecution && <Action label="Mở màn thực thi" onPress={onExecution} primary />}
            {tripActions}
          </Card>
          {trip.stops.map((stop) => (
            <Card key={stop.stopId}>
              <Text accessibilityRole="header" style={styles.heading}>{stop.sequence}. {stop.address}</Text>
              <Text style={styles.meta}>{stopTypeLabel(stop.stopType)} · {stopStatusLabel(stop.status)}</Text>
              {stop.plannedArrivalTime && <Text style={styles.meta}>Đến dự kiến · {displayTime(stop.plannedArrivalTime)}</Text>}
              {stop.tasks.length === 0 && <Text style={styles.meta}>Chưa có thao tác.</Text>}
              {stop.tasks.map((task) => (
                <View key={task.taskId}>
                  <Text style={styles.body}>{task.action === "LOAD" ? "Lấy" : "Giao"} · {task.packageCode ?? "Chưa có mã kiện"}</Text>
                  {task.orderNumber && <Text style={styles.meta}>Đơn {task.orderNumber}</Text>}
                  <Text style={styles.meta}>Dự kiến {task.plannedQuantity} · Thực tế {task.actualQuantity ?? "Chưa ghi nhận"}</Text>
                  {task.retainedOnVehicle && <Text style={styles.meta}>Kiện còn trên xe</Text>}
                </View>
              ))}
            </Card>
          ))}
        </>
      )}
    </Screen>
  );
}

export function AccountScreen({ state, onBack, onLogout, product, income }: {
  income?: ReactNode;
  state: DriverViewState; onBack: () => void; onLogout: () => void; product?: boolean;
}) {
  if (!state.profile) return <FullScreenLoader />;
  return (
    <Screen title="Tài khoản tài xế">
      {!product && <Action label="Về danh sách" onPress={onBack} />}
      <Card>
        {product && <Text style={styles.meta}>TÀI XẾ SMART TMS</Text>}
        <Text style={styles.heading}>{state.profile.fullName}</Text>
        {!product && <Text style={styles.body}>{state.profile.homeBranch.name} · {state.profile.homeBranch.code}</Text>}
        {!product && state.profile.phone && <Text style={styles.body}>Điện thoại · {state.profile.phone}</Text>}
      </Card>
      {income}
      {product && <Card>
        <Text accessibilityRole="header" style={styles.heading}>Thông tin công tác</Text>
        <Text style={styles.meta}>Chi nhánh</Text>
        <Text style={styles.body}>{state.profile.homeBranch.name} · {state.profile.homeBranch.code}</Text>
        {state.profile.phone && <Text style={styles.body}>Điện thoại · {state.profile.phone}</Text>}
      </Card>}
      {product && <Card>
        <Text style={styles.heading}>Trước khi đổi tài khoản</Text>
        <Text style={styles.body}>Mở chuyến → GPS và đồng bộ để kiểm tra ảnh, vị trí và lệnh chờ.</Text>
        <Text style={styles.meta}>Dữ liệu chưa gửi thuộc phiên cũ.</Text>
      </Card>}
      <Action label="Đăng xuất" onPress={onLogout} disabled={state.busy} danger={product} />
    </Screen>
  );
}
