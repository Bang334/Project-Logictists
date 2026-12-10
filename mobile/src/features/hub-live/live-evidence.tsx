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
type Draft = { uri: string; capturedAt: string };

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
  const incident = useOnlineCommand(onError, conflict => {
    setNote("");
    if (conflict?.code === "VERSION_CONFLICT" && onIncidentVersionConflict) onIncidentVersionConflict();
    else onIncident();
  });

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
    {section !== "INCIDENT" && <>
    {message && <Text accessibilityRole="alert">{message}</Text>}
    {previewCamera && <>
      <View style={visual.frame}>
        <CameraView ref={camera} style={visual.camera} facing="back"
          onCameraReady={() => setCameraReady(true)} onMountError={() => setMessage("Không thể mở máy ảnh.")} />
      </View>
      <Action label="Chụp ảnh" primary disabled={!cameraReady || busy} onPress={() => void capture()} />
    </>}
    {draft && <>
      <Text style={styles.meta}>Xem lại ảnh kiện hàng</Text>
      <View style={visual.frame}>
        <Image source={{ uri: draft.uri }} accessibilityLabel="Ảnh kiện hàng vừa chụp" style={visual.camera} resizeMode="contain" />
      </View>
    </>}
    {(previewCamera || draft) && <Action label="Hủy ảnh nháp" disabled={busy} onPress={discardDraft} />}
    <QueryState query={pending}>{({ row, prior }) => prior
      ? <Text accessibilityRole="alert">Còn ảnh chờ gửi của phiên thực hiện trước. Ảnh vẫn được giữ trên thiết bị; liên hệ điều phối để đối soát.</Text>
      : row ? <Action label="Gửi lại ảnh đã lưu" primary disabled={busy} onPress={() => void send()} />
        : !photos.loading && !photos.error && !previewCamera && (draft
        ? <Action label="Xác nhận tải ảnh" primary disabled={busy} onPress={() => void send()} />
        : <Action label={activeProof ? "Chụp ảnh thay thế" : "Mở máy ảnh"} primary disabled={busy} onPress={() => void prepare()} />)
    }</QueryState>
    </>}
    {section !== "PHOTO" && <>
    <LiveField label="Mô tả kiện hư hỏng" value={note} onChange={setNote} />
    <Action label="Báo kiện hư hỏng" danger disabled={!note.trim() || note.length > 2000 || incident.locked} onPress={() => {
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

const { colors, radius, spacing, type } = driverTheme;
const visual = StyleSheet.create({
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  titleText: { flex: 1, minWidth: 0, gap: spacing.xs },
  icon: { width: 44, height: 44, borderRadius: radius.control, backgroundColor: colors.infoSurface,
    alignItems: "center", justifyContent: "center" },
  proof: { ...type.meta, color: colors.info, padding: spacing.sm, borderRadius: radius.control, backgroundColor: colors.infoSurface },
  verified: { color: colors.success, backgroundColor: colors.successSurface },
  frame: { overflow: "hidden", borderRadius: radius.control, backgroundColor: "#131B2E", minHeight: 230 },
  camera: { height: 230, width: "100%" },
});
