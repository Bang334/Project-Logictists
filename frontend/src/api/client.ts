import type { LoadRestrictionZone, CreateLoadRestrictionZonePayload, UpdateLoadRestrictionZonePayload } from '../types';
import { parseDemoAccounts, type DemoRole } from '../types/demoAuth';
import { BranchInput, parseBranchPage, parseManagedBranch } from '../types/branches';
import { Order, OrderInput, OrderQuery, parseOrder, parseOrderPage } from '../types/orders';
import { hubRecord, parseHubReadyOrder, type HubReadyOrder } from '../types/hub';
import { CustomerInput, CustomerQuery, parseCustomer, parseChoice, parsePage, parseCustomerOrder } from '../types/customers';
import axios, { AxiosResponse, CanceledError, InternalAxiosRequestConfig } from 'axios';
import { AccountQuery, CreateAccount, parseAccountDetail, parseAccount, parseAccountList, parseEmployeeProfiles } from '../types/accounts';
import { parseScheduleDemo, parseScheduleDemoInput, parseScheduleDemoJob, parseScheduleDemoReplanJob, type ScheduleDemoReplanJob, type ScheduleDemoStep } from '../types/scheduleDemo';
import {
  DriverPayPolicy,
  DriverPayPreview,
  DriverPayPreviewInput,
  DriverPayRates,
  EffectiveSettings,
  ResetBranchOverridesPayload,
  ScopedSettingsResponse,
  SettingAuditLogsResponse,
  UpdateBranchSettingsPayload,
  UpdateCompanySettingsPayload,
} from '../types/settings';
import {
  Branch,
  ApplyOptimizationResponseUI,
  AutomaticOptimizationResponseUI,
  Driver,
  LoadProfileResult,
  Location,
  OptimizationResultUI,
  OptimizationCandidateDetailUI,
  RunAutomaticOptimizationPayloadUI,
  Trip,
  Vehicle,
  VehicleType,
  HubVehicleUseCandidate,
  DemoCaseSummaryUI,
  DemoOptimizationResponseUI,
  DemoRunJobResponseUI,
  DemoRunProgressUI,
  RunDemoOptimizationPayloadUI,
} from '../types';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

export const apiClient = axios.create({
  baseURL: API_URL,
});

const client = apiClient;

let currentToken: string | null = sessionStorage.getItem('tms_token');
let currentBranch: string | undefined;
let generation = 0;
let abort = new AbortController();
const requests = new WeakMap<InternalAxiosRequestConfig, { generation: number; token: string | null }>();
export function setApiSession(token: string | null, branchId?: string) { currentToken = token; currentBranch = branchId; }
export function updateApiToken(token: string) { currentToken = token; }
export function resetRequests() { generation++; abort.abort(); abort = new AbortController(); }
export function apiErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.';
    if (!error.response) return 'Không kết nối được backend. Vui lòng kiểm tra kết nối và thử lại.';
    const message: unknown = error.response.data?.message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message) && message.every(m => typeof m === 'string')) return message.join('. ');
    if (error.response.status === 403) return 'Bạn không có quyền thực hiện thao tác này.';
    if (error.response.status === 401) return 'Phiên không hợp lệ hoặc đã hết hạn.';
  }
  return 'Không xử lý được yêu cầu. Vui lòng thử lại.';
}
function combineAbortSignals(a: AbortSignal, b?: AbortSignal | unknown): AbortSignal {
  if (!b || typeof (b as AbortSignal).aborted !== 'boolean' || a === b) return a;
  const caller = b as AbortSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([a, caller]);
  }
  const merged = new AbortController();
  const forward = () => merged.abort();
  if (a.aborted || caller.aborted) {
    merged.abort();
  } else {
    a.addEventListener('abort', forward, { once: true });
    caller.addEventListener('abort', forward, { once: true });
  }
  return merged.signal;
}

