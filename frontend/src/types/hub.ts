import type { Order } from './index';
import type { OrderLineInput } from './orders';
import { parseOrder } from './orders';

export interface HubPage<T> { items: T[]; total: number; page: number; pageSize: number }
export interface Warehouse { id: string; code: string; name: string; managingBranchId: string; address: string; provinceCode?: string | null; latitude: number; longitude: number; active?: boolean; timezone?: string; workStartTime?: string; workEndTime?: string; updatedAt?: string }
export interface HubRegion { id: string; code: string; name: string; active: boolean }
export interface HubNetworkBranch { id: string; code: string; name: string; active: boolean; regionId: string | null; updatedAt: string; warehouseCount: number }
export interface HubIntakeReview {
  state: 'AWAITING_QUOTE' | 'AWAITING_CUSTOMER' | 'AWAITING_SUPPLEMENT' | 'AWAITING_FINAL_QUOTE' | 'AWAITING_FINAL_CUSTOMER' | 'ACCEPTED' | 'CANCELLED';
  declaredCount: number; receivedCount: number; damagedCount: number; priorAmountVnd: string;
  amountVnd: number | null; missingPackageIds: string[]; extraPackageIds: string[];
}
export interface HubOrder extends Order { transportMode: 'HUB_TO_HUB'; reviewStatus: 'SUBMITTED' | 'NEEDS_INFORMATION' | 'APPROVED' | 'REJECTED' | null; hubCancellationPending?: boolean; hubRelayLocationId?: string; hubIntakeReview?: HubIntakeReview | null; hubEstimatedAmountVnd?: number | null; hubFinalAmountVnd?: number | null; hubAutomaticFreight?: boolean; hubPaidAt?: string | null; hubPaidAmountVnd?: number | null; fullWarehouseStops?: string[]; warehouseFullReportedAt?: Record<string, string | null>; hubCounterAutoReceipt?: boolean }
export interface HubReadyStop {
  id: string; type: 'PICKUP' | 'DELIVERY'; sequence: number; locationId: string;
  warehouseCode: string; warehouseName: string; address: string; latitude: number; longitude: number;
  windowStart: string | null; windowEnd: string | null; serviceDurationMinutes: number;
}
export interface HubReadyPackage { id: string; packageCode: string; lengthMm: number; widthMm: number; heightMm: number; weightG: string }
export interface HubReadyOrder {
  id: string; orderNumber: string; branchId: string; totalPackages: number; totalWeightKg: number; totalVolumeM3: number;
  stops: HubReadyStop[]; packages: HubReadyPackage[]; hubRelayLeg?: 'INBOUND' | 'OUTBOUND'; hubPartialRecovery?: boolean;
}
export interface HubOrderInput { customerId: string; sourceLocationId: string; destinationLocationId: string; relayLocationId?: string | null; sender: Contact; recipient: Contact; pickupServiceDurationMinutes: number; deliveryServiceDurationMinutes: number; items: OrderLineInput[]; notes?: string }
export function parseHubRelayTracking(value: unknown) {
  if (!hubRecord(value) || !Array.isArray(value.packages) || !Array.isArray(value.itinerary)) throw new Error('Hành trình trung chuyển không hợp lệ');
  const packages = value.packages.map(row => {
    if (!hubRecord(row) || !text(row.id) || !text(row.packageCode) || !text(row.status)) throw new Error('Kiện trung chuyển không hợp lệ');
    const location = hubRecord(row.currentLocation) && text(row.currentLocation.name) ? row.currentLocation.name : undefined;
    const trip = hubRecord(row.currentTrip) && text(row.currentTrip.tripNumber) ? row.currentTrip.tripNumber : undefined;
    const lastEvent = Array.isArray(row.events) ? row.events[row.events.length - 1] : undefined;
    const needsCheck = row.status === 'LOADED' && hubRecord(lastEvent) && lastEvent.eventType === 'WAREHOUSE_DISCREPANCY';
    return { id: row.id, packageCode: row.packageCode, status: row.status, location, trip, needsCheck };
  });
  const trips = new Map<string, { id: string; number: string; leg: 'INBOUND' | 'OUTBOUND'; status: string }>();
  for (const row of value.itinerary) {
    if (!hubRecord(row) || !hubRecord(row.trip)) continue;
    const trip = row.trip;
    if (text(trip.id) && text(trip.tripNumber) && text(trip.status) && (trip.hubRelayLeg === 'INBOUND' || trip.hubRelayLeg === 'OUTBOUND')) {
      trips.set(trip.id, { id: trip.id, number: trip.tripNumber, leg: trip.hubRelayLeg, status: trip.status });
    }
  }
  return { packages, trips: [...trips.values()] };
}
export interface Contact { name: string; phone: string; email?: string }
export interface WarehousePackage { id: string; packageCode: string; status?: string; orderId?: string | null; order?: { orderNumber: string } | null; version?: number; intakeReturnPending?: boolean; weightG?: string; lengthMm?: number; widthMm?: number; heightMm?: number; declaredLengthMm?: number | null; declaredWidthMm?: number | null; declaredHeightMm?: number | null; declaredWeightG?: string | null }
export interface ReceiptItem { id?: string; packageId: string; result: 'PENDING' | 'RECEIVED' | 'MISSING' | 'REJECTED' | 'RETURNED_TO_WAREHOUSE'; condition?: 'GOOD' | 'DAMAGED' | null; measuredLengthMm?: number | null; measuredWidthMm?: number | null; measuredHeightMm?: number | null; measuredWeightG?: string | null; discrepancyReason?: string | null }
export interface IntakeExtra { orderId: string; description: string; lengthMm: number; widthMm: number; heightMm: number; weightG: string; condition: 'GOOD' | 'DAMAGED'; cargoKind: 'STANDARD' | 'FRAGILE' | 'FROZEN' }
export interface ReceiptInput { receiptType: 'FROM_SHIPPER' | 'FROM_TRIP'; tripStopId?: string | null; handedOverByName?: string | null; notes?: string | null; items: ReceiptItem[]; intakeExtras?: IntakeExtra[] | null }
export interface Receipt extends ReceiptInput { id: string; receiptNumber: string; version: number; status: 'DRAFT' | 'CONFIRMED' | 'CANCELLED'; receivedAt?: string | null; recoveryPackageIds?: string[]; items: Array<ReceiptItem & { package?: WarehousePackage }> }
const warehouseReceiptResults = ['PENDING', 'RECEIVED', 'MISSING', 'REJECTED', 'RETURNED_TO_WAREHOUSE'] as const;
function isWarehouseReceiptResult(value: unknown): value is ReceiptItem['result'] {
  return warehouseReceiptResults.some(result => result === value);
}

