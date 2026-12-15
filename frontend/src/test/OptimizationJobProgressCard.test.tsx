import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OptimizationJobProgressCard } from '../components/OptimizationJobProgressCard';
import type { AutomaticOptimizationResponseUI } from '../types';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
});

afterEach(cleanup);

function makeRunningJob(
  overrides: Partial<AutomaticOptimizationResponseUI> = {},
): AutomaticOptimizationResponseUI {
  return {
    id: 'c245c767-0000-4000-8000-000000000001',
    branchId: 'branch-1',
    status: 'RUNNING',
    schemaVersion: '2',
    planningEpochIso: '2026-12-11T08:00:00.000Z',
    scheduleMode: 'CURRENT_TIME',
    searchBudgetSeconds: 120,
    progress: {
      stage: 'LOADING_INPUT',
      updatedAt: '2026-12-11T09:00:00.000Z',
      details: {},
    },
    result: null,
    candidates: [],
    error: null,
    attemptCount: 1,
    startedAt: '2026-12-11T08:59:58.000Z',
    completedAt: null,
    createdAt: '2026-12-11T08:59:58.000Z',
    updatedAt: '2026-12-11T09:00:00.000Z',
    ...overrides,
  };
}

describe('OptimizationJobProgressCard', () => {
  it('hiển thị đủ 5 bước tiến trình với lớp 5 cột', () => {
    render(<OptimizationJobProgressCard job={makeRunningJob()} />);

    expect(screen.getByText(/Bước 1\/5 · Đang đọc dữ liệu điều phối/)).toBeInTheDocument();

    const stepList = screen.getByLabelText('Các bước tiến trình tối ưu');
    expect(stepList).toHaveClass('demo-live-steps', 'demo-live-steps--5');

    const items = Array.from(stepList.querySelectorAll('li'));
    expect(items).toHaveLength(5);
    expect(items.map((item) => item.textContent)).toEqual([
      '1Dữ liệu',
      '2Ma trận đường',
      '3Tìm phương án',
      '4Dựng lộ trình',
      '5Lưu kết quả',
    ]);
    expect(items[0]).toHaveClass('is-active');
    expect(items[4]).toHaveClass('is-pending');
  });

  it('cập nhật trạng thái đã xong và đang chạy đúng theo stage', () => {
    render(
      <OptimizationJobProgressCard
        job={makeRunningJob({
          progress: {
            stage: 'BUILDING_ROUTE_GEOMETRY',
            updatedAt: '2026-12-11T09:01:00.000Z',
            details: { candidateCount: 3, routingProvider: 'VALHALLA' },
          },
        })}
      />,
    );

    const stepList = screen.getByLabelText('Các bước tiến trình tối ưu');
    const items = Array.from(stepList.querySelectorAll('li'));
    expect(items[0]).toHaveClass('is-done');
    expect(items[1]).toHaveClass('is-done');
    expect(items[2]).toHaveClass('is-done');
    expect(items[3]).toHaveClass('is-active');
    expect(items[4]).toHaveClass('is-pending');
  });

  it('bật nút Dừng & lấy phương án tốt nhất khi có phương án hợp lệ và đổi sang trạng thái chờ dừng', () => {
    const onStopAndTakeBest = vi.fn();
    const { rerender } = render(
      <OptimizationJobProgressCard
        onStopAndTakeBest={onStopAndTakeBest}
        job={makeRunningJob({
          progress: {
            stage: 'SEARCHING_SOLUTIONS',
            updatedAt: '2026-12-11T09:01:00.000Z',
            details: {
              stopMode: 'CONVERGENCE',
              cycle: 1,
              minCycles: 2,
              stagnantCycles: 0,
              patience: 3,
              hasVerifiedSolution: false,
            },
          },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: /Dừng & lấy phương án tốt nhất/ })).toBeDisabled();

    rerender(
      <OptimizationJobProgressCard
        onStopAndTakeBest={onStopAndTakeBest}
        job={makeRunningJob({
          progress: {
            stage: 'SEARCHING_SOLUTIONS',
            updatedAt: '2026-12-11T09:01:30.000Z',
            details: {
              stopMode: 'CONVERGENCE',
              cycle: 2,
              minCycles: 2,
              stagnantCycles: 1,
              patience: 3,
              bestScore: 1_500_000,
              hasVerifiedSolution: true,
            },
          },
        })}
      />,
    );

    const activeStopBtn = screen.getByRole('button', { name: /Dừng & lấy phương án tốt nhất/ });
    expect(activeStopBtn).toBeEnabled();
    fireEvent.click(activeStopBtn);
    expect(onStopAndTakeBest).toHaveBeenCalledTimes(1);

    rerender(
      <OptimizationJobProgressCard
        onStopAndTakeBest={onStopAndTakeBest}
        job={makeRunningJob({
          status: 'STOP_REQUESTED',
          progress: {
            stage: 'SEARCHING_SOLUTIONS',
            updatedAt: '2026-12-11T09:01:35.000Z',
            details: {
              stopMode: 'CONVERGENCE',
              cycle: 2,
              hasVerifiedSolution: true,
              stopRequested: true,
            },
          },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: /Đang lấy phương án tốt nhất/ })).toBeDisabled();
  });

  it('hiển thị telemetry Single-Pass với chi phí ước tính, đồng hồ đứng yên và số chuyến', () => {
    render(
      <OptimizationJobProgressCard
        onStopAndTakeBest={vi.fn()}
        job={makeRunningJob({
          progress: {
            stage: 'SEARCHING_SOLUTIONS',
            updatedAt: '2026-12-15T04:00:00.000Z',
            details: {
              stopMode: 'CONVERGENCE',
              isSinglePass: true,
              elapsedSec: 125,
              minExploreSec: 120,
              stagnantSec: 42,
              patienceSec: 80,
              activeRoutes: 16,
              bestOperatingCostVnd: 240_862_213,
              bestScore: 895_631_758,
              initialOperatingCostVnd: 268_483_525,
              lowestOperatingCostVnd: 240_000_000,
              servedCount: 165,
              lastImprovedSecAgo: 42,
              hasVerifiedSolution: true,
            },
          },
        })}
      />,
    );

    expect(screen.getByText(/Đứng yên 42\/80s/)).toBeInTheDocument();
    expect(screen.getByText(/16 chuyến/)).toBeInTheDocument();
    expect(screen.getByText(/Chi phí thấp nhất hiện tại \(ước tính\)/)).toHaveTextContent('240.000.000 đ');
    expect(screen.getAllByText(/\d đ$/)).toHaveLength(1);
    expect(screen.queryByText(/240\.862\.213|268\.483\.525|so với ước tính đầu tiên/)).not.toBeInTheDocument();
    expect(screen.queryByText(/895\.631\.758/)).not.toBeInTheDocument();
  });

  it('không lấy điểm mục tiêu làm tiền khi chưa có chi phí vận hành', () => {
    render(<OptimizationJobProgressCard job={makeRunningJob({
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: '2026-12-15T04:00:00.000Z',
        details: { stopMode: 'CONVERGENCE', cycle: 1, bestScore: 895_631_758, servedCount: 183 },
      },
    })} />);
    expect(screen.getByText(/Chi phí thấp nhất hiện tại/)).toHaveTextContent('—');
    expect(screen.queryByText(/895\.631\.758|so với ước tính đầu tiên/)).not.toBeInTheDocument();
  });

  it('chỉ hiển thị chi phí phương án đã chọn sau kiểm chứng', () => {
    render(<OptimizationJobProgressCard job={makeRunningJob({
      progress: {
        stage: 'SEARCHING_SOLUTIONS',
        updatedAt: '2026-12-15T04:00:00.000Z',
        details: { stopMode: 'CONVERGENCE', phase: 'COMPLETED', hasVerifiedSolution: true,
          bestOperatingCostVnd: 272_300_599, lowestOperatingCostVnd: 257_400_418, servedCount: 183 },
      },
    })} />);
    expect(screen.getByText(/Chi phí phương án đã chọn/)).toHaveTextContent('272.300.599 đ');
    expect(screen.queryByText(/257\.400\.418/)).not.toBeInTheDocument();
  });
});
