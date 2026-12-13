import { apiClient } from './client';
import { parseHubPage } from '../types/hub';

export const costCategories = {
  FUEL: 'Nhiên liệu', TOLL: 'Cầu đường', VEHICLE: 'Vận hành xe', DRIVER: 'Tài xế',
  OVERNIGHT: 'Lưu trú / qua đêm', TRANSFER: 'Trung chuyển', WAREHOUSE: 'Xử lý tại kho', OTHER: 'Khác',
};
export type CostCategory = keyof typeof costCategories;
export const costAmountPattern = /^\d{1,16}(?:\.\d{1,4})?$/;
const signedAmount = /^-?\d+(?:\.\d{1,4})?$/;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const nullableText = (value: unknown): value is string | null => value === null || text(value);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const money = (value: unknown): value is string => text(value) && signedAmount.test(value);
const invalid = () => new Error('Contract chi phí chuyến không hợp lệ');

function readActualCostSummary(value: unknown) {
  if (!record(value) || !text(value.id) || !text(value.tripNumber) || !text(value.status)
    || !nullableText(value.driverName) || !nullableText(value.actualEndTime)
    || (value.actualEndTime !== null && !Number.isFinite(Date.parse(value.actualEndTime)))
    || (value.estimateVnd !== null && !money(value.estimateVnd)) || (value.differenceVnd !== null && !money(value.differenceVnd))
    || !integer(value.pendingCount) || !nullableText(value.confirmationToken) || !Array.isArray(value.actual)) throw invalid();
  const actual: unknown[] = value.actual;
  return {
    id: value.id, tripNumber: value.tripNumber, status: value.status, driverName: value.driverName, actualEndTime: value.actualEndTime,
    estimateVnd: value.estimateVnd, differenceVnd: value.differenceVnd, pendingCount: value.pendingCount, confirmationToken: value.confirmationToken,
    actual: actual.map(row => {
      if (!record(row) || !text(row.currency) || !money(row.reported) || (row.approved !== null && !money(row.approved))) throw invalid();
      return { currency: row.currency, reported: row.reported, approved: row.approved };
    }),
  };
}

export type TripActualCostSummary = ReturnType<typeof readActualCostSummary>;

function readCostAmounts(value: unknown) {
  if (!record(value)) throw invalid();
  return Object.fromEntries(Object.entries(value).map(([category, amount]) => {
    if (amount !== null && !integer(amount)) throw invalid();
    return [category, amount === null ? null : String(amount)];
  }));
}

function readEstimate(estimate: unknown) {
  if (estimate === null) return null;
  if (!record(estimate) || !integer(estimate.planVersion) || !text(estimate.revision) ||
      !money(estimate.amountVnd) || !nullableText(estimate.approvedAt) || !nullableText(estimate.sourceReference) ||
      (estimate.source !== 'MANUAL' && estimate.source !== 'OPTIMIZER') ||
      (estimate.breakdown !== null && !record(estimate.breakdown))) throw invalid();
  const breakdown = Object.entries(estimate.breakdown ?? {}).map(([category, amount]) => {
    if (!integer(amount)) throw invalid();
    return { category, amount: String(amount) };
  });
  const details = estimate.costDetails;
  if (details != null && !record(details)) throw invalid();
  return {
    planVersion: estimate.planVersion, revision: estimate.revision, amountVnd: estimate.amountVnd,
    source: estimate.source, sourceReference: estimate.sourceReference, approvedAt: estimate.approvedAt, breakdown,
    costDetails: details ? {
      components: readCostAmounts(details.components), modelAdjustments: readCostAmounts(details.modelAdjustments),
    } : null,
  };
}

export function parseTripCostLedger(value: unknown) {
  if (!record(value) || !integer(value.planVersion) || !integer(value.count) || !integer(value.page) ||
      !Array.isArray(value.entries) || !Array.isArray(value.approved) ||
      !nullableText(value.selectionReason) || (value.differenceVnd !== null && !money(value.differenceVnd))) throw invalid();
  const entryList: unknown[] = value.entries;
  const totals: unknown[] = value.approved;
  return {
    count: value.count, page: value.page, planVersion: value.planVersion, differenceVnd: value.differenceVnd,
    selectionReason: value.selectionReason,
    estimate: readEstimate(value.estimate),
    entries: entryList.map(row => {
      if (!record(row) || !text(row.id) || !text(row.category) || !text(row.currency) ||
          !text(row.occurredAt) || !money(row.amount) || !text(row.approvalStatus) ||
          !nullableText(row.reviewReason) || !nullableText(row.sourceReference)) throw invalid();
      return {
        id: row.id, category: row.category, currency: row.currency, amount: row.amount, occurredAt: row.occurredAt,
        sourceReference: row.sourceReference, approvalStatus: row.approvalStatus, reviewReason: row.reviewReason,
      };
    }),
    approved: totals.map(row => {
      if (!record(row) || !text(row.currency) || !integer(row.count) || (row.amount !== null && !money(row.amount))) throw invalid();
      return { currency: row.currency, amount: row.amount, count: row.count };
    }),
  };
}

export const tripCostsApi = {
  async actualCosts(page: number) {
    const { data } = await apiClient.get<unknown>('/trip-costs/actual', { params: { page, pageSize: 25 }, timeout: 15000 });
    return parseHubPage(data, readActualCostSummary);
  },
  confirmActualCosts: (id: string, confirmationToken: string) =>
    apiClient.post(`/trip-costs/actual/${id}/confirm`, { confirmationToken }),
  async ledger(id: string, page: number) {
    const { data } = await apiClient.get<unknown>(`/trips/${id}/costs`, { params: { page } });
    return parseTripCostLedger(data);
  },
  saveEstimate: (id: string, body: { amountVnd: string; sourceReference: string; planVersion: number; expectedRevision?: string }) =>
    apiClient.put(`/trips/${id}/costs/estimate`, body),
  record: (id: string, commandId: string, body: { amountVnd: string; sourceReference: string; category: CostCategory; occurredAt: string }) =>
    apiClient.post(`/trips/${id}/costs/actual`, { ...body, commandId }),
  review: (id: string, entryId: string, decision: 'APPROVED' | 'REJECTED', reason?: string) =>
    apiClient.patch(`/trips/${id}/costs/actual/${entryId}`, { decision, reason }),
};
