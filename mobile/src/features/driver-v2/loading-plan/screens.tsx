import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Row, shortHub, Sheet, ux } from "../compact";
import { Keyboard, KeyboardAvoidingView, ScrollView, Modal, FlatList, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Action, Card, Screen, styles } from "../../../driver-readonly/ui";
import type { Camera } from "./geometry";
import { packageSteps, stepGuide, canonicalUnload, loadStep, sequenceFor, unloadPreview, type LoadingPlan } from "./model";
import { LoadingPlanRenderer } from "./renderer";
import type { WeightBalance } from "./published-spatial";
import { useLoadingPlan } from "./use-loading-plan";
import { compactReference } from "../../../shared/format-reference";
import { DriverHeader } from "../product-ui";
import { StitchIcon } from "../../../shared/components/StitchIcon";
import { driverTheme } from "../../../shared/theme/driver-theme";

const cameras: readonly { id: Camera; label: string }[] = [
  { id: "iso", label: "Phối cảnh" }, { id: "top", label: "Nhìn từ trên" },
  { id: "side", label: "Nhìn ngang" }, { id: "rear", label: "Nhìn cửa sau" },
];
const dimensions = (values: readonly number[]) => values.join(" × ") + " cm";

function PlanStatus({ read }: { read: ReturnType<typeof useLoadingPlan> }) {
  return <>
    <Text accessibilityLiveRegion="polite" style={styles.body}>{read.state?.message ?? "Đang tải kế hoạch…"}</Text>
    {read.state?.retry && <Action label="Làm mới kế hoạch" onPress={read.refresh} />}
  </>;
}

export function LoadingPlanEntry({ assignmentId, tripId, versionKey, onPlanReady }: {
  assignmentId: string; tripId: string; versionKey: string; onPlanReady?: () => void;
}) {
  const router = useRouter();
  const read = useLoadingPlan(assignmentId, tripId, versionKey);
  const plan = read.state?.plan;
  useEffect(() => {
    if (plan) onPlanReady?.();
  }, [plan, onPlanReady]);
  const summary = useMemo(() => plan && loadStep(plan, plan.steps[0].id), [plan]);
  return <Card>
    <Text style={styles.heading}>Kế hoạch xếp hàng</Text>
    {plan && summary ? <>
      <Text style={styles.meta}>Fixture QA · Đã công bố · Bản {plan.revision}</Text>
      <Text style={styles.body}>Thùng xe · {dimensions(summary.scene.vehicleCm)}</Text>
      <Text style={styles.body}>{summary.scene.boxes.length} kiện · {summary.totalKg} kg · Bước {summary.step.id}</Text>
      <Text style={styles.meta}>Thể tích kiện · {summary.totalM3.toLocaleString("vi-VN", { maximumFractionDigits: 3 })} m³</Text>
      <Action label="Xem kế hoạch xếp hàng" primary onPress={() =>
        router.push({ pathname: "/driver-v2/loading-plan/[id]", params: { id: assignmentId } })} />
    </> : <PlanStatus read={read} />}
  </Card>;
}

export function LoadingPlanScreen() {
  const { id } = useLocalSearchParams();
  const assignmentId = typeof id === "string" ? id : undefined;
  const read = useLoadingPlan(assignmentId);
  const router = useRouter();
  const back = () => router.canGoBack() ? router.back() : assignmentId ?
    router.replace({ pathname: "/driver-v2/assignments/[id]", params: { id: assignmentId } }) :
    router.replace("/driver-v2");
  const plan = read.state?.plan;
  if (!plan) return <Screen title="Kế hoạch xếp hàng">
    <Action label="Quay lại" onPress={back} />
    <Card><PlanStatus read={read} /></Card>
  </Screen>;
  return <LoadingPlanViewer key={plan.id + ":" + plan.publishedVersion} plan={plan} back={back} />;
}

