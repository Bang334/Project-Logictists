import { apiClient } from './client';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const money = (value: unknown): value is string => text(value) && /^\d+(\.\d+)?$/.test(value);
const invalid = () => new Error('Dữ liệu bảng lương tài xế không hợp lệ.');

function parseStatistics(value: unknown) {
  if (!object(value) || !Array.isArray(value.items) || !Array.isArray(value.branches) ||
    !(value.branchName === null || text(value.branchName)) || !count(value.total) || !count(value.reviewTotal) ||
    !count(value.excludedCount) || !money(value.grossTotal)) throw invalid();
  const branches = value.branches.map((branch: unknown) => {
    if (!object(branch) || !text(branch.id) || !text(branch.code) || !text(branch.name)) throw invalid();
    return { id: branch.id, code: branch.code, name: branch.name };
  });
  const items = value.items.map((row: unknown) => {
    if (!object(row) || !text(row.id) || !text(row.code) || !text(row.fullName) || !text(row.branchName) ||
      !count(row.tripCount) || !count(row.mealCount) || !Array.isArray(row.reviewIssues) || !row.reviewIssues.every(text)) throw invalid();
    const amounts = row.amounts;
    if (!object(amounts) || !money(amounts.base) || !money(amounts.trip) || !money(amounts.meals) ||
      !money(amounts.overtime) || !money(amounts.gross)) throw invalid();
    return { id: row.id, code: row.code, fullName: row.fullName, branchName: row.branchName, tripCount: row.tripCount,
      mealCount: row.mealCount, reviewIssues: row.reviewIssues.filter(text),
      amounts: { base: amounts.base, trip: amounts.trip, meals: amounts.meals, overtime: amounts.overtime, gross: amounts.gross } };
  });
  return { branches, items, branchName: value.branchName, total: value.total, reviewTotal: value.reviewTotal,
    excludedCount: value.excludedCount, grossTotal: value.grossTotal };
}

export type DriverPayrollRow = ReturnType<typeof parseStatistics>['items'][number];

export async function getDriverPayrollStatistics(filters: { month: string; branchId?: string; search?: string;
  review?: 'READY' | 'REVIEW'; page: number; pageSize: number }) {
  const { data } = await apiClient.get<unknown>('/settings/driver-pay/statistics', { params: filters });
  return parseStatistics(data);
}
