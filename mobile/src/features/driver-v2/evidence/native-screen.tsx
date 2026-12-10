import { Camera, CameraView } from "expo-camera";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState, Image, StyleSheet, Text } from "react-native";
import { Action, Card, Screen, styles as ui } from "../../../driver-readonly/ui";
import type { DriverV2Repository } from "../repository";
import { useDriverV2Session } from "../session";
import { EvidenceError } from "./model";
import { deleteCameraDraft, localEvidenceStore } from "./native-storage";
import type { UploadState } from "./upload";

type Draft = { uri: string; capturedAt: number; executionId: string; version: number };
type Target = ReturnType<DriverV2Repository["evidenceTasks"]>[number];
type SavedRows = Awaited<ReturnType<Awaited<ReturnType<typeof localEvidenceStore>>["recover"]>>;
const uploadLabels: Record<UploadState, string> = {
  UPLOADING: "Chưa xác định kết quả", SENT_UNCERTAIN: "Chưa xác định kết quả",
  CONFIRMED: "Đã xác nhận", FAILED: "Gửi thất bại", AUTH_PAUSED: "Cần kiểm tra quyền",
  CONFLICT: "Xung đột dữ liệu", QUARANTINED: "Chứng từ bị cách ly", SUPERSEDED: "Đã được thay thế",
};

