import { describe, expect, it } from 'vitest';
import { buildOptimizationProgressView, canUseOptimizationSnapshot, formatElapsedTime } from '../utils/optimizationJobProgress';
import type { AutomaticOptimizationResponseUI } from '../types';

const job: AutomaticOptimizationResponseUI = {
  id: 'job-1', branchId: 'branch-1', status: 'RUNNING', attemptCount: 2, schemaVersion: '1',
  planningEpochIso: null, scheduleMode: null, searchBudgetSeconds: null, candidates: [],
  progress: { stage: 'SEARCHING_SOLUTIONS', updatedAt: '2026-12-16T09:05:00Z', details: { phase: 'ALNS' } },
  createdAt: '2026-12-16T09:00:00Z', updatedAt: '2026-12-16T09:05:00Z',
  startedAt: null, completedAt: null, error: null, result: null,
};

describe('optimizationJobProgress', () => {
  it('dùng giai đoạn do máy chủ báo, kể cả khi đang dựng tuyến hoặc lưu', () => {
    expect(buildOptimizationProgressView(job)).toMatchObject({ step: 2, title: 'ALNS · Cải thiện phương án' });
    expect(buildOptimizationProgressView({ ...job, progress: { stage: 'SEARCHING_SOLUTIONS', updatedAt: null, details: { phase: 'CONVERGING' } } }))
      .toMatchObject({ step: 2, title: 'Đang cải thiện phương án' });
    expect(buildOptimizationProgressView({ ...job, progress: { stage: 'BUILDING_ROUTE_GEOMETRY', updatedAt: null, details: {} } }).step).toBe(3);
    expect(buildOptimizationProgressView({ ...job, progress: { stage: 'SAVING_RESULTS', updatedAt: null, details: {} } }).title).toBe('Đang lưu kết quả');
    expect(formatElapsedTime(125)).toBe('2 phút 5 giây');
  });

  it('bỏ phản hồi cũ và nhận lần chạy mới', () => {
    expect(canUseOptimizationSnapshot(job, { ...job, updatedAt: '2026-12-16T09:04:59Z' })).toBe(false);
    expect(canUseOptimizationSnapshot(job, { ...job, attemptCount: 1, updatedAt: '2026-12-16T09:05:01Z' })).toBe(false);
    expect(canUseOptimizationSnapshot(job, { ...job, attemptCount: 3, updatedAt: '2026-12-16T09:05:01Z' })).toBe(true);
    expect(canUseOptimizationSnapshot({ ...job, status: 'STOP_REQUESTED' }, job)).toBe(false);
    expect(canUseOptimizationSnapshot({ ...job, status: 'CANCEL_REQUESTED' }, job)).toBe(false);
    expect(canUseOptimizationSnapshot({ ...job, status: 'CANCEL_REQUESTED' }, { ...job, status: 'CANCELLED' })).toBe(true);
    expect(canUseOptimizationSnapshot({ ...job, status: 'RETRYING' }, job)).toBe(false);
  });
});
