import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { useContext, useCallback, useEffect, useRef, useState } from "react";
import { Alert, BackHandler, Keyboard, TextInput, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { ShopFixtureError, fixtureErrorText } from "../fixture-repository";
import type { ShopFixtureReceipt, ShopFixtureSession } from "../fixture-repository";
import { summarizePackages } from "../read-model";
import { useShopFixture } from "../shop-session";
import { ShopButton, ShopCard, ShopHeader, ShopReference, ShopRoute, styles } from "../shop-ui";
import { StitchIcon } from "../../../shared/components/StitchIcon";
import { blankLine, normalizeManifest, sampleLines, setDraftLine, validAddress } from "./draft";
import type { ShopDraft } from "./draft";
import { editCatalog, pairStillValid, selectHubPair, validateDraft } from "./hub-fixture";
import { useOrderRead } from "../order-management/use-order-read";
import type { Pins, Side } from "./shop-location";
import type { Place } from "./place-picker";
import { AddressStep, HubStep, PackageStep, ReviewStep } from "./wizard-steps";

const steps = ["ADDRESS", "HUBS", "PACKAGES", "REVIEW"] as const;
type Step = typeof steps[number];
type EditableStep = Exclude<Step, "REVIEW">;
const names: Record<Step, string> = { ADDRESS: "Địa chỉ", HUBS: "Chọn Hub", PACKAGES: "Kiện hàng", REVIEW: "Xác nhận" };
type Failure = "VALIDATION_ERROR" | "HUB_PAIR_STALE" | "REJECTED" | "SENT_UNCERTAIN";
type Submission =
  | { state: "IDLE" | "SUBMITTING" | Failure }
  | { state: "CONFIRMED"; receipt: ShopFixtureReceipt };

export default function CreateOrderScreen() {
  const { state } = useShopFixture();
  return state.phase === "ACTIVE" ? <Wizard key={JSON.stringify([state.session.member.userId, state.session.member.shop.id, state.session.expiresAt])} session={state.session} /> : null;
}

export function Wizard({ session, initial, close }: { session: ShopFixtureSession; initial?: ShopDraft; close?: () => void }) {
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const wrapSteps = width / fontScale < 320;
  const { repository, expire } = useShopFixture();
  const [draft, setDraft] = useState(() => initial ?? repository.createDraft(session));
  // Pins belong only to this Wizard. Never include them in a saved draft or command.
  const [pins, setPins] = useState<Pins>({});
  function onPin(side: Side, point?: Place) {
    if (draft.editing) return;
    setPins(current => ({ ...current, [side]: point }));
    setDraft(current => ({ ...current, selection: undefined }));
  }
  const [catalog, setCatalog] = useState(() => editCatalog(repository.hubCatalog(session), initial?.editing));
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [step, setStep] = useState<Step>("ADDRESS");
  const [returnToReview, setReturnToReview] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [submission, setSubmission] = useState<Submission>({ state: "IDLE" });
  const [notice, setNotice] = useState<string>();
  const lineSequence = useRef(0);
  const sending = useRef(false);
  const mounted = useRef(true);
  const pending = useRef<{ id: string; draft: ShopDraft } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const manifest = normalizeManifest(draft.lines);
  const hubValid = pairStillValid(draft, manifest, catalog);
  const locked = submission.state === "SUBMITTING" || submission.state === "SENT_UNCERTAIN";
  const position = steps.indexOf(step);

  const beginAgain = useCallback(() => {
    try {
      setDraft(repository.createDraft(session));
      setPins({});
      setStep("ADDRESS");
      setReturnToReview(false);
      setShowErrors(false);
      setSubmission({ state: "IDLE" });
      setNotice(undefined);
      pending.current = null;
    } catch {
      expire(session);
    }
  }, [expire, repository, session]);

  const back = useCallback(() => {
    if (locked) return;
    if (submission.state === "CONFIRMED") { router.navigate("/shop"); return; }
    setShowErrors(false);
    if (returnToReview && !("error" in validateDraft(draft, catalog))) {
      setReturnToReview(false);
      setStep("REVIEW");
    } else if (position > 0) {
      setStep(steps[position - 1]);
    } else if (draft.sender.address || draft.buyer.address || draft.lines.length) {
      Alert.alert("Thoát bản nháp?", "Bạn có thể tiếp tục chỉnh sửa hoặc bỏ bản nháp.",
        [{ text: "Tiếp tục", style: "cancel" }, {
          text: "Bỏ bản nháp", style: "destructive", onPress: () => { if (close) close(); else { beginAgain(); router.navigate("/shop"); } },
        }]);
    } else router.navigate("/shop");
  }, [beginAgain, catalog, close, draft, locked, position, returnToReview, router, submission.state]);

  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => subscription.remove();
  }, [back]));

  function move(next: Step) {
    setStep(next);
    setShowErrors(false);
  }

  function edit(next: EditableStep) {
    setReturnToReview(true);
    setNotice(undefined);
    setSubmission({ state: "IDLE" });
    move(next);
  }

  function next() {
    if (step === "ADDRESS" && (!validAddress(draft.sender) || !validAddress(draft.buyer))) {
      setShowErrors(true);
      return;
    }
    if (step === "HUBS" && !hubValid) return;
    if (step === "PACKAGES" && (!manifest || (repository.live && draft.lines.some(line => !line.packageType?.trim())))) { setShowErrors(true); return; }
    if (step === "PACKAGES" && !hubValid) {
      setNotice("Cặp Hub đã chọn không còn phù hợp sau khi khai kiện. Chọn lại cặp Hub.");
      move("HUBS");
      return;
    }
    if (returnToReview && !("error" in validateDraft(draft, catalog))) {
      setReturnToReview(false);
      setNotice(undefined);
      move("REVIEW");
    } else if (step !== "REVIEW") {
      if (step !== "ADDRESS" || hubValid) setNotice(undefined);
      move(steps[position + 1]);
    }
  }

  async function refreshCatalog() {
    if (catalogLoading) return;
    setCatalogLoading(true);
    try {
      const current = repository.refreshCatalog ? await repository.refreshCatalog(session) : repository.hubCatalog(session);
      if (mounted.current) { setCatalog(editCatalog(current, initial?.editing)); setNotice(undefined); }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ShopFixtureError && error.code === "SESSION_EXPIRED") expire(session);
      else setNotice("Chưa thể tải danh mục kho. Vui lòng thử lại.");
    } finally {
      if (mounted.current) setCatalogLoading(false);
    }
  }

  async function send(exactRetry: boolean) {
    if (sending.current || step !== "REVIEW") return;
    if (!exactRetry) {
      const checked = validateDraft(draft, catalog);
      if ("error" in checked) { setSubmission({ state: checked.error }); return; }
      pending.current = { id: draft.draftId + ":submit", draft };
    }
    const request = pending.current;
    if (!request) return;
    sending.current = true;
    setSubmission({ state: "SUBMITTING" });
    try {
      const receipt = await repository.submitDraft(session, request.id, request.draft);
      if (!mounted.current) return;
      if (receipt.shopId !== session.member.shop.id || receipt.draftId !== request.draft.draftId
        || receipt.submissionId !== request.id || receipt.order.shopId !== receipt.shopId || !receipt.order.id) {
        setSubmission({ state: "REJECTED" });
        return;
      }
      if (initial?.editing && close) {
        if (receipt.order.id !== initial.editing.id || receipt.order.number !== initial.editing.number) {
          setSubmission({ state: "REJECTED" });
          return;
        }
        close();
        return;
      }
      setSubmission({ state: "CONFIRMED", receipt });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ShopFixtureError) {
        if (error.code === "SESSION_EXPIRED") { expire(session); return; }
        if (initial && (error.code === "NO_SHOP_ACCESS" || error.code === "ORDER_NOT_FOUND")) { close?.(); return; }
        if (error.code === "SENT_UNCERTAIN" || error.code === "HUB_PAIR_STALE" || error.code === "VALIDATION_ERROR") {
          setSubmission({ state: error.code });
          if (error.code === "HUB_PAIR_STALE") refreshCatalog();
          return;
        }
      }
      setSubmission({ state: "REJECTED" });
    } finally {
      sending.current = false;
    }
  }

  const failed = submission.state === "VALIDATION_ERROR" || submission.state === "HUB_PAIR_STALE"
    || submission.state === "REJECTED" || submission.state === "SENT_UNCERTAIN" ? submission.state : undefined;
  const { colors } = driverTheme;
  const confirmed = submission.state === "CONFIRMED" ? submission.receipt : undefined;

  const insets = useContext(SafeAreaInsetsContext);
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const revealField = useCallback(() => {
    if (Platform.OS !== "android" || !Keyboard.isVisible()) return;
    const field = TextInput.State.currentlyFocusedInput();
    const view = scroll.current;
    if (!field || !view) return;
    view.getNativeScrollRef()?.measureInWindow((_, top, _width, height) => {
      field.measureInWindow((_x, y, _w, h) => {
        if (!height || !h || scroll.current !== view || field !== TextInput.State.currentlyFocusedInput()) return;
        const bottom = Math.min(top + height, Keyboard.metrics()?.screenY ?? Infinity);
        const delta = y < top ? y - top - 8 : Math.max(0, y + h + 12 - bottom);
        if (delta) view.scrollTo({ y: Math.max(0, offset.current + delta), animated: false });
      });
    });
  }, []);
  useEffect(() => {
    const listener = Keyboard.addListener("keyboardDidShow", revealField);
    return () => listener.remove();
  }, [revealField]);

  return <KeyboardAvoidingView style={styles.screen} behavior="padding"
    keyboardVerticalOffset={Platform.OS === "android" ? insets?.top ?? 0 : 0}>
    <ShopHeader title={initial?.editing ? "Bổ sung · " + initial.editing.number : confirmed ? "Đã gửi yêu cầu vận chuyển" : step === "REVIEW" ? "Xem lại yêu cầu" : "Tạo yêu cầu vận chuyển"}
      onBack={locked ? undefined : back} />
    <ScrollView ref={scroll} onLayout={revealField} onFocus={revealField} scrollEventThrottle={16}
      onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }} key={confirmed ? "receipt" : step} style={styles.screen}
      contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {!repository.live && <Text style={styles.badge}>FIXTURE QA</Text>}
      {confirmed ? <Receipt receipt={confirmed} live={repository.live} onRestart={beginAgain}
        onOpenOrder={orderId => router.push({ pathname: "/shop/orders/[orderId]", params: { orderId } })} /> : <>
        <Text style={styles.meta}>Bước {position + 1}/4 · {names[step]}</Text>
        <View style={[local.stepper, wrapSteps && local.stepperWrapped]}>
          {steps.map((value, index) => <View key={value} style={[local.stepItem, wrapSteps && local.stepItemWrapped]}>
            <View style={[local.stepDot, index <= position && local.stepOn]}>
              {index < position ? <StitchIcon name="check" size={14} color={colors.surface} /> :
                <Text style={[styles.meta, index === position && local.stepOnText]}>{index + 1}</Text>}
            </View>
            <Text style={[local.stepLabel, index === position && local.stepActive]}
              accessibilityState={{ selected: value === step }}>{names[value]}</Text>
          </View>)}
        </View>
        {initial?.editing?.note && <Text style={styles.body}>{initial.editing.note}</Text>}
        {notice && <ScreenMessage message={notice} />}
        {failed && <ScreenMessage message={initial && failed === "REJECTED"
          ? "Đơn đã thay đổi hoặc không còn cho phép sửa. Tải lại đơn để kiểm tra trạng thái trước khi gửi tiếp."
          : fixtureErrorText[failed]} />}
        {initial && (failed === "REJECTED" || failed === "SENT_UNCERTAIN") && close &&
          <ShopButton label="Quay lại kiểm tra đơn" onPress={close} />}
        {step === "ADDRESS" && <AddressStep pins={pins} onPin={onPin} landmarks={!!repository.geocode} draft={draft} live={repository.live} showErrors={showErrors}
          onChange={(side, address) => {
            if (draft[side].address !== address.address) onPin(side);
            setDraft(previous => ({ ...previous, [side]: address }));
          }} />}
        {step === "HUBS" && <HubStep pins={pins} onPin={onPin}
          lookup={repository.geocode && (address => repository.geocode!(session, address))}
          draft={draft} manifest={manifest} usable={hubValid && !catalogLoading} catalog={catalog} loading={catalogLoading}
          onEdit={() => move("ADDRESS")} onRetry={refreshCatalog}
          onSelect={pair => { setNotice(undefined); setDraft(previous => ({ ...previous, selection: selectHubPair(previous, pair, catalog) })); }} />}
        {step === "PACKAGES" && <PackageStep live={repository.live} lines={draft.lines} manifest={manifest} showErrors={showErrors}
          onChange={line => setDraft(previous => ({ ...previous, lines: setDraftLine(previous.lines, line) }))}
          onRemove={id => setDraft(previous => ({ ...previous, lines: previous.lines.filter(line => line.id !== id) }))}
          onAdd={() => {
            const line = blankLine(draft.draftId + "-LINE-" + ++lineSequence.current);
            setDraft(previous => ({ ...previous, lines: [...previous.lines, line] }));
          }}
          onSamples={repository.live ? undefined : () => {
            const lines = sampleLines.map(line => ({ ...line, id: draft.draftId + "-LINE-" + ++lineSequence.current }));
            setDraft(previous => ({ ...previous, lines }));
          }} />}
        {step === "REVIEW" && <ReviewStep catalog={catalog} draft={draft} manifest={manifest} locked={locked} onEdit={edit} />}
      </>}
    </ScrollView>
    <View style={[local.footer, { backgroundColor: colors.surface }]}>
      {confirmed ? <ShopButton label="Về trang chủ" onPress={() => router.navigate("/shop")} primary /> : <>
        {step !== "REVIEW" ? <ShopButton label="Tiếp tục" onPress={next} disabled={step === "HUBS" && (!hubValid || catalogLoading)} primary />
          : failed === "HUB_PAIR_STALE" ? <ShopButton label="Chọn lại cặp Hub" onPress={() => edit("HUBS")} primary />
          : <ShopButton label={submission.state === "SUBMITTING" ? "Đang gửi…" : submission.state === "SENT_UNCERTAIN"
            ? "Kiểm tra lại cùng mã gửi" : initial ? "Gửi lại yêu cầu" : "Gửi yêu cầu vận chuyển"}
            onPress={() => void send(submission.state === "SENT_UNCERTAIN")}
            disabled={submission.state === "SUBMITTING"} primary />}
      </>}
    </View>
  </KeyboardAvoidingView>;
}

