import { DriverGpsPanel } from "./gps/panel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Text, TextInput, View } from "react-native";
import type { State } from "../../store";
import { displayTime, driverDay, assignmentOverview } from "../../driver-readonly/model";
import { StopExecutionPanel } from "./stop-execution/screen";
import { isExecutionFixture } from "./stop-execution/fixture";
import { LoadingPlanEntry } from "./loading-plan/screens";
import { Action, Card, Screen, StatusLabels, styles } from "../../driver-readonly/ui";
import { AccountScreen, HomeScreen, ScheduleScreen } from "../../driver-readonly/screens";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { FullScreenLoader } from "../../shared/components/FullScreenLoader";
import { FixtureError, type Command, type View as AssignmentView } from "./repository";
import type { CommandType, Failure } from "./policy";
import { useDriverV2Session } from "./session";

import { DriverProductAssignment, DriverProductLogin, DriverProductWorkspace, useDriverProduct } from "./product-read";

const messages: Record<Failure, string> = {
  SESSION_EXPIRED: "Phiên fixture đã hết hạn.",
  NOT_FOUND: "Không tìm thấy phân công.",
  FORBIDDEN: "Bạn chưa có quyền thực hiện thao tác này.",
  INVALID_ASSIGNMENT: "Không xác định được một PRIMARY hợp lệ.",
  INVALID_STATE: "Phân công hoặc chuyến chưa ở trạng thái phù hợp.",
  STALE_VERSION: "Phiên bản đã thay đổi. Tải lại phân công trước khi thử lại.",
  KEY_CONFLICT: "Mã gửi đã dùng cho nội dung khác.",
  OFFLINE: "Mất kết nối theo kịch bản fixture. Chưa gửi lệnh.",
  INVALID_INPUT: "Nhập lý do từ 1 đến 250 ký tự.",
  TOO_EARLY: "Chưa đến cửa sổ khởi hành.",
  WINDOW_CLOSED: "Cửa sổ khởi hành đã đóng.",
  ELIGIBILITY_UNKNOWN: "Chưa đủ bằng chứng về điều kiện và giữ lịch.",
  ACTOR_CONFLICT: "Đã có phân công thực thi.",
  UNCERTAIN: "Chưa rõ kết quả Start. Kiểm tra lại cùng mã gửi.",
};
const failure = (error: unknown): Failure => error instanceof FixtureError ? error.code : "INVALID_INPUT";

export function DriverV2Login() {
  const product = useDriverProduct();
  return product ? <DriverProductLogin product={product} /> : <FixtureDriverLogin />;
}

function FixtureDriverLogin() {
  const { login, error } = useDriverV2Session();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const submit = () => { login(username, password); setPassword(""); };
  return <Screen title="Đăng nhập Driver V2">
    <Text style={styles.meta}>FIXTURE QA · DV1</Text>
    {error && <ScreenMessage message={error} />}
    <Card>
      <Text style={styles.body}>Tên đăng nhập</Text>
      <TextInput accessibilityLabel="Tên đăng nhập" style={styles.input} value={username}
        onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} />
      <Text style={styles.body}>Mật khẩu</Text>
      <TextInput accessibilityLabel="Mật khẩu" style={styles.input} value={password}
        onChangeText={setPassword} secureTextEntry onSubmitEditing={submit} />
      <Action label="Đăng nhập" primary onPress={submit} />
    </Card>
  </Screen>;
}

export function DriverV2Workspace({ pageKind }: { pageKind: "home" | "schedule" | "account" }) {
  const product = useDriverProduct();
  return product ? <DriverProductWorkspace product={product} kind={pageKind} /> : <FixtureDriverWorkspace pageKind={pageKind} />;
}

function FixtureDriverWorkspace({ pageKind }: { pageKind: "home" | "schedule" | "account" }) {
  const { session, repository, logout } = useDriverV2Session();
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [, revise] = useState(0);
  useFocusEffect(useCallback(() => { revise(value => value + 1); }, []));
  if (!session) return <FullScreenLoader />;
  let state: State;
  try {
    state = { profile: repository.profile(session), list: repository.list(session, page), detail: null,
      authenticated: true, restoring: false, busy: false, loadingList: false, loadingDetail: false,
      error: null, notice: null, intent: null };
  } catch {
    return <Screen title="Phiên fixture"><Action label="Về đăng nhập" onPress={() => logout(messages.SESSION_EXPIRED)} /></Screen>;
  }
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");
  const onPage = (next: number) => { setPage(next); revise(value => value + 1); };
  const onOpen = (id: string) => router.push({ pathname: "/driver-v2/assignments/[id]", params: { id } });
  if (pageKind === "schedule") return <ScheduleScreen state={state} onPage={onPage} onOpen={onOpen} onBack={back} />;
  if (pageKind === "account") return <AccountScreen state={state} onBack={back} onLogout={() => logout()} />;
  return <HomeScreen state={state} onOpen={onOpen} onPage={onPage}
    onSchedule={() => router.push("/driver-v2/schedule")} onAccount={() => router.push("/driver-v2/account")}
    onLogout={() => logout()} />;
}

