import { apiClient } from './client';
import { HubOrderInput, ReceiptInput, parseDoorType, parseHubOrder, parseHubPage, parseHubReadyOrder, parseInbound, parseReceipt, parseServiceRoute, parseWarehouse, parseWarehouseDestinationOrder, parseWarehouseDestinationOrderRow, parseWarehousePackage, parseWarehouseStop, parseHubRegion, parseHubNetworkBranch } from '../types/hub';
import { parseDriverIncidentReport, parseHubRelayTracking, parseParkedWarehouseVehicle, parseWarehouseVehicleLookup } from '../types/hub';
import type { FreightTariffInput } from '../types/hub';

const command = (key: string) => ({ headers: { 'Idempotency-Key': key }, timeout: 25000 });
const warehousePageRequest = (page: number) => ({ params: { page, pageSize: 25 }, timeout: 15000 });
export interface HubOrderFilters { search?: string; status?: string; reviewStatus?: string; packageStatus?: string; sourceLocationId?: string; destinationLocationId?: string; customerId?: string; sourceBranchId?: string; createdFrom?: string; createdTo?: string; warehouseReceiving?: 'FULL' }
export interface HubRouteFilters { status?: 'current' | 'all' | 'inactive' | 'scheduled' | 'expired'; sourceLocationId?: string; destinationLocationId?: string }
export interface WarehouseProfile { name: string; address: string; latitude: number; longitude: number; workStartTime: string; workEndTime: string }
export interface HubReviewFields {
  decision?: string; note?: string; sourceReplacementId?: string; destinationReplacementId?: string; estimatedAmountVnd?: number;
  expectedAutomaticAmountVnd?: number;
}
const apiRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function parseReceivingStatus(value: unknown) {
  if (!apiRecord(value) || typeof value.full !== 'boolean' || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) {
    throw new Error('Tình trạng tiếp nhận kho không hợp lệ.');
  }
  return { full: value.full, updatedAt: value.updatedAt };
}
function parseWarehouseEnd(value: unknown) {
  if (!apiRecord(value) || typeof value.full !== 'boolean' || !Array.isArray(value.options)) throw new Error('Danh sách kho thay thế không hợp lệ.');
  const options = value.options.map((option: unknown) => {
    if (!apiRecord(option) || typeof option.id !== 'string' || typeof option.code !== 'string' ||
      typeof option.name !== 'string' || typeof option.distanceMeters !== 'number' || !Number.isFinite(option.distanceMeters)) {
      throw new Error('Gợi ý kho thay thế không hợp lệ.');
    }
    return { id: option.id, code: option.code, name: option.name, distanceMeters: option.distanceMeters };
  });
  return { full: value.full, options };
}
const nullableText = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export type CounterRecipientAddress = { address: string; latitude: number; longitude: number };

export type CounterOrderInput = Omit<HubOrderInput,
  'sourceLocationId' | 'customerId' | 'relayLocationId' | 'sender' | 'recipient' | 'pickupServiceDurationMinutes' | 'deliveryServiceDurationMinutes'
