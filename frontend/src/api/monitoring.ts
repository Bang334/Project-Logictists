import { apiClient } from './client';

type Decoder<T> = (value: unknown) => T;
const str: Decoder<string> = v => { if (typeof v !== 'string') throw new Error('Contract chuyến: cần chuỗi'); return v; };
const num: Decoder<number> = v => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Contract chuyến: cần số'); return v; };
const nullable = <T,>(read: Decoder<T>): Decoder<T | null> => v => v === null ? null : read(v);
const optional = <T,>(read: Decoder<T>): Decoder<T | undefined> => v => v === undefined ? undefined : read(v);
const array = <T,>(read: Decoder<T>): Decoder<T[]> => v => { if (!Array.isArray(v)) throw new Error('Contract chuyến: cần danh sách'); return v.map(read); };
function object<S extends Record<string, Decoder<unknown>>>(shape: S): Decoder<{ [K in keyof S]: ReturnType<S[K]> }> {
  return value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Contract chuyến không hợp lệ');
    // Each field is decoded at this boundary; assertion only reconstructs the mapped generic.
    const input = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(shape).map(([key, read]) => [key, read(input[key])])) as { [K in keyof S]: ReturnType<S[K]> };
  };
}
const named = object({ id: str, name: str });
const gpsTime: Decoder<string> = value => {
  const timestamp = str(value);
  if (!Number.isFinite(Date.parse(timestamp))) throw new Error('Thiếu thời điểm GPS hợp lệ.');
  return timestamp;
};
const coordinate = (bound: number): Decoder<number> => value => {
  const result = num(value);
  if (Math.abs(result) > bound) throw new Error('Tọa độ GPS không hợp lệ.');
  return result;
};
const freshness: Decoder<'FRESH' | 'STALE'> = value => {
  if (value === 'FRESH' || value === 'STALE') return value;
  throw new Error('Trạng thái GPS không hợp lệ.');
};
const gpsPosition = object({ latitude: coordinate(90), longitude: coordinate(180), measuredAt: gpsTime, receivedAt: gpsTime, freshness });
const gps = object({ position: nullable(gpsPosition) });
export type MonitoringGps = ReturnType<typeof gpsPosition>;
const event = object({ id: str, eventType: str, tripStopId: nullable(str), stopTaskId: nullable(str), occurredAt: str, receivedAt: str, sourceSnapshotId: nullable(str) });
const pod = object({ id: str, uploadStatus: str, mediaType: str, sizeBytes: nullable(num), capturedAt: nullable(str), uploadedAt: nullable(str), discardedAt: nullable(str) });
const header = {
  id: str, tripNumber: str, status: str, version: num, updatedAt: str,
  plannedStartTime: str, plannedEndTime: str, actualStartTime: nullable(str), actualEndTime: nullable(str),
  managingBranch: nullable(named), vehicle: object({ id: str, plateNumber: str }),
  assignments: array(object({ id: str, status: str, role: str, startTime: str, endTime: str, actualEndTime: nullable(str), respondedAt: nullable(str), rejectionReason: nullable(str), startStopId: nullable(str), endStopId: nullable(str), driver: object({ id: str, fullName: str }) })),
};
const row = object({ ...header, stopCount: num, completedStopCount: num, packageCount: num, deliveredCount: num, pendingDriverIncidentCount: optional(num), activeReportCount: optional(num), urgentReportCount: optional(num) });
const page = object({ activeReportTotal: optional(num), items: array(row), total: num, page: num, pageSize: num, fetchedAt: str });
const detail = object({ ...header, fetchedAt: str, routeGeometry: nullable(str),
  executionSource: optional(str),
  hubRelayLeg: optional(nullable(str)),
  timeline: optional(array(object({
    type: str, sequence: num, legAfterSequence: num, stopSequence: optional(num),
    startAt: str, endAt: str, durationSec: num,
  }))),
  warehouseReceipts: optional(array(object({ id: str, receiptNumber: str, status: str, receivedAt: nullable(str), tripStopId: nullable(str), locationId: str,
    podFiles: optional(array(pod)),
    items: array(object({ id: str, packageId: str, result: str, condition: nullable(str), discrepancyReason: nullable(str) })),
  }))),
  snapshot: nullable(object({ id: str, sourceTripVersion: num, createdAt: str })),
  stops: array(object({ id: str, sequence: num, stopType: str, address: str, status: str,
    plannedArrivalTime: nullable(str), plannedDepartureTime: nullable(str), actualArrivalTime: nullable(str), actualDepartureTime: nullable(str),
    timing: optional(nullable(object({
      status: str, eta: nullable(str), basedOnDepartureAt: nullable(str), includedRestSec: optional(num),
    }))),
    tasks: array(object({ id: str, action: str, plannedQuantity: num, actualQuantity: nullable(num), cancelledAt: optional(nullable(str)),
      package: nullable(object({ id: str, packageCode: str })),
      order: nullable(object({ id: str, orderNumber: str })),
      orderStop: nullable(object({ windowStart: nullable(str), windowEnd: nullable(str), windowBasis: nullable(str), serviceDurationMinutes: num })),
      pickupResult: nullable(object({ outcome: str, reason: nullable(str), packageId: str, event })),
      deliveryState: nullable(object({ state: str, lastEvent: event })),
      deliveryResults: array(object({ id: str, result: str, reason: nullable(str), packageId: str,
        deliveryAttempt: object({ id: str, tripStopId: str, attemptNumber: num, occurredAt: str, recipientName: nullable(str), podFiles: array(pod) }),
      })),
    })),
  })),
  loadPlan: nullable(object({ id: str, revision: num, validationStatus: str, validatorVersion: str,
    steps: array(object({ id: str, stepNumber: num, operationType: str, tasks: array(object({ id: str })),
      placements: array(object({ packageId: str, xMm: num, yMm: num, zMm: num, orientation: str, effectiveLengthMm: num, effectiveWidthMm: num, effectiveHeightMm: num })),
    })),
  })),
});
const events = object({ items: array(event), total: num, page: num, pageSize: num, version: num });
const packageEvents = object({ items: array(object({ id: str, packageId: str, eventType: str, locationId: nullable(str), warehouseReceiptItemId: nullable(str), occurredAt: str })), total: num, page: num, pageSize: num, version: num });
export type MonitoringPackageEvents = ReturnType<typeof packageEvents>;
export type MonitoringRow = ReturnType<typeof row>;
export type MonitoringDetail = ReturnType<typeof detail>;
export type MonitoringPage = ReturnType<typeof page>;
export type MonitoringEvents = ReturnType<typeof events>;
export type MonitoringPod = ReturnType<typeof pod>;
const driverProof = optional(nullable(object({ id:str, capturedAt:gpsTime, isCurrent:(v:unknown)=>{
  if (typeof v !== 'boolean') throw new Error('Trạng thái ảnh không hợp lệ');
  return v;
} })));
const photo = object({
  id:str, stopId:str, sequence:num, packageCode:str, capturedAt:gpsTime, uploadedAt:nullable(gpsTime), driverName:str,
  action: (v:unknown) => {
    if (v !== 'LOAD' && v !== 'UNLOAD') throw new Error('Tác vụ ảnh không hợp lệ');
    return v;
  },
  purpose: (v:unknown) => {
    if (v !== 'HANDOVER' && v !== 'INCIDENT') throw new Error('Loại ảnh không hợp lệ');
    return v;
  },
  isCurrent:(v:unknown) => {
    if (typeof v !== 'boolean') throw new Error('Trạng thái ảnh không hợp lệ');
    return v;
  },
  incidentEvents:array(object({id:str, note:nullable(str), observedAt:nullable(gpsTime), occurredAt:gpsTime})),
});
const tripReport = object({
  id: str, tripId: str, kind: str, continuation: str, note: str, locationNote: nullable(str),
  trip: object({ tripNumber: str, managingBranchId: nullable(str), managingBranch: nullable(object({ name: str })) }),
  acknowledgedAt: nullable(gpsTime), resolvedAt: nullable(gpsTime),
  status:str, version:num, observedAt:gpsTime, receivedAt:gpsTime, latestDriverMessage:nullable(str),
  assignment:object({driver:object({fullName:str})}), vehicle:object({plateNumber:str}) });