export function EvidenceScreen({ id, initialTask, targets, back }: {
  id: string; initialTask?: string; targets: readonly Target[]; back: () => void;
}) {
  const { session, isCurrent, repository, evidenceHttp } = useDriverV2Session();
  const [selected, select] = useState(initialTask);
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"LIST" | "CAMERA" | "PREVIEW">("LIST");
  const [ready, setReady] = useState(false);
  const [decoded, setDecoded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [rows, setRows] = useState<SavedRows>([]);
  const [uploads, setUploads] = useState<Record<string, UploadState>>({});
  const [sending, setSending] = useState<string>();
  const [preview, setPreview] = useState<string>();
  const [replacement, setReplacement] = useState<string>();
  const camera = useRef<CameraView>(null);
  const temp = useRef<Draft | undefined>(undefined);
  const active = useRef(false);
  const focusRevision = useRef(0);
  const epoch = useRef(0);
  const inFlight = useRef(false);

  const authorize = useCallback(() => {
    if (!session || !selected || !active.current || !isCurrent(session)) throw new EvidenceError("SCOPE");
    return repository.localEvidenceAccess(session, id, selected);
  }, [session, selected, id, isCurrent, repository]);

  const discard = useCallback(() => {
    if (temp.current) deleteCameraDraft(temp.current.uri);
    temp.current = undefined;
  }, []);

  const refresh = useCallback(async () => {
    const token = epoch.current;
    try {
      authorize();
      const store = await localEvidenceStore();
      authorize();
      const result = await store.recover(authorize);
      const states: Record<string, UploadState> = {};
      if (evidenceHttp) for (const row of result) {
        const upload = await store.attempt(row);
        authorize();
        if (upload) states[row.request.evidenceId] = upload.state;
        if (!row.uri && upload?.receipt && session) repository.reconcileHttpProof(session, upload.receipt, false);
      }
      authorize();
      if (token === epoch.current) {
        setRows(result);
        setUploads(states);
      }
    } catch {
      if (token === epoch.current && active.current) setNotice("Không đọc được ảnh đã lưu hoặc quyền truy cập đã thay đổi.");
    }
  }, [authorize, evidenceHttp, repository, session]);

  useFocusEffect(useCallback(() => {
    active.current = AppState.currentState === "active";
    setMode("LIST");
    setDraft(undefined);
    setPreview(undefined);
    setRows([]);
    setUploads({});
    setNotice("");
    if (selected && active.current) void refresh();
    const subscription = AppState.addEventListener("change", state => {
      const background = state === "background";
      active.current = state === "active";
      if (background) {
        ++epoch.current;
        setMode("LIST");
        setReady(false);
        setDraft(undefined);
        setPreview(undefined);
        if (!inFlight.current) discard();
      }
      if (state === "active" && selected) void refresh();
    });
    return () => {
      active.current = false;
      ++focusRevision.current;
      ++epoch.current;
      subscription.remove();
      if (!inFlight.current) discard();
    };
  }, [selected, refresh, discard]));

  const captureAccess = () => {
    const access = authorize();
    if (!access.live) throw new EvidenceError("SCOPE");
    return access.live;
  };
  const act = async (work: (current: () => void) => Promise<void>, fallback: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const token = epoch.current;
    setBusy(true);
    setNotice("");
    const current = () => {
      if (token !== epoch.current) throw new EvidenceError("SCOPE");
      authorize();
    };
    try { await work(current); }
    catch (error) {
      if (token === epoch.current && active.current) setNotice(error instanceof EvidenceError && error.code === "CONFLICT"
        ? "Ảnh này đã có trong danh sách." : fallback);
    } finally {
      inFlight.current = false;
      if (token !== epoch.current) discard();
      setBusy(false);
    }
  };

  const begin = (replaces?: string) => void act(async current => {
    const expected = captureAccess();
    const permissionFocus = focusRevision.current;
    const permissionEpoch = epoch.current;
    const before = await Camera.getCameraPermissionsAsync();
    current();
    const decision = before.granted || !before.canAskAgain ? before : await Camera.requestCameraPermissionsAsync();
    // Android can background the Activity while its system permission dialog is visible.
    if (!session || !selected || !isCurrent(session) || permissionFocus !== focusRevision.current) return;
    const after = repository.localEvidenceAccess(session, id, selected).live;
    if (expected.tripVersion !== after?.tripVersion || expected.scope.executionId !== after.scope.executionId) {
      throw new EvidenceError("STALE");
    }
    if (!decision.granted) {
      setNotice(decision.canAskAgain ? "Bạn chưa cấp quyền camera." : "Quyền camera bị chặn. Mở Cài đặt để cấp lại.");
      return;
    }
    if (permissionEpoch !== epoch.current || !active.current) {
      setNotice("Đã cấp quyền camera. Bấm Mở camera để tiếp tục.");
      return;
    }
    current();
    setReplacement(replaces);
    discard();
    setDraft(undefined);
    setPreview(undefined);
    setReady(false);
    setMode("CAMERA");
  }, "Không mở được camera cho nhiệm vụ này.");

  const take = () => void act(async current => {
    const instance = camera.current;
    if (!ready || !instance) return;
    const expected = captureAccess();
    const permission = await Camera.getCameraPermissionsAsync();
    current();
    if (!permission.granted) {
      setMode("LIST");
      throw new EvidenceError("SCOPE");
    }
    const capturedAt = Date.now();
    const picture = await instance.takePictureAsync({ quality: 0.68, exif: false, base64: false, shutterSound: false });
    if (!picture) throw new EvidenceError("INVALID");
    try {
      current();
      const latest = captureAccess();
      if (latest.tripVersion !== expected.tripVersion || latest.scope.executionId !== expected.scope.executionId) {
        throw new EvidenceError("STALE");
      }
      const next = { uri: picture.uri, capturedAt, executionId: expected.scope.executionId, version: expected.tripVersion };
      setDecoded(false);
      temp.current = next;
      setDraft(next);
      setMode("PREVIEW");
    } catch (error) {
      deleteCameraDraft(picture.uri);
      throw error;
    }
  }, "Chụp ảnh thất bại. Kiểm tra quyền camera và thử lại.");

  const save = () => void act(async current => {
    if (!draft || !decoded) return;
    const store = await localEvidenceStore();
    current();
    await store.save(() => {
      const access = authorize();
      if (access.live?.scope.executionId !== draft.executionId || access.live.tripVersion !== draft.version) {
        throw new EvidenceError("STALE");
      }
      return access;
    }, draft, replacement);
    current();
    discard();
    setDraft(undefined);
    setReplacement(undefined);
    setMode("LIST");
    await refresh();
    current();
    setNotice("Đã lưu trên thiết bị. Ảnh đang chờ gửi.");
  }, "Chưa thể lưu ảnh. Kiểm tra dung lượng, ảnh hoặc phiên làm việc rồi thử lại.");

  const send = (row: SavedRows[number]) => void act(async current => {
    if (!session || !evidenceHttp) return;
    setSending(row.request.evidenceId);
    try {
      const store = await localEvidenceStore();
      current();
      const result = await store.upload(row, authorize, evidenceHttp.upload);
      current();
      if (result) repository.reconcileHttpProof(session, result.receipt, result.active);
      await refresh();
    } finally {
      setSending(undefined);
    }
  }, "Không thể gửi chứng từ. Kiểm tra kết nối hoặc phiên hiện tại.");

  const target = targets.find(item => item.taskId === selected);
  let liveExecution: string | undefined;
  if (session && target) {
    try { liveExecution = repository.localEvidenceAccess(session, id, target.taskId).live?.scope.executionId; }
    catch { return <Screen title="Ảnh bàn giao"><Action label="Quay lại" onPress={back} /><Text>Không có quyền truy cập.</Text></Screen>; }
  }
  const canCapture = Boolean(liveExecution);
  return <Screen title="Ảnh bàn giao">
    <Action label="Quay lại" onPress={back} />
    {!target ? <Card>{targets.map(item => <Action key={item.taskId}
      label={item.packageId + " · " + item.address} onPress={() => select(item.taskId)} />)}</Card> : <Card>
      <Text style={ui.heading}>{target.packageId} · {target.address}</Text>
      <Text style={ui.meta}>Phân công {id}</Text>
      <Text style={ui.body}>Cần ảnh đã được xác nhận để báo bàn giao.</Text>
      {notice ? <Text accessibilityRole="alert" style={ui.body}>{notice}</Text> : null}
      {mode === "LIST" && <>
        {canCapture && <Action label="Mở camera" primary disabled={busy} onPress={() => begin()} />}
        {rows.length === 0 && <Text style={ui.body}>Chưa có ảnh đã lưu.</Text>}
        {rows.map(row => <Card key={row.request.evidenceId}>
          <Text style={ui.body}>{row.state === "PENDING" ? sending === row.request.evidenceId ? "Đang gửi"
            : uploadLabels[uploads[row.request.evidenceId]] ?? "Chờ gửi · Đã lưu trên thiết bị"
            : "Cách ly · " + (row.reason === "FILE_INTEGRITY" ? "File thiếu hoặc bị hỏng"
              : row.reason === "SCOPE_CHANGED" ? "Phiên thực thi đã thay đổi" : "Lưu ảnh bị gián đoạn")}</Text>
          {evidenceHttp && row.uri && row.request.scope.executionId !== liveExecution &&
            <Text style={ui.meta}>Chỉ xem · Ảnh ngoài phiên thực thi hiện tại</Text>}
          {row.request.replacesId && <Text style={ui.meta}>Ảnh thay thế · đang chờ xác nhận</Text>}
          {row.uri && <Action label="Xem ảnh đã lưu" onPress={() => void act(async current => {
            const store = await localEvidenceStore();
            current();
            const verified = await store.recover(authorize);
            current();
            setRows(verified);
            setPreview(verified.find(item => item.request.evidenceId === row.request.evidenceId)?.uri);
          }, "Không đọc được ảnh đã lưu.")} />}
          {row.uri && row.request.scope.executionId === liveExecution && <>
            {evidenceHttp && !["CONFLICT", "QUARANTINED", "SUPERSEDED"].includes(uploads[row.request.evidenceId]) &&
              <Action label={uploads[row.request.evidenceId] === "CONFIRMED" ? "Kiểm tra xác nhận" :
                uploads[row.request.evidenceId] ? "Gửi lại" : "Gửi chứng từ"} primary disabled={busy} onPress={() => send(row)} />}
            {(!evidenceHttp || uploads[row.request.evidenceId] === "CONFIRMED") &&
              <Action label="Chụp ảnh thay thế" disabled={busy} onPress={() => begin(row.request.evidenceId)} />}
          </>}
        </Card>)}
        {preview && <Image source={{ uri: preview }} accessibilityLabel="Ảnh bàn giao đã lưu"
          style={styles.photo} resizeMode="contain" onError={() => { setPreview(undefined); setNotice("Không giải mã được ảnh."); }} />}
      </>}
      {mode === "CAMERA" && canCapture && <>
        <CameraView ref={camera} style={styles.photo} facing="back" mode="picture" mute
          onCameraReady={() => setReady(true)} onMountError={() => {
            setMode("LIST"); setNotice("Không thể khởi tạo camera. Kiểm tra quyền hoặc camera đang được dùng.");
          }} />
        {!ready && <Text style={ui.meta}>Đang mở camera…</Text>}
        <Action label="Chụp ảnh" primary disabled={!ready || busy} onPress={take} />
        <Action label="Hủy chụp" disabled={busy} onPress={() => { setMode("LIST"); setReady(false); }} />
      </>}
      {mode === "PREVIEW" && draft && <>
        <Image source={{ uri: draft.uri }} accessibilityLabel="Xem trước ảnh bàn giao" style={styles.photo} resizeMode="contain" onLoad={() => setDecoded(true)}
          onError={() => { discard(); setDraft(undefined); setMode("LIST"); setNotice("Không giải mã được ảnh."); }} />
        <Action label="Chụp lại" disabled={busy} onPress={() => begin(replacement)} />
        <Action label="Lưu chứng từ" primary disabled={busy || !decoded} onPress={save} />
        <Action label="Bỏ ảnh" disabled={busy} onPress={() => { discard(); setDraft(undefined); setMode("LIST"); }} />
      </>}
    </Card>}
  </Screen>;
}
const styles = StyleSheet.create({ photo: { width: "100%", height: 300, borderRadius: 10 } });
