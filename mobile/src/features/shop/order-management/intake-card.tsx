import { useRef, useState } from "react";
import { Text } from "react-native";
import { randomUUID } from "expo-crypto";
import { intakeLabels, type IntakeCommand, type IntakeDecision, type ShopIntake } from "../../hub-live/shop-intake";
import { ShopFixtureError, fixtureErrorText, type ShopFixtureSession } from "../fixture-repository";
import { useShopFixture } from "../shop-session";
import { ShopButton, ShopCard, styles } from "../shop-ui";

const money = (amount: string | number | null) => amount == null ? "Chưa có báo giá"
  : String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + " ₫";
type Props = {
  session: ShopFixtureSession; orderId: string; version: number; review: ShopIntake;
  busy: boolean; setBusy: (value: boolean) => void; stale: boolean; outdated: boolean; reload: () => void; createOrder: () => void;
};
type Selection = { session: ShopFixtureSession; stamp: string; input: IntakeCommand; key: string };

export function IntakeCard({ session, orderId, version, review, busy, setBusy, outdated, stale, reload, createOrder }: Props) {
  const { repository, expire } = useShopFixture();
  const [selection, select] = useState<Selection>();
  const [denied, deny] = useState<ShopFixtureSession>();
  const [notice, notify] = useState<{ session: ShopFixtureSession; message: string }>();
  const sending = useRef(false);
  const stamp = JSON.stringify([orderId, version, review]);
  const current = selection?.session === session ? selection : undefined;
  const changed = current && current.stamp !== stamp;
  const choice = changed ? undefined : current;
  const { state, amount, declared, received, missing, extra, damaged, damage, actions } = review;
  const final = state === "AWAITING_FINAL_CUSTOMER";
  const labels = {
    ACCEPT: final ? "Đồng ý vận chuyển sau bổ sung" : "Đồng ý vận chuyển số kiện thực nhận",
    ACCEPT_REMAINING: "Đồng ý gửi các kiện còn lại",
    SUPPLEMENT: "Bổ sung kiện còn thiếu", CANCEL: missing.length ? "Hủy để tạo đơn mới" : "Hủy đơn",
  };
  function choose(decision: IntakeDecision) {
    if (busy || outdated || !actions.includes(decision)) return;
    let input: IntakeCommand;
    if (decision === "ACCEPT" || decision === "ACCEPT_REMAINING") {
      if (amount === null) return;
      input = { version, decision, acceptedAmountVnd: amount };
    } else input = { version, decision };
    notify(undefined);
    select({ session, input, stamp, key: randomUUID() });
  }
  async function send() {
    if (!choice || !repository.decideIntake || sending.current || busy || outdated ||
        !actions.includes(choice.input.decision)) return;
    sending.current = true;
    setBusy(true);
    notify(undefined);
    try {
      await repository.decideIntake(session, orderId, choice.input, choice.key, review.receipt);
      select(undefined);
    } catch (error) {
      const code = error instanceof ShopFixtureError ? error.code : "SENT_UNCERTAIN";
      if (code === "SESSION_EXPIRED") { expire(session); return; }
      if (code === "NO_SHOP_ACCESS" || code === "ORDER_NOT_FOUND") deny(session);
      if (code !== "SENT_UNCERTAIN") select(undefined);
      notify({ session, message: code === "INTAKE_CONFLICT" ? fixtureErrorText.INTAKE_CONFLICT :
        code === "SENT_UNCERTAIN" ? "Chưa rõ kết quả. Nếu đơn chưa đổi, bạn có thể gửi lại cùng quyết định." :
        code === "NO_SHOP_ACCESS" || code === "ORDER_NOT_FOUND" ? fixtureErrorText.ORDER_NOT_FOUND :
        "Không thể gửi quyết định. Hãy kiểm tra lại thông tin đơn." });
    } finally {
      sending.current = false;
      setBusy(false);
      reload();
    }
  }

  if (denied === session) return <ShopCard><Text style={styles.body}>{fixtureErrorText.ORDER_NOT_FOUND}</Text></ShopCard>;
  return <ShopCard>
    <Text accessibilityRole="header" style={styles.heading}>Đối soát tại kho nguồn</Text>
    {state === "ACCEPTED" && <Text style={styles.body}>{intakeLabels[state]}</Text>}
    <Text style={styles.body}>Đã khai {declared} kiện · Kho thực nhận {received} kiện</Text>
    {!!missing.length && <Text style={styles.body}>Kho nhận thiếu {missing.length} kiện</Text>}
    {!!extra.length && <Text style={styles.body}>Kho nhận dư {extra.length} kiện</Text>}
    {!!damaged && <Text style={styles.body}>Kiện hỏng: {damaged}</Text>}
    {damage && state !== "CANCELLED" && <Text style={styles.body}>
      {damage.shippable > 0 ? `${damage.shippable} kiện đủ điều kiện vận chuyển. Cước chỉ tính trên các kiện này.` : "Đơn không còn kiện đủ điều kiện vận chuyển."}
      {state === "ACCEPTED" ? " Liên hệ kho nguồn để nhận lại kiện hỏng." : ""}
    </Text>}
    {state === "AWAITING_SUPPLEMENT" && <Text style={styles.body}>Tiến độ nhận bổ sung: {received}/{declared} kiện. Vui lòng bàn giao số còn thiếu cho kho.</Text>}
    {state === "CANCELLED" && review.held > 0 && <Text style={styles.body}>Còn {review.held} kiện chờ bạn nhận lại tại kho.</Text>}
    {missing.length > 0 && state === "CANCELLED" && <ShopButton label="Tạo đơn mới" onPress={createOrder} />}
    {missing.length > 0 && state !== "CANCELLED" && <Text style={styles.body}>Kho giữ hàng đến khi đủ kiện để gửi chung. Nếu muốn gửi số kiện đã giao, hãy hủy và tạo đơn mới.</Text>}
    <Text style={styles.meta}>Cước trước đối soát: {money(review.prior)} · Phiên bản đơn {version}</Text>
    {amount !== null && (!missing.length || state === "ACCEPTED") && <Text style={styles.heading}>{state === "ACCEPTED" ? "Cước khi đối soát" :
      state === "CANCELLED" ? "Cước đã đề xuất" : final ? "Cước đề xuất sau bổ sung" : "Tổng cước mới"}: {money(amount)}</Text>}
    {changed && <Text accessibilityRole="alert" style={styles.body}>Thông tin đã thay đổi. Vui lòng xem lại và chọn lại.</Text>}
    {notice?.session === session && <Text accessibilityRole="alert" style={styles.body}>{notice.message}</Text>}
    {stale && !busy && <>
      <Text style={styles.body}>Chưa tải được thay đổi mới nhất. Đang hiển thị lần tải trước.</Text>
      <ShopButton label="Tải lại đối soát" onPress={reload} />
    </>}
    {repository.decideIntake && !choice && actions.map(action =>
      <ShopButton key={action} label={labels[action]} disabled={busy || outdated} primary={action === "ACCEPT" || action === "ACCEPT_REMAINING"}
        onPress={() => choose(action)} />)}
    {choice && <>
      <Text style={styles.body}>{choice.input.decision === "ACCEPT" || choice.input.decision === "ACCEPT_REMAINING"
        ? `Vận chuyển ${choice.input.decision === "ACCEPT_REMAINING" ? damage?.shippable : received} kiện với tổng cước ${money(choice.input.acceptedAmountVnd)}?`
        : choice.input.decision === "SUPPLEMENT" ? `Chờ bổ sung ${missing.length} kiện rồi gửi chung một đợt?`
        : missing.length ? "Hủy đơn này để tạo đơn mới? Kho sẽ xác nhận bàn giao lại các kiện đã nhận."
        : `Hủy đơn đã nhận ${received} kiện tại kho?${amount === null ? "" : " Cước đề xuất: " + money(amount) + "."}`}</Text>
      <ShopButton primary label={busy ? "Đang gửi…" : choice.input.decision === "CANCEL" ? "Xác nhận hủy đơn" : "Xác nhận quyết định"}
        disabled={busy || outdated} onPress={() => void send()} />
      <ShopButton label="Quay lại lựa chọn" disabled={busy} onPress={() => { select(undefined); notify(undefined); }} />
    </>}
  </ShopCard>;
}