export function parseWarehouseDestinationOrderRow(value: unknown) {
  if (!hubRecord(value) || !text(value.orderNumber) || typeof value.expectedCount !== 'number' ||
    typeof value.custodyCount !== 'number' || !Number.isSafeInteger(value.expectedCount) || !Number.isSafeInteger(value.custodyCount) ||
    value.custodyCount < 0 || value.expectedCount < value.custodyCount) throw new Error('Danh sách đơn đến kho không hợp lệ.');
  const { orderNumber, expectedCount, custodyCount } = value;
  const row = { orderNumber, expectedCount, custodyCount };
  const { collection } = value;
  if (collection === undefined) return { ...row, collection: undefined };
  if (!hubRecord(collection) || !text(collection.orderId) ||
    typeof collection.version !== 'number' || !Number.isSafeInteger(collection.version) || collection.version < 1 ||
    expectedCount <= 0 || custodyCount !== expectedCount) throw new Error('Thông tin bàn giao tại kho đích không hợp lệ.');
  return { ...row, collection: { orderId: collection.orderId, version: collection.version } };
}

export function parseWarehouseDestinationOrder(value: unknown) {
  const invalid = () => new Error('Kết quả tra cứu đơn tại kho không hợp lệ.');
  if (!hubRecord(value) || !text(value.orderNumber)) throw invalid();
  const { orderNumber, role, state, expectedCount, receivedCount, custodyCount } = value;
  if (role === 'RELAY' || role === 'SOURCE') return { orderNumber, role };
  if (role !== 'DESTINATION' && role !== 'TEMPORARY') throw invalid();
  if (state === 'CANCELLED') return { orderNumber, role, state };
  if ((state !== 'PENDING_SOURCE' && state !== 'COMPLETE' && state !== 'INCOMPLETE') ||
    typeof expectedCount !== 'number' || typeof receivedCount !== 'number' || typeof custodyCount !== 'number' ||
    ![expectedCount, receivedCount, custodyCount].every(n => Number.isSafeInteger(n) && n >= 0) ||
    receivedCount > custodyCount || custodyCount > expectedCount || !Array.isArray(value.packages) ||
    value.packages.length !== expectedCount) throw invalid();
  const packages = value.packages.map((pkg: unknown) => {
    if (!hubRecord(pkg) || !text(pkg.packageCode) || !isWarehouseReceiptResult(pkg.result) ||
      typeof pkg.atWarehouse !== 'boolean' || typeof pkg.damaged !== 'boolean' || typeof pkg.pendingReceipt !== 'boolean' ||
      (pkg.receiptNumber !== null && !text(pkg.receiptNumber))) throw invalid();
    const { packageCode, result, atWarehouse, damaged, pendingReceipt, receiptNumber } = pkg;
    return { packageCode, result, atWarehouse, damaged, pendingReceipt, receiptNumber };
  });
  return { orderNumber, role, state, expectedCount, receivedCount, custodyCount, packages };
}
export const handoffStepLabels = {
  DAMAGE_REVIEW: 'Chờ khách quyết định về kiện hư hỏng',
  COUNT: 'Chờ kho kiểm đếm',
  AWAITING_QUOTE: 'Chờ điều phối báo cước',
  AWAITING_CUSTOMER: 'Chờ khách xử lý chênh lệch',
  AWAITING_SUPPLEMENT: 'Chờ khách giao kiện bổ sung',
  AWAITING_FINAL_QUOTE: 'Chờ điều phối chốt cước cuối',
  AWAITING_FINAL_CUSTOMER: 'Chờ khách xác nhận cước cuối',
  PAY: 'Chờ kho thu tiền',
  WAIT_FINAL: 'Chờ xác nhận phiếu hoặc cước cuối',
} as const;
export interface InboundOrder {
  draftReceipts?: { id: string; version: number; receiptNumber: string; count: number; pending: boolean; shared: boolean }[];
  handoffStep?: keyof typeof handoffStepLabels;
  intakeSupplement?: boolean;
  payment?: { version: number; amountVnd: number | null };
  canCancelAtWarehouse?: boolean;
  counterIntake?: { version: number; amountVnd: number | null; canAccept: boolean; canSupplement: boolean; canCancel: boolean };
  damageReview?: { version: number; packages: { id: string; packageCode: string }[]; shippableCount: number; missingCount: number; amountVnd: number | null };
  id: string;
  orderNumber: string;
  customer: { name: string };
  declaredSenderName?: string | null;
  destinationWarehouseName?: string | null;
  packages: WarehousePackage[];
}
export interface WarehouseStop { id: string; earliestDepartureAt?: string | null; sequence?: number; visitId?: string; blockedByPreviousVisit?: boolean; visitSize?: number; gpsDeparture?: boolean; departureReadyAt?: string | null; stopType: string; status: string; actualArrivalTime: string | null; actualDepartureTime: string | null; plannedArrivalTime: string | null; trip: { id: string; tripNumber: string; version: number; status: string; primaryDriverName?: string; departureDriverStatus?: 'ASSIGNED' | 'ACCEPTED' | 'REJECTED' | null; hubRelayLeg?: 'INBOUND' | 'OUTBOUND' | null; vehicle?: { plateNumber: string; status?: string } }; tasks: Array<{ id: string; action: 'LOAD' | 'UNLOAD'; plannedQuantity?: number; actualQuantity: number | null; package: WarehousePackage | null }>; cancellations?: Array<{ orderId: string; orderNumber: string; packageCodes: string[] }>; recoveryPackageIds?: string[] }
export interface FreightTariffInput { referenceTripNumber: string; referenceLoadKg: number; minimumVnd: number; volumetricKgPerM3: number }
export interface ServiceRoute { id: string; sourceLocationId: string; destinationLocationId: string; effectiveFrom: string; effectiveTo: string | null; active: boolean; updatedAt?: string; commonFreightPolicyVersion?: number; freightTariff?: (FreightTariffInput & { operatingCostVnd: number }) | null }
export interface WarehouseVehicleIdentity { id: string; plateNumber: string; updatedAt: string }
export type ParkedWarehouseVehicle = WarehouseVehicleIdentity & { status: string } & (
  | { warehousePresentSince: string; source: 'TRIP' | 'WAREHOUSE' }
  | { warehousePresentSince: null; source: 'LAST_POSITION' | 'REGISTERED_DEPOT'; lastLocationAt: string | null }
);
export type WarehouseVehicleLookup =
  | { state: 'CHECK_IN'; vehicle: WarehouseVehicleIdentity }
  | { state: 'NOT_FOUND' | 'PARKED' | 'TRIP' | 'OTHER_WAREHOUSE' | 'OUTSIDE_HOME_DEPOT' | 'UNAVAILABLE' };
