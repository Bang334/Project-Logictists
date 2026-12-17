import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

function searching(details: NonNullable<AutomaticOptimizationResponseUI['progress']>['details']) {
  const updatedAt = new Date().toISOString();
  return makeRunningJob({ progress: { stage: 'SEARCHING_SOLUTIONS', updatedAt, details } });
}

describe('OptimizationJobProgressCard', () => {
  it('hiện bốn bước và đánh dấu bước dựa trên trạng thái máy chủ', () => {
    const { rerender } = render(<OptimizationJobProgressCard job={makeRunningJob()} />);
    expect(screen.getByRole('list', { name: 'Các bước tiến trình tối ưu' }).children).toHaveLength(4);
    expect(screen.getByText('Chuẩn bị')).toHaveAttribute('aria-current', 'step');
    rerender(<OptimizationJobProgressCard job={searching({ phase: 'ALNS' })} />);
    expect(screen.getByText('Tối ưu', { exact: true })).toHaveAttribute('aria-current', 'step');
    rerender(<OptimizationJobProgressCard job={searching({ phase: 'POLISHING_3D' })} />);
    expect(screen.getByText('Đang kiểm chứng xếp dỡ 3D')).toBeInTheDocument();
    expect(screen.getByText('Hoàn tất', { exact: true })).toHaveAttribute('aria-current', 'step');
  });

  it('giữ bước khi hủy, báo tiến độ cũ và khôi phục khi nhận cập nhật', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T09:00:00.000Z'));
      const job = searching({ phase: 'P1_CONSTRUCT', stagnantSec: 40, patienceSec: 60, elapsedSec: 44 });
      const { rerender } = render(<OptimizationJobProgressCard job={job} />);
      expect(screen.getByText('Chưa có phương án đã kiểm chứng.')).toBeInTheDocument();
      expect(screen.queryByText('Chi phí dự kiến gồm phạt trễ')).not.toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(screen.getByText('Không cải thiện trong 40 giây · Ngưỡng 1 phút 0 giây')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(30_000));
      expect(screen.getByText(/Chưa nhận được tiến độ mới/)).toBeInTheDocument();
      expect(screen.getByText('Không cải thiện trong 40 giây · Ngưỡng 1 phút 0 giây')).toBeInTheDocument();
      rerender(<OptimizationJobProgressCard job={searching({ phase: 'CONSTRUCTION_HANDOFF', stagnantSec: 60, patienceSec: 60 })} />);
      expect(screen.queryByText(/Chưa nhận được tiến độ mới/)).not.toBeInTheDocument();
      expect(screen.getByText('Đang hoàn tất ghép chuyến để chuyển sang tối ưu')).toBeInTheDocument();
      rerender(<OptimizationJobProgressCard job={{ ...searching({ phase: 'P1_CONSTRUCT' }), status: 'CANCEL_REQUESTED' }} />);
      expect(screen.getByText('Ghép chuyến')).toHaveAttribute('aria-current', 'step');
      expect(screen.getByText('Đang hủy tối ưu')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('chỉ bật dừng với phương án đã kiểm chứng và hiện chi phí của cùng phương án', () => {
    const onStopAndTakeBest = vi.fn();
    const { rerender } = render(
      <OptimizationJobProgressCard job={searching({ phase: 'ALNS' })} onStopAndTakeBest={onStopAndTakeBest} />,
    );
    expect(screen.getByRole('button', { name: 'Dừng và lấy phương án' })).toBeDisabled();

    const job = searching({
      phase: 'ALNS', servedCount: 228, orderCount: 240, activeRoutes: 29, hasVerifiedSolution: true,
      operatingCostBasis: 'ROUTES', bestOperatingCostVnd: 1_166_104_586,
      bestCostWithLateness: { totalVnd: 1_226_104_586, latePenaltyVnd: 60_000_000, operationalLatePenaltyVnd: 60_000_000 },
      lowestOperatingCostVnd: 1_100_000_000, bestScore: 1_235_959_954,
    });
    rerender(<OptimizationJobProgressCard job={job} onStopAndTakeBest={onStopAndTakeBest} />);
    expect(screen.getByText('228/240')).toBeInTheDocument();
    expect(screen.getByText('Chi phí dự kiến gồm phạt trễ')).toBeInTheDocument();
    expect(screen.getByText('1.226.104.586 đ')).toBeInTheDocument();
    expect(screen.getByText('Quy đổi do giao trễ · 60.000.000 đ')).toBeInTheDocument();
    expect(screen.queryByText('1.235.959.954 đ')).not.toBeInTheDocument();
    expect(screen.queryByText('1.100.000.000 đ')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dừng và lấy phương án' }));
    expect(onStopAndTakeBest).toHaveBeenCalledTimes(1);
    rerender(<OptimizationJobProgressCard job={{ ...job, status: 'STOP_REQUESTED' }} onStopAndTakeBest={onStopAndTakeBest} />);
    expect(screen.getByRole('button', { name: /Đang chốt phương án/ })).toBeDisabled();
  });

  it('hiển thị phần phạt tài chính đã nằm trong chi phí chuyến', () => {
    render(<OptimizationJobProgressCard job={searching({
      phase: 'ALNS', hasVerifiedSolution: true, operatingCostBasis: 'ROUTES', bestOperatingCostVnd: 140_000,
      bestCostWithLateness: { totalVnd: 140_000, latePenaltyVnd: 10_000, operationalLatePenaltyVnd: 0 },
    })} />);
    expect(screen.getByText('140.000 đ')).toBeInTheDocument();
    expect(screen.getByText('Phạt trễ dự kiến · 10.000 đ')).toBeInTheDocument();
    expect(screen.queryByText('150.000 đ')).not.toBeInTheDocument();
  });

  it('bỏ nhãn chi phí vận hành khi dữ liệu cũ không ghi cơ sở tính', () => {
    render(<OptimizationJobProgressCard job={searching({
      phase: 'ALNS', hasVerifiedSolution: true, servedCount: 200, bestOperatingCostVnd: 123_000,
    })} />);
    expect(screen.getByText('200')).toBeInTheDocument();
    expect(screen.queryByText('123.000 đ')).not.toBeInTheDocument();
  });

  it('hiện hết thời gian tìm kiếm khi chưa có kết quả', () => {
    render(<OptimizationJobProgressCard job={makeRunningJob({ status: 'TIMEOUT' })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Hết thời gian tìm kiếm');
  });
});
