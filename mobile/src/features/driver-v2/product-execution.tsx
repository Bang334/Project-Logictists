import { Row, Sheet, shortHub, ux } from "./compact";
import { evidenceChoices, evidenceTargets } from "./evidence-choices";
import { CurrentWork, taskStyle } from "./task-first";
import { VisitTimeline } from "./visit-timeline";
import type { PublishedJourney } from "./journey-schedule";
import { operationalTask, cargoHint } from "./operational-task";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { BackHandler, Pressable, TextInput, ScrollView, Text, View } from "react-native";
import { Action, Card, StatusLabels, styles } from "../../driver-readonly/ui";
import { DriverActionBar, DriverEntry, DriverHeader, DriverSection } from "./product-ui";
import { tripStatusLabel } from "../../driver-readonly/model";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { type LiveExecution, type createDriverHubAdapter } from "../hub-live/driver-adapter";
import { liveError, useLiveQuery } from "../hub-live/live-controls";
import { executionWire, sendLiveExecution, type ExecutionKind } from "../hub-live/execution-recovery";
import type { CommandScope, LiveCommandStore } from "../hub-live/command-journal";
import { InactiveGps, LiveGps } from "../hub-live/live-gps";
import { LiveEvidence } from "../hub-live/live-evidence";
import { HubHttpError, type HubSession } from "../hub-live/transport";
import { useForegroundRefresh } from "./use-foreground-refresh";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
const panelTitle = { WORK: "Thực thi chuyến", STOPS: "Hành trình & điểm dừng", PHOTO: "Ảnh kiện hàng",
  INCIDENT: "Báo sự cố", SYNC: "GPS & đồng bộ" } as const;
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
  onPlan?(sequence?: number): void;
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
  const [choosing, setChoosing] = useState(false);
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
  useForegroundRefresh(focused && panel === "WORK" && !busy && Boolean(detail &&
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

  const picking = panel === "PHOTO" || panel === "INCIDENT";
  const proofs = useLiveQuery(useCallback(async () => {
    if (!focused || !access || !session || !lease || !picking || !isCurrent(session)) return null;
    return adapter.proofs(session, lease);
  }, [focused, access, adapter, isCurrent, lease, picking, session]), onError);
  const target = targets.find(row => row.taskId === targetId);
  const incidents = useLiveQuery(useCallback(async () => {
    if (!access || !session || !target || !executionId) return [];
    return adapter.incidents(session, tripId);
  }, [access, adapter, executionId, session, target, tripId]), onError);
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
  const canUseLease = access && accepted && lease && busy !== "FINISH" && !pendingFinish;
  const guide = operation.current?.tasks.length && !operation.current.departedAt && !["DEPART","TOO_EARLY"].includes(operation.phase)
    ? operation.current : operation.next;
  const suggest = onPlan && guide?.tasks.length && canUseLease && !canFinish && !verified && operation.phase !== "TRANSIT";
  return <View style={styles.screen}>
    <DriverHeader tools={panel === "WORK" && <Pressable accessibilityLabel="Tải lại trạng thái chuyến" accessibilityRole="button"
      disabled={!!busy} style={ux.line} onPress={query.refreshInBackground}><Text style={ux.bold}>Làm mới</Text></Pressable>} title={panelTitle[panel]} reference={detail.trip.tripNumber}
      onBack={panel === "WORK" ? onBack : () => openPanel("WORK")} />
    <ScrollView ref={scroll} style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    {panel === "WORK" && <>
    <Card>
      {lease && !verified ? null : detail.trip.status === "DISPATCHED" || detail.trip.status === "IN_PROGRESS" || detail.trip.status === "COMPLETED"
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
      {operation.next && <View style={ux.group}>
        <Text style={ux.meta}>Tiếp theo · #{operation.next.sequence} · {operation.current?.locationId && operation.current.locationId === operation.next.locationId ? "Cùng kho" : shortHub(operation.next.address)}</Text>
        <Text style={ux.bold}>{cargoHint(operation.next) || "Xác nhận đến"}</Text>
      </View>}
      {!!suggest && <Action label={"Xem hướng dẫn điểm " + guide?.sequence} primary onPress={() => onPlan?.(guide?.sequence)} />}
      <Row title="Hành trình và điểm dừng" label="Điểm dừng" press={() => openPanel("STOPS")} />
    </Card>
    </>}
    {panel === "STOPS" && <VisitTimeline key={detail.trip.version} stops={detail.stops} op={operation}
      journey={timeline.loading ? undefined : timeline.data ?? null} />}
    {canUseLease && <LiveGps key={lease.id} allowBackground visible={focused && (panel === "WORK" || panel === "SYNC")} summaryOnly={panel === "WORK"} canControl={Boolean(access)}
        api={adapter} authority={authority} session={session} execution={lease} assignmentVersion={detail.assignment.version}
        isCurrent={isCurrent} onError={onError} onExpired={refresh} onRenew={setRenewed} />
    }
    {panel === "WORK" && <View style={ux.surface}>
      {access && <Row title="GPS và đồng bộ" label="Đồng bộ chuyến" hint={pendingStart || pendingFinish ? "Có thao tác cần kiểm tra lại" : !canUseLease ? "Chưa xác nhận phiên GPS hoạt động" : undefined} press={() => openPanel("SYNC")} />}
      <View style={taskStyle.grid}>
        {onPlan && !suggest && <View style={taskStyle.tile}><DriverEntry title="Sơ đồ xếp dỡ" icon="parcel" onPress={() => onPlan()} /></View>}
        {onMap && <View style={taskStyle.tile}><DriverEntry title="Bản đồ chuyến" icon="map" onPress={onMap} /></View>}
      </View>
      {access && accepted && <View style={taskStyle.grid}>
        <View style={taskStyle.tile}><DriverEntry title="Ảnh kiện hàng" icon="parcel" onPress={() => openPanel("PHOTO")} /></View>
        <View style={taskStyle.tile}><DriverEntry title="Báo sự cố" icon="alert" onPress={() => openPanel("INCIDENT")} /></View>
      </View>}
    </View>}
    {picking && (access && accepted ? <>
      {!canUseLease && <Text style={ux.meta}>Chỉ xem kiện · Cần phiên thực hiện hợp lệ để gửi ảnh hoặc báo sự cố.</Text>}
      {target && <View style={ux.group}><Text style={ux.bold}>{target.fullLabel}</Text><Text style={ux.body}>{target.address}</Text></View>}
      <DriverSection title="Kiện hàng">
        {target ? <Action label="Chọn kiện khác" onPress={() => setTargetId(undefined)} /> :
          <>
            <TextInput accessibilityLabel="Tìm mã kiện" style={styles.input} value={search} onChangeText={setSearch}
              autoCorrect={false} placeholder="Tìm mã kiện" />
            <Row title={filter ? shortHub(warehouses.find(([key]) => key === filter)?.[1]) : "Tất cả kho"}
              end={<Text style={ux.bold}>Chọn kho ▾</Text>} press={() => setChoosing(true)} />
            {choosing && <Sheet title="Lọc theo kho" close={() => setChoosing(false)}>
              <Row title="Tất cả kho" press={() => {setFilter(""); setChoosing(false);}} />
              {warehouses.map(([key, address]) => <Row key={key} title={shortHub(address)} hint={address}
                selected={filter === key} press={() => {setFilter(key); setChoosing(false);}} />)}
            </Sheet>}
            {operation.current && !targets.some(t => t.stopId === operation.current?.id) &&
              <Text style={ux.meta}>Điểm hiện tại không có kiện cần xử lý. Bạn có thể xem các điểm khác.</Text>}
            <View style={styles.row}>{["", "LOAD", "UNLOAD"].map(value => <Action key={value} segment selected={action === value} primary={action === value}
              label={value === "LOAD" ? "Xếp" : value === "UNLOAD" ? "Dỡ" : "Tất cả"} onPress={() => setAction(value)} />)}</View>
            {!choices.length && !!targets.length && <Text style={styles.meta}>Không tìm thấy kiện phù hợp.</Text>}
            {choices.map(item => {
              const proof = proofs.data?.some(p => p.taskId === item.taskId && p.packageId === item.packageId && p.allocationId === item.allocationId);
              return <Row key={item.taskId} title={item.label} label={item.fullLabel}
                hint={(item.stopId === operation.current?.id ? "Hiện tại · " : "") + shortHub(item.address) +
                  (proof ? " · Đã gửi ảnh" : proof === false ? " · Chưa thấy ảnh trên máy chủ" : " · Chưa rõ chứng từ")}
                press={() => setTargetId(item.taskId)} />;
            })}
          </>}
        {targets.length === 0 && <Text style={styles.body}>Chưa có kiện hàng để chọn.</Text>}
      </DriverSection>
      {panel === "INCIDENT" && reported && <Card>
        <Text accessibilityLiveRegion="polite" style={styles.body}>Máy chủ đã ghi nhận báo cáo kiện hư hỏng.</Text>
      </Card>}
      {panel === "INCIDENT" && target && incidentConflictTarget === target.taskId &&
        <ScreenMessage message="Chuyến vừa thay đổi. Kiểm tra dữ liệu mới rồi nhập và gửi báo cáo mới nếu vẫn cần." />}
      {canUseLease && focused && target && incidents.data && <LiveEvidence key={lease.id + "/" + target.taskId} api={adapter} authority={authority}
        session={session} execution={lease} target={target} driverId={detail.assignment.driverId} section={panel}
        versions={{ expectedTripVersion: detail.trip.version, expectedAssignmentVersion: detail.assignment.version }}
        incidentVersion={incidents.data.find(row => row.stopId === target.stopId && row.packageId === target.packageId)?.version ?? 0}
        isCurrent={isCurrent} onError={onError}
        onIncident={() => { setIncidentConflictTarget(undefined); incidents.refresh(); }}
        onIncidentVersionConflict={() => { setIncidentConflictTarget(target.taskId); refresh(); }} />}
      {target && incidents.error && <Card><ScreenMessage message={incidents.error} />
        <Action label="Thử tải lại kiện" onPress={incidents.refresh} /></Card>}
    </> : <Card><Text style={styles.body}>Phiên thực hiện đã đóng hoặc chưa được xác nhận.</Text></Card>)}
    {panel === "SYNC" && !canUseLease && <InactiveGps />}
    {panel === "SYNC" && <Card>
      <Text style={styles.heading}>Dữ liệu chờ gửi</Text>
      {!canUseLease && <Text style={ux.meta}>GPS · Chưa xác minh hàng đợi</Text>}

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
