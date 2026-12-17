import { readIntake } from "./shop-intake";
import { choices, ensure, finite, integer, list, nullable, object, page, stopStatuses, stopTypes, text, time, tripStatuses, unique } from "./checks";

const orderStatuses = ["DRAFT", "CONFIRMED", "ASSIGNED", "IN_TRANSIT", "COMPLETED", "CANCELLED"] as const;
const reviewStatuses = ["SUBMITTED", "NEEDS_INFORMATION", "APPROVED", "REJECTED"] as const;
const packageStatuses = ["DRAFT", "READY", "ALLOCATED", "LOADED", "DELIVERED", "DAMAGED", "CANCELLED", "RETURN_HELD"] as const;
function grams(value: unknown): string {
  const g = text(value);
  ensure(/^[1-9][0-9]{0,18}$/.test(g) && (g.length < 19 || g <= "9223372036854775807"), "WEIGHT_RANGE");
  return g;
}
export function packageProjection(value: unknown) {
  const dto = object(value);
  return { id: text(dto.id), code: text(dto.packageCode), status: choices(dto.status, packageStatuses),
    lengthMm: integer(dto.lengthMm, 1), widthMm: integer(dto.widthMm, 1), heightMm: integer(dto.heightMm, 1),
    weightG: grams(dto.weightG), locationId: nullable(dto.currentLocationId, text), tripId: nullable(dto.currentTripId, text),
    positionObservedAt: nullable(dto.positionObservedAt, time) };
}
function scaled(value: number, digits: number): number {
  const [whole, fraction = ""] = String(value).split(".");
  ensure(/^\d+$/.test(whole) && /^\d*$/.test(fraction) && fraction.length <= digits, "UNIT_PRECISION");
  return integer(Number(whole + fraction.padEnd(digits, "0")), 1);
}
function mm(cm: number) { return integer(scaled(cm, 1), 1, 2147483647); }
function toGrams(kg: number) { return grams(String(scaled(kg, 3))); }
function bounded(value: unknown, max: number) {
  const input = text(value);
  ensure(input.length <= max, "TEXT_LIMIT");
  return input;
}
export type Contact = { name: string; phone: string; email?: string };
function contact(value: Contact) {
  const email = value.email === undefined ? undefined : bounded(value.email, 254);
  ensure(email === undefined || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), "EMAIL_INVALID");
  return { name: bounded(value.name, 150), phone: bounded(value.phone, 50), ...(email ? { email } : {}) };
}
const uuid = (value: string) => {
  ensure(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value), "INVALID_UUID");
  return value;
};
export type RequestedPoint = { address: string; latitude: number; longitude: number };
export type RequestedAddresses = { sender: RequestedPoint; recipient: RequestedPoint };

function optionalFlag(value: unknown) {
  if (value === undefined || value === null) return value;
  ensure(typeof value === "boolean", "INVALID_FLAG");
  return value;
}

export function freight(dto: Record<string, unknown>) {
  const money = (value: unknown) => value === undefined ? undefined : nullable(value, x => integer(x));
  return {
    hubEstimatedAmountVnd: money(dto.hubEstimatedAmountVnd),
    hubAutomaticFreight: optionalFlag(dto.hubAutomaticFreight),
    hubFinalAmountVnd: money(dto.hubFinalAmountVnd),
    hubPaidAt: dto.hubPaidAt === undefined ? undefined : nullable(dto.hubPaidAt, time),
    hubPaidAmountVnd: money(dto.hubPaidAmountVnd),
  };
}

