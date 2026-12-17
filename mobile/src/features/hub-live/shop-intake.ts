import { choices, ensure, integer, list, object, text, unique } from "./checks";

export const intakeLabels = {
  AWAITING_QUOTE: "Chờ điều phối báo cước",
  AWAITING_CUSTOMER: "Chờ bạn xác nhận",
  AWAITING_SUPPLEMENT: "Chờ bổ sung kiện",
  AWAITING_FINAL_QUOTE: "Đã nhận đủ kiện, chờ đối soát",
  AWAITING_FINAL_CUSTOMER: "Chờ đối soát kiện bổ sung",
  ACCEPTED: "Đã hoàn tất đối soát kiện",
  CANCELLED: "Đã hủy đơn",
};
export type IntakeDecision = "ACCEPT" | "SUPPLEMENT" | "CANCEL";
export type IntakeCommand = { version: number } & (
  { decision: "ACCEPT"; acceptedAmountVnd: number } | { decision: "SUPPLEMENT" | "CANCEL" }
);

type Piece = { id: string; status: string; locationId: string | null; tripId: string | null; options: Record<string, unknown> };
export function readIntake(value: unknown, status: unknown, source: string | null | undefined, pieces: Piece[]) {
  if (value == null) return undefined;
  const raw = object(value);
  const state = choices(raw.state, Object.keys(intakeLabels) as (keyof typeof intakeLabels)[]);
  const ids = (v: unknown) => unique(list(v, text), id => id);
  const missing = ids(raw.missingPackageIds), extra = ids(raw.extraPackageIds);
  const declared = integer(raw.declaredCount), received = integer(raw.receivedCount);
  const damaged = integer(raw.damagedCount, 0, received);
  const prior = raw.priorAmountVnd == null ? null : text(raw.priorAmountVnd);
  ensure(prior === null || /^\d+$/.test(prior), "INVALID_PRIOR_AMOUNT");
  const amount = raw.amountVnd == null ? null : integer(raw.amountVnd, 0, 999999999);
  const actions: IntakeDecision[] = [];
  const held = pieces.filter(p => p.status === "RETURN_HELD" && p.locationId).length;
  if (status === "CONFIRMED" && ["AWAITING_CUSTOMER", "AWAITING_FINAL_CUSTOMER",
    "AWAITING_FINAL_QUOTE", "AWAITING_SUPPLEMENT"].includes(state) &&
    pieces.length && pieces.every(p => !p.tripId && ["DRAFT", "READY", "DAMAGED"].includes(p.status))) {
    const atSource = pieces.filter(p => p.locationId && p.locationId === source);
    if ((state === "AWAITING_CUSTOMER" || (state === "AWAITING_FINAL_CUSTOMER" && !missing.length)) &&
        amount !== null && received > 0 && !damaged && atSource.length === received &&
        pieces.every(p => !p.locationId || p.locationId === source) &&
        atSource.every(p => p.status === "READY" && p.options.cargoKind !== "FROZEN")) actions.push("ACCEPT");
    if (state === "AWAITING_CUSTOMER" && missing.length && !extra.length) actions.push("SUPPLEMENT");
    actions.push("CANCEL");
  }
  return { state, declared, received, damaged, missing, extra, prior, amount, held, actions, receipt: text(raw.receiptId) };
}
export type ShopIntake = NonNullable<ReturnType<typeof readIntake>>;