export interface HubDoorType { id: string; name: string; code: string; widthCm: number; heightCm: number; rearDoorWidthMm: number | null; rearDoorHeightMm: number | null; updatedAt: string }

export function hubRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }

export interface DriverIncidentReport {
  id: string;
  note: string | null;
  observedAt: string | null;
  occurredAt: string;
  driverName: string | null;
  tripNumber: string;
  locationName: string;
  packageCode: string;
  orderNumber: string | null;
}

export function parseDriverIncidentReport(value: unknown): DriverIncidentReport {
  if (!hubRecord(value) || !text(value.id) || !text(value.tripNumber) || !text(value.packageCode)
    || typeof value.locationName !== 'string' || !text(value.occurredAt) || !Number.isFinite(Date.parse(value.occurredAt))
    || (value.observedAt !== null && (!text(value.observedAt) || !Number.isFinite(Date.parse(value.observedAt))))
    || (value.note !== null && typeof value.note !== 'string')
    || (value.driverName !== null && typeof value.driverName !== 'string')
    || (value.orderNumber !== null && typeof value.orderNumber !== 'string')) {
    throw new Error('Báo cáo sự cố của tài xế không hợp lệ');
  }
  const { id, note, observedAt, occurredAt, driverName, tripNumber, locationName, packageCode, orderNumber } = value;
  return { id, note, observedAt, occurredAt, driverName, tripNumber, locationName, packageCode, orderNumber };
}
const text = (v: unknown): v is string => typeof v === 'string';
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export function parseHubPage<T>(v: unknown, parse: (item: unknown) => T): HubPage<T> {
  if (!hubRecord(v) || !Array.isArray(v.items) || !number(v.total) || !Number.isInteger(v.total) || v.total < 0 || !number(v.page) || !Number.isInteger(v.page) || v.page < 1 || !number(v.pageSize) || !Number.isInteger(v.pageSize) || v.pageSize < 1) throw new Error('Danh sách liên kho không hợp lệ');
  return { total: v.total, page: v.page, pageSize: v.pageSize, items: v.items.map(parse) };
}
export function parseWarehouse(v: unknown): Warehouse {
  if (!hubRecord(v) || !text(v.id) || !text(v.code) || !text(v.name) || !text(v.address) || !text(v.managingBranchId) || !number(v.latitude) || !number(v.longitude)) throw new Error('Thông tin kho không hợp lệ');
  return { id: v.id, code: v.code, name: v.name, address: v.address, managingBranchId: v.managingBranchId, latitude: v.latitude, longitude: v.longitude,
    ...(text(v.updatedAt) && Number.isFinite(Date.parse(v.updatedAt)) ? { updatedAt: v.updatedAt } : {}),
    ...(text(v.timezone) ? { timezone: v.timezone } : {}),
    ...(text(v.provinceCode) ? { provinceCode: v.provinceCode } : {}), ...(typeof v.active === 'boolean' ? { active: v.active } : {}), ...(text(v.workStartTime) ? { workStartTime: v.workStartTime } : {}), ...(text(v.workEndTime) ? { workEndTime: v.workEndTime } : {}) };
}
export function parseHubRegion(v: unknown): HubRegion {
  if (!hubRecord(v) || !text(v.id) || !text(v.code) || !text(v.name) || typeof v.active !== 'boolean') throw new Error('Thông tin miền không hợp lệ');
  return { id: v.id, code: v.code, name: v.name, active: v.active };
}
export function parseHubNetworkBranch(v: unknown): HubNetworkBranch {
  if (!hubRecord(v) || !text(v.id) || !text(v.code) || !text(v.name) || typeof v.active !== 'boolean' || (v.regionId !== null && !text(v.regionId))
    || !text(v.updatedAt) || !Number.isFinite(Date.parse(v.updatedAt)) || !hubRecord(v._count) || !number(v._count.managedLocations) || !Number.isSafeInteger(v._count.managedLocations) || v._count.managedLocations < 0) throw new Error('Cấu hình chi nhánh không hợp lệ');
  return { id: v.id, code: v.code, name: v.name, active: v.active, regionId: v.regionId, updatedAt: v.updatedAt, warehouseCount: v._count.managedLocations };
}
export function parseHubOrder(v: unknown): HubOrder {
  const order = parseOrder(v);
  if (order.transportMode !== 'HUB_TO_HUB' || ![null, 'SUBMITTED', 'NEEDS_INFORMATION', 'APPROVED', 'REJECTED'].includes(order.reviewStatus ?? null)) throw new Error('Yêu cầu không thuộc luồng liên kho');
  const intake = hubRecord(v) ? v.hubIntakeReview : undefined;
  const fullStops = hubRecord(v) ? v.fullWarehouseStops : undefined;
  const fullReportedAt = hubRecord(v) ? v.warehouseFullReportedAt : undefined;
  return { ...order, transportMode: 'HUB_TO_HUB', reviewStatus: order.reviewStatus ?? null,
    ...(Array.isArray(fullStops) ? { fullWarehouseStops: fullStops.filter(text) } : {}),
    ...(hubRecord(fullReportedAt) ? { warehouseFullReportedAt: Object.fromEntries(
      Object.entries(fullReportedAt).filter((entry): entry is [string, string | null] => nullableTimestamp(entry[1])),
    ) } : {}),
    ...(hubRecord(v) && number(v.hubEstimatedAmountVnd) ? { hubEstimatedAmountVnd: v.hubEstimatedAmountVnd } : {}),
    ...(hubRecord(v) && number(v.hubFinalAmountVnd) ? { hubFinalAmountVnd: v.hubFinalAmountVnd } : {}),
    ...(hubRecord(v) && typeof v.hubAutomaticFreight === 'boolean' ? { hubAutomaticFreight: v.hubAutomaticFreight } : {}),
    ...(hubRecord(v) && number(v.hubPaidAmountVnd) ? { hubPaidAmountVnd: v.hubPaidAmountVnd } : {}),
    ...(hubRecord(v) && nullableTimestamp(v.hubPaidAt) ? { hubPaidAt: v.hubPaidAt } : {}),
    ...(intake != null ? { hubIntakeReview: parseHubIntake(intake) } : {}),
    hubCancellationPending: hubRecord(v) && v.hubCancellationPending === true,
    ...(hubRecord(v) && v.hubCounterAutoReceipt === true ? { hubCounterAutoReceipt: true } : {}),
    ...(hubRecord(v) && typeof v.hubRelayLocationId === 'string' ? { hubRelayLocationId: v.hubRelayLocationId } : {}) };
}
function parseHubIntake(v: unknown): HubIntakeReview {
  if (!hubRecord(v) || !['AWAITING_QUOTE', 'AWAITING_CUSTOMER', 'AWAITING_SUPPLEMENT', 'AWAITING_FINAL_QUOTE', 'AWAITING_FINAL_CUSTOMER', 'ACCEPTED', 'CANCELLED'].includes(String(v.state))
    || ![v.declaredCount, v.receivedCount, v.damagedCount].every(n => number(n) && Number.isSafeInteger(n) && n >= 0)
    || !text(v.priorAmountVnd) || !(v.amountVnd === null || (number(v.amountVnd) && Number.isSafeInteger(v.amountVnd) && v.amountVnd >= 0))
    || ![v.missingPackageIds, v.extraPackageIds].every(ids => Array.isArray(ids) && ids.every(text))) throw new Error('Dữ liệu đối soát kiện không hợp lệ');
  return v as unknown as HubIntakeReview;
}
const positiveInteger = (value: unknown): value is number => number(value) && Number.isSafeInteger(value) && value > 0;
const nullableTimestamp = (value: unknown): value is string | null => value === null || (text(value) && Number.isFinite(Date.parse(value)));

