import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { Text, TextInput, View } from "react-native";
import { randomUUID } from "expo-crypto";
import { displayTime } from "../../../driver-readonly/model";
import { Action, Card, Screen, styles } from "../../../driver-readonly/ui";
import { EvidenceError, targetKey } from "../evidence/model";
import { TransportError } from "../evidence/upload";
import { useDriverV2Session } from "../session";
import { incidentTypes, type IncidentRequest, type IncidentTarget, type IncidentType } from "./fixture-authority";

const labels: Record<IncidentType, string> = {
  MISSING_PACKAGE: "Thiếu kiện", DAMAGED_PACKAGE: "Kiện hư hỏng", WRONG_PACKAGE: "Sai kiện",
  WRONG_HUB: "Sai kho", WAREHOUSE_REFUSED: "Kho từ chối", OTHER: "Sự cố khác",
};
const conditions = { MISSING: "Thiếu", DAMAGED: "Hư hỏng", WRONG_ITEM: "Sai hàng", REFUSED: "Bị từ chối", UNKNOWN: "Chưa rõ" } as const;
const custody = { DESTINATION_HUB: "Kho tại điểm bàn giao", DRIVER_AT_HUB: "Tài xế tại điểm bàn giao",
  VEHICLE: "Trên xe", DRIVER_AT_ORIGIN: "Tài xế tại kho nguồn", ORIGIN_HUB: "Kho nguồn" } as const;
const time = (value: number) => displayTime(new Date(value).toISOString());