export type TripReport = ReturnType<typeof tripReport>;
const incident = object({
  id: str, kind: str, status: str, version: num, dueAt: nullable(str), proposalTripVersion: nullable(num),
  returnRequested: optional(v => { if (typeof v !== 'boolean') throw new Error('Contract chuyến: phương án giữ kiện sai'); return v; }),
  returnApprovedPlanVersion: optional(nullable(num)),
  stop: object({ address: str }), assignee: nullable(object({ id: str, fullName: str })),
  package: object({ packageCode: str, currentLocation: nullable(object({ name: str })), currentTrip: nullable(object({ tripNumber: str })),
    order: nullable(object({ orderNumber: str })) }),
  events: array(object({ driverProof, note: optional(nullable(str)), occurredAt: optional(str),
    receiptItem: nullable(object({ result: str, condition: nullable(str), discrepancyReason: nullable(str) })) })),
});
const incidentEvent = object({ driverProof,
  id: str, action: str, note: nullable(str), evidenceRef: nullable(str), occurredAt: str, tripVersion: nullable(num), incidentVersion: nullable(num),
  actor: nullable(object({ fullName: str })), receiptItem: nullable(object({ result: str, condition: nullable(str),
    receipt: object({ id: str, receiptNumber: str }) })),
});
const incidentPage = object({ items: array(incident), total: num, page: num, pageSize: num });
const incidentHistory = object({ items: array(incidentEvent), total: num, page: num, pageSize: num });
export type MonitoringIncident = ReturnType<typeof incident>;
export type IncidentAction = 'take' | 'update' | 'submit' | 'approve' | 'return' | 'withdraw' | 'resolve' | 'revoke_recovery';
const incidentsPath = (tripId: string) => `/hub/trips/${encodeURIComponent(tripId)}/incidents`;
const driverReplacementPath = (id: string) => `/trips/${encodeURIComponent(id)}/driver-replacement`;
const replacementCandidates = object({ version: num, rejectedDriverId: str,
  candidates: array(object({ id: str, fullName: str, licenseClass: str, travelSeconds: num })) });