function Receipt({ receipt, live, onRestart, onOpenOrder }: {
  receipt: ShopFixtureReceipt; live?: boolean; onRestart: () => void; onOpenOrder: (orderId: string) => void;
}) {
  const { order } = receipt;
  const { repository } = useShopFixture();
  const load = useCallback((session: ShopFixtureSession) => repository.orderDetail(session, order.id), [repository, order.id]);
  const { outcome } = useOrderRead(order.id, load, 15000, !live);
  const latest = outcome && "data" in outcome ? outcome.data.live?.label : undefined;
  const totals = summarizePackages(order.packages);
  return <>
    <View style={local.receiptHero}>
      <View style={local.receiptMark}><StitchIcon name="check" size={29} color={driverTheme.colors.success} /></View>
      <ShopReference code={order.number ?? order.id} />
      <Text style={styles.badge}>{live ? latest ?? "Đã gửi yêu cầu" : order.live?.label ?? "Chờ duyệt"}</Text>
    </View>
    <ShopCard>
      <ShopRoute source={order.source.name} destination={order.destination.name} />
      <Text style={styles.body}>{totals.quantity} kiện · {totals.weightKg} kg</Text>
      <Text style={styles.meta}>{live ? "Mở chi tiết đơn để theo dõi tiến độ." : "Yêu cầu mẫu đã được lưu. Kho nguồn chưa tiếp nhận và đơn chưa được phân chuyến."}</Text>
    </ShopCard>
    <ShopButton label="Xem chi tiết đơn" onPress={() => onOpenOrder(order.id)} primary />
    <ShopButton label="Tạo yêu cầu mới" onPress={onRestart} />
  </>;
}

