import { betweenHubs } from "../hub-live/gps-gap";
import { useReminderTrip } from "./gps-alerts";
import { ProofHistory } from "./proof-history";
import { useTripReports } from "./incidents/use-trip-reports";
import { LoadingSurface } from "../../shared/components/ReadState";
import { QueueDiagnostics } from "./queue-diagnostics";
import { Row, Sheet, shortHub, ux } from "./compact";
import { evidenceChoices, evidenceTargets, operationalCargo } from "./evidence-choices";
import { CurrentWork, taskStyle } from "./task-first";
import { VisitTimeline } from "./visit-timeline";
import type { PublishedJourney } from "./journey-schedule";
import { operationalTask, cargoHint } from "./operational-task";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, RefreshControl, BackHandler, Pressable, TextInput, ScrollView, Text, View } from "react-native";
import { Action, Card, StatusLabels, styles } from "../../driver-readonly/ui";
import { DriverActionBar, DriverEntry, DriverHeader, DriverSection } from "./product-ui";
import { tripStatusLabel } from "../../driver-readonly/model";
import { ScreenMessage } from "../../shared/components/ScreenMessage";
import { type LiveExecution, type createDriverHubAdapter } from "../hub-live/driver-adapter";
import { liveError, useLiveQuery } from "../hub-live/live-controls";
import { executionWire, sendLiveExecution, type ExecutionKind } from "../hub-live/execution-recovery";
import type { CommandScope, LiveCommandStore } from "../hub-live/command-journal";
import { DriverGpsPanel, useStopDriverGps } from "./driver-gps-provider";
import { InactiveGps } from "../hub-live/live-gps";
import { LiveEvidence } from "../hub-live/live-evidence";
import { TripReportPanel, type TripReports } from "./incidents/trip-report";
import { HubHttpError, type HubSession } from "../hub-live/transport";
import { useForegroundRefresh } from "./use-foreground-refresh";

type Adapter = ReturnType<typeof createDriverHubAdapter>;
const panelTitle = { PROOFS:"Lịch sử ảnh kiện", WORK: "Thực thi chuyến", STOPS: "Hành trình & điểm dừng", PHOTO: "Ảnh kiện hàng",
  REPORT_MENU: "Báo sự cố", HISTORY: "Phản hồi điều phối", INCIDENT: "Kiện hàng hư hỏng", TRIP_REPORT: "Sự cố trong chuyến", SYNC: "GPS & đồng bộ" } as const;
