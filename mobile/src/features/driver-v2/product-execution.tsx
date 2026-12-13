import { evidenceChoices, evidenceTargets } from "./evidence-choices";
import { CurrentWork, taskStyle } from "./task-first";
import { VisitTimeline } from "./visit-timeline";
import type { PublishedJourney } from "./journey-schedule";
import { operationalTask, cargoHint } from "./operational-task";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { BackHandler, TextInput, ScrollView, Text, View } from "react-native";
import { Action, Card, StatusLabels, styles } from "../../driver-readonly/ui";
import { DriverActionBar, DriverEntry, DriverHeader, DriverSection } from "./product-ui";
import { tripStatusLabel } from "../../driver-readonly/model";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { type LiveExecution, type createDriverHubAdapter } from "../hub-live/driver-adapter";
import { liveError, useLiveQuery } from "../hub-live/live-controls";
import { executionWire, sendLiveExecution, type ExecutionKind } from "../hub-live/execution-recovery";
import type { CommandScope, LiveCommandStore } from "../hub-live/command-journal";
import { LiveGps } from "../hub-live/live-gps";
import { LiveEvidence } from "../hub-live/live-evidence";
import { HubHttpError, type HubSession } from "../hub-live/transport";
import { useForegroundRefresh } from "./use-foreground-refresh";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
const panelTitle = { WORK: "Thực thi chuyến", STOPS: "Hành trình & điểm dừng", GPS: "Theo dõi GPS", PHOTO: "Ảnh kiện hàng",
  INCIDENT: "Báo sự cố", SYNC: "Đồng bộ chuyến" } as const;
type Panel = keyof typeof panelTitle;
type Detail = Awaited<ReturnType<Adapter["detail"]>>;
type Props = {
  tripId: string;
  read(id: string): Promise<{ detail: Detail; session: HubSession }>;
  adapter: Adapter;
  authority: string;
  isCurrent(session: HubSession): boolean;
  onError(error: unknown): void;
  onBack(): void;
  onPlan?(): void;
  readJourney?(trip: { id: string; version: number; stops: Detail["stops"] }): Promise<PublishedJourney | null>;
  onMap?(): void;
  openJournal(kind: ExecutionKind): Promise<LiveCommandStore>;
};

function completed(detail: Detail) {
  return detail.trip.status === "COMPLETED" && detail.assignment.status === "ACCEPTED" &&
    Boolean(detail.assignment.completionEventId && detail.assignment.actualEndTime && detail.trip.actualEndTime &&
      Date.parse(detail.assignment.actualEndTime) === Date.parse(detail.trip.actualEndTime));
}

export function ProductTripExecution(props: Props) {
  const [opened, setOpened] = useState(false);
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setOpened(true); setFocused(true); return () => setFocused(false); }, []));
  return opened ? <ExecutionContent {...props} focused={focused} /> :
    <View style={styles.screen}><DriverHeader title={panelTitle.WORK} onBack={props.onBack} /></View>;
}

