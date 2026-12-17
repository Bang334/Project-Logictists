import type { ShopOrder } from "../read-model";
import { orderProgress, validDate } from "../read-model";
import { projectOrderDetail } from "../order-management/order-projections";
import { classifyRisk, estimateEta, validateDeadline } from "./eta-core";
import type { Deadline, EtaInput } from "./eta-core";

export const shipmentViews = {
  tracking: "Theo dõi vận chuyển",
  timeline: "Xem timeline",
  eta: "ETA và nguy cơ trễ",
  receipt: "Tiến độ tiếp nhận",
  handover: "Kết quả bàn giao",
  exceptions: "Ngoại lệ hàng hóa",
} as const;
export type ShipmentView = keyof typeof shipmentViews;
export function isShipmentView(value: unknown): value is ShipmentView {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(shipmentViews, value);
}

type EventKind = "PUBLISHED" | "STARTED";
export type ExceptionKind = "MISSING" | "DAMAGED" | "REJECTED" | "HELD" | "RETURNED" | "WRONG_HUB" | "UNKNOWN";
export type DeliveryOutcome = "DELIVERED" | "NOT_DELIVERED" | "UNCONFIRMED";
export type Custody = "SOURCE" | "TRIP" | "DESTINATION" | "OTHER_HUB" | "UNKNOWN";
export interface CargoException {
  packageId: string;
  kind: ExceptionKind;
  description: string;
  recordedAt?: string;
  custody: Custody;
  outcome: DeliveryOutcome;
  state: "OPEN" | "RESOLVED";
}
interface Evidence {
  id: string;
  type: "PHOTO" | "SIGNATURE";
  handoverId: string;
  tripId: string;
  packageId: string;
  at: string;
  availability: "UNAVAILABLE" | "RESTRICTED";
}
export interface ShipmentSnapshot {
  asOfMs: number;
  tracking?: readonly {
    tripId: string;
    input: EtaInput;
    deadline?: Deadline;
  }[];
  events?: readonly { id: string; kind: EventKind; tripId: string; at: string }[];
  evidence?: readonly Evidence[];
  exceptions?: readonly CargoException[];
}
export interface ShipmentScope { tripId?: unknown; packageId?: unknown }
export interface TimelineEntry {
  id: string;
  label: string;
  at: string;
  tripId?: string;
  packageId?: string;
}
export const validShipmentTime = (at: string | undefined, asOfMs: number): at is string =>
  validDate(at) && Date.parse(at) <= asOfMs;

const limits = { maxAgeMs: 120_000, maxFutureSkewMs: 0 };