type Panel = keyof typeof panelTitle;
type Detail = Awaited<ReturnType<Adapter["detail"]>>;
type Props = {
  tripReports?: TripReports;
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

function ExecutionContent({ tripReports, tripId, read, adapter, authority, isCurrent, onError, onBack, onMap, onPlan, readJourney, openJournal, focused }: Props & { focused: boolean }) {
  const stopGps = useStopDriverGps();
  const reminderTrip = useReminderTrip();
  const query = useLiveQuery(useCallback(() => read(tripId), [read, tripId]), onError);
  const { refresh, refreshInBackground } = query;
  const { detail, session } = query.data ?? {};
  const [renewed, setRenewed] = useState<LiveExecution>();
  const [targetId, setTargetId] = useState<string>();
  const [incidentConflictTarget, setIncidentConflictTarget] = useState<string>();
  const [panel, setPanel] = useState<Panel>("WORK");
  const [allStops, setAllStops] = useState(false);
  const [visiting,setVisiting] = useState(false);
  const [notice,setNotice] = useState("");
  const mountedFocus = useRef(focused);
  useFocusEffect(useCallback(() => {
    mountedFocus.current = true;
    return () => {mountedFocus.current = false;};
  },[]));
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
    setAllStops(false); setSearch(""); setFilter(""); setAction("");
    setPanel(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, []);
  useFocusEffect(useCallback(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (panel === "WORK") return false;
      openPanel(["TRIP_REPORT","HISTORY","INCIDENT"].includes(panel) ? "REPORT_MENU" : "WORK");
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
  const previousFocus = useRef(focused);
  useEffect(() => {
    if (!previousFocus.current && focused && !inFlight.current) refreshInBackground();
    previousFocus.current = focused;
  }, [focused, refreshInBackground]);
  useForegroundRefresh(focused && (panel === "WORK" || panel === "SYNC") && !busy && !visiting && Boolean(detail &&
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
  useEffect(() => {
    if (session && detail && (!access || !lease || detail.assignment.status !== "ACCEPTED" ||
      journal.data?.FINISH || busy === "FINISH")) stopGps?.(session, tripId);
  }, [session, detail, access, lease, journal.data, busy, stopGps, tripId]);
  const picking = panel === "PHOTO" || panel === "INCIDENT";
  const rightsQuery = useLiveQuery(useCallback(async () => {
    if (!focused || !access || !session || !executionId || !picking || !isCurrent(session)) return null;
    return adapter.proofReadiness(session, tripId);
  }, [focused, access, adapter, isCurrent, executionId, picking, session, tripId]), onError);
  useForegroundRefresh(focused && picking && !!executionId, rightsQuery.refreshInBackground);
  const ready = rightsQuery.error ? undefined : rightsQuery.data ?? undefined;
  const targets = useMemo(() => detail ? evidenceTargets(detail,ready) : [], [detail,ready]);
  const target = targets.find(row => row.taskId === targetId);
  const incidents = useLiveQuery(useCallback(async () => {
    if (panel !== "INCIDENT" || !access || !session || !targetId || !executionId) return [];
    return adapter.incidents(session, tripId);
  }, [access, adapter, executionId, session, targetId, tripId,panel]), onError);
  const reported = target && incidents.data?.find(row =>
    row.stopId === target.stopId && row.packageId === target.packageId && row.kind === "DAMAGED");

  const liveReports = useTripReports({ session, adapter, detail, lease, authority, isCurrent, onError,
    history: panel === "HISTORY" && focused && !!access && detail?.assignment.status === "ACCEPTED" && !tripReports,
    openHistory: () => openPanel("HISTORY"), reload: refreshInBackground });
  if (!detail || !session) return <View style={styles.screen}>
    <DriverHeader title={panelTitle.WORK} onBack={onBack} />
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        {query.error ? <ScreenMessage message={query.error} /> : <LoadingSurface label="Đang tải trạng thái chuyến…" />}
        {query.error && <Action label="Thử tải lại" onPress={refresh} />}
      </Card>
    </ScrollView>
  </View>;
  const accepted = detail.assignment.status === "ACCEPTED";
  const needsSession = detail.assignment.respondedAt === null && !lease;
  const startable = !query.error && !lease && accepted && access && ["DISPATCHED", "IN_PROGRESS"].includes(detail.trip.status);
  const verified = completed(detail);
  async function milestone(owner: HubSession, current: Detail) {
    const gate = current.readiness;
    if (!scope || !focused || needsSession || !gate?.action || !gate.visit || inFlight.current || !isCurrent(owner)) return;
    inFlight.current = true;
    setVisiting(true);
    setNotice("");
    try {
      // A lost response and an explicit retry of the same snapshot use the same key, even after restart.
      const key = await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([
        scope.authority, scope.ownerId, scope.driverId, scope.assignmentId, tripId, current.trip.version,
        gate.action, gate.visit.stopId,
      ]));
      const {detail: latest, session: user} = await read(tripId);
      if (!mountedFocus.current || !isCurrent(owner) || user !== owner || AppState.currentState !== "active") return;
      if (latest.assignment.id !== scope.assignmentId || latest.assignment.driverId !== scope.driverId ||
          latest.assignment.status !== "ACCEPTED" || latest.assignment.version !== current.assignment.version ||
          (latest.assignment.respondedAt === null && !latest.tracking) || latest.trip.version !== current.trip.version || latest.readiness?.action !== gate.action ||
          JSON.stringify(latest.readiness.visit) !== JSON.stringify(gate.visit))
        throw new HubHttpError(409,"VERSION_CONFLICT");
      await adapter.visit(owner, tripId, latest.trip.version, latest.readiness, key);
      if (isCurrent(owner)) setNotice(gate.action === "arrive" ? "Đã ghi nhận xe đến." : "Đã ghi nhận xe rời.");
    } catch (error) {
      if (isCurrent(owner)) {
        onError(error);
        setNotice(error instanceof HubHttpError && error.status === 409 ?
          "Chuyến đã thay đổi. Kiểm tra lại trước khi xác nhận." : liveError(error));
      }
    } finally {
      inFlight.current = false;
      if (isCurrent(owner)) { setVisiting(false); refresh(); }
    }
  }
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
          if (kind === "FINISH" && !retry && fresh.detail.readiness?.canFinish !== true)
            throw new HubHttpError(409, "VERSION_CONFLICT");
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
        if (error instanceof HubHttpError && (error.status === 409 || error.status === 404)) refresh();
      }
    } finally {
      inFlight.current = false;
      if (isCurrent(owner)) { setBusy(undefined); journal.refresh(); }
    }
  }
  const pendingFinish = journal.data?.FINISH;
  const pendingStart = journal.data?.START;
  const operation = operationalTask({ ...detail, tracking: lease });
  const enabled = access && accepted && focused && !pendingStart && !pendingFinish && journal.data && !query.error && !visiting && !busy;
  const canFinish = enabled && detail.trip.status === "IN_PROGRESS" && detail.readiness?.canFinish === true;
  const visit = detail.readiness?.visit;
  // A depot marker may have no cargo. Use only the first unfinished task in the same server visit.
  const workStop = visit && operationalCargo(detail,visit.stopIds);
  const selectedStop = workStop?.id ?? operation.current?.id;
  const local = panel === "INCIDENT" ? targets.filter(t => t.rights?.canReportDamage) : targets.filter(t => selectedStop === t.stopId && (!visit || visit.stopIds.includes(t.stopId)));
  const choices = evidenceChoices(allStops ? targets : local, selectedStop, filter, action, search);
  const warehouses = [...new Map(targets.map(t => [t.warehouse, t.address]))];
  const canUseLease = access && accepted && ["IN_PROGRESS","DISPATCHED"].includes(detail.trip.status) && lease && busy !== "FINISH" && !pendingFinish;
  const leg = accepted && access && !detail.assignment.actualEndTime && detail.trip.status === "IN_PROGRESS" &&
    !detail.gpsHealth?.disabled && !verified && !pendingFinish
    ? betweenHubs(detail.stops, detail.assignment.respondedAt, detail.assignment.offeredAt) : undefined;
  const warning = leg && !query.error ? detail.gpsHealth?.message : undefined;
  const candidate = tripReports ?? liveReports;
  const reports = candidate && access && accepted && candidate.ownerId === session.user.id &&
    candidate.assignmentId === detail.assignment.id && candidate.tripId === tripId &&
    candidate.executionId === lease?.id ? candidate : undefined;
  const guide = workStop ?? (operation.current?.tasks.length && !operation.current.departedAt && !["DEPART","TOO_EARLY"].includes(operation.phase)
    ? operation.current : operation.next);
  const suggest = onPlan && guide?.tasks.length && canUseLease && !canFinish && !verified && operation.phase !== "TRANSIT";
  return <View style={styles.screen}>
    <DriverHeader tools={(panel === "WORK" || picking) && <Pressable accessibilityLabel="Tải lại trạng thái chuyến" accessibilityRole="button"
      disabled={!!busy || visiting} style={ux.line} onPress={() => {query.refreshInBackground(); if (picking) {rightsQuery.refreshInBackground(); incidents.refreshInBackground();}}}><Text style={ux.bold}>Làm mới</Text></Pressable>} title={panelTitle[panel]} reference={detail.trip.tripNumber}
      onBack={panel === "WORK" ? onBack : () => openPanel(["TRIP_REPORT","HISTORY","INCIDENT"].includes(panel) ? "REPORT_MENU" : "WORK")} />
    <ScrollView ref={scroll} refreshControl={panel === "HISTORY" && reports ?
      <RefreshControl refreshing={false} onRefresh={reports.refresh}/> : panel === "WORK" && !busy && !visiting ?
      <RefreshControl refreshing={query.loading} onRefresh={query.refreshInBackground}/> : undefined} style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    {focused && reminderTrip !== tripId && warning && (panel === "WORK" || panel === "SYNC") && <Card>
      <Text accessibilityLiveRegion="polite" style={[ux.bold, {color: detail.gpsHealth?.high ? "#B91C1C" : "#92400E"}]}>{warning}</Text>
      <Text style={ux.body}>Chỉ kiểm tra khi đã dừng xe an toàn.{!canUseLease ? " Kiểm tra phiên thực hiện." : ""}</Text>
      {panel === "WORK" && <Action label="Kiểm tra GPS và đồng bộ" onPress={() => openPanel("SYNC")} />}
    </Card>}
    {panel === "WORK" && <>
    <Card>
      {lease && !verified ? null : detail.trip.status === "DISPATCHED" || detail.trip.status === "IN_PROGRESS" || detail.trip.status === "COMPLETED"
        ? <StatusLabels assignmentStatus={detail.assignment.status} tripStatus={detail.trip.status} />
        : <Text style={styles.meta}>{tripStatusLabel(detail.trip.status)}</Text>}
      {verified ? <Text style={styles.body}>Máy chủ đã xác nhận hoàn thành chuyến.</Text> : <CurrentWork op={operation} />}
      {query.error && <ScreenMessage message={query.error} />}
      {notice && <Text accessibilityLiveRegion="polite" style={ux.meta}>{notice}</Text>}
      {enabled && ["DISPATCHED","IN_PROGRESS"].includes(detail.trip.status) && !needsSession && detail.readiness?.action && !verified && <Action primary label={operation.missing}
        onPress={() => void milestone(session, detail)} />}
      {access && journal.error && <><ScreenMessage message="Chưa đọc được nhật ký thao tác trên thiết bị." />
        <Action label="Thử đọc lại nhật ký" onPress={journal.refresh} /></>}
      {startable && !visiting && !canFinish && journal.data && !journal.data.START && !journal.data.FINISH && <Action label={needsSession && detail.trip.status === "DISPATCHED" ? "Mở phiên thực hiện" : "Mở phiên thực hiện mới"}
        onPress={() => void execute("START", session, detail, false)} disabled={Boolean(busy)} primary={needsSession || (!detail.readiness?.action && !suggest)} />}
      {feedback?.kind === "START" && <ScreenMessage message={feedback.message} />}
      {feedback?.kind === "FINISH" && <ScreenMessage message={feedback.message} />}
      {!!suggest && <Action label={"Xem hướng dẫn điểm " + guide?.sequence} primary={!detail.readiness?.action && !canFinish} onPress={() => onPlan?.(guide?.sequence)} />}

    </Card>
    </>}
    {panel === "STOPS" && <VisitTimeline key={detail.trip.version} stops={detail.stops} op={operation}
      journey={timeline.loading ? undefined : timeline.data ?? null} />}
    {canUseLease && <DriverGpsPanel legStart={query.error || !detail.gpsHealth ? leg : undefined} serverGap={!!warning} key={lease.id} allowBackground visible={focused && (panel === "WORK" || panel === "SYNC")} summaryOnly={panel === "WORK"} canControl={Boolean(access)}
        api={adapter} authority={authority} session={session} execution={lease} assignmentVersion={detail.assignment.version}
        isCurrent={isCurrent} onError={onError} onExpired={refresh} onRenew={setRenewed} />
    }
    {panel === "WORK" && <View style={ux.surface}>
      {access && accepted && !!local.length && <View style={ux.group}>
        <Text style={ux.bold}>Ảnh kiện tại điểm {workStop?.sequence ?? operation.current?.sequence}</Text>
        <Text style={ux.meta}>{local.length} tác vụ · Mở từng kiện để kiểm tra chứng từ</Text>
        {local.slice(0,2).map(item => <Row key={item.taskId} title={item.label}
          label={"Xem ảnh · "+item.fullLabel} press={()=>{openPanel("PHOTO");setTargetId(item.taskId);}} />)}
      </View>}
      {operation.next && <View style={ux.group}>
        <Text style={ux.meta}>Tiếp theo · #{operation.next.sequence} · {operation.current?.locationId && operation.current.locationId === operation.next.locationId ? "Cùng kho" : shortHub(operation.next.address)}</Text>
        <Text style={ux.bold}>{cargoHint(operation.next) || "Xác nhận đến"}</Text>
      </View>}
      <Row title="Hành trình và điểm dừng" label="Điểm dừng" press={() => openPanel("STOPS")} />
      {access && <Row title="GPS và đồng bộ" label="Đồng bộ chuyến" hint={pendingStart || pendingFinish ? "Có thao tác cần kiểm tra lại" : !canUseLease ? "Chưa xác nhận phiên GPS hoạt động" : undefined} press={() => openPanel("SYNC")} />}
      <View style={taskStyle.grid}>
        {onPlan && !suggest && <View style={taskStyle.tile}><DriverEntry title="Sơ đồ xếp dỡ" icon="parcel" onPress={() => onPlan()} /></View>}
        {onMap && <View style={taskStyle.tile}><DriverEntry title="Bản đồ chuyến" icon="map" onPress={onMap} /></View>}
      </View>
      {access && (accepted || detail.assignment.status === "COMPLETED") &&
        <Row title="Lịch sử ảnh kiện" hint="Nhận hàng, hư hỏng và bàn giao" press={()=>openPanel("PROOFS")} />}
      {access && accepted && !verified && <View style={taskStyle.grid}>
        <View style={taskStyle.tile}><DriverEntry title="Ảnh kiện hàng" icon="parcel" onPress={() => openPanel("PHOTO")} /></View>
        <View style={taskStyle.tile}><DriverEntry title="Báo sự cố" icon="alert" onPress={() => openPanel("REPORT_MENU")} /></View>
      </View>}
    </View>}
    {panel === "PROOFS" && focused && access && (accepted || detail.assignment.status === "COMPLETED") &&
      <ProofHistory key={JSON.stringify([authority,session.user.id,tripId,detail.assignment.id])} api={adapter} session={session}
        tripId={tripId} targets={targets} onError={onError} />}
    {panel === "REPORT_MENU" && <Card>
      <Text style={ux.flag}>Chuyến {detail.trip.tripNumber}</Text>
      <Row title="Kiện hàng hư hỏng" hint="Chọn kiện, tác vụ và ảnh hiện trạng nếu có" press={() => openPanel("INCIDENT")} />
      {reports && <>
        <Row title="Sự cố trong chuyến" hint="Xe, đường đi, tai nạn hoặc hỗ trợ tài xế" press={() => openPanel("TRIP_REPORT")} />
        <Row title="Lịch sử và phản hồi điều phối" hint="Xem tình trạng các báo cáo trong chuyến" press={() => openPanel("HISTORY")} />
      </>}
    </Card>}
    {(panel === "TRIP_REPORT" || panel === "HISTORY") && (reports ?
      <TripReportPanel key={JSON.stringify([authority, session.user.id, tripId, detail.assignment.id, executionId, reports.receiptId])}
        mode={panel === "HISTORY" ? "history" : "form"} model={reports} canSend={() => Boolean(enabled && focused && isCurrent(session) && canUseLease && lease &&
          ["DISPATCHED", "IN_PROGRESS"].includes(detail.trip.status) && Date.parse(lease.expiresAt) > Date.now())} />
      : <ScreenMessage message="Chưa xác minh được quyền xem báo cáo của chuyến này." />)}
    {picking && (access && accepted ? <>
      {rightsQuery.error && <><ScreenMessage message={rightsQuery.error} /><Action label="Tải lại quyền" onPress={rightsQuery.refresh} /></>}
      {rightsQuery.loading && <Text style={ux.meta}>Đang kiểm tra quyền theo kiện…</Text>}
      {!canUseLease && <Text style={ux.meta}>Chỉ xem kiện · Cần phiên thực hiện hợp lệ để gửi ảnh hoặc báo sự cố.</Text>}
      {target && <View style={ux.group}><Text style={ux.bold}>{target.fullLabel}</Text><Text style={ux.body}>{target.address}</Text></View>}
      <DriverSection title="Kiện hàng">
        {target ? <Action label="Chọn kiện khác" onPress={() => setTargetId(undefined)} /> :
          <>
            <View style={styles.row}>{[false,true].map(all => <Action key={String(all)} segment
              label={all ? "Toàn chuyến" : panel === "INCIDENT" ? "Có thể báo hư" : "Điểm hiện tại"} selected={all === allStops} primary={all === allStops}
              onPress={() => {setAllStops(all); setFilter("");}} />)}</View>
            {!allStops && panel !== "INCIDENT" && operation.current && <View style={ux.group}>
              <Text style={ux.bold}>#{workStop?.sequence ?? operation.current.sequence} · {shortHub(workStop?.address ?? operation.current.address)}</Text>
              <Text style={ux.meta}>{workStop ? local.length+" kiện cần đối chiếu" : cargoHint(operation.current) || "Điểm này không có tác vụ kiện"}</Text>
              {panel === "PHOTO" && ready && local.length > 0 && <Text style={ux.meta}>
                {local.filter(item => item.rights && !!item.rights.handoverProofId).length}/{local.length} tác vụ đã có ảnh · Không thay thế bàn giao</Text>}
            </View>}
            <TextInput accessibilityLabel="Tìm mã kiện" style={styles.input} value={search} onChangeText={setSearch}
              autoCorrect={false} placeholder="Tìm mã kiện" />
            {allStops && <Row title={filter ? shortHub(warehouses.find(([key]) => key === filter)?.[1]) : "Tất cả kho"}
              end={<Text style={ux.bold}>Chọn kho ▾</Text>} press={() => setChoosing(true)} />}
            {choosing && <Sheet title="Lọc theo kho" close={() => setChoosing(false)}>
              <Row title="Tất cả kho" press={() => {setFilter(""); setChoosing(false);}} />
              {warehouses.map(([key, address]) => <Row key={key} title={shortHub(address)} hint={address}
                selected={filter === key} press={() => {setFilter(key); setChoosing(false);}} />)}
            </Sheet>}
            {!allStops && !local.length && !!targets.length &&
              <Text style={ux.meta}>{panel === "INCIDENT" ? "Chưa có kiện được phép báo hư. Xem Toàn chuyến để kiểm tra." : "Điểm hiện tại không có kiện cần xử lý. Bạn có thể xem các điểm khác."}</Text>}
            <View style={styles.row}>{["", "LOAD", "UNLOAD"].map(value => <Action key={value} segment selected={action === value} primary={action === value}
              label={value === "LOAD" ? "Xếp" : value === "UNLOAD" ? "Dỡ" : "Tất cả"} onPress={() => setAction(value)} />)}</View>
            {!choices.length && !!(allStops ? targets : local).length && <Text style={styles.meta}>Không tìm thấy kiện phù hợp.</Text>}
            {choices.map(item => {
              const proof = item.rights && !!item.rights.handoverProofId;
              return <Row key={item.taskId} title={item.label} label={item.fullLabel}
                hint={(item.stopId === selectedStop ? "Hiện tại · " : "") + shortHub(item.address) +
                  (panel === "INCIDENT" ? (item.rights?.canReportDamage ? " · Có thể báo hư" : " · Chỉ xem") : proof ? " · Đã có ảnh trên máy chủ" : !canUseLease ? " · Chỉ xem" :
                    proof === false ? " · Xem ảnh trên máy trước khi chụp" : " · Chưa kiểm tra được ảnh")}
                press={() => setTargetId(item.taskId)} />;
            })}
          </>}
        {targets.length === 0 && <Text style={styles.body}>Chưa có kiện hàng để chọn.</Text>}
      </DriverSection>
      {panel === "INCIDENT" && reported && <Card>
        <Text accessibilityLiveRegion="polite" style={styles.body}>Máy chủ đã ghi nhận báo cáo kiện hư hỏng.</Text>
      </Card>}
      {panel === "INCIDENT" && target && incidentConflictTarget === target.taskId &&
        <ScreenMessage message="Chuyến vừa thay đổi. Kiểm tra lịch sử và nội dung trước khi gửi lại nếu vẫn cần." />}
      {canUseLease && ["DISPATCHED","IN_PROGRESS"].includes(detail.trip.status) && focused && target && incidents.data && <LiveEvidence key={JSON.stringify([authority,session.user.id,tripId,detail.assignment.id,lease.id,target.stopId,target.taskId,target.packageId,target.allocationId,panel])} api={adapter} authority={authority}
        session={session} execution={lease} target={target} driverId={detail.assignment.driverId} section={panel}
        refreshRights={rightsQuery.refreshInBackground}
        versions={{ expectedTripVersion: ready?.expectedTripVersion ?? detail.trip.version, expectedAssignmentVersion: ready?.expectedAssignmentVersion ?? detail.assignment.version }}
        incidentVersion={reported?.version ?? 0}
        isCurrent={isCurrent} onError={onError}
        onIncident={() => { setIncidentConflictTarget(undefined); incidents.refreshInBackground(); }}
        onIncidentVersionConflict={() => { setIncidentConflictTarget(target.taskId); refreshInBackground(); incidents.refreshInBackground(); }} />}
      {target && incidents.error && <Card><ScreenMessage message={incidents.error} />
        <Action label="Thử tải lại kiện" onPress={incidents.refresh} /></Card>}
    </> : <Card><Text style={styles.body}>Phiên thực hiện đã đóng hoặc chưa được xác nhận.</Text></Card>)}
    {panel === "SYNC" && !canUseLease && <InactiveGps />}
    {panel === "SYNC" && <Card>
      <Text style={styles.heading}>Dữ liệu chờ gửi</Text>
      {focused && scope && isCurrent(session) && <QueueDiagnostics scope={scope} lease={lease ?? undefined} />}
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
