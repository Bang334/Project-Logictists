import { OrderInput, OrderQuery, parseOrder, parseOrderPage } from '../types/orders';
import axios, { AxiosResponse, CanceledError, InternalAxiosRequestConfig } from 'axios';
import { AccountQuery, CreateAccount, parseAccount, parseAccountList } from '../types/accounts';
import { parseScheduleDemo, parseScheduleDemoInput, parseScheduleDemoJob, parseScheduleDemoReplanJob, type ScheduleDemoStep } from '../types/scheduleDemo';
import {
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
  WarehouseSummary,
  TransferReceivingProfile,
  OptimizationResultUI,
  OptimizationCandidateDetailUI,
  RunAutomaticOptimizationPayloadUI,
  Trip,
  Vehicle,
  VehicleType,
  DemoCaseSummaryUI,
  DemoOptimizationResponseUI,
  DemoRunJobResponseUI,
  DemoRunProgressUI,
  RunDemoOptimizationPayloadUI,
  LoadRestrictionZone,
  CreateLoadRestrictionZonePayload,
  UpdateLoadRestrictionZonePayload,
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
  login: (username: string, password: string) => client.post('/auth/login', { username, password }, { timeout: 15000 }),
  getProfile: () => client.get<unknown>('/auth/profile', { timeout: 25000 }),
  refresh: () => client.post<{ accessToken: string; expiresAt: string; user: unknown }>('/auth/refresh', {}, { timeout: 25000 }),
  logout: () => client.post('/auth/logout', {}, { timeout: 10000, headers: { Authorization: `Bearer ${currentToken}` } }),
};

export const accountsApi = {
  list: async (params: AccountQuery) => parseAccountList((await client.get<unknown>('/users', { params, timeout: 10000 })).data),
  create: async (data: CreateAccount) => parseAccount((await client.post<unknown>('/users', data, { timeout: 15000 })).data),
  lock: async (id: string) => parseAccount((await client.patch<unknown>(`/users/${id}/lock`, {}, { timeout: 10000 })).data),
};

export const branchesApi = {
  getAll: () => apiClient.get<Branch[]>('/branches'),
  getById: (id: string) => apiClient.get<Branch>(`/branches/${id}`),
  update: (id: string, data: Partial<Branch>) =>
    apiClient.patch<Branch>(`/branches/${id}`, data),
};

export const customersApi = {
  getAll: (branchId?: string) => client.get<Array<{ id: string; code: string; name: string }>>('/customers', { params: { branchId } }),
};

export const vehiclesApi = {
  getAll: (branchId?: string, status?: string) =>
    apiClient.get<Vehicle[]>('/vehicles', { params: { branchId, status } }),
  getAvailable: (branchId?: string) =>
    apiClient.get<Vehicle[]>('/vehicles/available', { params: { branchId } }),
  getTypes: () => apiClient.get<VehicleType[]>('/vehicles/types'),
  getById: (id: string) => apiClient.get<Vehicle>(`/vehicles/${id}`),
  update: (id: string, data: Partial<Vehicle>) =>
    apiClient.patch<Vehicle>(`/vehicles/${id}`, data),
};

export const driversApi = {
  getAll: (branchId?: string, status?: string) =>
    apiClient.get<Driver[]>('/drivers', { params: { branchId, status } }),
  getAvailable: (branchId?: string) =>
    apiClient.get<Driver[]>('/drivers/available', { params: { branchId } }),
  getById: (id: string) => apiClient.get<Driver>(`/drivers/${id}`),
  update: (id: string, data: Partial<Driver>) =>
    apiClient.patch<Driver>(`/drivers/${id}`, data),
};

export interface AvailableDispatchOrdersSummary {
  totalOrders: number;
  totalPackages: number;
  totalWeightKg: number;
  totalVolumeM3: number;
}

