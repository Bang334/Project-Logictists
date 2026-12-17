import { compareOrders, orderLifecycle, orderProgress, summarizePackages, validDate } from "../read-model";
import type { OrderLifecycle, ShopOrder, TripAllocation } from "../read-model";

export const orderFilters = [
  { id: "ALL", label: "Tất cả" },
  { id: "ACTION", label: "Cần phản hồi" },
  { id: "DRAFT", label: "Bản nháp" },
  { id: "CANCELLED", label: "Đã hủy" },
  { id: "REJECTED", label: "Đã từ chối" },
  { id: "REVIEW", label: "Chờ duyệt" },
  { id: "RECEIPT", label: "Chờ tiếp nhận" },
  { id: "RECEIVED", label: "Đã tiếp nhận" },
  { id: "PLANNING", label: "Chờ phân chuyến" },
  { id: "IN_TRANSIT", label: "Đang vận chuyển" },
  { id: "AT_DESTINATION", label: "Chờ kho đích xác nhận" },
  { id: "COMPLETED", label: "Hoàn thành" },
  { id: "EXCEPTION", label: "Ngoại lệ" },
] as const;

export type OrderFilter = typeof orderFilters[number]["id"];
export interface OrderQuery {
  readonly search: string;
  readonly filter: OrderFilter;
  readonly page?: number;
}

function matches(order: ShopOrder, lifecycle: OrderLifecycle, filter: OrderFilter) {
  if (filter === "ALL") return true;
  if (filter === "EXCEPTION") return Boolean(order.exception);
  if (filter === "AT_DESTINATION") {
    return ["DRIVER_REPORTED", "PARTIALLY_ACCEPTED", "AWAITING_COMPLETION"].includes(lifecycle);
  }
  return filter === lifecycle;
}

function summary(order: ShopOrder) {
  const progress = orderProgress(order);
  return {
    id: order.id,
    number: order.number,
    live: order.live,
    source: order.source,
    destination: order.destination,
    createdAt: validDate(order.createdAt) ? order.createdAt : undefined,
    updatedAt: validDate(order.updatedAt) ? order.updatedAt : undefined,
    lifecycle: orderLifecycle(order),
    hasException: Boolean(order.exception),
    totals: summarizePackages(order.packages),
    received: progress.received.size,
    accepted: progress.accepted.size,
    timing: order.timing,
  };
}

export type ShopOrderList = {
  total: number;
  items: ReturnType<typeof summary>[];
  pagination?: { page: number; pageSize: number; hasNext: boolean; localFilter: boolean };
};

export function projectOrderList(ownedOrders: readonly ShopOrder[], query: OrderQuery): ShopOrderList {
  const term = query.search.trim().toUpperCase();
  return {
    total: ownedOrders.length,
    items: ownedOrders.filter(order => (order.number ?? order.id).toUpperCase().includes(term))
      .sort(compareOrders)
      .map(order => ({ order, row: summary(order) }))
      .filter(({ order, row }) => matches(order, row.lifecycle, query.filter))
      .map(({ row }) => row),
  };
}

export function projectOrderDetail(order: ShopOrder) {
  const progress = orderProgress(order);
  const known = new Set(order.packages.map(item => item.packageId));
  const byTrip = new Map<string, { status?: TripAllocation["status"]; number?: string; stops?: TripAllocation["stops"]; liveTracking?: TripAllocation["liveTracking"]; packages: Set<string> }>();
  for (const allocation of order.allocations) {
    const packageIds = allocation.packageIds.filter(id => known.has(id));
    if (!allocation.tripId || (!packageIds.length && !order.live)) continue;
    const previous = byTrip.get(allocation.tripId);
    if (previous) for (const id of packageIds) previous.packages.add(id);
    else byTrip.set(allocation.tripId, { status: allocation.status, number: allocation.number, stops: allocation.stops, liveTracking: allocation.liveTracking, packages: new Set(packageIds) });
  }
  const trips = [...byTrip].map(([tripId, entry]) => ({
    tripId, status: entry.status, number: entry.number, stops: entry.stops, liveTracking: entry.liveTracking, packageIds: [...entry.packages],
  }));
  const packages = order.packages.map(({ packageId, code, custody, damaged, intact, missingAtDestination, handlingNote, currentTripId, name, dimensionsCm, weightKg }) => ({
    packageId, code, custody, damaged, intact, missingAtDestination, handlingNote, currentTripId, name, dimensionsCm, weightKg,
    received: progress.received.has(packageId),
    reported: progress.reported.has(packageId),
    accepted: progress.accepted.has(packageId),
    tripIds: trips.filter(trip => trip.packageIds.includes(packageId)).map(trip => trip.tripId),
    exception: order.exception?.packageId === packageId ? order.exception.message : undefined,
  }));

  const timeline: { label: string; at: string }[] = [];
  const add = (label: string, at?: string) => { if (validDate(at)) timeline.push({ label, at }); };
  add("Tạo yêu cầu", order.createdAt);
  if (order.approved) add("Đã duyệt", order.approvedAt);
  for (const [id, event] of progress.received) add("Kho nguồn nhận " + id, event.at);
  add("Tài xế báo bàn giao", order.driverReport?.at);
  for (const [id, event] of progress.accepted) add("Kho đích xác nhận " + id, event.at);
  if (progress.completed) add("Xác nhận hoàn thành đơn", order.completion?.at);
  timeline.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return {
    ...summary(order), approved: order.approved, request: order.request,
    exception: order.exception?.message, completed: progress.completed,
    completionAt: progress.completed && validDate(order.completion?.at) ? order.completion.at : undefined,
    packages, trips, timeline,
  };
}

export type ShopOrderDetail = ReturnType<typeof projectOrderDetail>;
export const validOrderId = (id: unknown): id is string =>
  typeof id === "string" && (/^[A-Z0-9][A-Z0-9-]{0,63}$/.test(id) || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id));

export function groupPackages(items: ShopOrderDetail["packages"]) {
  const groups = new Map<string, typeof items>();
  for (const item of items) {
    const key = JSON.stringify([item.name, item.dimensionsCm, item.weightKg, item.custody, item.currentTripId,
      item.tripIds, item.received, item.reported, item.accepted, item.exception || item.handlingNote ? item.packageId : null]);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}