export function orderBody(draft: {
  customerId: string; sourceId: string; destinationId: string; sender: Contact; recipient: Contact;
  requestedAddresses?: RequestedAddresses; pickupMinutes: number; deliveryMinutes: number; notes?: string;
  items: readonly { description: string; packageType: string; packages: readonly { id?: string; lengthCm: number; widthCm: number; heightCm: number; weightKg: number }[] }[];
}, version?: number) {
  ensure(draft.sourceId.toLowerCase() !== draft.destinationId.toLowerCase(), "SAME_HUB");
  integer(draft.items.length, 1, 100);
  const ids = new Set<string>();
  return { customerId: uuid(draft.customerId), sourceLocationId: uuid(draft.sourceId), destinationLocationId: uuid(draft.destinationId),
    ...(draft.requestedAddresses ? { requestedAddresses: draft.requestedAddresses } : {}),
    sender: contact(draft.sender), recipient: contact(draft.recipient),
    pickupServiceDurationMinutes: integer(draft.pickupMinutes, 0, 1440), deliveryServiceDurationMinutes: integer(draft.deliveryMinutes, 0, 1440),
    ...(draft.notes === undefined ? {} : { notes: bounded(draft.notes, 5000) }),
    items: draft.items.map(item => {
      integer(item.packages.length, 1, 500);
      return { description: bounded(item.description, 500), packageType: bounded(item.packageType, 50),
        packages: item.packages.map(pkg => {
          if (pkg.id !== undefined) {
            const id = uuid(pkg.id).toLowerCase();
            ensure(!ids.has(id), "DUPLICATE_ID");
            ids.add(id);
          }
          return { ...(pkg.id === undefined ? {} : { id: pkg.id }), lengthMm: mm(pkg.lengthCm), widthMm: mm(pkg.widthCm),
            heightMm: mm(pkg.heightCm), weightG: toGrams(pkg.weightKg) };
        }) };
    }),
    ...(version === undefined ? {} : { version: integer(version, 1) }) };
}
export function hub(value: unknown) {
  const dto = object(value);
  return { id: text(dto.id), code: text(dto.code), name: text(dto.name), branchId: text(dto.managingBranchId),
    address: text(dto.address), provinceCode: nullable(dto.provinceCode, text), latitude: finite(dto.latitude, 90),
    receivingFull: optionalFlag(dto.receivingFull), longitude: finite(dto.longitude, 180), timezone: text(dto.timezone),
    workStartTime: nullable(dto.workStartTime, text), workEndTime: nullable(dto.workEndTime, text) };
}
export function directedRoute(value: unknown, at: string) {
  const dto = object(value);
  const src = text(dto.sourceLocationId), dst = text(dto.destinationLocationId);
  const from = time(dto.effectiveFrom), to = nullable(dto.effectiveTo, time), now = Date.parse(time(at));
  ensure(src !== dst && typeof dto.active === "boolean" && (to === null || Date.parse(to) > Date.parse(from)), "INVALID_ROUTE");
  return { id: text(dto.id), sourceId: src, destinationId: dst, from, to,
    effective: dto.active && Date.parse(from) <= now && (to === null || now < Date.parse(to)) };
}
export function order(value: unknown, authorizedCustomerId: string) {
  const dto = object(value);
  ensure(dto.customerId === authorizedCustomerId && text(authorizedCustomerId), "WRONG_OWNER");
  const items = unique(list(dto.items, itemValue => {
    const item = object(itemValue);
    const packages = list(item.packages, value => {
      ensure(object(value).orderId === dto.id, "WRONG_ORDER");
      const pkg = object(value);
      const options = Object.fromEntries(["cargoKind", "allowUpperTier", "noTopLoadRequested", "maxTopLoadG",
        "allowedOrientations", "requiredTemperature", "cargoGroup", "incompatibleCargoGroups", "requiresLiftEquipment"]
        .filter(key => pkg[key] != null).map(key => [key, pkg[key]]));
      return { ...packageProjection(value), options };
    });
    return { id: text(item.id), packageType: typeof item.packageType === "string" ? item.packageType : undefined,
      sku: typeof item.sku === "string" ? item.sku : undefined, description: text(item.description), packages };
  }), item => item.id);
  unique(items.flatMap(item => item.packages), pkg => pkg.id);
  const source = Array.isArray(dto.stops) ? dto.stops.find(stop => stop?.type === "PICKUP")?.locationId : undefined;
  const intake = readIntake(dto.hubIntakeReview, dto.status, source, items.flatMap(row => row.packages));
  // Only prefill customer text. Never reuse coordinates or consent from a previous submission.
  const requested = dto.hubRequestedAddresses;
  const addressText = (side: "sender" | "recipient") => {
    if (!requested || typeof requested !== "object" || !(side in requested)) return "";
    const point = (requested as Record<string, unknown>)[side];
    return point && typeof point === "object" && "address" in point && typeof point.address === "string"
      ? point.address : "";
  };
  const returned = dto.hubWarehouseReturn;
  const warehouseReturn = dto.status === "CANCELLED" && returned && typeof returned === "object" &&
    "warehouseId" in returned && typeof source === "string" && returned.warehouseId === source &&
    "status" in returned && "pendingPackageCount" in returned && "returnedPackageCount" in returned &&
    typeof returned.pendingPackageCount === "number" && Number.isSafeInteger(returned.pendingPackageCount) &&
    typeof returned.returnedPackageCount === "number" && Number.isSafeInteger(returned.returnedPackageCount) &&
    returned.returnedPackageCount >= 0 &&
    returned.pendingPackageCount + returned.returnedPackageCount === items.flatMap(row => row.packages).length &&
    ((returned.status === "PENDING" && returned.pendingPackageCount > 0) ||
      (returned.status === "RETURNED" && returned.pendingPackageCount === 0 && returned.returnedPackageCount > 0))
    ? { pending: returned.pendingPackageCount, returned: returned.returnedPackageCount } : undefined;
  const beforeHandoff = dto.hubCustomerCanCancel === true && returned == null && ((dto.status === "DRAFT" && dto.serviceConfirmedAt === null) ||
    (dto.status === "CONFIRMED" && !!dto.serviceConfirmedAt && dto.reviewStatus === "APPROVED")) &&
    dto.hubIntakeReview === null && dto.hubPaidAt === null && dto.hubPaidAmountVnd == null &&
    dto.hubFinalAmountVnd == null && !dto.cancellation && !dto.hubCancelReason &&
    typeof dto.orderedAt === "string" && items.length > 0 && items.every(item => item.packages.length > 0 &&
      item.packages.every(p => p.status === "DRAFT" && p.locationId === null && p.tripId === null));
  const cancelBefore = beforeHandoff ? Date.parse(String(dto.orderedAt)) + 86400000 : undefined;
  return { warehouseReturn, cancelBefore: cancelBefore && cancelBefore > Date.now() ? cancelBefore : undefined, requestedText: { sender: addressText("sender"), buyer: addressText("recipient") }, ...freight(dto), intake, id: text(dto.id), orderNumber: text(dto.orderNumber), version: integer(dto.version, 1), customerId: authorizedCustomerId,
    status: choices(dto.status, orderStatuses), review: nullable(dto.reviewStatus, x => choices(x, reviewStatuses)),
    serviceConfirmedAt: nullable(dto.serviceConfirmedAt, time), protectionFeeVnd: integer(dto.protectionFeeVnd),
    estimatedFreightVnd: dto.hubEstimatedAmountVnd == null ? null : integer(dto.hubEstimatedAmountVnd, 0, 999999999),
    finalFreightVnd: dto.hubFinalAmountVnd == null ? null : integer(dto.hubFinalAmountVnd, 0, 999999999),
    manifestState: text(dto.packageDataStatus), items,
    reviewNote: typeof dto.reviewNote === "string" ? dto.reviewNote.trim() : undefined,
    notes: typeof dto.notes === "string" ? dto.notes : undefined,
    branchId: typeof dto.branchId === "string" ? dto.branchId : undefined,
    relayId: typeof dto.hubRelayLocationId === "string" ? dto.hubRelayLocationId : undefined,
    createdAt: dto.createdAt === undefined ? undefined : time(dto.createdAt),
    updatedAt: dto.updatedAt === undefined ? undefined : time(dto.updatedAt),
    reviewedAt: dto.reviewedAt === undefined ? null : nullable(dto.reviewedAt, time),
    stops: dto.stops === undefined ? [] : list(dto.stops, value => {
      const stop = object(value);
      const point = typeof stop.latitude === "number" && typeof stop.longitude === "number" &&
        Number.isFinite(stop.latitude) && Math.abs(stop.latitude)<=90 && Number.isFinite(stop.longitude) && Math.abs(stop.longitude)<=180
        ? {latitude:stop.latitude, longitude:stop.longitude} : undefined;
      return { ...(point ? { point } : {}), type: text(stop.type), locationId: nullable(stop.locationId, text), address: text(stop.address),
        minutes: stop.serviceDurationMinutes == null ? undefined : integer(stop.serviceDurationMinutes, 0, 1440),
        email: typeof stop.contactEmail === "string" ? stop.contactEmail : undefined, contact: text(stop.contactName), phone: text(stop.contactPhone) };
    }),
  };
}
export const orderPage = (value: unknown, customerId: string) => page(value, item => order(item, customerId));
function location(value: unknown) {
  return nullable(value, raw => { const obj = object(raw); return { id: text(obj.id), name: text(obj.name) }; });
}
function event(value: unknown) {
  const obj = object(value);
  return { id: text(obj.id), type: text(obj.eventType), at: time(obj.occurredAt),
    location: obj.location === undefined ? null : location(obj.location) };
}
function packageEvent(value: unknown) {
  const obj = object(value), base = event(obj);
  const scoped = base.type === "WAREHOUSE_DISCREPANCY" || base.type === "WAREHOUSE_RECEIVED" &&
    (obj.acceptedAt !== undefined || obj.tripId !== undefined || obj.stopId !== undefined);
  // A partial receipt must never fall back to a legacy occurredAt attribution.
  return { ...base, scoped,
    missing: base.type === "WAREHOUSE_DISCREPANCY" && obj.receiptResult === "MISSING",
    condition: obj.receiptCondition === "GOOD" || obj.receiptCondition === "DAMAGED" ? String(obj.receiptCondition) : undefined,
    acceptedAt: scoped && obj.acceptedAt != null ? time(obj.acceptedAt) : undefined,
    tripId: scoped && obj.tripId != null ? text(obj.tripId) : undefined,
    stopId: scoped && obj.stopId != null ? text(obj.stopId) : undefined };
}
type EtaRestMetadata = { restBasis?: "PLANNED_TIMELINE" | "DRIVER_REPORTED"; includedRestSec?: number };
export function readEtaRestMetadata(basis: unknown, seconds: unknown): EtaRestMetadata {
  if ((basis !== "PLANNED_TIMELINE" && basis !== "DRIVER_REPORTED") ||
    typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 0) return {};
  return { restBasis: basis, includedRestSec: seconds };
}