export const ordersApi = {
  list: async (params: OrderQuery = {}) => parseOrderPage((await client.get<unknown>('/orders', { params })).data),
  getOne: async (id: string) => parseOrder((await client.get<unknown>(`/orders/${id}`)).data),
  getAvailableForDispatch: async (branchId?: string, paging?: { limit?: number; offset?: number }) => {
    const res = await client.get<unknown>('/orders/available-for-dispatch', { params: { branchId, ...paging } });
    if (!Array.isArray(res.data)) throw new Error('Danh sách điều phối không hợp lệ');
    const parsed = res.data.map(parseOrder);
    const readHeaderNumber = (headerName: string): number | null => {
      const raw = res.headers?.[headerName];
      const num = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
      return Number.isFinite(num) && num >= 0 ? num : null;
    };
    const summary: AvailableDispatchOrdersSummary = {
      totalOrders: readHeaderNumber('x-total-count') ?? parsed.length,
      totalPackages: readHeaderNumber('x-total-packages') ?? parsed.reduce((sum, o) => sum + o.totalPackages, 0),
      totalWeightKg: readHeaderNumber('x-total-weight-kg') ?? parsed.reduce((sum, o) => sum + (Number(o.totalWeightKg) || 0), 0),
      totalVolumeM3: readHeaderNumber('x-total-volume-m3') ?? parsed.reduce((sum, o) => sum + (Number(o.totalVolumeM3) || 0), 0),
    };
    const responseWithSummary: typeof res & { data: typeof parsed; summary?: AvailableDispatchOrdersSummary } = {
      ...res,
      data: parsed,
      summary,
    };
    return responseWithSummary;
  },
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
    startLocation: { address: string; latitude: number; longitude: number };
    endLocation: { address: string; latitude: number; longitude: number };
    orderIds: string[];
    orderedStopIds?: string[];
    notes?: string;
  }) => apiClient.post<Trip>('/trips', data),
  updatePlan: (id: string, data: {
    expectedVersion: number;
    vehicleId: string;
    driverId: string;
    plannedStartTime: string;
    plannedEndTime: string;
    startLocation: { address: string; latitude: number; longitude: number };
    endLocation: { address: string; latitude: number; longitude: number };
    orderedStopIds: string[];
    notes?: string;
  }) => apiClient.patch<Trip>(`/trips/${id}/plan`, data),
  publish: (id: string, expectedVersion: number) =>
    apiClient.patch<Trip>(`/trips/${id}/publish`, { expectedVersion }),
  detachUnpicked: (
    id: string,
    data: { expectedVersion: number; orderIds: string[]; reason?: string },
  ) =>
    apiClient.post<{
      tripId: string;
      tripVersion: number;
      detachedOrderIds: string[];
    }>(`/trips/${id}/detach-unpicked`, data),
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
  getLatestAutomaticOptimizationJob: (branchId: string) =>
    apiClient.get<AutomaticOptimizationResponseUI | null>(
      '/trips/automatic-optimization/jobs/latest',
      { params: { branchId } },
    ),
  listAutomaticOptimizationJobs: (branchId: string) =>
    apiClient.get<AutomaticOptimizationResponseUI[]>(
      '/trips/automatic-optimization/jobs',
      { params: { branchId } },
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
  applyAutomaticOptimization: (jobId: string, candidateNumber: number) =>
    apiClient.post<ApplyOptimizationResponseUI>(
      `/trips/automatic-optimization/jobs/${jobId}/apply`,
      { candidateNumber },
    ),
  getDemoCases: () => apiClient.get<DemoCaseSummaryUI[]>('/trips/demo/cases'),
  getDemoCasePayload: (caseId: string) => apiClient.get<any>(`/trips/demo/cases/${caseId}`),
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
    while (job.status === 'RUNNING' || job.status === 'CANCEL_REQUESTED') {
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
  getDriverScheduleDemo: async (signal?: AbortSignal) =>
    parseScheduleDemoInput((await apiClient.get<unknown>('/trips/demo/driver-schedule', { signal })).data),
  startDriverScheduleDemo: async (requestId: string) =>
    parseScheduleDemoJob((await apiClient.post<unknown>('/trips/demo/driver-schedule/jobs', { requestId })).data),
  getDriverScheduleDemoJob: async (jobId: string, signal?: AbortSignal) =>
    parseScheduleDemoJob((await apiClient.get<unknown>(`/trips/demo/driver-schedule/jobs/${jobId}`, { signal })).data),
  cancelDriverScheduleDemo: async (jobId: string) =>
    parseScheduleDemoJob((await apiClient.post<unknown>(`/trips/demo/driver-schedule/jobs/${jobId}/cancel`)).data),
  applyDriverScheduleDemo: async (jobId: string, candidateNumber: number) =>
    parseScheduleDemo((await apiClient.post<unknown>(`/trips/demo/driver-schedule/jobs/${jobId}/apply`, { candidateNumber })).data),
  replanDriverScheduleDemo: async (step: ScheduleDemoStep, signal?: AbortSignal) => {
    const path = '/trips/demo/driver-schedule/replan/jobs';
    const session = abort.signal;
    const requestConfig = signal ? { timeout: 30_000, signal } : { timeout: 30_000 };
    const emitProgress = (progress: unknown) => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('tms:schedule-demo-replan-progress', { detail: progress }));
      }
    };
    let job = parseScheduleDemoReplanJob((await apiClient.post<unknown>(path, step, requestConfig)).data);
    emitProgress(job.progress);
    while (job.status === 'RUNNING') {
      await new Promise<void>(resolve => {
        const timer = window.setTimeout(resolve, 1500);
        signal?.addEventListener('abort', () => {
          window.clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      if (signal?.aborted || session.aborted) throw new CanceledError();
      job = parseScheduleDemoReplanJob((await apiClient.get<unknown>(`${path}/${encodeURIComponent(job.id)}`, requestConfig)).data);
      emitProgress(job.progress);
    }
    if (signal?.aborted || session.aborted) throw new CanceledError();
    return job.result;
  },
  applyDriverScheduleDemoDay: async (snapshotId: string) =>
    parseScheduleDemo((await apiClient.post<unknown>(`/trips/demo/driver-schedule/snapshots/${snapshotId}/apply`)).data),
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

export const locationsApi = {
  getAll: () => apiClient.get<Location[]>('/locations'),
  getNetwork: () => apiClient.get<Location[]>('/locations/network'),
  getWarehouses: (branchId?: string) =>
    apiClient.get<WarehouseSummary[]>('/locations/warehouses', {
      params: branchId ? { branchId } : undefined,
    }),
  createWarehouse: (data: {
    code: string;
    name: string;
    address: string;
    latitude: number;
    longitude: number;
    managingBranchId: string;
    active?: boolean;
    transferReceivingProfile?: TransferReceivingProfile | null;
  }) => apiClient.post<WarehouseSummary>('/locations/warehouses', data),
  updateWarehouse: (
    id: string,
    data: {
      name?: string;
      address?: string;
      latitude?: number;
      longitude?: number;
      managingBranchId?: string;
      active?: boolean;
      transferReceivingProfile?: TransferReceivingProfile | null;
    },
  ) => apiClient.patch<WarehouseSummary>(`/locations/warehouses/${id}`, data),
};

async function getDrivingRouteThrough(waypoints: [number, number][], signal?: AbortSignal) {
  if (waypoints.length < 2 || waypoints.length > 100) return null;
  try {
    const response = await apiClient.post<{
      geometry?: { type?: string; coordinates?: unknown };
      distanceKm?: number;
      durationMinutes?: number;
    }>('/routing/route', { coordinates: waypoints }, { timeout: 45_000, signal });
    const route = response.data;
    const coordinates = route?.geometry?.coordinates;
    if (route?.geometry?.type !== 'LineString' || !Array.isArray(coordinates) || coordinates.length < 2
      || !coordinates.every((position): position is [number, number] => Array.isArray(position)
        && position.length === 2 && position.every(value => typeof value === 'number' && Number.isFinite(value)))
      || typeof route.distanceKm !== 'number' || !Number.isFinite(route.distanceKm)
      || typeof route.durationMinutes !== 'number' || !Number.isFinite(route.durationMinutes)) return null;
    return { coordinates, distanceMeters: route.distanceKm * 1000, durationSeconds: route.durationMinutes * 60 };
  } catch {
    return null;
  }
}

export const mapboxApi = {
  geocode: async (query: string) => {
    const token = import.meta.env.VITE_MAPBOX_TOKEN;
    if (!token || !query.trim()) return [];
    try {
      const res = await axios.get(
        `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(
          query.trim(),
        )}.json?access_token=${token}&country=vn&limit=5`,
      );
      return (res.data.features || []).map((f: any) => ({
        address: f.place_name,
        latitude: f.center[1],
        longitude: f.center[0],
      }));
    } catch {
      return [];
    }
  },
  reverseGeocode: async (longitude: number, latitude: number) => {
    const token = import.meta.env.VITE_MAPBOX_TOKEN;
    if (!token) return null;
    try {
      const res = await axios.get(
        `https://api.mapbox.com/geocoding/v5/mapbox.places/${longitude},${latitude}.json?access_token=${token}&country=vn&limit=1`,
      );
      if (res.data.features && res.data.features.length > 0) {
        return res.data.features[0].place_name as string;
      }
      return null;
    } catch {
      return null;
    }
  },
  getDrivingRouteThrough,
  getDrivingRoute: (startLng: number, startLat: number, endLng: number, endLat: number) =>
    getDrivingRouteThrough([[startLng, startLat], [endLng, endLat]]),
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
