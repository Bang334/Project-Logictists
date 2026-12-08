import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, BackHandler, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { ScreenMessage } from "../../../shared/components/ScreenMessage";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { ShopFixtureError, fixtureErrorText } from "../fixture-repository";
import type { ShopFixtureReceipt, ShopFixtureSession } from "../fixture-repository";
import { summarizePackages } from "../read-model";
import { useShopFixture } from "../shop-session";
import { ShopButton, ShopCard, styles } from "../shop-ui";
import { blankLine, normalizeManifest, sampleLines, serviceMinutes, setDraftLine, validAddress } from "./draft";
import type { ShopDraft } from "./draft";
import { pairStillValid, recommendForDraft, selectHubPair, validateDraft } from "./hub-fixture";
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
  return state.phase === "ACTIVE" ? <Wizard key={state.session.member.userId} session={state.session} /> : null;
}

function Wizard({ session }: { session: ShopFixtureSession }) {
  const router = useRouter();
  const { repository, expire } = useShopFixture();
  const [draft, setDraft] = useState(() => repository.createDraft(session));
  const [catalog, setCatalog] = useState(() => repository.hubCatalog(session));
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
  const result = recommendForDraft(draft, manifest, catalog);
  const hubValid = pairStillValid(draft, manifest, catalog);
  const locked = submission.state === "SUBMITTING" || submission.state === "SENT_UNCERTAIN";
  const position = steps.indexOf(step);

  const beginAgain = useCallback(() => {
    try {
      setDraft(repository.createDraft(session));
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
      Alert.alert("Thoát bản nháp?", "Bạn có thể tiếp tục chỉnh sửa hoặc bỏ bản nháp mẫu.",
        [{ text: "Tiếp tục", style: "cancel" }, {
          text: "Bỏ bản nháp", style: "destructive", onPress: () => { beginAgain(); router.navigate("/shop"); },
        }]);
    } else router.navigate("/shop");
  }, [beginAgain, catalog, draft, locked, position, returnToReview, router, submission.state]);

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
    if (step === "ADDRESS" && (!validAddress(draft.sender) || !validAddress(draft.buyer) ||
      (repository.live && (serviceMinutes(draft.pickupMinutes) === undefined || serviceMinutes(draft.deliveryMinutes) === undefined)))) {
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
      if (mounted.current) { setCatalog(current); setNotice(undefined); }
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
      setSubmission({ state: "CONFIRMED", receipt });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ShopFixtureError) {
        if (error.code === "SESSION_EXPIRED") { expire(session); return; }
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

  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <ScrollView key={confirmed ? "receipt" : step} style={styles.screen}
      contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        {!repository.live && <Text style={styles.badge}>FIXTURE QA</Text>}
        <Text accessibilityRole="header" style={styles.title}>{confirmed ? "Đã gửi yêu cầu vận chuyển" : "Tạo yêu cầu vận chuyển"}</Text>
      </View>
      {confirmed ? <Receipt receipt={confirmed} live={repository.live} onRestart={beginAgain}
        onOpenOrder={orderId => router.push({ pathname: "/shop/orders/[orderId]", params: { orderId } })} /> : <>
        <Text style={styles.meta}>Bước {position + 1}/4 · {names[step]}</Text>
        <View style={local.stepper}>
          {steps.map((value, index) => <Text key={value} style={[local.stepLabel, index <= position && local.stepActive]}
            accessibilityState={{ selected: value === step }}>{index + 1}. {names[value]}</Text>)}
        </View>
        {notice && <ScreenMessage message={notice} />}
        {failed && <ScreenMessage message={fixtureErrorText[failed]} />}
        {step === "ADDRESS" && <AddressStep draft={draft} live={repository.live} showErrors={showErrors}
          onServiceChange={(field, value) => setDraft(previous => ({ ...previous, [field]: value }))}
          onChange={(side, address) => setDraft(previous => ({ ...previous, [side]: address }))} />}
        {step === "HUBS" && <HubStep draft={draft} result={result} usable={hubValid && !catalogLoading} catalog={catalog} loading={catalogLoading}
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
        <ShopButton label="Quay lại" onPress={back} disabled={locked} />
        {step !== "REVIEW" ? <ShopButton label="Tiếp tục" onPress={next} disabled={step === "HUBS" && (!hubValid || catalogLoading)} primary />
          : failed === "HUB_PAIR_STALE" ? <ShopButton label="Chọn lại cặp Hub" onPress={() => edit("HUBS")} primary />
          : <ShopButton label={submission.state === "SUBMITTING" ? "Đang gửi…" : submission.state === "SENT_UNCERTAIN"
            ? "Kiểm tra lại cùng mã gửi" : "Gửi yêu cầu vận chuyển"}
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
  const totals = summarizePackages(order.packages);
  return <>
    <ShopCard>
      <Text accessibilityRole="header" style={styles.heading}>{order.number ?? order.id}</Text>
      <Text style={styles.badge}>Chờ duyệt</Text>
      <Text style={styles.body}>{order.source.name} → {order.destination.name}</Text>
      <Text style={styles.body}>{totals.quantity} kiện</Text>
      <Text style={styles.meta}>{live ? "Yêu cầu đã được gửi để điều phối duyệt." : "Yêu cầu mẫu đã được lưu. Kho nguồn chưa tiếp nhận và đơn chưa được phân chuyến."}</Text>
    </ShopCard>
    <ShopButton label="Xem chi tiết đơn" onPress={() => onOpenOrder(order.id)} primary />
    <ShopButton label="Tạo yêu cầu mới" onPress={onRestart} />
  </>;
}

const local = StyleSheet.create({
  stepper: { flexDirection: "row", flexWrap: "wrap", gap: driverTheme.spacing.xs },
  stepLabel: { ...driverTheme.type.label, flexGrow: 1, color: driverTheme.colors.textMuted,
    padding: driverTheme.spacing.xs, borderBottomWidth: 2, borderColor: driverTheme.colors.border },
  stepActive: { color: driverTheme.colors.primary, borderColor: driverTheme.colors.focus, fontWeight: "700" },
  footer: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: driverTheme.spacing.sm,
    paddingHorizontal: driverTheme.spacing.md, paddingVertical: driverTheme.spacing.sm,
    borderTopWidth: 1, borderColor: driverTheme.colors.border },
});