export function IncidentScreen({ assignmentId, back }: { assignmentId: string; back: () => void }) {
  const { session, repository, evidenceHttp, isCurrent } = useDriverV2Session();
  const [target, setTarget] = useState<IncidentTarget>({ kind: "TRIP" });
  const [kind, setKind] = useState<IncidentType>("OTHER");
  const [text, setText] = useState("");
  const [condition, setCondition] = useState<IncidentRequest["observedCondition"]>();
  const [photo, setPhoto] = useState<string>();
  const [observedAt, setObservedAt] = useState(Date.now);
  const [pending, setPending] = useState<IncidentRequest>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(!evidenceHttp);
  const [expanded, setExpanded] = useState<string>();
  const [, refresh] = useState(0);
  const inFlight = useRef(false);
  const focused = useRef(false);

  const reload = useCallback(async () => {
    if (!session || !evidenceHttp) return;
    try {
      await repository.refreshHttpExecution(session, assignmentId);
      const next = repository.readStopExecution(session, assignmentId);
      if (!next || next.evidencePolicy !== "DV7_PHOTO_REQUIRED") return;
      const { localEvidenceStore } = await import("../evidence/native-storage");
      const saved = await (await localEvidenceStore()).pendingIncident(next.evidenceScope);
      if (!focused.current || !isCurrent(session)) return;
      if (saved) setPending(saved);
      setReady(true);
      refresh(value => value + 1);
    } catch {
      if (focused.current && isCurrent(session)) setNotice("Không thể tải trạng thái sự cố. Kiểm tra kết nối và quyền.");
    }
  }, [assignmentId, session, evidenceHttp, repository, isCurrent]);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    void reload();
    return () => { focused.current = false; };
  }, [reload]));

  const fail = <Screen title="Sự cố chuyến"><Action label="Quay lại" onPress={back} />
    <Text style={styles.body}>Không có quyền xem sự cố của chuyến này.</Text></Screen>;
  if (!session) return fail;
  let view;
  try { view = repository.readStopExecution(session, assignmentId); } catch { return fail; }
  if (!view || view.evidencePolicy !== "DV7_PHOTO_REQUIRED") return fail;
  const { evidenceScope, current, scope, tasks, stops } = view;
  const incidents = repository.listFixtureIncidents(session, evidenceScope);
  const packageTargets: IncidentTarget[] = tasks.filter(task => task.stopId === current?.id)
    .map(task => ({ kind: "PACKAGE", stopId: task.stopId, taskId: task.id, packageId: task.packageId, allocationId: task.allocationId }));
  const targets: IncidentTarget[] = [{ kind: "TRIP" },
    ...(current ? [{ kind: "STOP" as const, stopId: current.id }] : []), ...packageTargets];
  const photos = target.kind === "PACKAGE" && tasks.some(task => task.action === "UNLOAD" && task.id === target.taskId)
    ? repository.activeEvidenceFor(session, evidenceScope, target) : [];
  const titleOf = (item: IncidentTarget) => item.kind === "TRIP" ? "Cả chuyến" : item.kind === "PACKAGE" ?
    "Kiện " + item.packageId : "Điểm " + (stops.find(stop => stop.id === item.stopId)?.sequence ?? "—");
  const keyOf = (item: IncidentTarget) => item.kind === "PACKAGE" ? targetKey(item) : item.kind === "STOP" ? item.stopId : item.kind;
  const submit = async () => {
    if (inFlight.current || !ready || (!pending && !text.trim())) return;
    const request = pending ?? { scope: evidenceScope, target, type: kind, description: text.trim(), observedAt,
      observedCondition: condition, evidenceIds: photo ? [photo] : [], expectedTripVersion: scope.tripVersion, idempotencyKey: randomUUID() };
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    const live = () => focused.current && isCurrent(session);
    try {
      const store = evidenceHttp ? await (await import("../evidence/native-storage")).localEvidenceStore() : undefined;
      if (!live()) return;
      if (!pending) await store?.saveIncident(request);
      if (!live()) return;
      setPending(request);
      const receipt = await repository.submitIncident(session, request);
      if (!live()) return;
      await store?.finishIncident(request);
      if (!live()) return;
      setPending(undefined);
      setText("");
      setPhoto(undefined);
      setObservedAt(receipt.reportedAt);
      setExpanded(receipt.id);
      setNotice("Đã ghi nhận báo cáo sự cố.");
    } catch (error) {
      if (!live()) return;
      if (error instanceof TransportError && (error.kind === "CONFLICT" || error.kind === "FAILED")) {
        setNotice("Báo cáo bị từ chối. Tải lại trạng thái trước khi lập báo cáo mới.");
      } else if (error instanceof TransportError && error.kind === "AUTH_PAUSED") {
        setNotice("Cần kiểm tra quyền hoặc đăng nhập lại.");
      } else if (error instanceof EvidenceError && error.code === "RECEIPT_MISMATCH") {
        setNotice("Biên nhận không khớp. Kiểm tra lại cùng mã gửi.");
      } else {
        setNotice("Chưa xác định kết quả. Gửi lại cùng mã báo cáo.");
      }
    } finally {
      inFlight.current = false;
      if (live()) setBusy(false);
    }
  };

  return <Screen title="Sự cố chuyến">
    <Action label="Quay lại" onPress={back} />
    <Action label="Tải trạng thái sự cố" disabled={busy} onPress={() => void reload()} />
    {notice !== "" && <Text accessibilityRole="alert" style={styles.body}>{notice}</Text>}
    <Card>
      <Text style={styles.heading}>Báo sự cố</Text>
      {pending ? <>
        <Text style={styles.body}>{labels[pending.type]} · {titleOf(pending.target)} · Chờ đối chiếu biên nhận</Text>
        <Text style={styles.meta}>{pending.description}</Text>
        <Action label="Gửi lại báo cáo" primary disabled={busy || !ready} onPress={() => void submit()} />
      </> : !view.completed && <>
        <Text style={styles.body}>Phạm vi báo cáo</Text>
        <View style={styles.row}>{targets.map(item => <Action key={keyOf(item)} label={titleOf(item)}
          selected={keyOf(item) === keyOf(target)} onPress={() => { setTarget(item); setPhoto(undefined); }} />)}</View>
        <Text style={styles.body}>Loại sự cố</Text>
        <View style={styles.row}>{incidentTypes.map(item => <Action key={item} label={labels[item]} selected={kind === item} onPress={() => setKind(item)} />)}</View>
        <Text style={styles.body}>Mô tả sự cố</Text>
        <TextInput accessibilityLabel="Mô tả sự cố" style={styles.input} value={text} onChangeText={setText} multiline maxLength={1000} />
        <Text style={styles.body}>Tình trạng quan sát · tùy chọn</Text>
        <View style={styles.row}>{(Object.keys(conditions) as (keyof typeof conditions)[]).map(item => <Action key={item}
          label={conditions[item]} selected={condition === item} onPress={() => setCondition(condition === item ? undefined : item)} />)}</View>
        <Text style={styles.meta}>Quan sát lúc {time(observedAt)}</Text>
        <Action label="Dùng thời điểm hiện tại" onPress={() => setObservedAt(Date.now())} />
        {photos.length > 0 && <Text style={styles.body}>Tham chiếu ảnh đã xác nhận · tùy chọn</Text>}
        {photos.map((receipt, index) => <Action key={receipt.evidenceId} label={"Ảnh hợp lệ " + (index + 1)}
          selected={photo === receipt.evidenceId} onPress={() => setPhoto(photo === receipt.evidenceId ? undefined : receipt.evidenceId)} />)}
        <Action label="Gửi báo cáo sự cố" primary disabled={busy || !ready || !text.trim() || !targets.some(item => keyOf(item) === keyOf(target))}
          onPress={() => void submit()} />
      </>}
    </Card>
    <Card>
      <Text style={styles.heading}>Sự cố đã ghi nhận</Text>
      {!incidents.length && <Text style={styles.meta}>Chưa có báo cáo.</Text>}
      {incidents.map(row => {
        const incidentTarget = row.target;
        const cleared = row.type === "DAMAGED_PACKAGE" && incidentTarget.kind === "PACKAGE" &&
          tasks.some(task => task.id === incidentTarget.taskId && task.packageId === incidentTarget.packageId &&
            task.stopId === incidentTarget.stopId && task.allocationId === incidentTarget.allocationId &&
            task.acceptance?.outcome === "DAMAGED_ACCEPTED" && task.acceptance.hubId === task.stopId && task.acceptance.actor);
        return <View key={row.id} style={styles.card}>
          <Action label={labels[row.type] + " · " + titleOf(row.target)} selected={expanded === row.id}
            onPress={() => setExpanded(expanded === row.id ? undefined : row.id)} />
          {expanded === row.id && <>
            <Text style={styles.body}>Đang mở · {time(row.reportedAt)}</Text>
            <Text style={styles.body}>{row.description}</Text>
            {row.observedCondition && <Text style={styles.meta}>Tình trạng · {conditions[row.observedCondition]}</Text>}
            <Text style={styles.meta}>{row.type === "OTHER" ? "Không chặn hoàn thành theo fixture" :
              cleared ? "Kho đã chấp nhận kiện hư hỏng · không còn chặn hoàn thành" : "Chặn hoàn thành chuyến"}</Text>
            {row.recordedCustody && <Text style={styles.meta}>Nơi giữ khi báo · {custody[row.recordedCustody]}</Text>}
            {!!row.evidenceIds?.length && <Text style={styles.meta}>Ảnh tham chiếu · {row.evidenceIds.join(", ")}</Text>}
          </>}
        </View>;
      })}
    </Card>
  </Screen>;
}
