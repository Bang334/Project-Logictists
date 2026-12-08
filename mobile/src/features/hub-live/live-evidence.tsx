import { Camera, CameraView } from "expo-camera";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Image, Text } from "react-native";
import { deleteCameraDraft } from "../driver-v2/evidence/native-camera-draft";
import { Action, Card, styles } from "../../driver-readonly/ui";
import type { LiveExecution, LiveTarget, LiveVersions, createDriverHubAdapter } from "./driver-adapter";
import { LiveField, QueryState, liveError, useLiveQuery, useOnlineCommand } from "./live-controls";
import { HubHttpError, type HubSession } from "./transport";

type DriverApi = ReturnType<typeof createDriverHubAdapter>;
type Draft = { uri: string; capturedAt: string };

export function LiveEvidence({ api, authority, session, execution, target, versions, incidentVersion, isCurrent, onError, onIncident,
  section = "BOTH" }: {
  api: DriverApi; authority: string; session: HubSession; execution: LiveExecution; target: LiveTarget & { label: string };
  versions: LiveVersions; incidentVersion: number; isCurrent(session: HubSession): boolean;
  onError(error: unknown): void; onIncident(): void;
  section?: "PHOTO" | "INCIDENT" | "BOTH";
}) {
  const camera = useRef<CameraView>(null);
  const mounted = useRef(true);
  const currentDraft = useRef<Draft | undefined>(undefined);
  const running = useRef(false);
  const [draft, setDraft] = useState<Draft>();
  const [previewCamera, openCamera] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [note, setNote] = useState("");
  const scope = useMemo(() => ({ authority, ownerId: session.user.id, execution,
    target: { stopId: target.stopId, taskId: target.taskId, packageId: target.packageId, allocationId: target.allocationId },
  }), [authority, session.user.id, execution, target]);
  const guard = () => mounted.current && isCurrent(session) && AppState.currentState === "active" && Date.parse(execution.expiresAt) > Date.now();
  const photos = useLiveQuery(useCallback(() => api.proofs(session, execution), [api, session, execution]), onError);
  const pending = useLiveQuery(useCallback(async () => {
    const { livePhotoStore } = await import("./native-live-photo");
    const store = await livePhotoStore();
    return { row: await store.pending(scope), prior: await store.hasPendingFromPriorExecution(scope) };
  }, [scope]), onError);
  const activeProof = photos.data?.find(proof => proof.taskId === target.taskId && proof.packageId === target.packageId && proof.allocationId === target.allocationId);
  const incident = useOnlineCommand(onError, () => { setNote(""); onIncident(); });

  const discardDraft = useCallback(() => {
    if (currentDraft.current) deleteCameraDraft(currentDraft.current.uri);
    currentDraft.current = undefined;
    setDraft(undefined);
    openCamera(false);
    setCameraReady(false);
  }, []);
  useEffect(() => {
    mounted.current = true;
    const sub = AppState.addEventListener("change", state => { if (state === "background") discardDraft(); });
    return () => {
      mounted.current = false;
      sub.remove();
      if (currentDraft.current) deleteCameraDraft(currentDraft.current.uri);
    };
  }, [discardDraft]);

  async function withPhotoTask(run: () => Promise<void>) {
    if (running.current || !guard()) return;
    running.current = true;
    setBusy(true);
    setMessage(undefined);
    try { await run(); }
    catch (error) {
      if (mounted.current && isCurrent(session)) {
        onError(error);
        setMessage(liveError(error));
      }
    } finally {
      running.current = false;
      if (mounted.current && isCurrent(session)) setBusy(false);
    }
  }

  function prepare() {
    return withPhotoTask(async () => {
      const permission = await Camera.requestCameraPermissionsAsync();
      if (!guard()) return;
      if (permission.granted) openCamera(true);
      else setMessage("Cần cấp quyền máy ảnh để chụp kiện hàng.");
    });
  }

  function capture() {
    return withPhotoTask(async () => {
      const photo = await camera.current?.takePictureAsync({ quality: 0.65, exif: false });
      if (!photo) return;
      if (!guard()) { deleteCameraDraft(photo.uri); return; }
      const next = { uri: photo.uri, capturedAt: new Date().toISOString() };
      currentDraft.current = next;
      setDraft(next);
      openCamera(false);
      setCameraReady(false);
    });
  }

  function send() {
    return withPhotoTask(async () => {
      const { livePhotoStore } = await import("./native-live-photo");
      const store = await livePhotoStore();
      if (!pending.data || pending.data.prior) return;
      const row = pending.data.row ?? (draft ? await store.stage(scope, versions, draft, guard, activeProof?.id) : null);
      if (!row || !guard()) return;
      discardDraft();
      try {
        const form = await store.form(scope, row);
        if (!guard()) return;
        const receipt = await api.photo(session, execution, scope.target, row, form, row.key);
        if (!mounted.current || !isCurrent(session)) return;
        await store.settle(scope, row.key, JSON.stringify(receipt));
        photos.refresh();
      } catch (error) {
        if (error instanceof HubHttpError && [400, 409, 413, 415].includes(error.status)) {
          await store.settle(scope, row.key, null);
          photos.refresh();
          if (mounted.current) setMessage("Ảnh đã lưu để đối soát. Tải lại trạng thái trước khi chụp ảnh mới.");
          return;
        }
        throw error;
      } finally { if (mounted.current) pending.refresh(); }
    });
  }

  return <Card>
    <Text style={styles.heading}>{target.label}</Text>
    <QueryState query={photos}>{() => <Text>{activeProof ? "Ảnh đã được máy chủ xác minh" : "Chưa có ảnh đã xác minh"}</Text>}</QueryState>
    {section !== "INCIDENT" && <>
    {message && <Text accessibilityRole="alert">{message}</Text>}
    {previewCamera && <>
      <CameraView ref={camera} style={{ height: 220 }} onCameraReady={() => setCameraReady(true)} onMountError={() => setMessage("Không thể mở máy ảnh.")} />
      <Action label="Chụp ảnh" disabled={!cameraReady || busy} onPress={() => void capture()} />
    </>}
    {draft && <Image source={{ uri: draft.uri }} accessibilityLabel="Ảnh kiện hàng vừa chụp" style={{ height: 180, width: "100%" }} resizeMode="contain" />}
    {(previewCamera || draft) && <Action label="Hủy ảnh nháp" disabled={busy} onPress={discardDraft} />}
    <QueryState query={pending}>{({ row, prior }) => prior
      ? <Text accessibilityRole="alert">Còn ảnh chờ gửi của phiên thực hiện trước. Ảnh vẫn được giữ trên thiết bị; liên hệ điều phối để đối soát.</Text>
      : row ? <Action label="Gửi lại ảnh đã lưu" disabled={busy} onPress={() => void send()} />
        : !photos.loading && !photos.error && !previewCamera && (draft
        ? <Action label="Xác nhận tải ảnh" disabled={busy} onPress={() => void send()} />
        : <Action label={activeProof ? "Chụp ảnh thay thế" : "Mở máy ảnh"} disabled={busy} onPress={() => void prepare()} />)
    }</QueryState>
    </>}
    {section !== "PHOTO" && <>
    <LiveField label="Mô tả kiện hư hỏng" value={note} onChange={setNote} />
    <Action label="Báo kiện hư hỏng" disabled={!note.trim() || note.length > 2000 || incident.locked} onPress={() => {
      if (!guard()) return;
      const key = randomUUID();
      const body = { ...versions, observedAt: new Date().toISOString(), note: note.trim(), expectedIncidentVersion: incidentVersion,
        ...(activeProof ? { proofId: activeProof.id } : {}) };
      incident.start({ key, send: () => api.reportIncident(session, execution, scope.target, body, key) });
    }} />
    {incident.state.message && <Text accessibilityRole="alert">{incident.state.message}</Text>}
    {incident.state.phase === "UNCERTAIN" && <Action label="Đối soát báo cáo sự cố" onPress={incident.retry} />}
    </>}
  </Card>;
}