function waitForReplanPoll(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new CanceledError());
  return new Promise((resolve, reject) => {
    const cancel = () => {
      window.clearTimeout(timer);
      reject(new CanceledError());
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, delay);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

const demoReplanPath = '/trips/demo/driver-schedule/replan/jobs';

async function followDemoReplan(
  jobId: string, pollingSignal: AbortSignal, signal?: AbortSignal,
  onJob?: (job: ScheduleDemoReplanJob) => void, initial?: ScheduleDemoReplanJob, sourceJobId?: string,
) {
  const requestConfig = {
    timeout: 30_000,
    ...(signal ? { signal } : {}),
    ...(sourceJobId ? { params: { sourceJobId } } : {}),
  };
  let job = initial;
  if (job) onJob?.(job);
  let consecutiveFailures = 0;
  while (!job || job.status === 'RUNNING' || job.status === 'STOP_REQUESTED' || job.status === 'CANCEL_REQUESTED') {
    if (job || consecutiveFailures) await waitForReplanPoll(1500 * 2 ** consecutiveFailures, pollingSignal);
    if (pollingSignal.aborted) throw new CanceledError();
    try {
      job = parseScheduleDemoReplanJob((await apiClient.get<unknown>(`${demoReplanPath}/${encodeURIComponent(jobId)}`, requestConfig)).data);
    } catch (error) {
      if (pollingSignal.aborted) throw new CanceledError();
      if (consecutiveFailures >= 3 || !axios.isAxiosError(error) || axios.isCancel(error)
        || (error.response && ![408, 429, 502, 503, 504].includes(error.response.status))) throw error;
      consecutiveFailures++;
      continue;
    }
    consecutiveFailures = 0;
    onJob?.(job);
  }
  if (pollingSignal.aborted) throw new CanceledError();
  return job.status === 'SUCCEEDED' ? job.result : null;
}

client.interceptors.request.use(config => {
  if (currentToken && !config.headers.Authorization) config.headers.Authorization = `Bearer ${currentToken}`;
  if (currentBranch) config.headers['X-Branch-Id'] = currentBranch;
  if (!config.url?.startsWith('/auth/')) config.signal = combineAbortSignals(abort.signal, config.signal);
  requests.set(config, { generation, token: currentToken });
  return config;
});
client.interceptors.response.use(response => {
  const request = requests.get(response.config);
  if (!response.config.url?.startsWith('/auth/') && request?.generation !== generation) throw new CanceledError('Phạm vi đã thay đổi');
  return response;
}, (error: unknown) => {
  if (axios.isAxiosError(error) && error.config && !error.config.url?.endsWith('/login') && !error.config.url?.endsWith('/logout')) {
    const request = requests.get(error.config);
    if (request?.token === currentToken && request?.generation === generation) {
      if (error.response?.status === 401) window.dispatchEvent(new Event('tms:unauthorized'));
      if (error.response?.status === 403) window.dispatchEvent(new Event('tms:forbidden'));
    }
  }
  return Promise.reject(error);
});
export const authApi = {
  demoAccounts: async (signal?: AbortSignal) => parseDemoAccounts((await client.get<unknown>('/auth/demo-accounts', { signal, timeout: 20000 })).data),
  demoLogin: (role: DemoRole) => client.post('/auth/demo-login', { role }, { timeout: 20000 }),
  changePassword: (currentPassword: string, newPassword: string) => client.post('/auth/change-password', { currentPassword, newPassword }, { timeout: 20000 }),
  login: (username: string, password: string) => client.post('/auth/login', { username, password }, { timeout: 10000 }),
  getProfile: () => client.get<unknown>('/auth/profile', { timeout: 10000 }),
  refresh: () => client.post<{ accessToken: string; expiresAt: string; user: unknown }>('/auth/refresh', {}, { timeout: 25000 }),
  logout: () => client.post('/auth/logout', {}, { timeout: 10000, headers: { Authorization: `Bearer ${currentToken}` } }),
};

export const accountsApi = {
  employeeProfiles: async (branchId: string, search: string, signal: AbortSignal) => parseEmployeeProfiles((await client.get<unknown>('/users/employee-profiles', { params: { branchId, search }, signal, timeout: 10000 })).data),
  detail: async (id: string) => parseAccountDetail((await client.get<unknown>(`/users/${id}`)).data),
  update: async (id: string, body: { fullName: string; branchIds?: string[]; roleCode?: Exclude<CreateAccount['roleCode'], 'DRIVER'>; locationId?: string; expectedUpdatedAt: string }) => parseAccount((await client.patch<unknown>(`/users/${id}`, body)).data),
  unlock: async (id: string, expectedUpdatedAt: string) => parseAccount((await client.patch<unknown>(`/users/${id}/unlock`, { expectedUpdatedAt })).data),
  list: async (params: AccountQuery) => parseAccountList((await client.get<unknown>('/users', { params, timeout: 10000 })).data),
  create: async (data: CreateAccount, key: string) => parseAccount((await client.post<unknown>('/users', data, { timeout: 20000, headers: { 'Idempotency-Key': key } })).data),
  lock: async (id: string, expectedUpdatedAt: string) => parseAccount((await client.patch<unknown>(`/users/${id}/lock`, { expectedUpdatedAt }, { timeout: 10000 })).data),
};

export const branchesApi = {
  listAdmin: async (params: { page: number; search?: string; status?: string }) => parseBranchPage((await client.get<unknown>('/branches/admin-list', { params })).data),
  create: async (body: BranchInput, key: string) => parseManagedBranch((await client.post<unknown>('/branches', body, { headers: { 'Idempotency-Key': key } })).data),
  setActive: async (id: string, active: boolean, expectedUpdatedAt: string, key: string) => parseManagedBranch((await client.patch<unknown>(`/branches/${id}/status`, { active, expectedUpdatedAt }, { headers: { 'Idempotency-Key': key } })).data),
  getAll: () => apiClient.get<Branch[]>('/branches'),
  getById: (id: string) => apiClient.get<Branch>(`/branches/${id}`),
  update: (id: string, data: Partial<Omit<Branch, 'lateDeliveryPenaltyValue'>> & { expectedUpdatedAt: string; lateDeliveryPenaltyValue?: number }) =>
    apiClient.patch<Branch>(`/branches/${id}`, data),
};

export const customersApi = {
  getAll: (branchId?: string) => client.get<Array<{ id: string; code: string; name: string }>>('/customers', { params: { branchId } }),
  list: async (params: CustomerQuery) => parsePage((await client.get<unknown>('/customers/page', { params })).data, parseCustomer),
  lookup: async (params: CustomerQuery) => parsePage((await client.get<unknown>('/customers/lookup', { params })).data, parseChoice),
  getOne: async (id: string, branchId?: string) => parseCustomer((await client.get<unknown>(`/customers/${id}`, { params: { branchId } })).data),
  orders: async (id: string, params: CustomerQuery) => parsePage((await client.get<unknown>(`/customers/${id}/orders`, { params })).data, parseCustomerOrder),
  create: async (data: CustomerInput & { branchIds: string[] }, key: string) => parseCustomer((await client.post<unknown>('/customers', data, { headers: { 'Idempotency-Key': key }, timeout: 20000 })).data),
  update: async (id: string, data: CustomerInput & { version: number }, key: string) => parseCustomer((await client.patch<unknown>(`/customers/${id}`, data, { headers: { 'Idempotency-Key': key }, timeout: 20000 })).data),
};

export const vehiclesApi = {
  getAll: (branchId?: string, status?: string) =>
    apiClient.get<Vehicle[]>('/vehicles', { params: { branchId, status } }),
  getAvailable: (branchId?: string, transportMode?: 'HUB_TO_HUB', at?: string, until?: string) =>
    apiClient.get<Vehicle[]>('/vehicles/available', { params: { branchId, transportMode, at, until } }),
  getHubUseCandidates: async (branchId: string) => {
    const { data } = await apiClient.get<unknown>('/vehicles/hub-use-approvals', { params: { branchId } });
    if (!Array.isArray(data) || !data.every((row): row is HubVehicleUseCandidate => hubRecord(row) &&
      typeof row.id === 'string' && typeof row.plateNumber === 'string' && typeof row.locationId === 'string' &&
      typeof row.locationName === 'string' && typeof row.warehousePresentSince === 'string' && Number.isFinite(Date.parse(row.warehousePresentSince)) &&
      (row.approvedAt === null || (typeof row.approvedAt === 'string' && Number.isFinite(Date.parse(row.approvedAt)))) &&
      (row.tripNumber === null || typeof row.tripNumber === 'string'))) throw new Error('Danh sách xe chờ duyệt không hợp lệ.');
    return data;
  },
  approveHubUse: (id: string, data: Pick<HubVehicleUseCandidate, 'locationId' | 'warehousePresentSince'>, key: string) =>
    apiClient.post(`/vehicles/${id}/hub-use-approval`, data, { headers: { 'Idempotency-Key': key } }),
  getTypes: () => apiClient.get<VehicleType[]>('/vehicles/types'),
  getById: (id: string) => apiClient.get<Vehicle>(`/vehicles/${id}`),
  update: (id: string, data: Partial<Vehicle> & { expectedUpdatedAt: string }) =>
    apiClient.patch<Vehicle>(`/vehicles/${id}`, data),
};

export interface ManualPlanningDriver {
  id: string;
  fullName: string;
  licenseClass: string;
  distanceKm: number;
  eligibility: 'COVERED' | 'NEEDS_SHIFT';
}

export interface ManualShiftRequest {
  id: string;
  driverId: string;
  warehouseId: string;
  startsAt: string;
  endsAt: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string;
  driver: { fullName: string };
  warehouse: { name: string };
}

export const driversApi = {
  getAll: (branchId?: string, status?: string) =>
    apiClient.get<Driver[]>('/drivers', { params: { branchId, status } }),
  getAvailable: (branchId?: string, transportMode?: 'HUB_TO_HUB', at?: string) =>
    apiClient.get<Driver[]>('/drivers/available', { params: { branchId, transportMode, at } }),
  manualPlanning: (branchId: string, warehouseId: string, at: string, until: string) =>
    apiClient.get<ManualPlanningDriver[]>('/drivers/manual-planning', { params: { branchId, warehouseId, at, until } }),
  manualShiftRequests: (branchId: string) =>
    apiClient.get<ManualShiftRequest[]>('/drivers/manual-shift-requests', { params: { branchId } }),
  requestManualShift: (data: { branchId: string; driverId: string; warehouseId: string; startsAt: string; endsAt: string; reason: string }, key: string) =>
    apiClient.post('/drivers/manual-shift-requests', data, { headers: { 'Idempotency-Key': key } }),
  decideManualShift: (id: string, branchId: string, decision: 'APPROVED' | 'REJECTED', key: string) =>
    apiClient.post(`/drivers/manual-shift-requests/${id}/decision`, { branchId, decision, readyAtWarehouse: decision === 'APPROVED' },
      { headers: { 'Idempotency-Key': key } }),
  getById: (id: string) => apiClient.get<Driver>(`/drivers/${id}`),
  update: (id: string, data: Partial<Driver> & { expectedUpdatedAt: string }) =>
    apiClient.patch<Driver>(`/drivers/${id}`, data),
};

export interface AvailableDispatchOrdersSummary {
  totalOrders: number;
  totalPackages: number;
  totalWeightKg: number;
  totalVolumeM3: number;
}

async function getAvailableForDispatch(
  branchId: string | undefined,
  paging: { limit?: number; offset?: number },
): Promise<AxiosResponse<Order[]> & { summary?: AvailableDispatchOrdersSummary }>;
async function getAvailableForDispatch(
  branchId?: string,
): Promise<AxiosResponse<Order[]> & { summary?: AvailableDispatchOrdersSummary }>;
async function getAvailableForDispatch(
  branchId: string | undefined,
  transportMode: 'HUB_TO_HUB',
  paging?: { limit?: number; offset?: number },
): Promise<AxiosResponse<HubReadyOrder[]> & { summary?: AvailableDispatchOrdersSummary }>;
async function getAvailableForDispatch(
  branchId: string | undefined,
  transportMode: 'HUB_TO_HUB',
  dispatchMode: 'AUTOMATIC' | 'MANUAL',
  paging?: { limit?: number; offset?: number },
): Promise<AxiosResponse<HubReadyOrder[]> & { summary?: AvailableDispatchOrdersSummary }>;
async function getAvailableForDispatch(
  branchId?: string,
  arg2?: 'HUB_TO_HUB' | { limit?: number; offset?: number },
  modeOrPaging?: 'AUTOMATIC' | 'MANUAL' | { limit?: number; offset?: number },
  paging?: { limit?: number; offset?: number },
): Promise<AxiosResponse<Array<Order | HubReadyOrder>> & { summary?: AvailableDispatchOrdersSummary }> {
  const transportMode = typeof arg2 === 'string' ? arg2 : undefined;
  const params = typeof arg2 !== 'string' ? { branchId, ...arg2 }
    : typeof modeOrPaging === 'string' ? { branchId, transportMode, dispatchMode: modeOrPaging, ...paging }
    : { branchId, transportMode, ...modeOrPaging };
  const res = await client.get<unknown>('/orders/available-for-dispatch', { params });
  if (!Array.isArray(res.data)) throw new Error('Danh sách điều phối không hợp lệ');
  const parsed = transportMode === 'HUB_TO_HUB'
    ? res.data.map(parseHubReadyOrder)
    : res.data.map(parseOrder);
  const readHeaderNumber = (headerName: string): number | null => {
    const raw = res.headers?.[headerName];
    const num = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
    return Number.isFinite(num) && num >= 0 ? num : null;
  };
  if (modeOrPaging === 'MANUAL' && !Number.isSafeInteger(readHeaderNumber('x-total-count'))) {
    throw new Error('Thiếu tổng số đơn chờ lập kế hoạch.');
  }
  const summary: AvailableDispatchOrdersSummary = {
    totalOrders: readHeaderNumber('x-total-count') ?? parsed.length,
    totalPackages: readHeaderNumber('x-total-packages') ?? parsed.reduce((sum, o) => sum + o.totalPackages, 0),
    totalWeightKg: readHeaderNumber('x-total-weight-kg') ?? parsed.reduce((sum, o) => sum + (Number(o.totalWeightKg) || 0), 0),
    totalVolumeM3: readHeaderNumber('x-total-volume-m3') ?? parsed.reduce((sum, o) => sum + (Number(o.totalVolumeM3) || 0), 0),
  };
  return {
    ...res,
    data: parsed,
    summary,
  };
}

export const ordersApi = {
  cancel: async (id: string, version: number, reason: string, key: string) => parseOrder((await client.post<unknown>(`/orders/${id}/cancel`, { version, reason }, { headers: { 'Idempotency-Key': key }, timeout: 25000 })).data),
  list: async (params: OrderQuery = {}) => parseOrderPage((await client.get<unknown>('/orders', { params })).data),
  getOne: async (id: string) => parseOrder((await client.get<unknown>(`/orders/${id}`)).data),
  getAvailableForDispatch,
  create: async (data: OrderInput, key: string) => parseOrder((await client.post<unknown>('/orders', data, { headers: { 'Idempotency-Key': key }, timeout: 25000 })).data),
  update: async (id: string, data: OrderInput & { version: number }, key: string) => parseOrder((await client.patch<unknown>(`/orders/${id}`, data, { headers: { 'Idempotency-Key': key }, timeout: 25000 })).data),
  confirm: async (id: string, version: number, key: string, acceptedProtectionFeeVnd?: number) => parseOrder((await client.post<unknown>(`/orders/${id}/confirm`, { version, acceptedProtectionFeeVnd }, { headers: { 'Idempotency-Key': key }, timeout: 25000 })).data),
};

export const tripsApi = {
  getAll: (status?: string) =>
    apiClient.get<Trip[]>('/trips', { params: { status } }),
  getOne: (id: string) => apiClient.get<Trip>(`/trips/${id}`),
  create: (data: {
    idempotencyKey: string;
    vehicleId: string;
    driverId: string;
    plannedStartTime: string;
    plannedEndTime: string;
    startLocation: { locationId?: string; address: string; latitude: number; longitude: number };
    endLocation: { locationId?: string; address: string; latitude: number; longitude: number };
    orderIds: string[];
    hubRelayLeg?: 'OUTBOUND';
    hubPartialRecovery?: boolean;
    orderedStopIds?: string[];
    notes?: string;
  }) => apiClient.post<Trip>('/trips', data),
  updatePlan: (id: string, data: {
    expectedVersion: number;
    vehicleId: string;
    driverId: string;
    plannedStartTime: string;
    plannedEndTime: string;
    startLocation: { locationId?: string; address: string; latitude: number; longitude: number };
    endLocation: { locationId?: string; address: string; latitude: number; longitude: number };
    orderedStopIds: string[];
    notes?: string;
  }) => apiClient.patch<Trip>(`/trips/${id}/plan`, data),
  approve: (id: string, expectedVersion: number, expectedCostRevision?: string) =>
    apiClient.patch(`/trips/${id}/approve`, { expectedVersion, expectedCostRevision }),
  publish: (id: string, expectedVersion: number, key: string) =>
    apiClient.patch<Pick<Trip, 'id' | 'tripNumber' | 'version' | 'status'> & { publishedAt: string }>(
      `/trips/${id}/publish`, { expectedVersion }, { headers: { 'Idempotency-Key': key } }),
  getLoadProfile: (id: string) =>
    apiClient.get<LoadProfileResult>(`/trips/${id}/load-profile`),
  optimize: (data: { vehicleId: string; orderIds: string[] }) =>
    apiClient.post<OptimizationResultUI>('/trips/optimize', data),
  runAutomaticOptimization: (
    param: string | RunAutomaticOptimizationPayloadUI,
  ) => {
    const data = typeof param === 'string'
      ? { branchId: param, idempotencyKey: crypto.randomUUID() }
      : param;
    return apiClient.post<AutomaticOptimizationResponseUI>(
      '/trips/automatic-optimization',
      data,
    );
  },
  getAutomaticOptimizationJob: (jobId: string) =>
    apiClient.get<AutomaticOptimizationResponseUI>(
      `/trips/automatic-optimization/jobs/${jobId}`,
    ),
  getLatestAutomaticOptimizationJob: (branchId: string, transportMode?: 'HUB_TO_HUB') =>
    apiClient.get<AutomaticOptimizationResponseUI | null>(
      '/trips/automatic-optimization/jobs/latest',
      { params: { branchId, ...(transportMode ? { transportMode } : {}) } },
    ),
  listAutomaticOptimizationJobs: (branchId: string) =>
    apiClient.get<AutomaticOptimizationResponseUI[]>(
      '/trips/automatic-optimization/jobs',
      { params: { branchId } },
    ),
  stopAutomaticOptimization: (jobId: string) =>
    apiClient.post<AutomaticOptimizationResponseUI>(
      `/trips/automatic-optimization/jobs/${jobId}/stop`,
    ),
  cancelAutomaticOptimization: (jobId: string) =>
    apiClient.post<AutomaticOptimizationResponseUI>(
      `/trips/automatic-optimization/jobs/${jobId}/cancel`,
    ),
  getAutomaticOptimizationCandidate: (jobId: string, candidateNumber: number) =>
    apiClient.get<OptimizationCandidateDetailUI>(
      `/trips/automatic-optimization/jobs/${jobId}/candidates/${candidateNumber}`,
    ),
  exportAutomaticOptimizationCandidates: (jobId: string) =>
    apiClient.get<Blob>(
      `/trips/automatic-optimization/jobs/${jobId}/export`,
      { responseType: 'blob' },
    ),
  applyAutomaticOptimization: (jobId: string, candidateNumber: number, costSelectionReason?: string) =>
    apiClient.post<ApplyOptimizationResponseUI>(
      `/trip-costs/optimization-jobs/${jobId}/apply`,
      { candidateNumber, costSelectionReason },
      { timeout: 210_000 },
    ),
  getDemoCases: () => apiClient.get<DemoCaseSummaryUI[]>('/trips/demo/cases'),
  getDemoCasePayload: (caseId: string) => apiClient.get<any>(`/trips/demo/cases/${caseId}`),
  stopDemoOptimizationJob: (jobId: string) =>
    apiClient.post<DemoRunJobResponseUI>(`/trips/demo/run/jobs/${encodeURIComponent(jobId)}/stop`),
  cancelDemoOptimizationJob: (jobId: string) =>
    apiClient.post<DemoRunJobResponseUI>(`/trips/demo/run/jobs/${encodeURIComponent(jobId)}/cancel`),
  runDemoOptimization: async (
    data: RunDemoOptimizationPayloadUI,
    options?: {
      signal?: AbortSignal;
      onJobId?: (jobId: string) => void;
      onProgress?: (progress: DemoRunProgressUI) => void;
      onPollError?: (failed: boolean) => void;
    },
  ): Promise<AxiosResponse<DemoOptimizationResponseUI>> => {
    const path = '/trips/demo/run/jobs';
    const session = abort.signal;
    const signal = options?.signal;
    const requestConfig = signal ? { timeout: 30_000, signal } : { timeout: 30_000 };

    const startRes = await apiClient.post<DemoRunJobResponseUI>(path, data, requestConfig);
    let job = startRes.data;
    let lastRes: AxiosResponse<DemoRunJobResponseUI> = startRes;
    options?.onJobId?.(job.id);
    if (job.progress) {
      options?.onProgress?.(job.progress);
    }

    let consecutivePollErrors = 0;
    while (job.status === 'RUNNING' || job.status === 'STOP_REQUESTED' || job.status === 'CANCEL_REQUESTED') {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1200);
        signal?.addEventListener(
          'abort',
          () => {
            window.clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      if (signal?.aborted || session.aborted) {
        void apiClient
          .post(`/trips/demo/run/jobs/${encodeURIComponent(job.id)}/cancel`)
          .catch(() => undefined);
        throw new CanceledError();
      }
      try {
        lastRes = await apiClient.get<DemoRunJobResponseUI>(
          `${path}/${encodeURIComponent(job.id)}`,
          requestConfig,
        );
        job = lastRes.data;
        consecutivePollErrors = 0;
        options?.onPollError?.(false);
        if (job.progress) {
          options?.onProgress?.(job.progress);
        }
      } catch (err) {
        if (signal?.aborted || session.aborted || axios.isCancel(err)) {
          throw new CanceledError();
        }
        if (axios.isAxiosError(err) && err.response && err.response.status >= 400 && err.response.status < 500) {
          throw err;
        }
        consecutivePollErrors += 1;
        options?.onPollError?.(true);
        if (consecutivePollErrors >= 5) {
          throw err;
        }
      }
    }

    if (signal?.aborted || session.aborted || job.status === 'CANCELLED') {
      throw new CanceledError();
    }
    if (job.status === 'FAILED' || !job.result) {
      throw new Error(job.error || 'Không thể chạy tối ưu demo');
    }

    return {
      ...lastRes,
      data: job.result,
    };
  },
  openRollingScheduleDemo: async (jobId: string, candidateNumber: number, signal?: AbortSignal) => parseScheduleDemo((await apiClient.post<unknown>(
    `/trips/automatic-optimization/jobs/${encodeURIComponent(jobId)}/candidates/${candidateNumber}/schedule-demo`,
    undefined, { timeout: 120_000, signal },
  )).data),
  getRollingScheduleDemoSnapshot: async (jobId: string, snapshotId: string, signal?: AbortSignal) => parseScheduleDemo((
    await apiClient.get<unknown>(
      `/trips/automatic-optimization/jobs/${encodeURIComponent(jobId)}/schedule-demo/snapshots/${encodeURIComponent(snapshotId)}`, { signal },
    )
  ).data),
  getDriverScheduleDemo: async (signal?: AbortSignal, source: 'file' | 'database' = 'file', datasetId?: string) =>
    parseScheduleDemoInput((await apiClient.get<unknown>(
      source === 'database' ? '/trips/demo/database-schedule' : '/trips/demo/driver-schedule',
      source !== 'database' && datasetId && datasetId !== '500' ? { params: { datasetId }, signal } : { signal },
    )).data),
  startDriverScheduleDemo: async (requestId: string, source: 'file' | 'database' = 'file', datasetId?: string, optimizeAll = false) =>
    parseScheduleDemoJob((await apiClient.post<unknown>(
      source === 'database' ? '/trips/demo/database-schedule/jobs' : '/trips/demo/driver-schedule/jobs',
      {
        requestId,
        ...(source !== 'database' && datasetId && datasetId !== '500' ? { datasetId } : {}),
        ...(optimizeAll ? { optimizeAll } : {}),
      },
    )).data),
  getDriverScheduleDemoJob: async (jobId: string, signal?: AbortSignal) =>
    parseScheduleDemoJob((await apiClient.get<unknown>(`/trips/demo/driver-schedule/jobs/${jobId}`, { signal })).data),
  stopDriverScheduleDemo: async (jobId: string) =>
    parseScheduleDemoJob((await apiClient.post<unknown>(`/trips/demo/driver-schedule/jobs/${jobId}/stop`)).data),
  cancelDriverScheduleDemo: async (jobId: string) =>
    parseScheduleDemoJob((await apiClient.post<unknown>(`/trips/demo/driver-schedule/jobs/${jobId}/cancel`)).data),
  applyDriverScheduleDemo: async (jobId: string, candidateNumber: number, datasetId?: string) =>
    parseScheduleDemo((await apiClient.post<unknown>(
      `/trips/demo/driver-schedule/jobs/${jobId}/apply`,
      datasetId && datasetId !== '500' ? { candidateNumber, datasetId } : { candidateNumber },
    )).data),
  stopDriverScheduleDemoReplan: async (jobId: string, signal?: AbortSignal, sourceJobId?: string) =>
    parseScheduleDemoReplanJob((await apiClient.post<unknown>(
      `${demoReplanPath}/${encodeURIComponent(jobId)}/stop`, sourceJobId ? { sourceJobId } : {}, { timeout: 30_000, signal },
    )).data),
  cancelDriverScheduleDemoReplan: async (jobId: string, signal?: AbortSignal, sourceJobId?: string) =>
    parseScheduleDemoReplanJob((await apiClient.post<unknown>(
      `${demoReplanPath}/${encodeURIComponent(jobId)}/cancel`, sourceJobId ? { sourceJobId } : {}, { timeout: 30_000, signal },
    )).data),
  replanDriverScheduleDemo: async (step: ScheduleDemoStep, signal?: AbortSignal, onJob?: (job: ScheduleDemoReplanJob) => void) => {
    const pollingSignal = combineAbortSignals(abort.signal, signal);
    const requestConfig = signal ? { timeout: 30_000, signal } : { timeout: 30_000 };
    const job = parseScheduleDemoReplanJob((await apiClient.post<unknown>(demoReplanPath, step, requestConfig)).data);
    return followDemoReplan(job.id, pollingSignal, signal, onJob, job, step.sourceJobId);
  },
  resumeDriverScheduleDemoReplan: (jobId: string, signal?: AbortSignal, onJob?: (job: ScheduleDemoReplanJob) => void, sourceJobId?: string) =>
    followDemoReplan(jobId, combineAbortSignals(abort.signal, signal), signal, onJob, undefined, sourceJobId),
  applyDriverScheduleDemoDay: async (snapshotId: string, datasetId?: string, sourceJobId?: string) =>
    parseScheduleDemo((await apiClient.post<unknown>(
      `/trips/demo/driver-schedule/snapshots/${snapshotId}/apply`,
      sourceJobId ? { sourceJobId } : datasetId && datasetId !== '500' ? { datasetId } : undefined,
    )).data),
};

export const locationsApi = {
  getAll: () => apiClient.get<Location[]>('/locations'),
};

async function getDrivingRouteThrough(waypoints: [number, number][], signal?: AbortSignal) {
  if (waypoints.length < 2 || waypoints.length > 100) return null;
  try {
    const { data } = await apiClient.post<{ geometry?: { type?: string; coordinates?: unknown }; distanceKm?: number; durationMinutes?: number }>(
      '/routing/route', { coordinates: waypoints }, { timeout: 50_000, signal },
    );
    const coordinates = data?.geometry?.coordinates;
    if (data?.geometry?.type !== 'LineString' || !Array.isArray(coordinates) || coordinates.length < 2
      || !coordinates.every((position): position is [number, number] => Array.isArray(position)
        && position.length === 2 && position.every(value => typeof value === 'number' && Number.isFinite(value)))
      || typeof data.distanceKm !== 'number' || !Number.isFinite(data.distanceKm)
      || typeof data.durationMinutes !== 'number' || !Number.isFinite(data.durationMinutes)) return null;
    return { coordinates, distanceMeters: data.distanceKm * 1000, durationSeconds: data.durationMinutes * 60 };
  } catch {
    return null;
  }
}

export const mapboxApi = {
  geocode: async (query: string, signal?: AbortSignal) => {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const { data } = await apiClient.get<Array<{ address: string; latitude: number; longitude: number }>>(
      '/routing/geocode',
      { params: { q: trimmed }, timeout: 10_000, ...(signal ? { signal } : {}) },
    );
    return Array.isArray(data) ? data.filter(result => typeof result?.address === 'string'
      && result.address.trim() && Number.isFinite(result.latitude) && Math.abs(result.latitude) <= 90
      && Number.isFinite(result.longitude) && Math.abs(result.longitude) <= 180) : [];
  },
  reverseGeocode: async (longitude: number, latitude: number) => {
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null;
    try {
      const res = await apiClient.get<{ address?: string | null }>(
        '/routing/reverse-geocode',
        { params: { lng: longitude, lat: latitude }, timeout: 10_000 },
      );
      return typeof res.data?.address === 'string' && res.data.address.trim() ? res.data.address : null;
    } catch {
      return null;
    }
  },
  getDrivingRouteThrough,
  getDrivingRoute: (startLng: number, startLat: number, endLng: number, endLat: number) =>
    getDrivingRouteThrough([[startLng, startLat], [endLng, endLat]]),
};

export const transportSettingsApi = {
  list: <T = unknown>(kind: 'work-policies' | 'toll-corridors', signal?: AbortSignal) =>
    apiClient.get<T[]>(`/settings/transport/${kind}`, { signal }),
  create: <T = unknown>(kind: 'work-policies' | 'toll-corridors', data: unknown) =>
    apiClient.post<T>(`/settings/transport/${kind}`, data),
  update: <T = unknown>(kind: 'work-policies' | 'toll-corridors', id: string, data: unknown) =>
    apiClient.put<T>(`/settings/transport/${kind}/${id}`, data),
  remove: (kind: 'work-policies' | 'toll-corridors', id: string) =>
    apiClient.delete(`/settings/transport/${kind}/${id}`),
};

export const driverPayApi = {
  get: async () => (await client.get<DriverPayPolicy>('/settings/driver-pay')).data,
  update: async (rates: DriverPayRates, expectedVersion: number) =>
    (await client.put<DriverPayPolicy>('/settings/driver-pay', { ...rates, expectedVersion })).data,
  preview: async (input: DriverPayPreviewInput) =>
    (await client.post<DriverPayPreview>('/settings/driver-pay/preview', input)).data,
};

export const settingsApi = {
  getCompany: () => apiClient.get<ScopedSettingsResponse>('/settings/company'),
  updateCompany: (data: UpdateCompanySettingsPayload) =>
    apiClient.put<ScopedSettingsResponse>('/settings/company', data),
  getBranch: (branchId: string) =>
    apiClient.get<ScopedSettingsResponse>(`/settings/branches/${branchId}`),
  updateBranch: (branchId: string, data: UpdateBranchSettingsPayload) =>
    apiClient.put<ScopedSettingsResponse>(`/settings/branches/${branchId}`, data),
  resetBranchOverrides: (branchId: string, data: ResetBranchOverridesPayload) =>
    apiClient.delete<ScopedSettingsResponse>(`/settings/branches/${branchId}/overrides`, { data }),
  getEffective: (branchId?: string) =>
    apiClient.get<EffectiveSettings>('/settings/effective', {
      params: branchId ? { branchId } : undefined,
    }),
  getAuditLogs: (params?: { branchId?: string; page?: number; pageSize?: number }) =>
    apiClient.get<SettingAuditLogsResponse>('/settings/audit-logs', { params }),
};

export const zonesApi = {
  list: (branchId?: string) =>
    apiClient.get<LoadRestrictionZone[]>('/zones', {
      params: branchId ? { branchId } : undefined,
    }),
  create: (data: CreateLoadRestrictionZonePayload) =>
    apiClient.post<LoadRestrictionZone>('/zones', data),
  update: (id: string, data: UpdateLoadRestrictionZonePayload) =>
    apiClient.patch<LoadRestrictionZone>(`/zones/${id}`, data),
  remove: (id: string) =>
    apiClient.delete<{ deleted: boolean; id: string }>(`/zones/${id}`),
};