function parseHubReadyStop(v: unknown): HubReadyStop {
  if (!hubRecord(v) || !text(v.id) || (v.type !== 'PICKUP' && v.type !== 'DELIVERY')
    || !positiveInteger(v.sequence) || !text(v.locationId) || !text(v.warehouseCode) || !text(v.warehouseName)
    || !text(v.address) || !number(v.latitude) || !number(v.longitude)
    || !nullableTimestamp(v.windowStart) || !nullableTimestamp(v.windowEnd)
    || !number(v.serviceDurationMinutes) || !Number.isInteger(v.serviceDurationMinutes) || v.serviceDurationMinutes < 0) {
    throw new Error('Điểm lấy/giao của đơn READY không hợp lệ');
  }
  return {
    id: v.id, type: v.type, sequence: v.sequence, locationId: v.locationId,
    warehouseCode: v.warehouseCode, warehouseName: v.warehouseName, address: v.address, latitude: v.latitude, longitude: v.longitude,
    windowStart: v.windowStart, windowEnd: v.windowEnd, serviceDurationMinutes: v.serviceDurationMinutes,
  };
}

function parseHubReadyPackage(v: unknown): HubReadyPackage {
  if (!hubRecord(v) || !text(v.id) || !text(v.packageCode) || !positiveInteger(v.lengthMm)
    || !positiveInteger(v.widthMm) || !positiveInteger(v.heightMm) || !text(v.weightG) || !/^[1-9][0-9]*$/.test(v.weightG)) {
    throw new Error('Kiện READY không hợp lệ');
  }
  return { id: v.id, packageCode: v.packageCode, lengthMm: v.lengthMm, widthMm: v.widthMm, heightMm: v.heightMm, weightG: v.weightG };
}

