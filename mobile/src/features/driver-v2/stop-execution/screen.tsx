import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import { Text, View } from "react-native";
import { Action, Card, styles } from "../../../driver-readonly/ui";
import { displayTime } from "../../../driver-readonly/model";
import { FixtureError, httpEvidenceAssignment, type DriverV2Repository, type StopCommand } from "../repository";
import { useDriverV2Session } from "../session";
import { fingerprint } from "../evidence/model";
import type { UploadState } from "../evidence/upload";
import type { connectHandoverQueue } from "./handover-queue";
import type { Entry } from "../offline-queue/envelope";
import { stopBlock, StopError, type ExecutionFailure, type StopAction, type StopTarget, type WarehouseOutcome } from "./policy";

type ViewModel = NonNullable<ReturnType<DriverV2Repository["readStopExecution"]>>;
const blocks: Record<ExecutionFailure, string> = {
  STOP_SEQUENCE: "Điểm này chưa đến lượt xử lý.",
  NOT_ARRIVED: "Cần xác nhận đến điểm trước.",
  TASK_SCOPE: "Kiện, nhiệm vụ hoặc phân bổ không khớp điểm.",
  TASK_STATE: "Nhiệm vụ chưa đủ điều kiện hoặc đã xử lý.",
  SOURCE_RECEIPT_REQUIRED: "Kho nguồn chưa có biên nhận hợp lệ cho kiện này.",
  PLAN_STALE: "Bản kế hoạch đã đổi. Làm mới kế hoạch xếp hàng trước khi xếp hoặc dỡ.",
  TASKS_PENDING: "Còn nhiệm vụ bắt buộc tại điểm.",
  ACCEPTANCE_PENDING: "Đang chờ kho xác nhận từng kiện.",
  CUSTODY_UNRESOLVED: "Có kiện chưa rõ trách nhiệm hoặc đang giữ để xử lý.",
  PROOF_REQUIRED: "Cần ảnh bàn giao hợp lệ theo chính sách của chuyến.",
  TRIP_INCOMPLETE: "Cần xử lý và rời toàn bộ điểm theo kế hoạch.",
  INCIDENT_BLOCKING: "Còn sự cố chặn hoàn thành chuyến.",
  COMMAND_UNCERTAIN: "Chưa rõ kết quả lệnh trước. Cần kiểm tra lại đúng mã gửi.",
};
const outcomes: Record<WarehouseOutcome, string> = {
  ACCEPTED: "Kho đã chấp nhận",
  DAMAGED_ACCEPTED: "Hư hỏng · Kho chấp nhận",
  REJECTED: "Kho từ chối",
  MISSING: "Thiếu kiện",
  DAMAGED_HELD: "Hư hỏng · Kho tạm giữ",
  WRONG_HUB: "Xác nhận sai Hub",
  UNKNOWN: "Chưa rõ nơi giữ kiện",
};
const custodyLabels = {
  DESTINATION_HUB: "Kho tại điểm bàn giao",
  DRIVER_AT_HUB: "Tài xế tại điểm bàn giao",
  VEHICLE: "Trên xe",
  DRIVER_AT_ORIGIN: "Tài xế tại kho nguồn",
  ORIGIN_HUB: "Kho nguồn",
  UNKNOWN: "Chưa xác minh",
};
function ExecutionAction({ view, type, target, label, disabled, onRun }: {
  view: ViewModel; type: StopAction; target: StopTarget; label: string; disabled: boolean;
  onRun: (type: StopAction, target: StopTarget) => Promise<void>;
}) {
  const reason = stopBlock(view, type, target, type === "LOAD" || type === "UNLOAD", view.revision, view.trustedRevision, view.blockingIncident);
  return <>
    <Action label={label} primary disabled={disabled || Boolean(reason)} onPress={() => void onRun(type, target)} />
    {reason && <Text style={styles.meta}>{blocks[reason]}</Text>}
  </>;
}
const formatTime = (time: number) => displayTime(new Date(time).toISOString());
const evidenceLabels: Record<UploadState | "PENDING", string> = {
  PENDING: "Chờ gửi", UPLOADING: "Chưa rõ kết quả", SENT_UNCERTAIN: "Chưa rõ kết quả", CONFIRMED: "Đã xác nhận",
  FAILED: "Gửi thất bại", AUTH_PAUSED: "Cần kiểm tra quyền", CONFLICT: "Xung đột",
  QUARANTINED: "Đã cách ly", SUPERSEDED: "Đã thay thế",
};