export type ReplacementCandidates = ReturnType<typeof replacementCandidates>;

const tripPath = (id:string)=>'/hub/trips/'+encodeURIComponent(id);
export const monitoringApi = {
  photos: async (id:string, params:Record<string,string|number|undefined>) =>
    object({total:num,items:array(photo)})((await apiClient.get<unknown>(tripPath(id)+'/driver-proofs',{params,timeout:15000})).data),
  photoContent: async (tripId:string, id:string, signal:AbortSignal) => {
    const {data}=await apiClient.get<Blob>(tripPath(tripId)+'/driver-proofs/'+encodeURIComponent(id)+'/content?view=HISTORY',
      {responseType:'blob', signal, timeout:15000});
    if (!(data instanceof Blob) || !['image/jpeg','image/png'].includes(data.type)) throw new Error('Ảnh không hợp lệ');
    return data;
  },
  reportInbox: async (params: Record<string, string | number | undefined>) =>
    object({ total: num, items: array(tripReport),
      counts: object({ open: num, acknowledged: num, resolved: num, urgent: num }),
    })((await apiClient.get<unknown>('/hub/trip-incidents', { params, timeout: 15000 })).data),
  tripReports: async (id:string, page:number,status?:string,kind?:string) =>
    object({total:num,items:array(tripReport)})((await apiClient.get<unknown>(tripPath(id)+'/trip-incidents',
      {params:{page,status,kind,pageSize:5},timeout:15000})).data),
  respondToReport: async (tripId:string, id:string, body:{action:string;version:number;driverMessage:string}, key:string) =>
    object({id:str,status:str,version:num})((await apiClient.post<unknown>(tripPath(tripId)+'/trip-incidents/'+encodeURIComponent(id)+'/actions',
      body,{headers:{'Idempotency-Key':key},timeout:25000})).data),
  replacementCandidates: async (id: string, signal: AbortSignal) => replacementCandidates(
    (await apiClient.get<unknown>(`${driverReplacementPath(id)}/candidates`, { signal, timeout: 45000 })).data),
  replaceDriver: async (id: string, version: number, driverId: string) => {
    await apiClient.post(driverReplacementPath(id), { expectedVersion: version, driverId }, { timeout: 30000 });
  },
  gps: async (id: string, signal: AbortSignal) => gps((await apiClient.get<unknown>(`/trip-monitoring/${encodeURIComponent(id)}/gps`, { signal, timeout: 12000 })).data),
  reportBreakdown: async (tripId: string, data: { taskId: string; note: string }, key: string) => {
    await apiClient.post(`${incidentsPath(tripId)}/breakdown`, data, { headers: { 'Idempotency-Key': key }, timeout: 25000 });
  },
  incidents: async (tripId: string, page: number, status?: string, source?: 'DRIVER') => incidentPage((await apiClient.get<unknown>(incidentsPath(tripId),
    { params: { page, pageSize: 20, status, source } })).data),
  incidentDetail: async (tripId: string, id: string) => incident((await apiClient.get<unknown>(
    `${incidentsPath(tripId)}/${encodeURIComponent(id)}`, { timeout: 12000 })).data),
  incidentHistory: async (tripId: string, id: string, page: number) => incidentHistory((await apiClient.get<unknown>(
    `${incidentsPath(tripId)}/${encodeURIComponent(id)}/events`, { params: { page, pageSize: 20 } })).data),
  changeIncident: async (tripId: string, id: string, data: { action: IncidentAction; version: number; note: string; dueAt?: string | null; evidenceRef?: string; returnToWarehouse?: boolean }, key: string) => {
    await apiClient.post(`${incidentsPath(tripId)}/${encodeURIComponent(id)}/actions`, data, { headers: { 'Idempotency-Key': key }, timeout: 25000 });
  },
  packageEvents: async (id: string, pageNumber: number) => packageEvents((await apiClient.get<unknown>(`/trip-monitoring/${encodeURIComponent(id)}/package-events`, { params: { page: pageNumber, pageSize: 20 }, timeout: 12000 })).data),
  resources: async (search = '') => object({ vehicles: array(object({ id: str, plateNumber: str })), drivers: array(object({ id: str, fullName: str })) })((await apiClient.get<unknown>('/trip-monitoring/resources', { params: { search }, timeout: 12000 })).data),
  list: async (params: Record<string, string | number | undefined>, signal?: AbortSignal) => page((await apiClient.get<unknown>('/trip-monitoring', { params, signal, timeout: 12000 })).data),
  detail: async (id: string) => detail((await apiClient.get<unknown>(`/trip-monitoring/${encodeURIComponent(id)}`, { timeout: 12000 })).data),
  events: async (id: string, pageNumber: number) => events((await apiClient.get<unknown>(`/trip-monitoring/${encodeURIComponent(id)}/events`, { params: { page: pageNumber, pageSize: 20 }, timeout: 12000 })).data),
  pod: async (tripId: string, id: string): Promise<Blob> => {
    const response = await apiClient.get<Blob>(`/trip-monitoring/${encodeURIComponent(tripId)}/pod/${encodeURIComponent(id)}`, { responseType: 'blob', timeout: 15000 });
    if (!(response.data instanceof Blob) || !['image/jpeg', 'image/png', 'image/webp'].includes(response.data.type)) throw new Error('POD: Nội dung không hợp lệ');
    return response.data;
  },
};