function visitMetadata(row: Record<string, unknown>): Partial<Record<
  "plannedWarehouseArrivalAt" | "predictedWarehouseArrivalAt" | "actualWarehouseArrivalAt" | "predictedHandlingAt" |
  "predictionCalculatedAt" | "predictionUnavailableReason" | "handlingUnavailableReason", string>> {
  const optionalTime = (value: unknown) => value == null ? undefined : time(value);
  return {
    plannedWarehouseArrivalAt: optionalTime(row.plannedWarehouseArrivalAt),
    predictedWarehouseArrivalAt: optionalTime(row.predictedWarehouseArrivalAt),
    actualWarehouseArrivalAt: optionalTime(row.actualWarehouseArrivalAt),
    predictedHandlingAt: optionalTime(row.predictedHandlingAt),
    predictionCalculatedAt: optionalTime(row.predictionCalculatedAt),
    predictionUnavailableReason: row.predictionUnavailableReason == null ? undefined : text(row.predictionUnavailableReason),
    handlingUnavailableReason: row.handlingUnavailableReason == null ? undefined : text(row.handlingUnavailableReason),
  };
}

export type ShopLiveTracking = ReturnType<typeof readLiveTracking>;
function readLiveTracking(value: unknown) {
  const root = object(value);
  const asOf = time(root.asOf);
  return { asOf, trips: unique(list(root.trips, raw => {
    const trip = object(raw);
    const position = nullable(trip.position, rawPosition => {
      const gps = object(rawPosition);
      return { latitude: finite(gps.latitude, 90), longitude: finite(gps.longitude, 180), measuredAt: time(gps.measuredAt),
        ...(gps.receivedAt != null ? { receivedAt: time(gps.receivedAt) } : {}) };
    });
    const freshness = choices(trip.freshness, ["FRESH", "STALE", "MISSING"]);
    const packageIds = unique(list(trip.packageIds, text), id => id);
    ensure(packageIds.length > 0 && (freshness === "MISSING") === (position === null), "INVALID_TRACKING_SCOPE");
    const arrivals = unique(list(trip.arrivals, rawArrival => {
      const arrival = object(rawArrival);
      const ids = unique(list(arrival.packageIds, text), id => id);
      ensure(ids.length > 0 && ids.every(id => packageIds.includes(id)), "WRONG_TRACKING_PACKAGE_SCOPE");
      const predictedAt = nullable(arrival.predictedAt, time);
      const actualAt = nullable(arrival.actualAt, time);
      const predictionSource = nullable(arrival.predictionSource, value => choices(value, ["VALHALLA_PUBLISHED_PLAN"]));
      ensure(!predictedAt || (freshness === "FRESH" && !actualAt && Boolean(predictionSource)), "INVALID_LIVE_ETA");
      return { stopId: text(arrival.stopId), sequence: integer(arrival.sequence, 1), packageIds: ids,
        milestone: choices(arrival.milestone, ["ARRIVAL"]), plannedAt: nullable(arrival.plannedAt, time),
        actualAt, predictedAt, predictionSource, deadlineAt: nullable(arrival.deadlineAt, time),
        ...visitMetadata(arrival),
        ...(predictedAt || arrival.predictedWarehouseArrivalAt ? readEtaRestMetadata(arrival.restBasis, arrival.includedRestSec) : {}),
        risk: choices(arrival.risk, ["ON_TRACK", "AT_RISK", "LATE", "UNKNOWN"]) };
    }), arrival => arrival.stopId);
    return { tripId: text(trip.tripId), packageIds, position, freshness, arrivals };
  }), trip => trip.tripId) };
}