export function StopExecutionPanel({ assignmentId, onChange }: { assignmentId: string; onChange: () => void }) {
  const router = useRouter();
  const { session, repository, isCurrent, evidenceHttp } = useDriverV2Session();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [held, setHeld] = useState<ViewModel>();
  const [, refresh] = useState(0);
  const [evidenceRows, setEvidenceRows] = useState<Record<string, string[]>>({});
  const [handoverQueue, setHandoverQueue] = useState<Awaited<ReturnType<typeof connectHandoverQueue>>>();
  const [queued, setQueued] = useState<Entry>();
  const alive = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const usesQueue = Boolean(evidenceHttp && httpEvidenceAssignment(assignmentId));
  useEffect(() => {
    if (!usesQueue || !session) return;
    let current = true;
    let queue: Awaited<ReturnType<typeof connectHandoverQueue>> | undefined;
    const live = () => current && isCurrent(session);
    void import("./handover-queue").then(async ({ connectHandoverQueue: connect }) => {
      queue = await connect(repository, session, assignmentId, live);
      if (!live()) { queue.dispose(); return; }
      const rows = await queue.entries();
      if (!live()) return;
      setQueued(rows.find(row => row.status !== "CONFIRMED"));
      setHandoverQueue(queue);
    }).catch(() => { if (live()) setNotice("Chưa mở được hàng đợi báo bàn giao."); });
    return () => { current = false; queue?.dispose(); };
  }, [assignmentId, isCurrent, repository, session, usesQueue]);
  const refreshProof = useCallback(async (isFocused: () => boolean = () => true) => {
    if (!session || !evidenceHttp || !httpEvidenceAssignment(assignmentId)) return;
    const live = () => alive.current && isFocused() && isCurrent(session);
    try {
      await repository.refreshHttpExecution(session, assignmentId);
      const model = repository.readStopExecution(session, assignmentId);
      if (!model || !live()) return;
      const { localEvidenceStore } = await import("../evidence/native-storage");
      const store = await localEvidenceStore();
      const summary: Record<string, string[]> = {};
      for (const task of model.tasks.filter(row => row.action === "UNLOAD" && row.stopId === model.current?.id)) {
        const access = () => {
          if (!live()) throw new Error("Inactive execution screen");
          return repository.localEvidenceAccess(session, assignmentId, task.id);
        };
        const rows = await store.recover(access);
        const active = repository.activeEvidenceFor(session, model.evidenceScope, access().target);
        summary[task.id] = [];
        for (const row of rows) {
          if (row.request.scope.executionId !== model.evidenceScope.executionId) continue;
          const attempt = await store.attempt(row);
          if (!live()) return;
          const receipt = attempt?.receipt;
          const valid = Boolean(row.uri && receipt && attempt.state === "CONFIRMED" &&
            active.some(proof => proof.confirmedAt === receipt.confirmedAt && fingerprint(proof) === fingerprint(receipt)));
          const state = !row.uri ? "QUARANTINED" : attempt?.state === "CONFIRMED" && !valid ? "SUPERSEDED" : attempt?.state ?? "PENDING";
          summary[task.id].push(evidenceLabels[state] + (row.request.replacesId ? " · Ảnh thay thế" : ""));
          if (receipt && (valid || !row.uri)) repository.reconcileHttpProof(session, receipt, valid);
        }
      }
      if (live()) { setEvidenceRows(summary); refresh(value => value + 1); }
    } catch {
      if (live()) setNotice("Chưa cập nhật được chứng từ và trạng thái kho.");
    }
  }, [assignmentId, evidenceHttp, isCurrent, repository, session]);
  useFocusEffect(useCallback(() => {
    let focused = true;
    refresh(value => value + 1);
    void refreshProof(() => focused);
    return () => { focused = false; };
  }, [refreshProof]));
  if (!session) return null;
  let latest: ViewModel | null;
  try { latest = repository.readStopExecution(session, assignmentId); }
  catch { return <Card><Text style={styles.body}>Không có quyền thực thi chuyến.</Text></Card>; }
  if (!latest) return null;
  const view = held ?? latest;
  const current = view.current;
  const end = view.stops.at(-1);
  const uncertainty = latest.pending;
  const blocked = busy || !view.online || Boolean(uncertainty) || Boolean(queued) || (usesQueue && !handoverQueue);
  const submitHandover = async (target?: StopTarget) => {
    if (!handoverQueue || !session || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const next = await handoverQueue.send(target);
      if (!alive.current || !isCurrent(session)) return;
      setQueued(next);
      onChange();
      void refreshProof();
    } catch {
      if (!alive.current || !isCurrent(session)) return;
      setQueued((await handoverQueue.entries().catch(() => [])).find(row => row.status !== "CONFIRMED"));
      setNotice("Chưa thể đối chiếu báo bàn giao. Kiểm tra quyền và dữ liệu chuyến.");
    } finally {
      inFlight.current = false;
      if (alive.current && isCurrent(session)) setBusy(false);
    }
  };
  const run = async (type: StopAction, target: StopTarget, replay?: StopCommand) => {
    if (inFlight.current || !session || (!replay && blocked)) return;
    if (usesQueue && type === "HANDOVER") { await submitHandover(target); return; }
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    setHeld(view);
    try {
      const command = replay ?? {
        type, target, generation: session.generation,
        submissionId: repository.nextSubmissionId(session),
        assignmentId, tripId: view.scope.tripId, expectedVersion: view.scope.assignmentVersion,
        expectedTripVersion: view.scope.tripVersion,
      };
      await repository.submit(session, command);
      if (!alive.current || !isCurrent(session)) return;
      setHeld(undefined);
      onChange();
      if (evidenceHttp) void refreshProof();
    } catch (error) {
      if (!alive.current || !isCurrent(session)) return;
      if (error instanceof FixtureError && error.code === "UNCERTAIN") {
        setNotice(blocks.COMMAND_UNCERTAIN);
      } else {
        setHeld(undefined);
        setNotice(error instanceof StopError ? blocks[error.code] :
          error instanceof FixtureError && error.code === "STALE_VERSION" ?
            "Dữ liệu đã thay đổi. Kiểm tra trạng thái trước khi gửi lệnh mới." :
            "Không thể xác nhận thao tác. Kiểm tra lại quyền và phiên.");
      }
    } finally {
      inFlight.current = false;
      if (alive.current && isCurrent(session)) setBusy(false);
    }
  };
  const controls = { view, disabled: blocked, onRun: run };
  return <Card>
    <Text accessibilityRole="header" style={styles.heading}>Thực thi điểm dừng DV3</Text>
    <Text style={styles.meta}>FIXTURE QA · Trạng thái thực hiện theo xác nhận riêng</Text>
    <Text style={styles.body}>{view.stops.filter(stop => stop.actual.departedAt !== undefined).length}/{view.stops.length} điểm đã rời</Text>
    {view.evidencePolicy === "DV7_PHOTO_REQUIRED" && <Action label="Sự cố chuyến"
      onPress={() => router.push({ pathname: "/driver-v2/incidents/[id]", params: { id: assignmentId } })} />}
    {(notice || uncertainty) && <Text accessibilityRole="alert" style={styles.body}>{notice ?? blocks.COMMAND_UNCERTAIN}</Text>}
    {!view.online && <Text style={styles.body}>Ngoại tuyến · Chưa hỗ trợ lưu lệnh bền vững.</Text>}
    {uncertainty && !queued && <Action label="Kiểm tra lại lệnh DV3" primary disabled={busy || !view.online}
      onPress={() => void run(uncertainty.type, uncertainty.target, uncertainty)} />}
    {queued && <>
      <Text accessibilityRole="alert" style={styles.body}>Báo bàn giao còn trong hàng đợi · {queued.issue ?? "Chờ xác nhận"}</Text>
      <Action label="Đối chiếu lại báo bàn giao" primary disabled={busy || !view.online ||
        ["CONFLICT", "REJECTED", "QUARANTINED"].includes(queued.status)}
        onPress={() => void submitHandover()} />
    </>}
    {view.completed ? <>
      <Text style={styles.heading}>Chuyến đã hoàn thành</Text>
      {view.actual.completedAt !== undefined && <Text style={styles.meta}>{formatTime(view.actual.completedAt)}</Text>}
    </> : current ? <>
      <Text style={styles.heading}>{current.sequence}. {current.address}</Text>
      {current.actual.arrivedAt === undefined ? <ExecutionAction {...controls} type="ARRIVE" label="Xác nhận đến điểm" target={{ stopId: current.id }} /> : <>
        <Text style={styles.meta}>Đã đến · {formatTime(current.actual.arrivedAt)}</Text>
        {view.tasks.filter(task => task.stopId === current.id).map(task => {
          const target = { stopId: task.stopId, taskId: task.id, packageId: task.packageId,
            allocationId: task.allocationId, planRevision: view.revision };
          const { parcel, acceptance } = task;
          return <View key={task.id} style={styles.card}>
            <Text style={styles.heading}>{task.packageId} · {task.action === "LOAD" ? "Lấy / xếp hàng" : "Dỡ / bàn giao"}</Text>
            <Text style={styles.meta}>Nơi giữ kiện · {custodyLabels[task.custody]}</Text>
            {task.action === "LOAD" ? <>
              <Text style={styles.body}>{task.receipt ? "Kho nguồn đã tiếp nhận" : "Thiếu biên nhận kho nguồn"}</Text>
              {parcel.pickupAt === undefined ? <ExecutionAction {...controls} type="PICKUP" label={"Tiếp nhận " + task.packageId} target={target} /> :
                parcel.loadedAt === undefined ? <ExecutionAction {...controls} type="LOAD" label={"Xác nhận xếp " + task.packageId} target={target} /> :
                  <Text style={styles.body}>Đã xếp lên xe</Text>}
            </> : <>
              {parcel.unloadedAt === undefined ? <ExecutionAction {...controls} type="UNLOAD" label={"Xác nhận dỡ " + task.packageId} target={target} /> : <>
                <Text style={styles.body}>Đã dỡ khỏi xe</Text>
                {view.evidencePolicy === "DV7_PHOTO_REQUIRED" && <>
                  <Text style={styles.meta}>Ảnh bắt buộc theo kiện · {task.proofReady ? "Có xác nhận hợp lệ" : "Chưa có xác nhận hợp lệ"}</Text>
                  {evidenceHttp && <Text style={styles.meta}>{evidenceRows[task.id]?.length ?? 0} chứng từ
                    {evidenceRows[task.id]?.length ? " · " + evidenceRows[task.id].join(" · ") : ""}</Text>}
                  <Action label={"Ảnh bàn giao " + task.packageId}
                    onPress={() => router.push({ pathname: "/driver-v2/evidence/[id]", params: { id: assignmentId, task: task.id } })} />
                </>}
                {!parcel.handover ? <ExecutionAction {...controls} type="HANDOVER" label={"Báo cáo bàn giao " + task.packageId} target={target} /> : <>
                  <Text style={styles.body}>{acceptance ? outcomes[acceptance.outcome] : "Đã báo bàn giao · Chờ kho xác nhận"}</Text>
                  {acceptance?.actor && <Text style={styles.meta}>{acceptance.actor} · {formatTime(acceptance.at)}
                    {view.evidencePolicy === "DV7_PHOTO_REQUIRED" ? " · " +
                      (view.stops.find(stop => stop.id === acceptance.hubId)?.address ?? acceptance.hubId) : ""}</Text>}
                </>}
              </>}
            </>}
          </View>;
        })}
        {current.kind !== "ORIGIN" && <Action label="Tải trạng thái kho" disabled={busy || Boolean(uncertainty)}
          onPress={() => { refresh(value => value + 1); void refreshProof(); }} />}
        {<ExecutionAction {...controls} type="DEPART" label="Xác nhận rời điểm" target={{ stopId: current.id }} />}
      </>}
    </> : null}
    {end && !view.completed && <ExecutionAction {...controls} type="COMPLETE" label="Hoàn thành chuyến" target={{ stopId: end.id }} />}
    {view.stops.map(stop => <Text key={stop.id} style={styles.meta}>
      {stop.sequence}. {stop.address} · {stop.actual.departedAt !== undefined ? "Đã rời" :
        stop.actual.arrivedAt !== undefined ? "Đã đến" : "Chưa đến"}
    </Text>)}
  </Card>;
}