export function projectShipment(rawOrder: ShopOrder, snapshot: ShipmentSnapshot | undefined, nowMs: number,
  scope: ShipmentScope = {}) {
  const asOfMs = snapshot?.asOfMs ?? nowMs;
  const afterRequest = (at?: string): at is string =>
    validShipmentTime(at, asOfMs) && validDate(rawOrder.createdAt) && Date.parse(at) >= Date.parse(rawOrder.createdAt);
  const order: ShopOrder = { ...rawOrder,
    sourceReceipts: rawOrder.sourceReceipts.filter(row => afterRequest(row.event.at)),
    packageDriverReports: rawOrder.packageDriverReports?.filter(row => afterRequest(row.event.at)),
    driverReport: afterRequest(rawOrder.driverReport?.at) ? rawOrder.driverReport : undefined,
    destinationAcceptances: rawOrder.destinationAcceptances.filter(row => afterRequest(row.event.at)),
    completion: rawOrder.completion?.at && !afterRequest(rawOrder.completion.at) ? undefined : rawOrder.completion,
  };
  const progress = orderProgress(order);
  const completed = progress.completed && (!order.completion?.at ||
    [...progress.accepted.values()].every(event => Date.parse(event.at) <= Date.parse(order.completion?.at ?? "")));
  const detail = projectOrderDetail(order);
  const tripFor = (tripId: unknown) => detail.trips.find(trip => trip.tripId === tripId);
  const packageFor = (packageId: unknown) => detail.packages.find(item => item.packageId === packageId);
  const requestedTrip = tripFor(scope.tripId);
  const requestedPackage = packageFor(scope.packageId);
  if ((scope.tripId !== undefined && !requestedTrip) || (scope.packageId !== undefined && !requestedPackage) ||
      (requestedTrip && requestedPackage && !requestedTrip.packageIds.includes(requestedPackage.packageId))) return null;

  const entries = new Map<string, TimelineEntry | null>();
  function add(id: string, label: string, at?: string, tripId?: string, packageId?: string) {
    if (!afterRequest(at)) return;
    const entry = { id, label, at, tripId, packageId };
    const previous = entries.get(id);
    if (previous === null) return;
    entries.set(id, previous && JSON.stringify(previous) !== JSON.stringify(entry) ? null : entry);
  }
  add("request", "Đã gửi yêu cầu", order.createdAt);
  if (order.approved) add("approval", "Admin đã duyệt", order.approvedAt);
  const receipts = detail.packages.flatMap(item => {
    const receipt = progress.received.get(item.packageId)?.at;
    if (!validShipmentTime(receipt, asOfMs)) return [];
    add("receipt:" + item.packageId, "Kho nguồn nhận kiện", receipt, undefined, item.packageId);
    return [receipt];
  });
  if (receipts.length && detail.packages.every(item => progress.received.has(item.packageId)) &&
      receipts.length === new Set(detail.packages.map(item => item.packageId)).size &&
      receipts.length === detail.packages.length) {
    add("receipt-all", "Kho nguồn đã tiếp nhận đủ", receipts.reduce((last, at) =>
      Date.parse(at) > Date.parse(last) ? at : last));
  }
  for (const event of snapshot?.events ?? []) {
    const trip = tripFor(event.tripId);
    if (trip && event.id.trim() && trip.status &&
        (event.kind === "PUBLISHED" || trip.status === "IN_PROGRESS" || trip.status === "COMPLETED")) {
      add("shipment:" + event.id, event.kind === "PUBLISHED" ? "Kế hoạch đã phát hành" : "Đang vận chuyển",
        event.at, event.tripId);
    }
  }
  function packageTrip(packageId: string, assertedTripId?: string) {
    // An absent link stays at Package scope. Never infer it from an allocation.
    return assertedTripId && tripFor(assertedTripId)?.packageIds.includes(packageId) ? assertedTripId : undefined;
  }
  if (progress.reported.size === 0) add("report", "Tài xế báo cáo bàn giao", order.driverReport?.at);
  for (const [id, event] of progress.reported) {
    add("report:" + id, "Tài xế báo cáo bàn giao", event.at,
      packageTrip(id, order.packageDriverReports?.find(row => row.packageId === id && row.event === event)?.tripId), id);
  }
  for (const [id, event] of progress.accepted) {
    add("accept:" + id, "Kho đích xác nhận thực nhận", event.at,
      packageTrip(id, order.destinationAcceptances.find(row => row.packageId === id && row.event === event)?.tripId), id);
  }
  const completionAt = completed ? detail.completionAt : undefined;
  if (completed) add("completed", "Xác nhận hoàn thành đơn", completionAt);

  const uniqueEvents = new Map<string, TimelineEntry>();
  for (const event of entries.values()) {
    if (!event) continue;
    const key = JSON.stringify([event.label, event.tripId, event.packageId, Date.parse(event.at)]);
    if (!uniqueEvents.has(key)) uniqueEvents.set(key, event);
  }
  const events = [...uniqueEvents.values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  const trips = detail.trips.map(trip => {
    const scopedTracking = snapshot?.tracking?.filter(row => row.tripId === trip.tripId &&
      row.input.scope.tripId === trip.tripId && row.input.scope.orderId === detail.id &&
      trip.packageIds.includes(row.input.scope.packageId) &&
      (!requestedPackage || row.input.scope.packageId === requestedPackage.packageId));
    const data = scopedTracking?.length === 1 ? scopedTracking[0] : undefined;
    const input = data && { ...data.input, tripState: trip.status === "IN_PROGRESS" ? "RUNNING" as const
      : trip.status === "COMPLETED" ? "COMPLETED" as const : "NOT_STARTED" as const,
      packageCompleted: progress.accepted.has(data.input.scope.packageId) };
    const estimate = input && estimateEta(input, { nowMs: () => asOfMs }, limits);
    const deadline = estimate && validateDeadline(estimate, data?.deadline) ? data?.deadline : undefined;
    // The live itinerary establishes Order-to-Stop scope, but carries no per-package task mapping.
    const destinationArrivals = order.live && !requestedPackage
      ? (trip.stops ?? []).filter(stop => stop.type === "DELIVERY" && stop.locationId === order.destination.id && stop.status !== "SKIPPED")
        .map(stop => ({ stopId: stop.id, sequence: stop.sequence,
          plannedAt: validDate(stop.plannedArrival) ? stop.plannedArrival : undefined,
          actualAt: afterRequest(stop.actualArrival) ? stop.actualArrival : undefined }))
      : [];
    const active = trip.liveTracking;
    const liveTracking = active && (!requestedPackage || active.packageIds.includes(requestedPackage.packageId))
      ? { ...active, arrivals: active.arrivals.filter(arrival => !requestedPackage || arrival.packageIds.includes(requestedPackage.packageId)) }
      : undefined;
    return { ...trip, liveTracking, destinationArrivals, plannedAtMs: input?.plannedAtMs, estimate, deadline,
      measuredAtMs: input?.gps && input.gps.tripId === trip.tripId &&
        (estimate?.freshness === "FRESH" || estimate?.freshness === "STALE") ? input.gps.measuredAtMs : undefined,
      routeState: !input?.route ? "MISSING" as const
        : input.route.tripId !== trip.tripId || input.route.version !== input.publishedVersion ? "MISMATCH" as const
          : "CURRENT" as const,
      risk: estimate ? classifyRisk(estimate, deadline) : "UNKNOWN" as const };
  });
  const exceptions = (snapshot?.exceptions ?? (order.exception ? [{
    packageId: order.exception.packageId, kind: "UNKNOWN" as const, description: order.exception.message,
    custody: "UNKNOWN" as const, outcome: "UNCONFIRMED" as const, state: "OPEN" as const,
  }] : [])).filter(item => packageFor(item.packageId))
    .map(item => ({ ...item, recordedAt: validShipmentTime(item.recordedAt, asOfMs) ? item.recordedAt : undefined }));
  const scopedEvidence = (snapshot?.evidence ?? []).filter(item =>
    item.id.trim() && item.handoverId.trim() && tripFor(item.tripId)?.packageIds.includes(item.packageId) &&
    validShipmentTime(item.at, asOfMs));
  const evidence = scopedEvidence.filter(item => item.availability !== "RESTRICTED");
  const restrictedEvidence = scopedEvidence.filter(item => item.availability === "RESTRICTED")
    .map(item => ({ tripId: item.tripId, packageId: item.packageId }));
  const packages = detail.packages.map(item => {
    const receiptAt = progress.received.get(item.packageId)?.at;
    const report = progress.reported.get(item.packageId);
    const acceptance = progress.accepted.get(item.packageId);
    return { ...item, receiptAt: validShipmentTime(receiptAt, asOfMs) ? receiptAt : undefined,
      reportedAt: report?.at, reportTripId: order.packageDriverReports?.find(row =>
        row.packageId === item.packageId && row.event === report)?.tripId,
      acceptedAt: acceptance?.at, acceptanceTripId: order.destinationAcceptances.find(row =>
        row.packageId === item.packageId && row.event === acceptance)?.tripId };
  });
  const selectedPackageId = requestedPackage?.packageId;
  const selectedTripId = requestedTrip?.tripId;
  const matchesTrip = (tripId?: string) => !selectedTripId || selectedTripId === tripId;
  const matchesPackage = (packageId?: string) => !selectedPackageId || selectedPackageId === packageId;
  const visiblePackages = packages.filter(item =>
    matchesPackage(item.packageId) && (!selectedTripId || item.tripIds.includes(selectedTripId)))
    .map(item => ({ ...item, tripIds: item.tripIds.filter(matchesTrip),
      reportedAt: matchesTrip(item.reportTripId) ? item.reportedAt : undefined,
      accepted: matchesTrip(item.acceptanceTripId) && item.accepted,
      acceptanceTripId: matchesTrip(item.acceptanceTripId) ? item.acceptanceTripId : undefined,
      acceptedAt: matchesTrip(item.acceptanceTripId) ? item.acceptedAt : undefined,
    }));
  const visibleIds = new Set(visiblePackages.map(item => item.packageId));
  const evidenceInScope = (item: { tripId: string; packageId: string }) =>
    matchesTrip(item.tripId) && matchesPackage(item.packageId);
  return {
    id: detail.id, number: detail.number, live: Boolean(detail.live), source: detail.source, destination: detail.destination, totals: detail.totals,
    asOfMs, approved: detail.approved,
    trips: trips.filter(trip => matchesTrip(trip.tripId) && (!selectedPackageId || trip.packageIds.some(matchesPackage)))
      .map(trip => ({ ...trip, packageIds: trip.packageIds.filter(matchesPackage) })),
    events: events.filter(event => matchesTrip(event.tripId) && matchesPackage(event.packageId)),
    packages: visiblePackages, evidence: evidence.filter(evidenceInScope),
    restrictedEvidence: restrictedEvidence.filter(evidenceInScope),
    exceptions: exceptions.filter(item => visibleIds.has(item.packageId)),
    requestedTripId: requestedTrip?.tripId, requestedPackageId: requestedPackage?.packageId,
    completed, completionAt,
    hasDriverReport: (!selectedTripId && !selectedPackageId && validShipmentTime(order.driverReport?.at, asOfMs)) ||
      visiblePackages.some(item => item.reportedAt),
  };
}

export type Shipment = NonNullable<ReturnType<typeof projectShipment>>;