export function parseHubReadyOrder(v: unknown): HubReadyOrder {
  if (!hubRecord(v) || !text(v.id) || !text(v.orderNumber) || !text(v.branchId)
    || !positiveInteger(v.totalPackages) || !number(v.totalWeightKg) || v.totalWeightKg <= 0
    || !number(v.totalVolumeM3) || v.totalVolumeM3 <= 0
    || !Array.isArray(v.stops) || v.stops.length !== 2 || !Array.isArray(v.packages) || v.packages.length !== v.totalPackages) {
    throw new Error('Dữ liệu đơn READY không hợp lệ');
  }
  const stops = v.stops.map(parseHubReadyStop);
  if (v.hubRelayLeg !== undefined && v.hubRelayLeg !== 'INBOUND' && v.hubRelayLeg !== 'OUTBOUND') throw new Error('Chặng trung chuyển không hợp lệ');
  if (stops[0].type !== 'PICKUP' || stops[1].type !== 'DELIVERY') throw new Error('Đơn READY phải có điểm lấy trước điểm giao');
  return {
    id: v.id, orderNumber: v.orderNumber, branchId: v.branchId, totalPackages: v.totalPackages,
    totalWeightKg: v.totalWeightKg, totalVolumeM3: v.totalVolumeM3, stops, packages: v.packages.map(parseHubReadyPackage),
    ...(v.hubRelayLeg ? { hubRelayLeg: v.hubRelayLeg } : {}),
    ...(v.hubPartialRecovery === true ? { hubPartialRecovery: true } : {}),
  };
}
function assertWarehousePackage(v: unknown): asserts v is WarehousePackage {
  if (!hubRecord(v) || !text(v.id) || !text(v.packageCode) || (v.weightG != null && (!text(v.weightG) || !/^[1-9][0-9]*$/.test(v.weightG)))) throw new Error('Thông tin kiện không hợp lệ');
  for (const key of ['lengthMm','widthMm','heightMm','declaredLengthMm','declaredWidthMm','declaredHeightMm']) if (v[key] != null && (!number(v[key]) || !Number.isSafeInteger(v[key]) || Number(v[key]) <= 0)) throw new Error('Số đo kiện không hợp lệ');
  if (v.declaredWeightG != null && (!text(v.declaredWeightG) || !/^[1-9][0-9]*$/.test(v.declaredWeightG))) throw new Error('Bản khai khối lượng không hợp lệ');
  for (const key of ['status', 'orderId']) if (v[key] != null && !text(v[key])) throw new Error('Trạng thái kiện không hợp lệ');
  if (v.order != null && (!hubRecord(v.order) || !text(v.order.orderNumber))) throw new Error('Mã đơn của kiện không hợp lệ');
  // Optional fields were validated above; preserve the evidence fields returned by the server.
}
export function parseWarehousePackage(v: unknown): WarehousePackage { assertWarehousePackage(v); return v; }
function assertReceipt(v: unknown): asserts v is Receipt {
  if (!hubRecord(v) || !text(v.id) || !text(v.receiptNumber) || !number(v.version) || !Number.isInteger(v.version) || !['DRAFT','CONFIRMED','CANCELLED'].includes(String(v.status)) || !['FROM_SHIPPER','FROM_TRIP'].includes(String(v.receiptType)) || !Array.isArray(v.items)) throw new Error('Phiếu kho không hợp lệ');
  for (const key of ['tripStopId', 'handedOverByName', 'notes', 'receivedAt']) if (v[key] != null && !text(v[key])) throw new Error('Thông tin phiếu không hợp lệ');
  if (v.recoveryPackageIds !== undefined && (!Array.isArray(v.recoveryPackageIds) || !v.recoveryPackageIds.every(text))) throw new Error('Danh sách kiện cần giữ không hợp lệ');
  if (v.intakeExtras != null && (!Array.isArray(v.intakeExtras) || !v.intakeExtras.every(row => hubRecord(row) &&
      text(row.orderId) && text(row.description) && text(row.weightG) && /^[1-9][0-9]{0,15}$/.test(row.weightG) &&
      [row.lengthMm, row.widthMm, row.heightMm].every(positiveInteger) && ['GOOD', 'DAMAGED'].includes(String(row.condition)) &&
      ['STANDARD', 'FRAGILE', 'FROZEN'].includes(String(row.cargoKind))))) {
    throw new Error('Kiện ngoài bản khai không hợp lệ');
  }
  for (const i of v.items) {
    if (!hubRecord(i) || !text(i.packageId) || !['PENDING','RECEIVED','MISSING','REJECTED','RETURNED_TO_WAREHOUSE'].includes(String(i.result)) || (i.condition != null && !['GOOD','DAMAGED'].includes(String(i.condition)))) throw new Error('Chi tiết kiểm đếm không hợp lệ');
    if (i.package !== undefined) {
      assertWarehousePackage(i.package);
      if (i.package.id !== i.packageId) throw new Error('Kiện không khớp với phiếu kiểm đếm');
    }
    for (const k of ['measuredLengthMm','measuredWidthMm','measuredHeightMm']) if (i[k] != null && (!number(i[k]) || !Number.isSafeInteger(i[k]) || Number(i[k]) <= 0)) throw new Error('Số đo kiểm đếm không hợp lệ');
    if (i.measuredWeightG != null && (!text(i.measuredWeightG) || !/^[1-9][0-9]*$/.test(i.measuredWeightG))) throw new Error('Khối lượng kiểm đếm không hợp lệ');
    for (const key of ['id', 'discrepancyReason']) if (i[key] != null && !text(i[key])) throw new Error('Chi tiết phiếu không hợp lệ');
  }
}
export function parseReceipt(v: unknown): Receipt { assertReceipt(v); return v; }
export function parseInbound(v: unknown): InboundOrder {
  if (!hubRecord(v) || !text(v.id) || !text(v.orderNumber) || !hubRecord(v.customer) || !text(v.customer.name) || !Array.isArray(v.packages)) throw new Error('Danh sách chờ nhận không hợp lệ');
  const { declaredSenderName, destinationWarehouseName } = v;
  const payment = v.payment;
  const handoffStep = v.handoffStep;
  const drafts = v.draftReceipts;
  if (drafts !== undefined && !Array.isArray(drafts)) throw new Error('Danh sách phiếu nháp không hợp lệ');
  const draftReceipts = drafts?.map(d => {
    if (!hubRecord(d) || !text(d.id) || !text(d.receiptNumber) || !positiveInteger(d.version) || !positiveInteger(d.count)
      || typeof d.pending !== 'boolean' || typeof d.shared !== 'boolean') throw new Error('Phiếu nháp không hợp lệ');
    return { id: d.id, version: d.version, receiptNumber: d.receiptNumber, count: d.count, pending: d.pending, shared: d.shared };
  });
  const canCancelAtWarehouse = v.canCancelAtWarehouse;
  if (canCancelAtWarehouse !== undefined && typeof canCancelAtWarehouse !== 'boolean') throw new Error('Thông tin hủy tại kho không hợp lệ');
  const counter = v.counterIntake;
  let counterIntake: InboundOrder['counterIntake'];
  if (counter !== undefined) {
    if (!hubRecord(counter) || !positiveInteger(counter.version) ||
      !(counter.amountVnd === null || counter.amountVnd === 0 || positiveInteger(counter.amountVnd)) ||
      typeof counter.canAccept !== 'boolean' || typeof counter.canSupplement !== 'boolean' || typeof counter.canCancel !== 'boolean') {
      throw new Error('Thông tin đối soát đơn tại quầy không hợp lệ');
    }
    counterIntake = { version: counter.version, amountVnd: counter.amountVnd,
      canAccept: counter.canAccept, canSupplement: counter.canSupplement, canCancel: counter.canCancel };
  }
  const damage = v.damageReview;
  let damageReview: InboundOrder['damageReview'];
  if (damage !== undefined) {
    if (!hubRecord(damage) || !positiveInteger(damage.version) || !Array.isArray(damage.packages) || !damage.packages.length ||
        !(damage.shippableCount === 0 || positiveInteger(damage.shippableCount)) ||
        !(damage.missingCount === 0 || positiveInteger(damage.missingCount)) ||
        !(damage.amountVnd === null || positiveInteger(damage.amountVnd))) {
      throw new Error('Thông tin đối soát kiện hư hỏng không hợp lệ');
    }
    damageReview = { version: damage.version, amountVnd: damage.amountVnd, shippableCount: damage.shippableCount,
      missingCount: damage.missingCount, packages: damage.packages.map(pkg => {
      if (!hubRecord(pkg) || !text(pkg.id) || !text(pkg.packageCode)) throw new Error('Thông tin kiện hư hỏng không hợp lệ');
      return { id: pkg.id, packageCode: pkg.packageCode };
    }) };
  }
  if (handoffStep !== undefined && (typeof handoffStep !== 'string' || !Object.prototype.hasOwnProperty.call(handoffStepLabels, handoffStep))) {
    throw new Error('Trạng thái bàn giao không hợp lệ');
  }
  if (payment !== undefined && (!hubRecord(payment) || typeof payment.version !== 'number' ||
    !Number.isSafeInteger(payment.version) || payment.version < 1 ||
    !(payment.amountVnd === null || (typeof payment.amountVnd === 'number' && Number.isSafeInteger(payment.amountVnd) && payment.amountVnd >= 0)))) {
    throw new Error('Thông tin thanh toán khi bàn giao không hợp lệ');
  }
  if ((declaredSenderName != null && !text(declaredSenderName)) ||
    (destinationWarehouseName != null && !text(destinationWarehouseName))) throw new Error('Thông tin đơn chờ nhận không hợp lệ');
  return {
    id: v.id,
    orderNumber: v.orderNumber,
    intakeSupplement: v.intakeSupplement === true,
    customer: { name: v.customer.name },
    declaredSenderName,
    destinationWarehouseName,
    handoffStep: handoffStep as InboundOrder['handoffStep'],
    draftReceipts,
    ...(payment === undefined ? {} : { payment: payment as NonNullable<InboundOrder['payment']> }),
    canCancelAtWarehouse,
    counterIntake,
    damageReview,
    packages: v.packages.map(parseWarehousePackage),
  };
}
export interface WarehouseStop {
  receiptDraft?: Pick<Receipt, 'id' | 'receiptNumber' | 'version'> & { hasPendingItems: boolean } | null;
}