function ExecutionContent({ tripId, read, adapter, authority, isCurrent, onError, onBack, onMap, onPlan, readJourney, openJournal, focused }: Props & { focused: boolean }) {
  const query = useLiveQuery(useCallback(() => read(tripId), [read, tripId]), onError);
  const { refresh } = query;
  const { detail, session } = query.data ?? {};
  const [renewed, setRenewed] = useState<LiveExecution>();
  const [targetId, setTargetId] = useState<string>();
  const [incidentConflictTarget, setIncidentConflictTarget] = useState<string>();
  const [panel, setPanel] = useState<Panel>("WORK");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [action, setAction] = useState("");
  const timeline = useLiveQuery(useCallback(async () => {
    if (!detail || panel !== "STOPS" || !readJourney) return null;
    return readJourney({ ...detail.trip, stops: detail.stops });
  }, [panel, readJourney, detail]), onError);
  const scroll = useRef<ScrollView>(null);
  const openPanel = useCallback((next: Panel) => {
    setTargetId(undefined);
    setSearch(""); setFilter(""); setAction("");
    setPanel(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, []);
  useFocusEffect(useCallback(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (panel === "WORK") return false;
      openPanel("WORK");
      return true;
    });
    return () => back.remove();
  }, [openPanel, panel]));
  const inFlight = useRef(false);
  const [busy, setBusy] = useState<ExecutionKind>();
  const [feedback, setFeedback] = useState<{ kind: ExecutionKind; message: string }>();
  const access = session?.user.grants.some(grant => grant.permissions.includes("driver.trips.execute"));
  const assignmentId = detail?.assignment.id;
  const driverId = detail?.assignment.driverId;
  const scope = useMemo<CommandScope | undefined>(() => access && assignmentId && driverId && session ? ({
    authority, ownerId: session.user.id, driverId, tripId, assignmentId,
  }) : undefined, [access, assignmentId, authority, driverId, session, tripId]);
  useForegroundRefresh(panel === "WORK" && !busy && Boolean(detail &&
    ["DISPATCHED", "IN_PROGRESS"].includes(detail.trip.status)), query.refreshInBackground);
  const journal = useLiveQuery(useCallback(async () => {
    if (!scope) return {};
    const START = await (await openJournal("START")).pending(scope);
    const FINISH = await (await openJournal("FINISH")).pending(scope);
    return { START, FINISH };
  }, [openJournal, scope]), onError);
  const lease = detail?.tracking && (renewed?.id === detail.tracking.id &&
    Date.parse(renewed.expiresAt) > Date.parse(detail.tracking.expiresAt) ? renewed : detail.tracking);
  const executionId = lease?.id;
  const targets = useMemo(() => detail ? evidenceTargets(detail) : [], [detail]);

  const target = targets.find(row => row.taskId === targetId);
  const incidents = useLiveQuery(useCallback(async () => {
    if (!session || !target || !executionId) return [];
    return adapter.incidents(session, tripId);
  }, [adapter, executionId, session, target, tripId]), onError);
  const reported = target && incidents.data?.find(row =>
    row.stopId === target.stopId && row.packageId === target.packageId && row.kind === "DAMAGED");

  if (!detail || !session) return <View style={styles.screen}>
    <DriverHeader title={panelTitle.WORK} onBack={onBack} />
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        {query.error ? <ScreenMessage message={query.error} /> : <Text style={styles.meta}>Đang tải trạng thái chuyến…</Text>}
        {query.error && <Action label="Thử tải lại" onPress={refresh} />}
      </Card>
    </ScrollView>
  </View>;
  const accepted = detail.assignment.status === "ACCEPTED";
  const startable = !lease && accepted && access && ["DISPATCHED", "IN_PROGRESS"].includes(detail.trip.status);
  const verified = completed(detail);
  async function execute(kind: ExecutionKind, owner: HubSession, current: Detail, retry: boolean) {
    if (!scope || inFlight.current || !isCurrent(owner) || !focused) return;
    inFlight.current = true;
    setBusy(kind);
    setFeedback(undefined);
    try {
      const store = await openJournal(kind);
      const pending = await store.pending(scope);
      if (Boolean(pending) !== retry) throw new Error("LIVE_COMMAND_REVIEW_REQUIRED");
      const fingerprint = (value: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value);
      const authBinding = kind === "START" ? await fingerprint(owner.accessToken) : null;
      const wire = pending ?? executionWire(scope, { kind, key: randomUUID(), executionId: kind === "FINISH" ? lease?.id ?? null : null,
        authBinding, expectedTripVersion: current.trip.version, expectedAssignmentVersion: current.assignment.version });
      await sendLiveExecution(scope, wire, { store, kind, authBinding, fingerprint, now: Date.now, isCurrent: () => isCurrent(owner),
        async verifyCurrent() {
          const fresh = await read(tripId);
          if (fresh.session !== owner || fresh.detail.assignment.id !== scope.assignmentId ||
              fresh.detail.assignment.driverId !== scope.driverId) throw new HubHttpError(403, "WRONG_DRIVER_SCOPE");
          return { expectedTripVersion: fresh.detail.trip.version, expectedAssignmentVersion: fresh.detail.assignment.version };
        },
        async request(command) {
          if (command.kind === "START") return adapter.explicitStart(owner, tripId, scope.assignmentId, command.expectedTripVersion,
            command.expectedAssignmentVersion, command.key);
          await adapter.finish(owner, tripId, command.expectedTripVersion, command.key);
          const confirmed = await read(tripId);
          if (confirmed.session !== owner || confirmed.detail.assignment.id !== scope.assignmentId ||
              !completed(confirmed.detail)) throw new Error("FINISH_NOT_DURABLE");
          return { completionEventId: confirmed.detail.assignment.completionEventId, actualEndTime: confirmed.detail.trip.actualEndTime };
        },
      });
      if (isCurrent(owner)) {
        refresh();
        if (kind === "FINISH") openPanel("WORK");
      }
    } catch (error) {
      if (isCurrent(owner)) {
        onError(error);
        setFeedback({ kind, message: liveError(error) });
        if (error instanceof HubHttpError && error.code === "VERSION_CONFLICT") refresh();
      }
    } finally {
      inFlight.current = false;
      if (isCurrent(owner)) { setBusy(undefined); journal.refresh(); }
    }
  }
  const pendingFinish = journal.data?.FINISH;
  const pendingStart = journal.data?.START;
  const operation = operationalTask({ ...detail, tracking: lease });
  const canFinish = access && operation.finishCandidate && !pendingFinish && journal.data && !query.error;
  const choices = evidenceChoices(targets, operation.current?.id, filter, action, search);
  const warehouses = [...new Map(targets.map(t => [t.warehouse, t.address]))];
  const canUseLease = lease && busy !== "FINISH" && !pendingFinish;
  return <View style={styles.screen}>
    <DriverHeader title={panelTitle[panel]} reference={detail.trip.tripNumber}
      onBack={panel === "WORK" ? onBack : () => openPanel("WORK")} />
    <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    {panel === "WORK" && <>
    <Card>
      {detail.trip.status === "DISPATCHED" || detail.trip.status === "IN_PROGRESS" || detail.trip.status === "COMPLETED"
        ? <StatusLabels assignmentStatus={detail.assignment.status} tripStatus={detail.trip.status} />
        : <Text style={styles.meta}>{tripStatusLabel(detail.trip.status)}</Text>}
      {verified ? <Text style={styles.body}>Máy chủ đã xác nhận hoàn thành chuyến.</Text> : <CurrentWork op={operation} />}
      {query.error && <ScreenMessage message={query.error} />}
      {access && journal.error && <><ScreenMessage message="Chưa đọc được nhật ký thao tác trên thiết bị." />
        <Action label="Thử đọc lại nhật ký" onPress={journal.refresh} /></>}
      {startable && journal.data && !journal.data.START && !journal.data.FINISH && <Action label="Bắt đầu phiên thực hiện"
        onPress={() => void execute("START", session, detail, false)} disabled={Boolean(busy)} primary />}
      {feedback?.kind === "START" && <ScreenMessage message={feedback.message} />}
      {feedback?.kind === "FINISH" && <ScreenMessage message={feedback.message} />}
      <Action label="Tải lại trạng thái chuyến" displayLabel="Làm mới trạng thái kho" onPress={query.refreshInBackground}
        primary={!startable && !canFinish && !verified} disabled={Boolean(busy)} />
      <Action label="Điểm dừng" displayLabel="Hành trình và điểm dừng" onPress={() => openPanel("STOPS")} />
    </Card>
    {operation.next && <Card>
      <Text style={styles.meta}>Tiếp theo · #{operation.next.sequence} · Chưa đến lượt</Text>
      <Text style={styles.heading}>{cargoHint(operation.next) || "Xác nhận đến"}</Text>
      <Text style={styles.body}>{operation.next.locationId && operation.current?.locationId === operation.next.locationId ? "Cùng kho" : operation.next.address}</Text>
    </Card>}
    <DriverSection title="Công cụ chuyến">
      <View style={taskStyle.grid}>
      {onPlan && <View style={taskStyle.tile}><DriverEntry title="Sơ đồ xếp dỡ" icon="parcel" onPress={onPlan} /></View>}
      {onMap && <View style={taskStyle.tile}><DriverEntry title="Bản đồ chuyến" icon="map" onPress={onMap} /></View>}
      </View>
      <DriverEntry title="Theo dõi GPS" detail={canUseLease ? "Phiên đã mở · Xem thu GPS và mẫu đã gửi" : "Chưa mở phiên theo dõi"}
        icon="pin" onPress={() => openPanel("GPS")} />
      {canUseLease && <>
        <DriverEntry title="Ảnh kiện hàng" icon="parcel" onPress={() => openPanel("PHOTO")} />
        <DriverEntry title="Báo sự cố" icon="alert" onPress={() => openPanel("INCIDENT")} />
      </>}
      {access && <DriverEntry title="Đồng bộ chuyến" detail={pendingStart || pendingFinish ? "Có thao tác cần kiểm tra lại" : "Nhật ký bắt đầu và hoàn thành"}
        icon="sync" onPress={() => openPanel("SYNC")} />}
    </DriverSection>
    </>}
    {panel === "STOPS" && <VisitTimeline key={detail.trip.version} stops={detail.stops} op={operation}
      journey={timeline.loading ? undefined : timeline.data ?? null} />}
    {panel === "GPS" && !canUseLease && <Card><Text style={styles.body}>Chưa mở phiên theo dõi.</Text></Card>}
    {canUseLease && <LiveGps key={lease.id} allowBackground visible={panel === "GPS" || panel === "SYNC"} summaryOnly={panel === "SYNC"} canControl={Boolean(access)}
        api={adapter} authority={authority} session={session} execution={lease} assignmentVersion={detail.assignment.version}
        isCurrent={isCurrent} onError={onError} onExpired={refresh} onRenew={setRenewed} />
    }
    {(panel === "PHOTO" || panel === "INCIDENT") && (canUseLease ? <>
      <DriverSection title="Kiện hàng">
        {target ? <Action label="Chọn kiện khác" onPress={() => setTargetId(undefined)} /> :
          <>
            <TextInput accessibilityLabel="Tìm mã kiện" style={styles.input} value={search} onChangeText={setSearch}
              autoCorrect={false} placeholder="Tìm mã kiện" />
            <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }}>
              <Action label="Tất cả kho" primary={!filter} onPress={() => setFilter("")} />
              {warehouses.map(([key, address]) => <Action key={key} label={address} primary={filter === key} onPress={() => setFilter(key)} />)}
            </ScrollView>
            <View style={styles.row}>{["", "LOAD", "UNLOAD"].map(value => <Action key={value} primary={action === value}
              label={value === "LOAD" ? "Xếp" : value === "UNLOAD" ? "Dỡ" : "Tất cả"} onPress={() => setAction(value)} />)}</View>
            {!choices.length && !!targets.length && <Text style={styles.meta}>Không tìm thấy kiện phù hợp.</Text>}
            {choices.map(item => <DriverEntry key={item.taskId} title={item.label} accessibilityLabel={item.fullLabel}
              detail={(item.stopId === operation.current?.id ? "Hiện tại · " : "") + item.address}
              icon="parcel" onPress={() => setTargetId(item.taskId)} />)}
          </>}
        {targets.length === 0 && <Text style={styles.body}>Chưa có kiện hàng để chọn.</Text>}
      </DriverSection>
      {panel === "INCIDENT" && reported && <Card>
        <Text accessibilityLiveRegion="polite" style={styles.body}>Máy chủ đã ghi nhận báo cáo kiện hư hỏng.</Text>
      </Card>}
      {panel === "INCIDENT" && target && incidentConflictTarget === target.taskId &&
        <ScreenMessage message="Chuyến vừa thay đổi. Kiểm tra dữ liệu mới rồi nhập và gửi báo cáo mới nếu vẫn cần." />}
      {focused && target && incidents.data && <LiveEvidence key={lease.id + "/" + target.taskId} api={adapter} authority={authority}
        session={session} execution={lease} target={target} driverId={detail.assignment.driverId} section={panel}
        versions={{ expectedTripVersion: detail.trip.version, expectedAssignmentVersion: detail.assignment.version }}
        incidentVersion={incidents.data.find(row => row.stopId === target.stopId && row.packageId === target.packageId)?.version ?? 0}
        isCurrent={isCurrent} onError={onError}
        onIncident={() => { setIncidentConflictTarget(undefined); incidents.refresh(); }}
        onIncidentVersionConflict={() => { setIncidentConflictTarget(target.taskId); refresh(); }} />}
      {target && incidents.error && <Card><ScreenMessage message={incidents.error} />
        <Action label="Thử tải lại kiện" onPress={incidents.refresh} /></Card>}
    </> : <Card><Text style={styles.body}>Phiên thực hiện đã đóng hoặc chưa được xác nhận.</Text></Card>)}
    {panel === "SYNC" && <Card>
      <Text style={styles.heading}>Lệnh bắt đầu và hoàn thành</Text>
      {!canUseLease && <Text style={taskStyle.note}>GPS · Chưa xác minh hàng đợi khi chưa có phiên</Text>}
      <Action label="Xem trạng thái GPS" onPress={() => openPanel("GPS")} />
      <Text style={styles.meta}>Ảnh chứng từ · Chưa xác minh tổng số chờ gửi</Text>
      <Text style={styles.meta}>Sự cố · Chưa xác minh tổng số chờ gửi</Text>
      {journal.loading && <Text accessibilityRole="progressbar" style={styles.meta}>Đang đọc nhật ký chuyến…</Text>}
      {journal.error && <ScreenMessage message={journal.error} />}
      {journal.data && !pendingStart && !pendingFinish && <Text style={styles.body}>Không có lệnh bắt đầu hoặc hoàn thành đang chờ.</Text>}
      {pendingStart && !verified && <Action label="Kiểm tra kết quả bắt đầu" disabled={Boolean(busy)}
        onPress={() => void execute("START", session, detail, true)} />}
      {pendingFinish && <Action label="Kiểm tra kết quả hoàn thành" disabled={Boolean(busy)}
        onPress={() => void execute("FINISH", session, detail, true)} />}
      {feedback && <ScreenMessage message={feedback.message} />}
      <Action label="Tải lại nhật ký" onPress={journal.refresh} disabled={Boolean(busy)} />
    </Card>}
    </ScrollView>
    {panel === "WORK" && canFinish && <DriverActionBar>
      <Action label="Hoàn thành chuyến" disabled={Boolean(busy)} primary onPress={() => void execute("FINISH", session, detail, false)} />
    </DriverActionBar>}
  </View>;
}