type Panel = "viewer" | "LOAD" | "UNLOAD";
export function LoadingPlanViewer({ plan, back, live, refresh, initialSequence }: {
  initialSequence?: number;
  plan: LoadingPlan; back: () => void; live?: boolean; refresh?: () => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const cameraRows = live && width / fontScale < 320 ? [cameras.slice(0, 2), cameras.slice(2)] : [cameras];
  const [panel, setPanel] = useState<Panel>("viewer");
  const [camera, setCamera] = useState<Camera>("iso");
  const initial = initialSequence ? plan.steps.find(step => plan.tasks.some(t => step.taskIds.includes(t.id) && t.sequence === initialSequence)) : undefined;
  const [stepId, setStep] = useState(() => initial?.id ?? (live ? plan.steps.find(step => step.placements.length > 0) : undefined)?.id ?? plan.steps[0].id);
  const [selected, setSelected] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [showReference, setShowReference] = useState(false);
  const [search, setSearch] = useState("");
  const [finding, setFinding] = useState(false);
  const [focus, setFocus] = useState(false);
  const [full, setFull] = useState(false);
  const [picker, setPicker] = useState(false);
  const [balance, setBalance] = useState(false);
  const [geometry, setGeometry] = useState(false);
  const [limit, setLimit] = useState(8);
  const [remaining, setRemaining] = useState(false);
  const [jump, setJump] = useState("");
  const [previewCount, setPreviewCount] = useState<number>();
  const current = useMemo(() => loadStep(plan, stepId), [plan, stepId]);
  const selectedBox = current.scene.boxes.find(box => box.packageId === selected);
  const parcels = useMemo(() => new Map(plan.parcels.map(row => [row.id, row])), [plan.parcels]);
  const parcel = selected ? parcels.get(selected) : undefined;
  const placement = current.step.placements.find(row => row.packageId === selected);
  const stepIndex = plan.steps.findIndex(step => step.id === stepId);
  const preview = useMemo(() => previewCount === undefined ? null : unloadPreview(plan, stepIndex, previewCount),
    [plan, previewCount, stepIndex]);
  const accessPath = live ? current.step.accessPaths?.find(path => path.packageId === selected) : undefined;
  const unloadAvailable = live && Boolean(canonicalUnload(plan, stepIndex));
  const unloadStep = current.tasks.some(task => task.action === "UNLOAD");
  const firstStepByPackage = useMemo(() => {
    const steps = new Map<string, string>();
    for (const step of plan.steps) for (const box of step.placements) {
      if (!steps.has(box.packageId)) steps.set(box.packageId, step.id);
    }
    return steps;
  }, [plan.steps]);
  const term = search.trim().toUpperCase();
  const results = term ? [...parcels.values()].filter(row =>
    firstStepByPackage.has(row.id) && ((row.code ?? row.id).toUpperCase().includes(term) || String(row.weightG/1000) === term.replace(/\s*KG$/, "").replace(",", ".")))
    .map(row => ({ packageId: row.id })) : current.scene.boxes;
  const list = useRef<FlatList<{ packageId: string }>>(null);
  const changeStep = (id: string) => {
    setPreviewCount(undefined);
    setStep(id);
    if (!plan.steps.find(step => step.id === id)?.placements.some(box => box.packageId === selected)) {
      setSelected(undefined);
    }
  };
  function selectPlacement(id: string) {
    const inStep = current.step.placements.some(box => box.packageId === id);
    const target = inStep ? stepId : firstStepByPackage.get(id);
    if (!target) return;
    setPreviewCount(undefined);
    setStep(target);
    setSelected(id);
    setShowReference(false);
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }

  const targetStep = /^[1-9]\d*$/.test(jump) ? plan.steps[Number(jump) - 1] : undefined;
  function jumpToStep() {
    if (!targetStep) return;
    changeStep(targetStep.id);
    setJump(""); setPicker(false);
  }
  const guide = stepGuide(plan, stepIndex);
  const ordered = [...guide.unloads, ...guide.loads];
  const other = results.filter(box => !ordered.some(t => t.packageId === box.packageId));
  const labelFor = (id: string) => parcels.get(id)?.code ?? id;
  function showStep(index: number, id?: string, position?: number) {
    Keyboard.dismiss(); setFinding(false); setPicker(false);
    setSearch("");
    changeStep(plan.steps[index].id);
    setSelected(id);
    setShowReference(false);
    if (position != null && position >= 0) setPreviewCount(position);
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }
  const [available, setAvailable] = useState({width: 0, height: 0});
  const fit = fitFullscreen(available.width, available.height, camera);
  const portrait = full && fit.rasterHeight > 480;
  const rasterHeight = full ? fit.rasterHeight : live ? 356 : undefined;
  const projection = <LoadingPlanRenderer focus={focus} height={rasterHeight} scene={preview?.scene ?? current.scene} camera={camera} zoom={zoom}
    selected={preview ? preview.current?.packageId : selected} grid={live} path={preview ? preview.current : accessPath} />;
  const canvas = <>
      <View style={planStyles.cameraGroups}>
        {cameraRows.map(row => <View key={row[0].id} style={styles.row}>
          {row.map(option => <Action key={option.id} label={option.label} segment={live}
            displayLabel={live ? ({ iso: "3D", top: "Từ trên", side: "Ngang", rear: "Cửa sau" })[option.id] : undefined}
            selected={camera === option.id} primary={camera === option.id} onPress={() => setCamera(option.id)} />)}
        </View>)}
      </View>
      {live && <View style={planStyles.legend}>
        <Text style={planStyles.legendText}>{camera === "rear" ? "NHÌN TỪ CỬA SAU" : portrait ? "CABIN ↑" : "CABIN · X = 0"}</Text>
        {camera !== "rear" && <Text style={planStyles.legendText}>{portrait && "↓ "}CỬA SAU · X = {current.scene.vehicleCm[0]} cm</Text>}
      </View>}
      {full ? <View style={planStyles.viewport} testID="projection-space" onLayout={({ nativeEvent: {layout} }) =>
        setAvailable(old => old.width === layout.width && old.height === layout.height ? old :
          {width: layout.width, height: layout.height})}>
        {fit.width > 0 && <View style={{width: fit.width}}>{projection}</View>}
      </View> : projection}
      {live && <View style={planStyles.legend}>
        <Text style={planStyles.legendText}>◇ Kiện trong kế hoạch</Text>
        <Text style={planStyles.highlight}>● Kiện đang chọn</Text>
        {!preview && accessPath && !accessPath.isClear && <Text style={planStyles.legendText}>■ Kiện cản theo kế hoạch</Text>}
      </View>}
  </>;
  const zoomButtons = (
      <View style={full ? planStyles.toolbar : styles.row}>
        <Action segment={live} displayLabel={live ? "−" : undefined} label="Thu nhỏ" disabled={zoom <= 0.5} onPress={() => setZoom(value => Math.max(0.5, value - 0.25))} />
        <Action segment={live} displayLabel={live ? "+" : undefined} label="Phóng to" disabled={zoom >= 2} onPress={() => setZoom(value => Math.min(2, value + 0.25))} />
        {live && <Action segment={full} label="Tập trung" disabled={!(preview ? preview.current : selected)} primary={focus} selected={focus} onPress={() => setFocus(!focus)} />}
        <Action segment={full} label="Vừa khung" onPress={() => setZoom(1)} />
      </View>
  );
  const header = <>
    {!live && <><Action label="Quay lại" onPress={back} />
      <Text accessibilityRole="header" style={styles.title}>Kế hoạch xếp hàng</Text></>}
    {live ? null : <Text style={styles.meta}>Fixture QA · Đã công bố · Bản {plan.revision} · Chỉ xem</Text>}
    <View style={styles.row}>
      <Action label="Mô hình" segment={live} selected={panel === "viewer"} primary={panel === "viewer"} onPress={() => setPanel("viewer")} />
      <Action label="Trình tự xếp" segment={live} displayLabel={live ? "Xếp hàng" : undefined}
        selected={panel === "LOAD"} primary={panel === "LOAD"} onPress={() => setPanel("LOAD")} />
      <Action label="Trình tự dỡ" segment={live} displayLabel={live ? "Dỡ hàng" : undefined}
        selected={panel === "UNLOAD"} primary={panel === "UNLOAD"} onPress={() => setPanel("UNLOAD")} />
    </View>
    {panel === "viewer" ? <>
      {live && <>
        <Action label="Chọn lượt ghé, điểm và bước" displayLabel={(current.tasks[0] ?
          (current.tasks[0].visit ? "Lượt " + current.tasks[0].visit + " · " : "") + shortHub(current.tasks[0].stop) +
          (current.tasks[0].sequence ? " · #" + current.tasks[0].sequence : "") : "Chọn điểm") + " ▾"} onPress={() => setPicker(!picker)} />
        {picker && <Sheet title="Đến bước" close={() => setPicker(false)}>
          <View style={styles.row}>
            <TextInput style={styles.input} accessibilityLabel="Số bước" placeholder="Số bước" inputMode="numeric"
              maxLength={String(plan.steps.length).length} value={jump} onChangeText={setJump} onSubmitEditing={jumpToStep} />
            <Action label="Đến bước" disabled={!targetStep} onPress={jumpToStep} />
          </View>

            {plan.steps.map((step,i) => {
              const tasks = plan.tasks.filter(t => step.taskIds.includes(t.id));
              const names = tasks.map(t => (t.visit ? "Lượt " + t.visit + " · " : "") + shortHub(t.stop) +
                (t.sequence ? " #" + t.sequence : "") + (t.action === "LOAD" ? " · Xếp" : " · Dỡ"));
              return <Row key={step.id} title={"Bước " + (i+1) + " · " + ([...new Set(names)].join(", ") || "Bố trí")}
                selected={step.id === stepId} press={() => showStep(i)} />;
            })}
        </Sheet>}
        {initialSequence && !initial && <Text style={ux.meta}>Chưa có bước cho điểm này. Đang xem kế hoạch chung.</Text>}
        {finding && <Modal visible onRequestClose={() => { Keyboard.dismiss(); setSearch(""); setFinding(false); }}>
        <SafeAreaView style={{flex:1}}>
        <KeyboardAvoidingView behavior="height" style={{flex:1,paddingHorizontal:12}} testID="plan-search-viewport">
        <Row title="Tìm kiện" label="Đóng tìm kiếm" end={<Text>Đóng</Text>} press={() => { Keyboard.dismiss();setSearch("");setFinding(false); }} />
        <View style={[styles.row, planStyles.search, { flexShrink:0 }]}>
          <StitchIcon name="search" />
          <TextInput accessibilityLabel="Tìm mã kiện" autoFocus placeholder="Mã kiện hoặc số kg" style={[styles.input, planStyles.searchInput]}
            value={search} onChangeText={value => { setSearch(value); setLimit(8); }} autoCorrect={false} maxLength={80} />
        </View>
        <ScrollView style={{flex:1}} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" testID="plan-search-results">
        {!!term && <View style={ux.group}>
          {!results.length && <Text style={styles.meta}>Không tìm thấy mã kiện.</Text>}
          {results.slice(0, limit).map(({packageId}) => <View key={packageId}>
            <Action label={"Chọn kiện " + labelFor(packageId)} onPress={() => { selectPlacement(packageId); setSearch(""); setFinding(false); Keyboard.dismiss(); }} />
            <View style={styles.row}>{packageSteps(plan, packageId).map(({task,index,position}) =>
              <Action key={index + task.id} label={(task.action === "LOAD" ? "Xếp" : "Dỡ") + " · Bước " + (index+1)}
                onPress={() => showStep(index, packageId, position)} />)}</View>
          </View>)}
          {results.length > limit && <Action label="Xem thêm kết quả" onPress={() => setLimit(limit+8)} />}
        </View>}
        </ScrollView></KeyboardAvoidingView></SafeAreaView></Modal>}
      </>}
      {!full && <View style={live ? {marginHorizontal:-12} : undefined}>{canvas}</View>}
      {live && <>
        <View style={planStyles.stepNav}>
          <Action label="Bước trước" displayLabel="‹" disabled={!stepIndex} onPress={() => showStep(stepIndex-1)} />
          <Text style={[styles.heading, planStyles.stepTitle]}>Bước {stepIndex+1} / {plan.steps.length}</Text>
          <Action label="Bước sau" displayLabel="›" primary disabled={stepIndex+1 >= plan.steps.length} onPress={() => showStep(stepIndex+1)} />
          <Action label="Toàn màn hình" displayLabel="⛶" onPress={() => setFull(true)} />
        </View>
        {full && <Modal visible onRequestClose={() => setFull(false)} supportedOrientations={["landscape", "portrait"]}>
          <SafeAreaView style={[styles.screen,{gap:4}]}>
            <View style={planStyles.toolbar}>
              <Action label="Bước trước" segment displayLabel="‹" disabled={!stepIndex} onPress={() => showStep(stepIndex-1)} />
              <Text style={[ux.bold,ux.flex]} numberOfLines={2}>{stepIndex+1}/{plan.steps.length} · {[...new Set(current.tasks.map(task => task.action === "LOAD" ? "Xếp" : "Dỡ"))].join("/")}</Text>
              <Action label="Bước sau" segment displayLabel="›" disabled={stepIndex+1>=plan.steps.length} onPress={() => showStep(stepIndex+1)} />
              <Action label="Đóng toàn màn hình" displayLabel="Đóng" onPress={() => setFull(false)} />
            </View>
            {canvas}{zoomButtons}
          </SafeAreaView>
        </Modal>}
        <Text style={styles.meta}>Mô phỏng · Bản {plan.revision} · Không xác nhận thao tác kho</Text>
        {!preview && !term && !!ordered.length && <View style={styles.row}>
          {ordered.map((task,i) => <Action key={task.id}
            label={"Chọn kiện " + labelFor(task.packageId)}
            displayLabel={(task.action === "LOAD" ? "Xếp " : "Dỡ " + (i+1) + " · ") + compactReference(labelFor(task.packageId))}
            primary={selected === task.packageId}
            onPress={() => showStep(stepIndex, task.packageId, task.action === "UNLOAD" ? i : undefined)} />)}
        </View>}
      </>}
      {live && unloadAvailable && (preview ? <Card>
        <Text accessibilityRole="header" style={styles.heading}>Mô phỏng dỡ hàng</Text>
        <Text accessibilityLiveRegion="polite" style={styles.body}>{preview.current
          ? "Kiện " + compactReference(parcels.get(preview.current.packageId)?.code ?? preview.current.packageId)
          : "Đã xem hết bước dỡ"}</Text>
        <Text style={styles.meta}>Đã xem {preview.count}/{preview.paths.length} kiện · Còn {preview.scene.boxes.length} kiện trên hình</Text>
        <View style={styles.row}>
          <Action label="Kiện trước" disabled={preview.count === 0} onPress={() => setPreviewCount(preview.count - 1)} />
          <Action label="Kiện tiếp theo" disabled={!preview.current} onPress={() => setPreviewCount(preview.count + 1)} />
          <Action label="Về bố trí ban đầu" onPress={() => setPreviewCount(0)} />
        </View>
        <Action label="Đóng mô phỏng dỡ" onPress={() => setPreviewCount(undefined)} />
      </Card> : <Action label="Xem từng kiện dỡ" onPress={() => setPreviewCount(0)} />)}
      {live && unloadStep && !unloadAvailable && <Text style={styles.meta}>Chưa có đường dỡ được công bố cho bước này.</Text>}
      {zoomButtons}
      {!live && <View style={styles.row}>
        {plan.steps.map(step => <Action key={step.id} label={"Bước " + step.id} selected={stepId === step.id}
          primary={stepId === step.id} onPress={() => changeStep(step.id)} />)}
      </View>}
      {!live && <Text style={styles.heading}>{current.scene.boxes.length} kiện · {current.totalKg} kg</Text>}
      {!preview && selectedBox && parcel && placement && <Card>
        <Text style={styles.heading} accessibilityLabel={parcel.code ?? selectedBox.packageId}>
          {compactReference(parcel.code ?? selectedBox.packageId)}
        </Text>
        <Text style={styles.body}>Đơn {compactReference(parcel.orderNumber ?? parcel.orderId)} · {parcel.weightG / 1000} kg</Text>
        {live && <Action label="Chi tiết hình học" onPress={() => setGeometry(!geometry)} />}
        {(!live || geometry) && <>
        <Text style={styles.body}>Kích thước gốc · {dimensions(selectedBox.originalCm)}</Text>
        <Text style={styles.body}>Kích thước xếp · {dimensions(selectedBox.effectiveCm)}</Text>
        <Text style={styles.body}>X/Y/Z · {dimensions(selectedBox.originCm)} · {selectedBox.orientation === "ROTATED_90" ? "Xoay 90°" : "Giữ hướng gốc"}</Text>
        {placement.supportedBy && <Text style={styles.body}>Kiện đỡ theo kế hoạch · {compactReference(parcels.get(placement.supportedBy)?.code ?? placement.supportedBy)}</Text>}
        {current.step.placements.filter(row => row.supportedBy === selected).map(row =>
          <Text key={row.packageId} style={styles.body}>Kiện phía trên · {compactReference(parcels.get(row.packageId)?.code ?? row.packageId)}</Text>)}
        <Text style={styles.meta}>Vị trí tại bước {current.step.id}</Text>
        </>}
        {live && <Text style={styles.body}>{accessPath?.isClear
          ? "Đường lấy kiện theo kế hoạch" : accessPath ? "Đường lấy kiện bị cản theo kế hoạch" : "Chưa có đường lấy kiện cho vị trí này."}</Text>}
        {live && accessPath?.blockerPackageIds.map(id => <Text key={id} style={styles.meta}>
          Kiện cản · {compactReference(parcels.get(id)?.code ?? id)}
        </Text>)}
        {plan.tasks.filter(task => task.packageId === selected && current.step.taskIds.includes(task.id)).map(task =>
          <Text key={task.id} style={styles.meta}>{task.stop} · {task.action === "LOAD" ? "Xếp" : "Dỡ"}</Text>)}
        {live && <Action label={showReference ? "Ẩn mã đầy đủ" : "Xem mã đầy đủ"} onPress={() => setShowReference(value => !value)} />}
        {live && showReference && <>
          <Text selectable style={styles.meta}>Kiện {parcel.code ?? parcel.id}</Text>
          <Text selectable style={styles.meta}>Đơn {parcel.orderNumber ?? parcel.orderId}</Text>
        </>}
      </Card>}
      {live && !preview && <>
        <Action label="Cân bằng và kích thước thùng" onPress={() => setBalance(!balance)} />
        {balance && <>
          <Text style={styles.meta}>Khoang xe · {dimensions(current.scene.vehicleCm)}</Text>
          <BalanceSummary balance={current.step.weightBalance} />
        </>}
        <Text style={styles.meta}>{current.scene.boxes.length} kiện · {current.totalKg} kg · {
          current.totalM3.toLocaleString("vi-VN", { maximumFractionDigits: 3 })
        } m³ sau bước này</Text>
      </>}
      {live && !preview && !term && !!other.length && <Action label={"Các kiện còn lại (" + other.length + ")"}
        onPress={() => setRemaining(!remaining)} />}
    </> : <Sequence live={Boolean(live)} plan={plan} parcelCode={id => compactReference(parcels.get(id)?.code ?? id)}
      action={panel} onOpen={id => { changeStep(id); setPanel("viewer"); }} />}
    {live && refresh && <Action label="Tải lại kế hoạch" onPress={refresh} />}
  </>;
  const content = <FlatList ref={list} style={styles.screen} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" data={panel !== "viewer" || preview ? [] : !live ? results : remaining && !term ? other : []} keyExtractor={box => box.packageId}
    ListHeaderComponent={header}
    renderItem={({ item }) => <Action label={"Chọn kiện " + (parcels.get(item.packageId)?.code ?? item.packageId)}
      displayLabel={live ? "Chọn kiện " + compactReference(parcels.get(item.packageId)?.code ?? item.packageId) : undefined}
      selected={selected === item.packageId} primary={selected === item.packageId}
      onPress={() => selectPlacement(item.packageId)} />} />;
  return live ? <SafeAreaView edges={["bottom"]} style={styles.screen}>
    <DriverHeader title="Xếp dỡ 3D" onBack={back} tools={<Action label="Tìm kiện" displayLabel={finding ? "Đóng tìm" : "Tìm kiện"}
      onPress={() => { setPanel("viewer"); setFinding(!finding); setSearch(""); list.current?.scrollToOffset({offset:0}); }} />} />
    {panel === "viewer" && <Text style={[ux.bold,{paddingHorizontal:16}]} numberOfLines={2}>
      Mô phỏng · {[...new Set(current.tasks.map(task => task.action === "LOAD" ? "Xếp" : "Dỡ"))].join("/")} {current.tasks[0] && shortHub(current.tasks[0].stop)}
    </Text>}
    {panel === "viewer" && <View style={{marginHorizontal:16,marginVertical:4,backgroundColor:"#E2E8F0"}} accessibilityRole="progressbar"
      accessibilityLabel="Tiến độ xem mô phỏng" accessibilityValue={{min:1,max:plan.steps.length,now:stepIndex+1}}>
      <View style={{height:4,backgroundColor:"#1E3A8A",width:((stepIndex+1)*100/plan.steps.length+"%") as `${number}%`}}/>
    </View>}
    {content}
  </SafeAreaView> : content;
}

// The renderer uses a 480 px raster width. Fit it uniformly inside the measured safe space.
export function fitFullscreen(width: number, height: number, camera: Camera) {
  if (width <= 0 || height <= 0) return {width: 0, rasterHeight: 330};
  const rasterHeight = Math.max(160, Math.min(camera === "rear" ? 480 : 900, Math.floor(480 * height / width)));
  return {width: Math.min(width, height * 480 / rasterHeight), rasterHeight};
}

const planStyles = StyleSheet.create({
  viewport: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", overflow: "hidden", backgroundColor: "#0F172A" },
  toolbar: { flexDirection:"row", alignItems:"center", justifyContent:"space-between", gap:4, paddingHorizontal:4 },
  cameraGroups: { gap: driverTheme.spacing.sm },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  metric: { flexGrow: 1, flexBasis: 112, padding: 8, borderRadius: 10, backgroundColor: driverTheme.colors.neutralSurface, gap: 2 },
  stepNav: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  stepTitle: { flex: 1, minWidth: 0, textAlign: "center" },
  search: { flexWrap: "nowrap" },
  searchInput: { flex: 1, minWidth: 0 },
  legend: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 4,
    borderRadius: 8, padding: 7, backgroundColor: "#0F172A" },
  legendText: { ...driverTheme.type.label, color: "#C5D6F1" },
  highlight: { ...driverTheme.type.label, color: "#FEF08A" },
});