function assertWarehouseStop(v: unknown): asserts v is WarehouseStop {
  if (!hubRecord(v) || !text(v.id) || !text(v.status) || !text(v.stopType) || !hubRecord(v.trip) || !text(v.trip.id) || !text(v.trip.tripNumber) || !text(v.trip.status) || !number(v.trip.version) || !Array.isArray(v.tasks)) throw new Error('Nhiệm vụ kho không hợp lệ');
  if (v.sequence !== undefined && (!number(v.sequence) || !Number.isInteger(v.sequence))) throw new Error('Thứ tự điểm dừng tại kho không hợp lệ');
  if (v.blockedByPreviousVisit !== undefined && typeof v.blockedByPreviousVisit !== 'boolean') throw new Error('Trạng thái lượt ghé không hợp lệ');
  if (v.visitSize !== undefined && (!number(v.visitSize) || !Number.isInteger(v.visitSize) || v.visitSize < 1)) throw new Error('Số điểm không hợp lệ');
  if (v.visitId !== undefined && !text(v.visitId)) throw new Error('Lượt ghé kho không hợp lệ');
  if (v.gpsDeparture !== undefined && typeof v.gpsDeparture !== 'boolean') throw new Error('Chế độ xác nhận rời kho không hợp lệ');
  if (v.departureReadyAt != null && (!text(v.departureReadyAt) || !Number.isFinite(Date.parse(v.departureReadyAt)))) throw new Error('Mốc được phép rời kho không hợp lệ');
  if (v.earliestDepartureAt != null && (!text(v.earliestDepartureAt) || !Number.isFinite(Date.parse(v.earliestDepartureAt)))) throw new Error('Giờ khởi hành không hợp lệ');
  if (v.trip.hubRelayLeg != null && v.trip.hubRelayLeg !== 'INBOUND' && v.trip.hubRelayLeg !== 'OUTBOUND') throw new Error('Chặng của chuyến tại kho không hợp lệ');
  const driverStatus = v.trip.departureDriverStatus;
  if (v.trip.primaryDriverName !== undefined && !text(v.trip.primaryDriverName)) throw new Error('Tên tài xế của chuyến tại kho không hợp lệ');
  if (driverStatus != null && driverStatus !== 'ASSIGNED' && driverStatus !== 'ACCEPTED' && driverStatus !== 'REJECTED') throw new Error('Trạng thái nhận chuyến của tài xế không hợp lệ');
  if (v.trip.vehicle !== undefined && (!hubRecord(v.trip.vehicle) || !text(v.trip.vehicle.plateNumber))) throw new Error('Xe của chuyến tại kho không hợp lệ');
  if (hubRecord(v.trip.vehicle) && v.trip.vehicle.status !== undefined && !text(v.trip.vehicle.status)) throw new Error('Trạng thái xe của chuyến không hợp lệ');
  if (v.recoveryPackageIds !== undefined && (!Array.isArray(v.recoveryPackageIds) || !v.recoveryPackageIds.every(text))) throw new Error('Danh sách kiện cần giữ không hợp lệ');
  if (v.receiptDraft != null && (!hubRecord(v.receiptDraft) || !text(v.receiptDraft.id) || !text(v.receiptDraft.receiptNumber) ||
    !positiveInteger(v.receiptDraft.version) || typeof v.receiptDraft.hasPendingItems !== 'boolean')) throw new Error('Phiếu nháp tại điểm dừng không hợp lệ');
  for (const t of v.tasks) {
    if (!hubRecord(t) || !text(t.id) || !['LOAD','UNLOAD'].includes(String(t.action)) || (t.actualQuantity !== null && !number(t.actualQuantity))) throw new Error('Tác vụ kiện không hợp lệ');
    if (t.plannedQuantity !== undefined && (!number(t.plannedQuantity) || !Number.isSafeInteger(t.plannedQuantity) || t.plannedQuantity < 1)) throw new Error('Số lượng kiện kế hoạch không hợp lệ');
    if (t.package != null) parseWarehousePackage(t.package);
  }
  if (v.cancellations !== undefined && (!Array.isArray(v.cancellations) || v.cancellations.some(c =>
    !hubRecord(c) || !text(c.orderId) || !text(c.orderNumber) || !Array.isArray(c.packageCodes) || c.packageCodes.some(code => !text(code))))) {
    throw new Error('Danh sách kiện chờ nhận lại không hợp lệ');
  }
  for (const k of ['actualArrivalTime','actualDepartureTime','plannedArrivalTime']) if (v[k] != null && (!text(v[k]) || !Number.isFinite(Date.parse(String(v[k]))))) throw new Error('Thời gian điểm dừng không hợp lệ');
}
export function parseWarehouseStop(v: unknown): WarehouseStop { assertWarehouseStop(v); return v; }
function assertServiceRoute(v: unknown): asserts v is ServiceRoute {
  if (hubRecord(v) && v.updatedAt !== undefined && (!text(v.updatedAt) || !Number.isFinite(Date.parse(v.updatedAt)))) throw new Error('Phiên bản tuyến không hợp lệ');
  if (!hubRecord(v) || !text(v.id) || !text(v.sourceLocationId) || !text(v.destinationLocationId) || !text(v.effectiveFrom) || !Number.isFinite(Date.parse(v.effectiveFrom)) || (v.effectiveTo !== null && (!text(v.effectiveTo) || !Number.isFinite(Date.parse(v.effectiveTo)))) || typeof v.active !== 'boolean') throw new Error('Tuyến phục vụ không hợp lệ');
}
export function parseServiceRoute(v: unknown): ServiceRoute {
  assertServiceRoute(v);
  if (v.commonFreightPolicyVersion !== undefined && !positiveInteger(v.commonFreightPolicyVersion)) throw new Error('Phiên bản biểu cước chung không hợp lệ');
  if (v.freightTariff != null) {
    const tariff = v.freightTariff;
    if (!hubRecord(tariff) || !text(tariff.referenceTripNumber) || !positiveInteger(tariff.referenceLoadKg) ||
      !positiveInteger(tariff.operatingCostVnd) || !positiveInteger(tariff.volumetricKgPerM3) ||
      !number(tariff.minimumVnd) || !Number.isSafeInteger(tariff.minimumVnd) || tariff.minimumVnd < 0) {
      throw new Error('Biểu cước tuyến không hợp lệ');
    }
  }
  return v;
}
function vehicleIdentity(v: Record<string, unknown>): WarehouseVehicleIdentity {
  if (!text(v.id) || !text(v.plateNumber) || !text(v.updatedAt) || !Number.isFinite(Date.parse(v.updatedAt))) {
    throw new Error('Thông tin xe không hợp lệ');
  }
  return { id: v.id, plateNumber: v.plateNumber, updatedAt: v.updatedAt };
}
export function parseParkedWarehouseVehicle(v: unknown): ParkedWarehouseVehicle {
  if (hubRecord(v) && text(v.status)) {
    if ((v.source === 'TRIP' || v.source === 'WAREHOUSE') && text(v.warehousePresentSince) && Number.isFinite(Date.parse(v.warehousePresentSince))) {
      return { ...vehicleIdentity(v), status: v.status, warehousePresentSince: v.warehousePresentSince, source: v.source };
    }
    if ((v.source === 'LAST_POSITION' || v.source === 'REGISTERED_DEPOT') && v.warehousePresentSince === null &&
      (v.lastLocationAt === null || (text(v.lastLocationAt) && Number.isFinite(Date.parse(v.lastLocationAt))))) {
      return { ...vehicleIdentity(v), status: v.status, warehousePresentSince: null, source: v.source, lastLocationAt: v.lastLocationAt };
    }
  }
  throw new Error('Thông tin vị trí xe tại kho không hợp lệ');
}
export function parseWarehouseVehicleLookup(v: unknown): WarehouseVehicleLookup {
  if (hubRecord(v)) {
    switch (v.state) {
      case 'CHECK_IN': if (hubRecord(v.vehicle)) return { state: v.state, vehicle: vehicleIdentity(v.vehicle) }; break;
      case 'NOT_FOUND': case 'PARKED': case 'TRIP': case 'OTHER_WAREHOUSE': case 'OUTSIDE_HOME_DEPOT': case 'UNAVAILABLE':
        return { state: v.state };
    }
  }
  throw new Error('Kết quả tra biển số không hợp lệ');
}
export function parseDoorType(v: unknown): HubDoorType {
  if (!hubRecord(v) || !text(v.id) || !text(v.name) || !text(v.code) || !number(v.widthCm) || !number(v.heightCm) || !text(v.updatedAt) || !Number.isFinite(Date.parse(v.updatedAt))
    || ![v.rearDoorWidthMm, v.rearDoorHeightMm].every(n => n === null || (number(n) && Number.isInteger(n) && n > 0))) throw new Error('Kích thước cửa xe không hợp lệ');
  return { id: v.id, name: v.name, code: v.code, widthCm: v.widthCm, heightCm: v.heightCm, rearDoorWidthMm: v.rearDoorWidthMm === null ? null : Number(v.rearDoorWidthMm), rearDoorHeightMm: v.rearDoorHeightMm === null ? null : Number(v.rearDoorHeightMm), updatedAt: v.updatedAt };
}