> & {
  customerId?: string;
  sender: Pick<HubOrderInput['sender'], 'name' | 'phone'>;
  recipient: Pick<HubOrderInput['recipient'], 'name' | 'phone'>;
  recipientAddress: CounterRecipientAddress;
  packagesVerified: true;
};
export type CounterIntakeInput = {
  version: number;
  decision: 'ACCEPT' | 'SUPPLEMENT' | 'CANCEL';
  acceptedAmountVnd?: number;
  customerAgreed: true;
};
function parseCounterCustomer(value: unknown) {
  if (!apiRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.phone !== 'string' ||
    !nullableText(value.email) || (value.accountStatus !== 'UNLINKED' && value.accountStatus !== 'ACTIVE' && value.accountStatus !== 'UNAVAILABLE')) {
    throw new Error('Hồ sơ khách tại quầy không hợp lệ.');
  }
  return { id: value.id, name: value.name, phone: value.phone, email: value.email, accountStatus: value.accountStatus };
}
export const counterStages = {
  LEGACY_DRAFT: 'Báo giá chờ xác nhận', PENDING_REVIEW: 'Chờ Admin duyệt', REJECTED: 'Admin từ chối',
  WAITING_RECEIPT: 'Chờ kiểm đếm', PAYMENT_DUE: 'Chờ thanh toán', PAID: 'Đã thanh toán', CANCELLED: 'Đã hủy',
} as const;
function parseCounterOrder(value: unknown) {
  if (!apiRecord(value) || typeof value.id !== 'string' || typeof value.orderNumber !== 'string' ||
    typeof value.customerName !== 'string' || typeof value.destinationAddress !== 'string' || !isAmount(value.amountVnd) ||
    !isAmount(value.protectionFeeVnd) || !isAmount(value.version) || value.version < 1 || !nullableText(value.createdUsername) ||
    !nullableText(value.reviewNote) || typeof value.stage !== 'string' || !Object.prototype.hasOwnProperty.call(counterStages, value.stage)) {
    throw new Error('Thông tin đơn tại quầy không hợp lệ.');
  }
  return { id: value.id, orderNumber: value.orderNumber, customerName: value.customerName, destinationAddress: value.destinationAddress,
    amountVnd: value.amountVnd, protectionFeeVnd: value.protectionFeeVnd, version: value.version,
    stage: value.stage as keyof typeof counterStages, reviewNote: value.reviewNote, createdUsername: value.createdUsername };
}
export type CounterCustomer = ReturnType<typeof parseCounterCustomer>;
export type CounterOrder = ReturnType<typeof parseCounterOrder>;
const counterOrdersAt = (warehouseId: string) => `/warehouses/${warehouseId}/counter/orders`;
const nullableTimestamp = (value: unknown): value is string | null => nullableText(value) && (value === null || Number.isFinite(Date.parse(value)));
function parseIntakeInvoice(value: unknown) {
  if (!apiRecord(value) || typeof value.id !== 'string' || typeof value.orderNumber !== 'string' ||
    typeof value.customerName !== 'string' || !(value.amountVnd === null || (typeof value.amountVnd === 'number' && Number.isSafeInteger(value.amountVnd))) ||
    !nullableTimestamp(value.paidAt) || !nullableTimestamp(value.refusedAt) || (!value.paidAt && !value.refusedAt) ||
    !nullableText(value.refusalReason) || !nullableText(value.operatorName)) throw new Error('Thông tin hóa đơn không hợp lệ.');
  return { id: value.id, orderNumber: value.orderNumber, customerName: value.customerName, amountVnd: value.amountVnd,
    paidAt: value.paidAt, refusedAt: value.refusedAt, refusalReason: value.refusalReason, operatorName: value.operatorName };
}
export type WarehouseIntakeInvoice = ReturnType<typeof parseIntakeInvoice>;
export const hubApi = {
  counterCustomers: async (warehouseId: string, phone: string) => {
    const { data } = await apiClient.post<unknown>(`/warehouses/${warehouseId}/counter/customers/lookup`, { phone });
    if (!Array.isArray(data)) throw new Error('Kết quả tìm khách tại quầy không hợp lệ.');
    return data.map(parseCounterCustomer);
  },
  counterDestination: async (warehouseId: string, address: CounterRecipientAddress) => {
    const { data } = await apiClient.post<unknown>(`/warehouses/${warehouseId}/counter/destination`, address, { timeout: 22000 });
    if (!apiRecord(data) || typeof data.id !== 'string' || typeof data.code !== 'string' ||
      typeof data.name !== 'string' || typeof data.address !== 'string' ||
      typeof data.distanceMeters !== 'number' || !Number.isFinite(data.distanceMeters) || data.distanceMeters < 0) {
      throw new Error('Kho đích được đề xuất không hợp lệ.');
    }
    return { id: data.id, code: data.code, name: data.name, address: data.address, distanceMeters: data.distanceMeters };
  },
  counterOrders: async (warehouseId: string, page: number) =>
    parseHubPage((await apiClient.get<unknown>(counterOrdersAt(warehouseId), warehousePageRequest(page))).data, parseCounterOrder),
  createCounterOrder: async (warehouseId: string, body: CounterOrderInput, key: string) =>
    parseCounterOrder((await apiClient.post<unknown>(counterOrdersAt(warehouseId), body, command(key))).data),
  confirmCounterOrder: async (warehouseId: string, order: CounterOrder, key: string) =>
    parseCounterOrder((await apiClient.post<unknown>(`${counterOrdersAt(warehouseId)}/${order.id}/confirm-service`, {
      version: order.version, acceptedEstimatedAmountVnd: order.amountVnd, acceptedProtectionFeeVnd: order.protectionFeeVnd, customerAgreed: true,
    }, command(key))).data),
  cancelCounterDraft: async (warehouseId: string, orderId: string, body: { version: number; reason: string }, key: string) => {
    await apiClient.post<unknown>(`${counterOrdersAt(warehouseId)}/${orderId}/cancel-draft`, body, command(key));
  },
  decideCounterIntake: async (warehouseId: string, orderId: string, body: CounterIntakeInput, key: string) => {
    await apiClient.post<unknown>(`${counterOrdersAt(warehouseId)}/${orderId}/intake-decision`, body, command(key));
  },
  driverIncidentReports: async (page: number, pageSize: number) =>
    parseHubPage((await apiClient.get<unknown>('/hub/driver-incident-reports', { params: { page, pageSize }, timeout: 15000 })).data, parseDriverIncidentReport),
  regions: async () => { const data: unknown = (await apiClient.get<unknown>('/hub/network/regions')).data; if (!Array.isArray(data)) throw new Error('Danh sách miền không hợp lệ'); return data.map(parseHubRegion); },
  networkBranches: async (page = 1) => parseHubPage((await apiClient.get<unknown>('/hub/network/branches', { params: { page, pageSize: 25 } })).data, parseHubNetworkBranch),
  setBranchRegion: async (id: string, body: { regionId: string; expectedUpdatedAt: string }, key: string) => { await apiClient.patch<unknown>(`/hub/network/branches/${id}/region`, body, command(key)); },
  setWarehouseProvince: async (id: string, body: { provinceCode: string; expectedUpdatedAt: string }, key: string) => { await apiClient.patch<unknown>(`/hub/network/warehouses/${id}/province`, body, command(key)); },
  orders: async (page = 1, pageSize = 25, filters: HubOrderFilters = {}) => parseHubPage((await apiClient.get<unknown>('/hub/orders', { params: { ...filters, page, pageSize } })).data, parseHubOrder),
  ready: async (page = 1, pageSize = 25, filters: Omit<HubOrderFilters, 'customerId'> = {}) => parseHubPage((await apiClient.get<unknown>('/hub/orders/ready', { params: { ...filters, page, pageSize } })).data, parseHubReadyOrder),
  order: async (id: string) => parseHubOrder((await apiClient.get<unknown>(`/hub/orders/${id}`)).data),
  relayTracking: async (id: string) => parseHubRelayTracking((await apiClient.get<unknown>(`/hub/orders/${id}/tracking`)).data),
  createOrder: async (body: HubOrderInput, key: string) => parseHubOrder((await apiClient.post<unknown>('/hub/orders', body, command(key))).data),
  updateOrder: async (id: string, body: HubOrderInput & { version: number }, key: string) => parseHubOrder((await apiClient.patch<unknown>(`/hub/orders/${id}`, body, command(key))).data),
  orderAction: async (id: string, action: 'submit' | 'review' | 'confirm-service' | 'cancel', body: HubReviewFields & { version: number; acceptedProtectionFeeVnd?: number; reason?: string }, key: string) => parseHubOrder((await apiClient.post<unknown>(`/hub/orders/${id}/${action}`, body, command(key))).data),
  warehouseOptions: async (id: string) => {
    const { data } = await apiClient.get<unknown>(`/hub/orders/${id}/warehouse-options`);
    if (!apiRecord(data) || typeof data.version !== 'number' || typeof data.hasRequestedAddresses !== 'boolean') throw new Error('Phương án kho không hợp lệ.');
    return { version: data.version, hasRequestedAddresses: data.hasRequestedAddresses,
      source: parseWarehouseEnd(data.source), destination: parseWarehouseEnd(data.destination) };
  },
  warehouseQuote: async (id: string, body: { version: number; sourceReplacementId?: string; destinationReplacementId?: string }) => {
    const { data } = await apiClient.post<unknown>(`/hub/orders/${id}/warehouse-quote`, body);
    if (!apiRecord(data) || !(data.amountVnd === null ||
      (typeof data.amountVnd === 'number' && Number.isSafeInteger(data.amountVnd) && data.amountVnd >= 0))) {
      throw new Error('Cước dự kiến không hợp lệ.');
    }
    return { amountVnd: data.amountVnd };
  },
  quoteIntake: async (id: string, body: { version: number; amountVnd: number }, key: string) => parseHubOrder((await apiClient.post<unknown>(`/hub/orders/${id}/intake/quote`, body, command(key))).data),
  warehouses: async (page = 1, pageSize = 25, search?: string) =>
    parseHubPage((await apiClient.get<unknown>('/warehouses', { params: { page, pageSize, search } })).data, parseWarehouse),
  network: async (page = 1, pageSize = 25) => parseHubPage((await apiClient.get<unknown>('/warehouses/network', { params: { page, pageSize } })).data, parseWarehouse),
  receivingStatus: async (id: string) =>
    parseReceivingStatus((await apiClient.get<unknown>(`/warehouses/${id}/receiving-status`)).data),
  setReceivingStatus: async (id: string, body: { full: boolean; expectedUpdatedAt: string }, key: string) =>
    parseReceivingStatus((await apiClient.patch<unknown>(`/warehouses/${id}/receiving-status`, body, command(key))).data),
  createWarehouse: async (body: WarehouseProfile & { branchId: string; code: string; provinceCode: string }, key: string) => parseWarehouse((await apiClient.post<unknown>('/warehouses', body, command(key))).data),
  updateWarehouse: async (id: string, body: WarehouseProfile & { expectedUpdatedAt: string }, key: string) =>
    parseWarehouse((await apiClient.patch<unknown>(`/warehouses/${id}`, body, command(key))).data),
  deactivateWarehouse: async (id: string, expectedUpdatedAt: string, key: string) =>
    parseWarehouse((await apiClient.patch<unknown>(`/warehouses/${id}/deactivate`, { expectedUpdatedAt }, command(key))).data),
  routes: async (page = 1, filters: HubRouteFilters = {}) => parseHubPage((await apiClient.get<unknown>('/warehouses/service-routes', { params: { ...filters, page, pageSize: 25 } })).data, parseServiceRoute),
  updateRoute: async (id: string, body: { expectedUpdatedAt: string; active?: boolean; effectiveFrom?: string; effectiveTo?: string | null; reason: string }, key: string) => parseServiceRoute((await apiClient.patch<unknown>(`/warehouses/service-routes/${id}`, body, command(key))).data),
  setFreightTariff: async (id: string, body: FreightTariffInput & { expectedUpdatedAt: string }, key: string) =>
    parseServiceRoute((await apiClient.patch<unknown>(`/warehouses/service-routes/${id}/freight-tariff`, body, command(key))).data),
  createRoute: async (body: { sourceLocationId: string; destinationLocationId: string; effectiveFrom: string; effectiveTo?: string }, key: string) => parseServiceRoute((await apiClient.post<unknown>('/warehouses/service-routes', body, command(key))).data),
  inventory: async (id: string, page = 1, packageCode?: string) => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/packages`, {
      ...request, params: { ...request.params, packageCode },
    })).data, parseWarehousePackage);
  },
  returnIntakePackage: async (id: string, packageId: string, version: number, recipientName: string, key: string) =>
    apiClient.post<unknown>(`/warehouses/${id}/packages/${packageId}/intake-return`, { version, reason: recipientName }, command(key)),
  inbound: async (id: string, page = 1, includePayment = false, orderNumber?: string) => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/inbound-orders`, {
      ...request, params: { ...request.params, view: includePayment ? 'handoff' : undefined, orderNumber },
    })).data, parseInbound);
  },
  intakeInvoices: async (id: string, page: number) =>
    parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/intake-invoices`, warehousePageRequest(page))).data, parseIntakeInvoice),
  acceptRemainingSourceIntake: (id: string, orderId: string, body: { version: number; acceptedAmountVnd: number }, key: string) =>
    apiClient.post<unknown>(`/warehouses/${id}/inbound-orders/${orderId}/accept-remaining`, body, command(key)),
  cancelSourceIntake: (id: string, orderId: string, body: { version: number; reason: string }, key: string) =>
    apiClient.post<unknown>(`/warehouses/${id}/inbound-orders/${orderId}/cancel`, body, command(key)),
  confirmIntakePayment: async (id: string, orderId: string, body: { version: number; amountVnd: number }, key: string) =>
    apiClient.post<unknown>(`/warehouses/${id}/intake-bills/${orderId}/confirm-payment`, body, command(key)),
  doorTypes: async () => { const v: unknown = (await apiClient.get<unknown>('/vehicles/types')).data; if (!Array.isArray(v)) throw new Error('Danh sách loại xe không hợp lệ'); return v.map(parseDoorType); },
  destinationOrder: async (id: string, orderNumber: string, view?: 'temporary') =>
    parseWarehouseDestinationOrder((await apiClient.get<unknown>(`/warehouses/${id}/destination-order`, { params: { orderNumber, view } })).data),
  destinationOrders: async (id: string, page: number, orderNumber?: string, view?: 'temporary') => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/destination-orders`, {
      ...request, params: { ...request.params, orderNumber, view },
    })).data, parseWarehouseDestinationOrderRow);
  },
  confirmDestinationCollection: (id: string, orderId: string, version: number, key: string) =>
    apiClient.post<unknown>(`/warehouses/${id}/destination-orders/${orderId}/confirm-collection`, { version }, command(key)),
  stops: async (id: string, page = 1, packageCode?: string) => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/stops`, {
      ...request, params: { ...request.params, pageBy: 'trip', packageCode },
    })).data, parseWarehouseStop);
  },
  parkedVehicles: async (id: string, page = 1) => parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/vehicles`, { params: { page, pageSize: 25, view: 'parking-overview' } })).data, parseParkedWarehouseVehicle),
  lookupWarehouseVehicle: async (id: string, plateNumber: string) => parseWarehouseVehicleLookup((await apiClient.get<unknown>(`/warehouses/${id}/vehicles/lookup`, { params: { plateNumber } })).data),
  recordParking: async (id: string, vehicleId: string, action: 'check-in' | 'check-out', expectedUpdatedAt: string, key: string) => {
    await apiClient.post<unknown>(`/warehouses/${id}/vehicles/${vehicleId}/${action}`, { expectedUpdatedAt }, command(key));
  },
  receipts: async (id: string, page = 1, receiptNumber?: string, orderId?: string) => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/receipts`, {
      ...request, params: { ...request.params, receiptNumber: receiptNumber || undefined, orderId },
    })).data, parseReceipt);
  },
  receipt: async (locationId: string, id: string) => parseReceipt((await apiClient.get<unknown>(`/warehouses/${locationId}/receipts/${id}`)).data),
  createReceipt: async (id: string, body: ReceiptInput & { visitDraft?: boolean }, key: string) => parseReceipt((await apiClient.post<unknown>(`/warehouses/${id}/receipts`, body, command(key))).data),
  updateReceipt: async (locationId: string, id: string, body: ReceiptInput & { version: number }, key: string) => parseReceipt((await apiClient.patch<unknown>(`/warehouses/${locationId}/receipts/${id}`, body, command(key))).data),
  confirmReceipt: async (locationId: string, id: string, version: number, key: string) => parseReceipt((await apiClient.post<unknown>(`/warehouses/${locationId}/receipts/${id}/confirm`, { version }, command(key))).data),
  cancelReceipt: async (locationId: string, id: string, version: number, reason: string, key: string) => parseReceipt((await apiClient.post<unknown>(`/warehouses/${locationId}/receipts/${id}/cancel`, { version, reason }, command(key))).data),
  confirmCancellationUnload: async (locationId: string, stopId: string, orderId: string, version: number, key: string) => {
    await apiClient.post(`/warehouses/${locationId}/stops/${stopId}/orders/${orderId}/cancellation-unload`, { version }, command(key));
  },
  load: async (locationId: string, stopId: string, expectedTripVersion: number, key: string, visit: boolean, checkedTaskIds: string[]) => {
    await apiClient.post<unknown>(`/warehouses/${locationId}/stops/${stopId}/load`, { expectedTripVersion, ...(visit ? { visit } : {}), checkedTaskIds }, command(key));
  },
  completeTrip: async (tripId: string, version: number, key: string) => {
    await apiClient.post<unknown>(`/hub/trips/${tripId}/complete`, { version }, command(key));
  },
  cancelTrip: async (tripId: string, version: number, reason: string, key: string) => {
    await apiClient.post<unknown>(`/hub/trips/${tripId}/cancel`, { version, reason }, command(key));
  },
  door: async (typeId: string, body: { expectedUpdatedAt: string; rearDoorWidthMm: number; rearDoorHeightMm: number }, key: string) => { await apiClient.patch<unknown>(`/hub/vehicle-types/${typeId}/door`, body, command(key)); },
};
