import { useLeaseExpired } from "./use-lease-expired";
import { damageBlock, evidenceKey, photoBlock, type EvidenceAccess, type Purpose } from "./evidence-rights";
import type { DamageWire } from "./native-live-photo";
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
import { photoWireForSend, readPhotoContext } from "./live-photo-policy";
import { StitchIcon } from "../../shared/components/StitchIcon";
import { driverTheme } from "../../shared/theme/driver-theme";

type DriverApi = ReturnType<typeof createDriverHubAdapter>;
type Draft = { fingerprint?: string; uri: string; capturedAt: string };

export function LiveEvidence({ api, authority, session, execution, target, driverId, versions, incidentVersion, isCurrent, onError, onIncident,
  refreshRights, onIncidentVersionConflict, section = "PHOTO" }: {
  api: DriverApi; authority: string; session: HubSession; execution: LiveExecution; target: LiveTarget & EvidenceAccess & { label: string };
  driverId: string; versions: LiveVersions; incidentVersion: number; isCurrent(session: HubSession): boolean;
  onError(error: unknown): void; onIncident(): void;
  refreshRights?():void; onIncidentVersionConflict?(): void;
  section?: "PHOTO" | "INCIDENT";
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
  const reporting = section === "INCIDENT";
  const purpose: Purpose = reporting ? "INCIDENT" : "HANDOVER";
  const scope = useMemo(() => ({ purpose, authority, ownerId: session.user.id, execution,
    target: { stopId: target.stopId, taskId: target.taskId, packageId: target.packageId, allocationId: target.allocationId },
  }), [purpose, authority, session.user.id, execution, target]);
  const cameraScope = evidenceKey([authority, session.user.id, driverId, execution.tripId, execution.assignmentId,
    execution.id, target.stopId, target.taskId, target.packageId, target.allocationId], purpose);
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

  const pending = useLiveQuery(useCallback(async () => {
    const { livePhotoStore } = await loadPhotoStore();
    const store = await livePhotoStore();
    const damage = reporting ? await store.damage(scope) : undefined;
    const priorId = reporting ? await store.lastIncidentPhoto(scope) : undefined;
    return { damage, priorId, review:await store.review(scope), row: await store.pending(scope), prior: await store.hasPendingFromPriorExecution(scope) };
  }, [scope, reporting]), onError);
  const handover = target.rights?.handoverProofId;
  const [uploaded, setUploaded] = useState<string>();
  const priorId = pending.data?.priorId;
  const unused = useLiveQuery(useCallback(async()=>{
    if (!priorId || !reporting || uploaded) return;
    const page=await api.proofHistory(session,execution.tripId);
    return page.items.find(row=>row.id===priorId && row.purpose==="INCIDENT" && !row.events.length &&
      row.taskId===target.taskId && row.stopId===target.stopId && row.packageId===target.packageId &&
      row.allocationId===target.allocationId)?.id;
  },[priorId,reporting,uploaded,api,session,execution.tripId,target.taskId,target.stopId,target.packageId,target.allocationId]),onError);
  const available = uploaded ?? unused.data;
  const attached = reporting && attachment && attachment === available ? attachment : undefined;
  const unfinished = !!(draft || pending.data?.row || pending.data?.review || pending.data?.prior);
  const needsDecision = reporting && attachment !== null && !attached &&
    (pending.loading || !!pending.error || !!available || unfinished);
  const expired = useLeaseExpired(execution.expiresAt);
  const expiryWarning = expired ? "Phiên đã hết hạn. Làm mới chuyến trước khi gửi." : undefined;
  const block = expiryWarning || photoBlock(target, purpose, !reporting && !!handover);
  const incident = useOnlineCommand(onError, conflict => {
    pending.refresh();
    refreshRights?.();
    if (!conflict) {
      setNote("");
      setAttachment(undefined);
      setUploaded(undefined);
    }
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
        if (error instanceof HubHttpError) refreshRights?.();
        onError(error);
        setMessage(error instanceof HubHttpError && error.code === "PACKAGE_HANDOVER_ALREADY_RECORDED"
          ? "Kho đã ghi nhận bàn giao ở điểm này. Ảnh nháp chưa được gửi."
          : error instanceof HubHttpError && error.code === "PHOTO_PERMISSION_CHANGED"
            ? "Quyền tải ảnh vừa thay đổi. Đã giữ ảnh nháp. Hãy làm mới chuyến." : liveError(error));
      }
    } finally {
      running.current = false;
      if (mounted.current && isCurrent(session)) setBusy(false);
    }
  }

  function prepare() {
    if (block) return;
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
      const next = await (await loadCamera()).rememberEmbedded(cameraScope, photo.uri);
      if (!mounted.current || !isCurrent(session)) return;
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
      if (!pending.data || pending.data.prior || (!pending.data.row && block)) return;
      if (draft?.fingerprint && !pending.data.row) {
        const restored = await (await loadCamera()).restorePreview(cameraScope);
        if (restored?.fingerprint !== draft.fingerprint || !guard()) throw new Error("DRAFT_CHANGED");
      }
      const row = await photoWireForSend({ purpose, replace: !reporting && !!handover, replacesId: reporting ? undefined : handover, pending: pending.data.row, draft, execution, target: scope.target,
        read: () => readPhotoContext(api, session, execution, driverId), isCurrent: guard,
        stage: (latest, freshDraft) => store.stage(scope, latest, freshDraft, guard, reporting ? undefined : handover),
      });
      if (!row || !guard()) return;
      if (!pending.data.row) discardDraft();
      try {
        const form = await store.form(scope, row);
        if (!guard()) return;
        const receipt = await api.photo(session, execution, scope.target, row, form, row.key);
        if (!mounted.current || !isCurrent(session)) return;
        await store.settle(scope, row.key, JSON.stringify(receipt));
        if (reporting) { setUploaded(receipt.id); setAttachment(receipt.id); }
        refreshRights?.();
      } catch (error) {
        if (error instanceof HubHttpError && [400, 409, 413, 415].includes(error.status)) {
          await store.settle(scope, row.key, null);
          refreshRights?.();
          if (mounted.current && isCurrent(session)) setMessage(error.code === "VERSION_CONFLICT"
            ? "Chuyến vừa thay đổi. Ảnh đã lưu để đối soát. Kiểm tra lại trạng thái chuyến trước khi chụp ảnh mới."
            : liveError(error) + " Ảnh đã lưu để đối soát.");
          return;
        }
        throw error;
      } finally { if (mounted.current) pending.refresh(); }
    });
  }

  function submitDamage(wire:DamageWire) {
    if (!guard() || running.current || !reporting) return;
    incident.start({key:wire.key, send:async()=>{
      const store=await (await loadPhotoStore()).livePhotoStore();
      await store.reserve(scope,wire);
      if (!guard()) throw new Error("EXPIRED_SCOPE");
      try {
        const result=await api.reportIncident(session,execution,scope.target,wire.body,wire.key);
        await store.resolve(scope,wire);
        return result;
      } catch (error) {
        if (error instanceof HubHttpError && error.status>=400 && error.status<500 && ![408,429].includes(error.status)) {
          await store.resolve(scope,wire);
          if (mounted.current) {pending.refresh();refreshRights?.();}
        }
        throw error;
      }
    }});
  }
  const reason = expiryWarning || (pending.error ? "Chưa đọc được hàng đợi. Hãy tải lại trước khi gửi." : undefined) || (pending.data?.damage ? "Cần đối soát báo cáo đã lưu trước khi gửi mới." : undefined) || damageBlock(target) || (incident.locked ? "Đang chờ xác nhận báo cáo trước." :
    busy ? "Đang xử lý ảnh." : previewCamera || draft ? "Tải ảnh hoặc hủy ảnh nháp trước khi báo hư." :
    needsDecision ? "Kiểm tra ảnh đang chờ hoặc chọn báo không kèm ảnh." :
    !note.trim() ? "Cần nhập mô tả kiện hư hỏng." : note.length > 2000 ? "Mô tả tối đa 2.000 ký tự." : undefined);
  return <Card>
    <View style={visual.titleRow}>
      <View style={visual.icon}><StitchIcon name={section === "INCIDENT" ? "alert" : "photo"} /></View>
      <View style={visual.titleText}>
      <Text style={styles.meta}>{section === "INCIDENT" ? "SỰ CỐ KIỆN HÀNG" : "BẰNG CHỨNG ẢNH"}</Text>
    <Text style={styles.heading}>{target.label}</Text>
      </View>
    </View>
    {reporting ? <Text style={styles.meta}>Ảnh hư hỏng là tùy chọn và được lưu riêng với ảnh bàn giao.</Text>
      : <Text style={[visual.proof, handover && visual.verified]}>
        {handover ? "Ảnh đã được máy chủ xác minh" : "Chưa có ảnh đã xác minh"}
      </Text>}
    {(!reporting || !incident.locked) && <>
    {!!block && (!reporting || block !== reason) && <Text style={styles.body}>{block}</Text>}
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
    {draft && <Action label="Chụp lại" disabled={busy || !!block || !!pending.data?.row} onPress={() => {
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
      : row ? <Action label="Gửi lại ảnh đã lưu" primary disabled={busy || expired} onPress={() => void send()} />
        : !block && !previewCamera && (draft
        ? <Action label={reporting ? "Tải ảnh và đính kèm" : "Sử dụng ảnh này"} primary disabled={busy} onPress={() => void send()} />
        : <Action label={fallback ? "Dùng máy ảnh trong ứng dụng" : reporting ? "Chụp ảnh hiện trạng" : handover ? "Chụp ảnh thay thế" : "Mở máy ảnh"} primary={!reporting} disabled={busy} onPress={() => void prepare()} />)
    }</QueryState>
    </>}
    {reporting && <>
    {reporting && !incident.locked && !previewCamera && !draft && <>
      {available && !attached && <Action label="Đính kèm ảnh đã xác minh" disabled={busy}
        onPress={() => setAttachment(available)} />}
      {(needsDecision || attached) && <Action label="Báo không kèm ảnh" disabled={busy}
        onPress={() => setAttachment(null)} />}
      <Text style={styles.meta} accessibilityLiveRegion="polite">{attached ? "Sẽ gửi kèm ảnh đã xác minh của tác vụ này."
        : needsDecision ? "Chọn ảnh đã xác minh hoặc báo không kèm ảnh."
        : "Báo cáo sẽ gửi không kèm ảnh."}</Text>
    </>}
    <Text style={styles.meta}>Gửi trực tuyến. Ảnh không thay thế bàn giao kho.</Text>
    <LiveField label="Mô tả kiện hư hỏng" value={note} onChange={setNote} />
    <Text style={styles.meta}>{note.length} / 2.000 · Tải ảnh chưa gửi báo cáo hư hỏng.</Text>
    {!!reason && <Text accessibilityLiveRegion="polite" style={styles.body}>{reason}</Text>}
    <Action label="Báo kiện hư hỏng" danger disabled={!!reason} onPress={() => {
      if (reason || !guard() || running.current) return;
      const key = randomUUID();
      const body = { ...versions, observedAt: new Date().toISOString(), note: note.trim(), expectedIncidentVersion: incidentVersion,
        ...(attached ? { proofId: attached } : {}) };
      submitDamage({key,body});
    }} />
    {!incident.locked && pending.data?.damage && <Action label="Đối soát báo cáo đã lưu" disabled={expired}
      onPress={()=>{if (pending.data?.damage) submitDamage(pending.data.damage);}} />}
    {incident.state.message && <Text accessibilityRole="alert">{incident.state.message}</Text>}
    {incident.state.phase === "UNCERTAIN" && <Text style={styles.body}>Chưa rõ kết quả. Hãy đối soát báo cáo cũ trước khi gửi thêm.</Text>}
    {incident.state.phase === "UNCERTAIN" && <Action label="Đối soát báo cáo sự cố" disabled={expired} onPress={() => { if (guard()) incident.retry(); }} />}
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
