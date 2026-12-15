import { describe, expect, it } from 'vitest';
import {
  buildOptimizationProgressView,
  formatElapsedTime,
} from '../utils/optimizationJobProgress';

describe('optimization job progress view', () => {
  it('shows the persisted backend stage and real snapshot metrics', () => {
    const view = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: '2026-10-04T08:00:05.000Z',
        details: {
          orderCount: 16,
          packageCount: 297,
          physicalVehicleCount: 3,
          driverCount: 4,
          serviceSlotCount: 21,
          searchBudgetSeconds: 420,
          maxSolverSeconds: 600,
        },
      },
    });

    expect(view.currentStep).toBe(2);
    expect(view.title).toBe('Đang tìm và so sánh phương án');
    expect(view.message).toContain('16 đơn');
    expect(view.message).toContain('297 kiện');
    expect(view.message).toContain('21 khung xe-ngày');
    expect(view.message).toContain('Tìm kiếm 420 giây, trần 600 giây');
  });

  it('uses the routing provider reported for a matrix job', () => {
    const view = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: { stage: 'BUILDING_MATRIX', updatedAt: null, details: { routingProvider: 'VALHALLA' } },
    });
    expect(view.message).toContain('Valhalla');
  });

  it('does not pretend a queued or retrying job is already solving', () => {
    expect(
      buildOptimizationProgressView({ status: 'PENDING', progress: null }).title,
    ).toBe('Đang chờ worker tiếp nhận');
    expect(
      buildOptimizationProgressView({ status: 'RETRYING', progress: null }).title,
    ).toBe('Đang chờ thử lại an toàn');
  });

  it('formats elapsed time cleanly', () => {
    expect(formatElapsedTime(8)).toBe('8 giây');
    expect(formatElapsedTime(72)).toBe('1 phút 12 giây');
  });

  it('computes monotonic stage-based percentage from backend stages and search budget', () => {
    const queued = buildOptimizationProgressView({ status: 'PENDING', progress: null });
    const matrix = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: { stage: 'BUILDING_MATRIX', updatedAt: null, details: { routingProvider: 'VALHALLA' } },
      stageElapsedSeconds: 5,
    });
    const searchStart = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: null,
        details: { searchBudgetSeconds: 100, maxSolverSeconds: 160 },
      },
      stageElapsedSeconds: 0,
    });
    const searchMid = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: null,
        details: { searchBudgetSeconds: 100, maxSolverSeconds: 160 },
      },
      stageElapsedSeconds: 50,
    });
    const geom = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: { stage: 'BUILDING_ROUTE_GEOMETRY', updatedAt: null, details: { candidateCount: 2 } },
      stageElapsedSeconds: 4,
    });
    const saving = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: { stage: 'SAVING_RESULTS', updatedAt: null, details: {} },
    });

    expect(queued.percent).toBeLessThan(matrix.percent);
    expect(matrix.percent).toBeLessThan(searchStart.percent);
    expect(searchStart.percent).toBeLessThan(searchMid.percent);
    expect(searchMid.percent).toBeLessThan(geom.percent);
    expect(geom.percent).toBeLessThan(saving.percent);
    expect(saving.percent).toBe(96);
  });

  it('hiển thị telemetry hội tụ và trạng thái STOP_REQUESTED cho cơ chế không giới hạn trần', () => {
    const searchingVerified = buildOptimizationProgressView({
      status: 'RUNNING',
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: null,
        details: {
          stopMode: 'CONVERGENCE',
          safetyLimitSeconds: 3600,
          cycle: 2,
          minCycles: 2,
          stagnantCycles: 1,
          patience: 3,
          restartCount: 0,
          maxRestarts: 1,
          hasVerifiedSolution: true,
        },
      },
      stageElapsedSeconds: 95,
    });
    expect(searchingVerified.isConvergence).toBe(true);
    expect(searchingVerified.stopMode).toBe('CONVERGENCE');
    expect(searchingVerified.safetyLimitSeconds).toBe(3600);
    expect(searchingVerified.percent).toBe(64);
    expect(searchingVerified.message).toContain('Vòng 2 · Trì trệ 1/3');

    const stopping = buildOptimizationProgressView({
      status: 'STOP_REQUESTED',
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: null,
        details: {
          stopMode: 'CONVERGENCE',
          cycle: 2,
          hasVerifiedSolution: true,
          stopRequested: true,
        },
      },
      stageElapsedSeconds: 96,
    });
    expect(stopping.currentStep).toBe(2);
    expect(stopping.percent).toBe(82);
    expect(stopping.title).toBe('Đang dừng tìm kiếm và lấy phương án tốt nhất');
    expect(stopping.isConvergence).toBe(true);
  });
});
