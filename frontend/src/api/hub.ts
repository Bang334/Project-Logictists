import { apiClient } from './client';
import { HubOrderInput, ReceiptInput, parseDoorType, parseHubOrder, parseHubPage, parseHubReadyOrder, parseInbound, parseReceipt, parseServiceRoute, parseWarehouse, parseWarehousePackage, parseWarehouseStop, parseHubRegion, parseHubNetworkBranch } from '../types/hub';
import { parseDriverIncidentReport, parseHubRelayTracking, parseParkedWarehouseVehicle, parseWarehouseVehicleLookup } from '../types/hub';

const command = (key: string) => ({ headers: { 'Idempotency-Key': key }, timeout: 25000 });
const warehousePageRequest = (page: number) => ({ params: { page, pageSize: 25 }, timeout: 15000 });
export interface HubOrderFilters { search?: string; status?: string; reviewStatus?: string; packageStatus?: string; sourceLocationId?: string; destinationLocationId?: string; customerId?: string; sourceBranchId?: string; createdFrom?: string; createdTo?: string }
export interface HubRouteFilters { status?: 'current' | 'all' | 'inactive' | 'scheduled' | 'expired'; sourceLocationId?: string; destinationLocationId?: string }
export interface WarehouseProfile { name: string; address: string; latitude: number; longitude: number; workStartTime: string; workEndTime: string }
export const hubApi = {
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
  orderAction: async (id: string, action: 'submit' | 'review' | 'confirm-service' | 'cancel', body: { version: number; decision?: string; note?: string; acceptedProtectionFeeVnd?: number; reason?: string }, key: string) => parseHubOrder((await apiClient.post<unknown>(`/hub/orders/${id}/${action}`, body, command(key))).data),
  quoteIntake: async (id: string, body: { version: number; amountVnd: number }, key: string) => parseHubOrder((await apiClient.post<unknown>(`/hub/orders/${id}/intake/quote`, body, command(key))).data),
  warehouses: async (page = 1, pageSize = 25) => parseHubPage((await apiClient.get<unknown>('/warehouses', { params: { page, pageSize } })).data, parseWarehouse),
  network: async (page = 1, pageSize = 25) => parseHubPage((await apiClient.get<unknown>('/warehouses/network', { params: { page, pageSize } })).data, parseWarehouse),
  createWarehouse: async (body: WarehouseProfile & { branchId: string; code: string; provinceCode: string }, key: string) => parseWarehouse((await apiClient.post<unknown>('/warehouses', body, command(key))).data),
  updateWarehouse: async (id: string, body: WarehouseProfile & { expectedUpdatedAt: string }, key: string) =>
    parseWarehouse((await apiClient.patch<unknown>(`/warehouses/${id}`, body, command(key))).data),
  deactivateWarehouse: async (id: string, expectedUpdatedAt: string, key: string) =>
    parseWarehouse((await apiClient.patch<unknown>(`/warehouses/${id}/deactivate`, { expectedUpdatedAt }, command(key))).data),
  routes: async (page = 1, filters: HubRouteFilters = {}) => parseHubPage((await apiClient.get<unknown>('/warehouses/service-routes', { params: { ...filters, page, pageSize: 25 } })).data, parseServiceRoute),
  updateRoute: async (id: string, body: { expectedUpdatedAt: string; active?: boolean; effectiveFrom?: string; effectiveTo?: string | null; reason: string }, key: string) => parseServiceRoute((await apiClient.patch<unknown>(`/warehouses/service-routes/${id}`, body, command(key))).data),
  createRoute: async (body: { sourceLocationId: string; destinationLocationId: string; effectiveFrom: string; effectiveTo?: string }, key: string) => parseServiceRoute((await apiClient.post<unknown>('/warehouses/service-routes', body, command(key))).data),
  inventory: async (id: string, page = 1) => parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/packages`, warehousePageRequest(page))).data, parseWarehousePackage),
  returnIntakePackage: async (id: string, packageId: string, version: number, recipientName: string, key: string) =>
    apiClient.post<unknown>(`/warehouses/${id}/packages/${packageId}/intake-return`, { version, reason: recipientName }, command(key)),
  inbound: async (id: string, page = 1) => parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/inbound-orders`, warehousePageRequest(page))).data, parseInbound),
  doorTypes: async () => { const v: unknown = (await apiClient.get<unknown>('/vehicles/types')).data; if (!Array.isArray(v)) throw new Error('Danh sách loại xe không hợp lệ'); return v.map(parseDoorType); },
  stops: async (id: string, page = 1) => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/stops`, {
      ...request, params: { ...request.params, pageBy: 'trip' },
    })).data, parseWarehouseStop);
  },
  parkedVehicles: async (id: string, page = 1) => parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/vehicles`, { params: { page, pageSize: 25, view: 'parking-overview' } })).data, parseParkedWarehouseVehicle),
  lookupWarehouseVehicle: async (id: string, plateNumber: string) => parseWarehouseVehicleLookup((await apiClient.get<unknown>(`/warehouses/${id}/vehicles/lookup`, { params: { plateNumber } })).data),
  recordParking: async (id: string, vehicleId: string, action: 'check-in' | 'check-out', expectedUpdatedAt: string, key: string) => {
    await apiClient.post<unknown>(`/warehouses/${id}/vehicles/${vehicleId}/${action}`, { expectedUpdatedAt }, command(key));
  },
  receipts: async (id: string, page = 1, receiptNumber?: string) => {
    const request = warehousePageRequest(page);
    return parseHubPage((await apiClient.get<unknown>(`/warehouses/${id}/receipts`, {
      ...request, params: { ...request.params, receiptNumber: receiptNumber || undefined },
    })).data, parseReceipt);
  },
  receipt: async (locationId: string, id: string) => parseReceipt((await apiClient.get<unknown>(`/warehouses/${locationId}/receipts/${id}`)).data),
  createReceipt: async (id: string, body: ReceiptInput, key: string) => parseReceipt((await apiClient.post<unknown>(`/warehouses/${id}/receipts`, body, command(key))).data),
  updateReceipt: async (locationId: string, id: string, body: ReceiptInput & { version: number }, key: string) => parseReceipt((await apiClient.patch<unknown>(`/warehouses/${locationId}/receipts/${id}`, body, command(key))).data),
  confirmReceipt: async (locationId: string, id: string, version: number, key: string) => parseReceipt((await apiClient.post<unknown>(`/warehouses/${locationId}/receipts/${id}/confirm`, { version }, command(key))).data),
  cancelReceipt: async (locationId: string, id: string, version: number, reason: string, key: string) => parseReceipt((await apiClient.post<unknown>(`/warehouses/${locationId}/receipts/${id}/cancel`, { version, reason }, command(key))).data),
  confirmCancellationUnload: async (locationId: string, stopId: string, orderId: string, version: number, key: string) => {
    await apiClient.post(`/warehouses/${locationId}/stops/${stopId}/orders/${orderId}/cancellation-unload`, { version }, command(key));
  },
  load: async (locationId: string, stopId: string, expectedTripVersion: number, key: string, visit: boolean, checkedTaskIds: string[]) => {
    await apiClient.post<unknown>(`/warehouses/${locationId}/stops/${stopId}/load`, { expectedTripVersion, ...(visit ? { visit } : {}), checkedTaskIds }, command(key));
  },
  milestone: async (locationId: string, tripId: string, stopId: string, action: 'arrive' | 'depart', version: number, key: string, visit?: boolean) => {
    await apiClient.post<unknown>(`/warehouses/${locationId}/trips/${tripId}/stops/${stopId}/${action}`, { version, ...(visit ? { visit } : {}) }, command(key));
  },
  completeTrip: async (tripId: string, version: number, key: string) => {
    await apiClient.post<unknown>(`/hub/trips/${tripId}/complete`, { version }, command(key));
  },
  cancelTrip: async (tripId: string, version: number, reason: string, key: string) => {
    await apiClient.post<unknown>(`/hub/trips/${tripId}/cancel`, { version, reason }, command(key));
  },
  door: async (typeId: string, body: { expectedUpdatedAt: string; rearDoorWidthMm: number; rearDoorHeightMm: number }, key: string) => { await apiClient.patch<unknown>(`/hub/vehicle-types/${typeId}/door`, body, command(key)); },
};
