import { useState } from "react";
import { Sheet } from "../../driver-v2/compact";
import { ShopButton, styles } from "../shop-ui";
import { Text } from "react-native";
import type { freight } from "../../hub-live/shop";
import { formatOrderTime } from "./order-format";

const amount = (value: number) => value.toLocaleString("vi-VN") + " ₫";

export function FreightSummary({ data }: { data: ReturnType<typeof freight> }) {
  const [open,setOpen] = useState(false);
  const { hubEstimatedAmountVnd: estimate, hubAutomaticFreight: automatic, hubFinalAmountVnd: final,
    hubPaidAt: paidAt, hubPaidAmountVnd: paid } = data;
  if (estimate == null && final == null && paidAt == null && paid == null) return null;
  const difference = final != null && estimate != null ? final - estimate : undefined;
  const adjustment = difference === undefined ? undefined : difference === 0 ? "Không đổi so với dự kiến"
    : (difference > 0 ? "Tăng " : "Giảm ") + amount(Math.abs(difference)) + " so với dự kiến";
  const paidLabel = paidAt != null ? "Đã thanh toán" + (paid != null ? " · " + amount(paid) : " · Chưa có số tiền thu")
    : paidAt === null && paid == null ? "Chưa thanh toán" : "Chưa có thông tin thanh toán";
  return <>
    {estimate != null && <Text style={styles.heading}>Tổng cước dự kiến · {amount(estimate)}</Text>}
    {automatic === true && <Text style={styles.meta}>Tính theo biểu cước tuyến</Text>}
    {final != null && <Text style={styles.heading}>Cước chính thức tại kho · {amount(final)}</Text>}
    {adjustment && <Text style={styles.body}>Chênh lệch · {adjustment}</Text>}
    <Text style={styles.body}>{paidLabel}</Text>
    {final != null && paidAt === null && paid == null &&
      <Text style={styles.meta}>Thanh toán trực tiếp tại kho. Nhân viên kho sẽ ghi nhận khoản thu.</Text>}
    {paidAt != null && <Text style={styles.meta}>Thời gian thu tiền · {formatOrderTime(paidAt)}</Text>}
    <ShopButton label="Chi tiết cước và thanh toán" onPress={() => setOpen(true)} />
    {open && <Sheet title="Đối chiếu thanh toán tại kho" close={() => setOpen(false)}>
      {([["Dự kiến",estimate],["Cước chính thức",final],["Đã thu",paidAt ? paid : undefined]] as const).map(([title,value]) =>
        <Text key={title} style={styles.body}>{title} · {value == null ? "Chưa ghi nhận" : amount(value)}</Text>)}
      {adjustment && <Text style={styles.meta}>Chênh lệch · {adjustment}</Text>}
      <Text style={styles.meta}>{paidAt ? "Kho ghi nhận lúc "+formatOrderTime(paidAt) : "Liên hệ nhân viên kho để đối chiếu."}</Text>
      <Text style={styles.meta}>Thông tin tham khảo từ hệ thống, không phải hóa đơn thuế.</Text>
    </Sheet>}
  </>;
}
