import type { ShopLiveTracking } from "../hub-live/shop";
// Fixture projections. These types are not backend DTOs.
export interface ShopIdentity {
  id: string;
  name: string;
  contact: string;
  code?: string;
}
export interface ShopMember {
  userId: string;
  shop: ShopIdentity;
  fullName: string;
  username: string;
  email: string;
  membershipLabel: string;
}
export interface Hub {
  directions?: { latitude: number; longitude: number };
  id: string;
  name: string;
}
export interface DraftLine {
  draftLineId: string;
  name: string;
  dimensionsCm: readonly [number, number, number];
  weightKg: number;
}
export interface PackageDeclaration extends DraftLine {
  packageId: string;
  code?: string;
  custody?: string;
  damaged?: boolean;
  intact?: boolean;
  missingAtDestination?: boolean;
  handlingNote?: string;
  currentTripId?: string;
}
export interface TripAllocation {
  tripId: string;
  liveTracking?: ShopLiveTracking["trips"][number] & { asOf: string };
  packageIds: readonly string[];
  status?: "DISPATCHED" | "IN_PROGRESS" | "COMPLETED";
  number?: string;
  stops?: readonly { id: string; sequence: number; locationId?: string; location?: string; type: string; status: string;
    plannedArrival?: string; actualArrival?: string; actualDeparture?: string }[];
}
export interface ActualEvent {
  at: string;
}
interface Freshness {
  asOf: string;
  state: "FRESH" | "STALE" | "UNKNOWN";
}
export type Timing =
  | { source: "PLANNED"; at: string }
  | { source: "PREDICTED"; at: string; freshness: Freshness }
  | { source: "ACTUAL"; event: ActualEvent }
  | { source: "DEADLINE"; at: string; commitmentRef: string };
export interface RequestContact {
  address: string;
  contact: string;
  phone: string;
}
interface PackageEvent {
  packageId: string;
  tripId?: string;
  event: ActualEvent;
}
export interface ShopOrder {
  id: string;
  shopId: string;
  createdAt: string;
  updatedAt?: string;
  request?: { sender: RequestContact; buyer: RequestContact };
  source: Hub;
  destination: Hub;
  packages: readonly PackageDeclaration[];
  allocations: readonly TripAllocation[];
  approved: boolean;
  approvedAt?: string;
  completion?: { confirmed: boolean; at?: string };
  sourceReceipts: readonly PackageEvent[];
  waitingForPlanning: boolean;
  traveling: boolean;
  driverReport?: ActualEvent;
  packageDriverReports?: readonly PackageEvent[];
  destinationAcceptances: readonly (PackageEvent & { hubId?: string; outcome?: "ACCEPTED" | "REJECTED" })[];
  exception?: { packageId: string; message: string };
  timing?: Timing;
  number?: string;
  live?: { warehouseReturn?: { pending:number; returned:number; warehouse:string }; cancelBefore?:number; trackingUnavailable?: boolean; previousPair?: {source:Hub;destination:Hub}; freight?: ReturnType<typeof import("../hub-live/shop").freight>; fullHubs?: string[]; intake?: import("../hub-live/shop-intake").ShopIntake; reviewNote?: string; needsInformation?: boolean; canResume?: boolean; stage: OrderLifecycle; label: string; version: number; serviceFeeVnd: number; canConfirmService: boolean };
}

export type OrderStage = "CANCELLED" | "DRAFT" | "ACTION" | "REJECTED" | "REVIEW" | "RECEIPT" | "RECEIVED" | "PLANNING" | "IN_TRANSIT" |
  "DRIVER_REPORTED" | "PARTIALLY_ACCEPTED" | "COMPLETED" | "EXCEPTION";

export type OrderLifecycle = Exclude<OrderStage, "EXCEPTION"> | "AWAITING_COMPLETION";

export const orderLabels: Record<OrderStage | OrderLifecycle, string> = {
  CANCELLED: "Đã hủy", DRAFT: "Bản nháp", ACTION: "Cần phản hồi", REJECTED: "Đã từ chối",
  REVIEW: "Chờ duyệt",
  RECEIPT: "Chờ tiếp nhận đủ",
  RECEIVED: "Đã tiếp nhận đủ",
  PLANNING: "Chờ phân chuyến",
  IN_TRANSIT: "Đang vận chuyển",
  DRIVER_REPORTED: "Tài xế báo bàn giao",
  PARTIALLY_ACCEPTED: "Kho đích nhận một phần",
  COMPLETED: "Kho đích đã nhận đủ",
  AWAITING_COMPLETION: "Đã nhận đủ · Chờ xác nhận hoàn thành",
  EXCEPTION: "Có ngoại lệ",
};

export const validDate = (value?: string): value is string =>
  Boolean(value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value)));