const local = StyleSheet.create({
  stepper: { flexDirection: "row", backgroundColor: "#F2F3FF", borderRadius: driverTheme.radius.control, padding: 8, gap: 4 },
  stepperWrapped: { flexWrap: "wrap", justifyContent: "space-between", rowGap: 8 },
  stepItem: { flex: 1, minWidth: 0, alignItems: "center", gap: 4 },
  stepItemWrapped: { flex: 0, width: "48%", flexDirection: "row", gap: 8, paddingHorizontal: 4 },
  stepDot: { minWidth: 24, minHeight: 24, paddingHorizontal: 4, alignItems: "center", justifyContent: "center",
    borderRadius: 24, backgroundColor: "#DAE2FD" },
  stepOn: { backgroundColor: driverTheme.colors.primary },
  stepOnText: { color: driverTheme.colors.surface },
  stepLabel: { ...driverTheme.type.label, flexShrink: 1, textAlign: "center", color: driverTheme.colors.textMuted },
  stepActive: { color: driverTheme.colors.primary, fontWeight: "700" },
  receiptHero: { alignItems: "center", paddingVertical: 12, gap: 8 },
  receiptMark: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center",
    backgroundColor: driverTheme.colors.successSurface },
  footer: { gap: driverTheme.spacing.sm,
    paddingHorizontal: driverTheme.spacing.md, paddingVertical: driverTheme.spacing.sm,
    borderTopWidth: 1, borderColor: driverTheme.colors.border },
});