export function DriverV2Assignment({ execution = false }: { execution?: boolean }) {
  const product = useDriverProduct();
  return product ? <DriverProductAssignment product={product} execution={execution} /> : <FixtureDriverAssignment execution={execution} />;
}

function FixtureDriverAssignment({ execution }: { execution: boolean }) {
  const { id } = useLocalSearchParams();
  const { session } = useDriverV2Session();
  return <AssignmentContent key={session?.generation + ":" + String(id)} id={id} execution={execution} />;
}

function AssignmentContent({ id, execution }: { id: unknown; execution: boolean }) {
  const { session, repository, isCurrent, logout } = useDriverV2Session();
  const router = useRouter();
  const [error, setError] = useState<Failure>();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [localPending, setPending] = useState<Command>();
  const [held, setHeld] = useState<AssignmentView>();
  const submitting = useRef(false);
  const mounted = useRef(true);
  const [, revise] = useState(0);
  const refreshView = useCallback(() => revise(value => value + 1), []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useFocusEffect(useCallback(() => {
    revise(value => value + 1);
  }, []));
  const back = () => router.canGoBack() ? router.back() : router.replace("/driver-v2");
  if (!session) return <FullScreenLoader />;
  let view: AssignmentView;
  try {
    if (typeof id !== "string") throw new FixtureError("NOT_FOUND");
    const latest = execution ? repository.readExecution(session, id) : repository.read(session, id);
    view = !latest.policy.authority && held ? held : latest;
  } catch (e) {
    return <Screen title={execution ? "Thực thi DV1" : "Chi tiết phân công DV1"}>
      <ScreenMessage message={messages[failure(e)]} />
      <Action label="Về danh sách" onPress={back} />
    </Screen>;
  }

  const pending = localPending ?? view.pendingStart;
  const detail = view.detail;
  const dv3 = isExecutionFixture(detail.trip.id.slice("DV1-TRIP-".length));
  const submit = async (type: CommandType, retry?: Command) => {
    if (submitting.current || (pending && !retry) || !session) return;
    submitting.current = true;
    setBusy(true);
    setHeld(view);
    setError(undefined);
    let command: Command | undefined = retry;
    try {
      command ??= {
        type, assignmentId: detail.id, tripId: detail.trip.id,
        submissionId: repository.nextSubmissionId(session), expectedVersion: detail.version,
        expectedTripVersion: detail.trip.version, reason: type === "REJECT" ? reason : undefined,
      };
      await repository.submit(session, command);
      if (!isCurrent(session) || !mounted.current) return;
      setPending(undefined);
      setHeld(undefined);
      setRejecting(false);
    } catch (e) {
      if (!isCurrent(session) || !mounted.current) return;
      const code = failure(e);
      if (code === "SESSION_EXPIRED") { logout(messages[code]); return; }
      setPending(code === "UNCERTAIN" ? command : undefined);
      if (code !== "UNCERTAIN") setHeld(undefined);
      setError(code);
    } finally {
      submitting.current = false;
      if (isCurrent(session) && mounted.current) setBusy(false);
    }
  };

  const overview = assignmentOverview(detail);
  const title = execution ? dv3 ? "Thực thi DV3" : "Thực thi DV1" :
    detail.status === "ACCEPTED" && !view.policy.canEnterExecution ? "Chuẩn bị chuyến" : "Chi tiết phân công DV1";
  const overnight = driverDay(new Date(detail.startTime)) !== driverDay(new Date(detail.endTime));
  const packages = new Set(overview.stops.flatMap(stop => stop.tasks.flatMap(task => task.packageId ? [task.packageId] : [])));

  return <Screen title={title}>
    <Text style={styles.meta}>FIXTURE QA · DV1</Text>
    <Action label="Quay lại" onPress={back} disabled={busy} />
    <Card>
      <Text style={styles.heading}>{detail.trip.tripNumber}</Text>
      <StatusLabels assignmentStatus={detail.status} tripStatus={detail.trip.status} />
      <Text style={styles.body}>{detail.trip.vehicle.plateNumber} · {detail.trip.vehicle.model}</Text>
      <Text style={styles.body}>{displayTime(detail.startTime)} → {displayTime(detail.endTime)}</Text>
      {overnight && <Text style={styles.meta}>Lịch qua đêm</Text>}
      <Text style={styles.body}>{overview.stops.length} điểm dừng · {packages.size} kiện thuộc phân công</Text>
      <Text style={styles.meta}>Phân công v{detail.version} · Chuyến v{detail.trip.version}</Text>
      {!view.policy.authority && (detail.status === "ASSIGNED" || detail.status === "ACCEPTED") &&
        <Action label="Mở bản đồ chuyến" onPress={() =>
          router.push({ pathname: "/driver-v2/map/[id]", params: { id: detail.id } })} />}
    </Card>
    {!execution && !view.policy.authority && repository.evidenceTasks(session, detail.id).length > 0 &&
      <Action label="Ảnh bàn giao đã lưu" onPress={() => router.push({ pathname: "/driver-v2/evidence/[id]", params: { id: detail.id } })} />}
    {error && <ScreenMessage message={messages[error]} />}
    <Card>
      {view.policy.authority && <Text style={styles.body}>{messages[view.policy.authority]}</Text>}
      {!view.online && <Text style={styles.body}>{messages.OFFLINE}</Text>}
      {pending ? <Action label="Kiểm tra lại cùng mã gửi" primary disabled={busy}
        onPress={() => void submit(pending.type, pending)} /> :
        !execution && !view.policy.authority && <>
          {view.policy.canRespond && !rejecting && <View style={styles.row}>
            <Action label="Nhận chuyến" primary disabled={busy || !view.online} onPress={() => void submit("ACCEPT")} />
            <Action label="Từ chối chuyến" disabled={busy || !view.online} onPress={() => setRejecting(true)} />
          </View>}
          {view.policy.canRespond && rejecting && <>
            <Text style={styles.body}>Lý do từ chối · chính sách fixture</Text>
            <TextInput accessibilityLabel="Lý do từ chối" value={reason} onChangeText={setReason}
              maxLength={250} style={styles.input} />
            <Action label="Xác nhận từ chối" danger disabled={busy || !reason.trim() || !view.online}
              onPress={() => void submit("REJECT")} />
            <Action label="Hủy từ chối" disabled={busy} onPress={() => setRejecting(false)} />
          </>}
          {detail.status === "ACCEPTED" && detail.trip.status === "DISPATCHED" && <>
            <Text style={styles.heading}>Điều kiện khởi hành</Text>
            <Text style={styles.meta}>Cửa sổ mẫu · {displayTime(new Date(view.window.opensAt).toISOString())}
              {" → "}{displayTime(new Date(view.window.closesAt).toISOString())}</Text>
            <Text style={styles.meta}>FIXTURE POLICY · lịch và điều kiện dùng riêng cho QA</Text>
            <Text style={styles.body}>{view.policy.startBlock ? messages[view.policy.startBlock] :
              view.now > Date.parse(detail.startTime) ? "Muộn hơn kế hoạch, cửa sổ mẫu còn hiệu lực." : "Đủ điều kiện theo fixture."}</Text>
            <Action label="Bắt đầu chuyến" primary disabled={busy || Boolean(view.policy.startBlock)}
              onPress={() => void submit("START")} />
            <Action label="Tải lại điều kiện" disabled={busy} onPress={() => { setError(undefined); revise(v => v + 1); }} />
          </>}
          {(view.policy.canEnterExecution || (dv3 && detail.trip.status === "COMPLETED")) && <Action label={dv3 ? "Mở thực thi điểm dừng" : "Mở màn thực thi DV1"} primary
            onPress={() => router.push({ pathname: "/driver-v2/execution/[id]", params: { id: detail.id } })} />}
        </>}
      {detail.rejectionReason && <Text style={styles.body}>Lý do · {detail.rejectionReason}</Text>}
      {view.actualStart && !pending && <Text style={styles.body}>Bắt đầu · {displayTime(view.actualStart)}</Text>}
      {view.policy.canEnterExecution && !pending && !dv3 && <Text style={styles.meta}>GPS chưa tích hợp trong DV1.</Text>}
      {dv3 && !execution && (!view.policy.canEnterExecution || pending) && <Text style={styles.meta}>GPS chưa bắt đầu</Text>}
    </Card>
    {execution && dv3 && <>
      <DriverGpsPanel assignmentId={detail.id} versionKey={detail.version + ":" + detail.trip.version} />
      <StopExecutionPanel assignmentId={detail.id} onChange={refreshView} />
      <Action label="Mở fixture đồng bộ DV4" onPress={() => router.push("/driver-v2/queue")} />
    </>}
    {!pending && !busy && detail.trip.status !== "COMPLETED" && !view.policy.authority &&
      <LoadingPlanEntry assignmentId={detail.id} tripId={detail.trip.id}
        versionKey={detail.version + ":" + detail.trip.version} onPlanReady={execution && dv3 ? refreshView : undefined} />}
    {(!execution || !dv3) && overview.stops.map(stop => <Card key={stop.stopId}>
      <Text style={styles.heading}>{stop.sequence}. {stop.address}</Text>
      {stop.tasks.map(task => <Text style={styles.body} key={task.taskId}>{task.packageCode ?? "Chưa có mã kiện"}</Text>)}
    </Card>)}
  </Screen>;
}