function BalanceSummary({ balance }: { balance?: WeightBalance | null }) {
  const labels = { EMPTY: "Khoang trống", BALANCED: "Cân bằng", MODERATE: "Lệch vừa", IMBALANCED: "Lệch nhiều" };
  const metric = (value: number | null, unit: string) => value === null ? "Chưa có dữ liệu" :
    value.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " " + unit;
  return <Card>
    <Text accessibilityRole="header" style={styles.heading}>Cân bằng tải theo kế hoạch</Text>
    {balance ? <>
      <View style={[planStyles.metric, {
        backgroundColor: balance.status === "BALANCED" ? driverTheme.colors.successSurface :
          balance.status === "IMBALANCED" ? driverTheme.colors.dangerSurface :
            balance.status === "MODERATE" ? driverTheme.colors.warningSurface : driverTheme.colors.neutralSurface,
        flexBasis: "auto",
      }]}><Text style={styles.body}>{labels[balance.status]}</Text></View>
      <View style={planStyles.metrics}>
        {([
          ["Trọng tâm X", balance.cgXMm, "mm"],
          ["Trọng tâm Y", balance.cgYMm, "mm"],
          ["Lệch ngang", balance.lateralImbalancePercent, "%"],
          ["Lệch dọc", balance.longitudinalImbalancePercent, "%"],
          ["Tổng tải hàng", balance.totalWeightKg, "kg"],
        ] as const).map(([label, value, unit]) => <View key={label} style={planStyles.metric}>
          <Text style={styles.meta}>{label}</Text>
          <Text style={styles.body}>{metric(value, unit)}</Text>
        </View>)}
      </View>
    </> : <Text style={styles.meta}>Chưa có dữ liệu cân bằng tải cho bước này.</Text>}
  </Card>;
}

