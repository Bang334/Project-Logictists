import { loadCamera, loadPhotoStore } from "./photo-modules";
import { Camera, CameraView } from "expo-camera";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Image, StyleSheet, Text, View } from "react-native";
import { deleteCameraDraft } from "../driver-v2/evidence/native-camera-draft";
import { Action, Card, styles } from "../../driver-readonly/ui";
import type { LiveExecution, LiveTarget, LiveVersions, createDriverHubAdapter } from "./driver-adapter";
import { LiveField, QueryState, liveError, useLiveQuery, useOnlineCommand } from "./live-controls";
import { HubHttpError, type HubSession } from "./transport";
import { photoWireForSend } from "./live-photo-policy";
import { StitchIcon } from "../../shared/components/StitchIcon";
import { driverTheme } from "../../shared/theme/driver-theme";

type DriverApi = ReturnType<typeof createDriverHubAdapter>;
type Draft = { fingerprint?: string; uri: string; capturedAt: string };

export function LiveEvidence({ api, authority, session, execution, target, driverId, versions, incidentVersion, isCurrent, onError, onIncident,
  onIncidentVersionConflict, section = "BOTH" }: {
  api: DriverApi; authority: string; session: HubSession; execution: LiveExecution; target: LiveTarget & { label: string };
  driverId: string; versions: LiveVersions; incidentVersion: number; isCurrent(session: HubSession): boolean;
  onError(error: unknown): void; onIncident(): void;
  onIncidentVersionConflict?(): void;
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
  const [attachment, setAttachment] = useState<string | null>();
  const scope = useMemo(() => ({ authority, ownerId: session.user.id, execution,
    target: { stopId: target.stopId, taskId: target.taskId, packageId: target.packageId, allocationId: target.allocationId },
  }), [authority, session.user.id, execution, target]);
  const cameraScope = JSON.stringify([authority, session.user.id, driverId, execution.tripId, execution.assignmentId,
    execution.id, target.stopId, target.taskId, target.packageId, target.allocationId]);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    let live = true;
    void loadCamera().then(async camera => {
      const restored = await camera.restorePreview(cameraScope);
      if (restored && live && isCurrent(session) && !currentDraft.current) {
        currentDraft.current = restored;
        setDraft(restored);
      }
    }).catch(() => { if (live) setFallback(true); });
    return () => {live = false;};
  }, [cameraScope, isCurrent, section, session]);
  const guard = useCallback(() => mounted.current && isCurrent(session) &&
    AppState.currentState === "active" && Date.parse(execution.expiresAt) > Date.now(),
  [execution.expiresAt, isCurrent, session]);
  const photos = useLiveQuery(useCallback(() => api.proofs(session, execution), [api, session, execution]), onError);
  const pending = useLiveQuery(useCallback(async () => {
    const { livePhotoStore } = await loadPhotoStore();
    const store = await livePhotoStore();
    return { review:await store.review(scope), row: await store.pending(scope), prior: await store.hasPendingFromPriorExecution(scope) };
  }, [scope]), onError);
  const activeProof = photos.data?.find(proof => proof.taskId === target.taskId && proof.packageId === target.packageId && proof.allocationId === target.allocationId);
  const reporting = section === "INCIDENT";
  const attached = !reporting || attachment === activeProof?.id ? activeProof : undefined;
  const unfinished = !!(draft || pending.data?.row || pending.data?.review || pending.data?.prior);
  const needsDecision = reporting && attachment !== null &&
    (photos.loading || !!photos.error || pending.loading || !!pending.error ||
     (attachment ? !attached : !!activeProof || unfinished));
  const incident = useOnlineCommand(onError, conflict => {
    setNote("");
    setAttachment(undefined);
    if (conflict?.code === "VERSION_CONFLICT" && onIncidentVersionConflict) onIncidentVersionConflict();
    else onIncident();
  });

  const discardDraft = useCallback(() => {
    const prior = currentDraft.current;
    if (prior?.fingerprint) void loadCamera().then(camera => camera.forgetPreview(cameraScope,prior.uri))
      .catch(() => setMessage("Cần kiểm tra ảnh nháp trên thiết bị."));
    else if (prior) deleteCameraDraft(prior.uri);
    currentDraft.current = undefined;
    setDraft(undefined);
    openCamera(false);
    setCameraReady(false);
  }, [cameraScope]);
  useEffect(() => {
    mounted.current = true;
    const sub = AppState.addEventListener("change", state => { if (state === "background") {openCamera(false);setCameraReady(false);} });
    return () => {
      mounted.current = false;
      sub.remove();
      if (currentDraft.current && !currentDraft.current.fingerprint) deleteCameraDraft(currentDraft.current.uri);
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
        setMessage(error instanceof HubHttpError && error.code === "PACKAGE_HANDOVER_ALREADY_RECORDED"
          ? "Kho đã ghi nhận bàn giao ở điểm này. Ảnh nháp chưa được gửi."
          : liveError(error));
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
      if (!permission.granted) return setMessage("Cần cấp quyền máy ảnh để chụp kiện hàng.");
      if (fallback) {openCamera(true);return;}
      try {
        const photo = await (await loadCamera()).launchSystem(cameraScope,guard);
        if (photo && mounted.current && isCurrent(session)) {
          currentDraft.current = photo;
          setDraft(photo);
        }
      } catch {
        setFallback(true);
        setMessage("Không nhận được ảnh JPEG hợp lệ từ máy ảnh hệ thống. Có thể dùng máy ảnh trong ứng dụng.");
      }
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
      const { livePhotoStore } = await loadPhotoStore();
      const store = await livePhotoStore();
      if (!pending.data || pending.data.prior) return;
      if (draft?.fingerprint && !pending.data.row) {
        const restored = await (await loadCamera()).restorePreview(cameraScope);
        if (restored?.fingerprint !== draft.fingerprint || !guard()) throw new Error("DRAFT_CHANGED");
      }
      const row = await photoWireForSend({ pending: pending.data.row, draft, execution, target: scope.target,
        read: () => api.detail(session, execution.tripId, driverId), isCurrent: guard,
        stage: (latest, freshDraft) => store.stage(scope, latest, freshDraft, guard, activeProof?.id),
      });
      if (!row || !guard()) return;
      discardDraft();
      try {
        const form = await store.form(scope, row);
        if (!guard()) return;
        const receipt = await api.photo(session, execution, scope.target, row, form, row.key);
        if (!mounted.current || !isCurrent(session)) return;
        await store.settle(scope, row.key, JSON.stringify(receipt));
        if (reporting) setAttachment(receipt.id);
        photos.refresh();
      } catch (error) {
        if (error instanceof HubHttpError && [400, 409, 413, 415].includes(error.status)) {
          await store.settle(scope, row.key, null);
          photos.refresh();
          if (mounted.current && isCurrent(session)) setMessage(error.code === "VERSION_CONFLICT"
            ? "Chuyến vừa thay đổi. Ảnh đã lưu để đối soát. Kiểm tra lại trạng thái chuyến trước khi chụp ảnh mới."
            : "Ảnh đã lưu để đối soát. Tải lại trạng thái trước khi chụp ảnh mới.");
          return;
        }
        throw error;
      } finally { if (mounted.current) pending.refresh(); }
    });
  }

  return <Card>
    <View style={visual.titleRow}>
      <View style={visual.icon}><StitchIcon name={section === "INCIDENT" ? "alert" : "photo"} /></View>
      <View style={visual.titleText}>
      <Text style={styles.meta}>{section === "INCIDENT" ? "SỰ CỐ KIỆN HÀNG" : "BẰNG CHỨNG ẢNH"}</Text>
    <Text style={styles.heading}>{target.label}</Text>
      </View>
    </View>
    <QueryState query={photos}>{() => <Text style={[visual.proof, activeProof && visual.verified]}>
      {activeProof ? "Ảnh đã được máy chủ xác minh" : "Chưa có ảnh đã xác minh"}
    </Text>}</QueryState>
    {(!reporting || !incident.locked) && <>
    {reporting && activeProof && <Text style={styles.meta}>
      Ảnh tác vụ này đã xác minh lúc {new Date(activeProof.verifiedAt).toLocaleString("vi-VN")}. Chụp ảnh mới sẽ thay ảnh hiện hành khi bạn xác nhận tải lên.
    </Text>}
    {pending.data?.review && <Text style={styles.body}>Cần kiểm tra · Ảnh được giữ để đối soát.</Text>}
    {pending.data?.row && <Text style={styles.body}>Chờ gửi · Ảnh đã lưu trên máy, chưa có xác nhận. Không cần chụp lại.</Text>}
    {message && <Text accessibilityRole="alert">{message}</Text>}
    {previewCamera && <>
      <View style={visual.frame}>
        <CameraView ref={camera} style={visual.camera} facing="back"
          onCameraReady={() => setCameraReady(true)} onMountError={() => setMessage("Không thể mở máy ảnh.")} />
      </View>
      <Action label="Chụp ảnh" primary disabled={!cameraReady || busy} onPress={() => void capture()} />
    </>}
    {draft && <>
      <Text style={styles.meta}>Ảnh nháp · Kiểm tra đúng kiện trước khi gửi</Text>
      <View style={visual.frame}>
        <Image source={{ uri: draft.uri }} accessibilityLabel="Ảnh kiện hàng vừa chụp" style={visual.camera} resizeMode="contain" />
      </View>
    </>}
    {draft && <Action label="Chụp lại" disabled={busy} onPress={() => {
      const prior = currentDraft.current;
      void (async () => {
        if (prior?.fingerprint) await (await loadCamera()).forgetPreview(cameraScope,prior.uri);
        discardDraft();
        await prepare();
      })().catch(() => setMessage("Chưa thể thay ảnh nháp."));
    }} />}
    {(previewCamera || draft) && <Action label="Hủy ảnh nháp" disabled={busy} onPress={discardDraft} />}
    <QueryState query={pending}>{({ row, prior }) => prior
      ? <Text accessibilityRole="alert">Còn ảnh chờ gửi của phiên thực hiện trước. Ảnh vẫn được giữ trên thiết bị; liên hệ điều phối để đối soát.</Text>
      : row ? <Action label="Gửi lại ảnh đã lưu" primary disabled={busy} onPress={() => void send()} />
        : !photos.loading && !photos.error && !previewCamera && (draft
        ? <Action label={reporting ? activeProof ? "Tải ảnh thay thế và đính kèm" : "Tải ảnh và đính kèm" : "Sử dụng ảnh này"} primary disabled={busy} onPress={() => void send()} />
        : <Action label={fallback ? "Dùng máy ảnh trong ứng dụng" : activeProof ? "Chụp ảnh thay thế" : reporting ? "Chụp ảnh hiện trạng" : "Mở máy ảnh"} primary={!reporting} disabled={busy} onPress={() => void prepare()} />)
    }</QueryState>
    </>}
    {section !== "PHOTO" && <>
    {reporting && !incident.locked && !previewCamera && !draft && <>
      {activeProof && !attached && <Action label="Đính kèm ảnh đã xác minh" disabled={busy}
        onPress={() => setAttachment(activeProof.id)} />}
      {(needsDecision || attached) && <Action label="Báo không kèm ảnh" disabled={busy}
        onPress={() => setAttachment(null)} />}
      <Text style={styles.meta} accessibilityLiveRegion="polite">{attached ? "Sẽ gửi kèm ảnh đã xác minh của tác vụ này."
        : needsDecision ? "Chọn ảnh đã xác minh hoặc báo không kèm ảnh."
        : "Báo cáo sẽ gửi không kèm ảnh."}</Text>
    </>}
    <Text style={styles.meta}>Gửi trực tuyến. Ảnh không thay thế bàn giao kho.</Text>
    <LiveField label="Mô tả kiện hư hỏng" value={note} onChange={setNote} />
    <Text style={styles.meta}>{note.length} / 2.000 · Tải ảnh chưa gửi báo cáo hư hỏng.</Text>
    <Action label="Báo kiện hư hỏng" danger disabled={!note.trim() || note.length > 2000 || incident.locked || busy || needsDecision || !!draft || previewCamera} onPress={() => {
      if (!guard() || running.current || needsDecision || draft || previewCamera) return;
      const key = randomUUID();
      const body = { ...versions, observedAt: new Date().toISOString(), note: note.trim(), expectedIncidentVersion: incidentVersion,
        ...(attached ? { proofId: attached.id } : {}) };
      incident.start({ key, send: () => api.reportIncident(session, execution, scope.target, body, key) });
    }} />
    {incident.state.message && <Text accessibilityRole="alert">{incident.state.message}</Text>}
    {incident.state.phase === "UNCERTAIN" && <Text style={styles.body}>Chưa rõ kết quả. Hãy đối soát báo cáo cũ trước khi gửi thêm.</Text>}
    {incident.state.phase === "UNCERTAIN" && <Action label="Đối soát báo cáo sự cố" onPress={incident.retry} />}
    </>}
  </Card>;
}

const { colors, radius, spacing, type } = driverTheme;
const visual = StyleSheet.create({
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  titleText: { flex: 1, minWidth: 0, gap: spacing.xs },
  icon: { width: 44, height: 44, borderRadius: radius.control, backgroundColor: colors.infoSurface,
    alignItems: "center", justifyContent: "center" },
  proof: { ...type.meta, color: colors.info, padding: spacing.sm, borderRadius: radius.control, backgroundColor: colors.infoSurface },
  verified: { color: colors.success, backgroundColor: colors.successSurface },
  frame: { overflow: "hidden", borderRadius: radius.control, backgroundColor: "#131B2E", minHeight: 230 },
  camera: { height: 360, width: "100%" },
});