export function orderProgress(order: ShopOrder) {
  const expected = new Set(order.packages.map(item => item.packageId));
  const validTripScope = (item: PackageEvent) => item.tripId === undefined ||
    order.allocations.some(row => row.tripId === item.tripId && row.packageIds.includes(item.packageId));
  const scopedEvents = <T extends PackageEvent>(events: readonly T[]) =>
    new Map(events.filter(item => expected.has(item.packageId) && validDate(item.event.at))
      .map(item => [item.packageId, item.event]));
  const received = scopedEvents(order.sourceReceipts);
  const destinationEvents = order.destinationAcceptances.filter(item => item.hubId === order.destination.id &&
    validTripScope(item) && validDate(item.event.at));
  const latestOutcome = new Map<string, typeof destinationEvents[number]>();
  for (const item of destinationEvents) {
    const previous = latestOutcome.get(item.packageId);
    const difference = previous && Date.parse(item.event.at) - Date.parse(previous.event.at);
    if (!previous || (difference !== undefined && difference > 0) ||
        (difference === 0 && item.outcome === "REJECTED")) latestOutcome.set(item.packageId, item);
  }
  const accepted = scopedEvents([...latestOutcome.values()].filter(item => item.outcome !== "REJECTED"));
  const reported = scopedEvents((order.packageDriverReports ?? []).filter(validTripScope));
  const validManifest = expected.size > 0 && expected.size === order.packages.length && !expected.has("");
  const allAccepted = validManifest && accepted.size === expected.size;
  const completed = allAccepted && order.completion?.confirmed === true && !order.exception;
  return { received, accepted, reported, allAccepted, completed };
}

export function orderLifecycle(order: ShopOrder): OrderLifecycle {
  if (order.live) return order.live.stage;
  const { received, accepted, reported, allAccepted, completed } = orderProgress(order);
  if (completed) return "COMPLETED";
  if (allAccepted) return "AWAITING_COMPLETION";
  if (accepted.size) return "PARTIALLY_ACCEPTED";
  if (validDate(order.driverReport?.at) || reported.size) return "DRIVER_REPORTED";
  if (order.traveling) return "IN_TRANSIT";
  if (!order.approved) return "REVIEW";
  if (!received.size || received.size !== order.packages.length) return "RECEIPT";
  return order.waitingForPlanning ? "PLANNING" : "RECEIVED";
}

// Home KPI buckets remain exclusive. List and detail show exception alongside lifecycle.
export function classifyOrder(order: ShopOrder) {
  return order.exception ? "EXCEPTION" : orderLifecycle(order);
}

export function compareOrders(a: ShopOrder, b: ShopOrder) {
  const time = (order: ShopOrder) => validDate(order.createdAt) ? Date.parse(order.createdAt) : -Infinity;
  return (time(b) - time(a)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function summarizePackages(packages: readonly PackageDeclaration[]) {
  return packages.reduce((totals, item) => {
    const [l, w, h] = item.dimensionsCm;
    return { quantity: totals.quantity + 1, weightKg: totals.weightKg + item.weightKg,
      volumeM3: totals.volumeM3 + l * w * h / 1_000_000 };
  }, { quantity: 0, weightKg: 0, volumeM3: 0 });
}

export function projectHome(shopId: string, orders: readonly ShopOrder[]) {
  const owned = orders.filter(item => item.shopId === shopId);
  type LiveExtra = "DRAFT" | "ACTION" | "CANCELLED" | "REJECTED";
  const metrics: Record<Exclude<OrderStage,LiveExtra>,number> & Partial<Record<LiveExtra,number>> = {
    REVIEW: 0, RECEIPT: 0, RECEIVED: 0, PLANNING: 0, IN_TRANSIT: 0, DRIVER_REPORTED: 0,
    PARTIALLY_ACCEPTED: 0, COMPLETED: 0, EXCEPTION: 0,
  };
  let awaitingCompletion = 0;
  for (const order of owned) {
    const stage = classifyOrder(order);
    if (stage === "AWAITING_COMPLETION") awaitingCompletion++;
    else metrics[stage] = (metrics[stage] ?? 0) + 1;
  }
  return {
    metrics,
    awaitingCompletion,
    total: owned.length,
    actions: owned.filter(o => o.live?.canConfirmService || o.live?.needsInformation || o.live?.canResume ||
      o.live?.intake?.actions.length).sort(compareOrders),
    recent: [...owned].sort((left,right) =>
      Number(right.live?.stage === "IN_TRANSIT") - Number(left.live?.stage === "IN_TRANSIT") || compareOrders(left,right)
    ).slice(0, 3),
  };
}
export type ShopHomeReadModel = ReturnType<typeof projectHome>;
