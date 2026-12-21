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
export type IntakeDecision = "ACCEPT" | "ACCEPT_REMAINING" | "SUPPLEMENT" | "CANCEL";
export type IntakeCommand = { version: number } & (
  { decision: "ACCEPT" | "ACCEPT_REMAINING"; acceptedAmountVnd: number } | { decision: "SUPPLEMENT" | "CANCEL" }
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
  const damageDetails = raw.damage == null ? undefined : object(raw.damage);
  const damage = damageDetails && {
    shippable: integer(damageDetails.shippableCount, 0, received),
    packageIds: ids(damageDetails.packageIds),
  };
  const actions: IntakeDecision[] = [];
  const held = pieces.filter(p => p.status === "RETURN_HELD" && p.locationId).length;
  if (status === "CONFIRMED" && ["AWAITING_CUSTOMER", "AWAITING_FINAL_CUSTOMER",
    "AWAITING_FINAL_QUOTE", "AWAITING_SUPPLEMENT", ...(missing.length ? ["AWAITING_QUOTE"] : [])].includes(state) &&
    pieces.length && pieces.every(p => !p.tripId && ["DRAFT", "READY", "DAMAGED"].includes(p.status))) {
    const atSource = pieces.filter(p => p.locationId && p.locationId === source);
    if (damage && !missing.length && state === "AWAITING_CUSTOMER" && amount !== null && amount > 0 && damage.shippable > 0) {
      actions.push("ACCEPT_REMAINING");
    }
    if (!damage && !missing.length && (state === "AWAITING_CUSTOMER" || state === "AWAITING_FINAL_CUSTOMER") &&
        amount !== null && received > 0 && !damaged && atSource.length === received &&
        atSource.length === pieces.length &&
        atSource.every(p => p.status === "READY" && p.options.cargoKind !== "FROZEN")) actions.push("ACCEPT");
    if ((state === "AWAITING_CUSTOMER" || state === "AWAITING_QUOTE") && missing.length && !extra.length) actions.push("SUPPLEMENT");
    actions.push("CANCEL");
  }
  return { state, declared, received, damaged, missing, extra, prior, amount, held, actions, ...(damage ? { damage } : {}), receipt: text(raw.receiptId) };
}
export type ShopIntake = NonNullable<ReturnType<typeof readIntake>>;