function Sequence({ plan, action, onOpen, parcelCode, live }: {
  live: boolean;
  plan: LoadingPlan; parcelCode: (id: string) => string; action: "LOAD" | "UNLOAD"; onOpen: (id: string) => void;
}) {
  const sequence = sequenceFor(plan, action, live);
  return <>
    <Text accessibilityRole="header" style={styles.heading}>{action === "LOAD" ? "Trình tự xếp hàng" : "Trình tự dỡ hàng"}</Text>
    <Text style={styles.meta}>Các bước theo kế hoạch. Trạng thái hàng thực tế xem trong màn thực thi.</Text>
    {!sequence.length && <Text style={styles.body}>Chưa có dữ liệu trình tự.</Text>}
    {sequence.map(({ step, number, tasks }) => {
      const groups: { stopId: string; stop: string; packageIds: string[] }[] = [];
      for (const task of tasks) {
        const group = groups.at(-1);
        if (group?.stopId === task.stopId) group.packageIds.push(task.packageId);
        else groups.push({ stopId: task.stopId, stop: task.stop, packageIds: [task.packageId] });
      }
      const remaining = step.placements.map(box => box.packageId);
      return <Card key={step.id}>
        <Text style={styles.heading}>Bước {number} · {action === "LOAD" ? "Xếp hàng" : "Dỡ hàng"}</Text>
        {!tasks.length && <Text style={styles.body}>Không đủ dữ liệu công bố để hướng dẫn thứ tự dỡ.</Text>}
        {groups.map(group => <View key={group.packageIds[0]}>
          <Text style={styles.body}>{group.stop}</Text>
          <Text style={styles.body}>{action === "LOAD" ? "Kiện cần xếp" : "Kiện cần dỡ"} · {group.packageIds.map(parcelCode).join(", ")}</Text>
        </View>)}
        {action === "UNLOAD" && <Text style={styles.meta}>Còn lại sau bước · {remaining.length} kiện</Text>}
        <Action label={"Xem bố trí sau " + step.id} onPress={() => onOpen(step.id)} />
      </Card>;
    })}
  </>;
}