export function tracking(value: unknown, expected: { id: string; customerId: string }, authorizedCustomerId: string) {
  const dto = object(value);
  ensure(text(expected.customerId) === text(authorizedCustomerId) && dto.id === expected.id, "WRONG_ORDER_SCOPE");
  const packages = unique(list(dto.packages, value => {
    const p = object(value), t = nullable(p.currentTrip, object);
    return { id: text(p.id), code: text(p.packageCode), status: choices(p.status, packageStatuses),
      location: location(p.currentLocation), trip: t && { id: text(t.id), number: text(t.tripNumber) },
      tripIds: p.tripIds == null ? undefined : unique(list(p.tripIds, text), id => id),
      events: unique(list(p.events, packageEvent), e => e.id) };
  }), p => p.id);
  unique(packages.flatMap(pkg => pkg.events.filter(e => e.type === "WAREHOUSE_RECEIVED")), e => e.id);
  const stops = unique(list(dto.itinerary, value => {
    const s = object(value), t = object(s.trip);
    return { id: text(s.id), sequence: integer(s.sequence, 1), type: choices(s.stopType, stopTypes),
      status: choices(s.status, stopStatuses), actualArrival: nullable(s.actualArrivalTime, time),
      actualDeparture: nullable(s.actualDepartureTime, time), plannedArrival: nullable(s.plannedArrivalTime, time),
      plannedDeparture: nullable(s.plannedDepartureTime, time), location: location(s.location),
      trip: { id: text(t.id), number: text(t.tripNumber), version: integer(t.version, 1), status: choices(t.status, tripStatuses) } };
  }), s => s.id);
  const trips = new Map<string, typeof stops>();
  for (const stop of stops) {
    const group = trips.get(stop.trip.id) ?? [];
    ensure(group.every(other => other.trip.version === stop.trip.version && other.trip.status === stop.trip.status), "INCONSISTENT_TRIP");
    group.push(stop); trips.set(stop.trip.id, group);
  }
  const liveTracking = dto.liveTracking === undefined ? undefined : readLiveTracking(dto.liveTracking);
  for (const active of liveTracking?.trips ?? []) ensure(active.packageIds.every(id => packages.some(pkg =>
    pkg.id === id && pkg.status === "LOADED" && pkg.trip?.id === active.tripId)), "WRONG_TRACKING_CUSTODY");
  return { id: text(dto.id), status: choices(dto.status, orderStatuses), review: nullable(dto.reviewStatus, x => choices(x, reviewStatuses)),
    liveTracking, packages, trips: Array.from(trips.values()), events: unique(list(dto.events, event), e => e.id),
    itineraryLimit: integer(dto.itineraryLimit, 1), eventLimitPerStream: integer(dto.eventLimitPerStream, 1),
    gps: "UNSUPPORTED" as const, predictedEta: "UNSUPPORTED" as const, receiptProof: "UNRESOLVED" as const };
}
