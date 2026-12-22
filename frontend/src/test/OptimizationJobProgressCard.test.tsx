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
  it('báo rõ khi ALNS mất bản tin rồi nhận lại tiến độ', () => {
    vi.useFakeTimers();
    try {
      const sample = (stagnantSec: number) => searching({
        phase: 'ALNS', stagnantSec, patienceSec: 80, elapsedSec: 396 + stagnantSec, hasVerifiedSolution: true,
      });
      const { rerender } = render(<OptimizationJobProgressCard job={sample(37)} />);
      act(() => vi.advanceTimersByTime(18_000));
      expect(screen.getByRole('status')).toHaveTextContent('Đang chờ máy chủ cập nhật tiến độ ALNS');
      expect(screen.getByText('47 / 80 giây')).toBeInTheDocument();
      rerender(<OptimizationJobProgressCard job={sample(55)} />);
      expect(screen.getByRole('status')).toHaveTextContent('ALNS · Cải thiện phương án');
      expect(screen.getByText('55 / 80 giây')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hiện bốn bước và đánh dấu bước dựa trên trạng thái máy chủ', () => {
    const { rerender } = render(<OptimizationJobProgressCard job={makeRunningJob()} />);
    expect(screen.getByRole('list', { name: 'Các bước tiến trình tối ưu' }).children).toHaveLength(4);
    expect(screen.getByText('Chuẩn bị')).toHaveAttribute('aria-current', 'step');
    rerender(<OptimizationJobProgressCard job={searching({ phase: 'P1_CONSTRUCT' })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Savings · Dựng phương án ban đầu');
    expect(screen.getByText('Dựng phương án', { exact: true })).toHaveAttribute('aria-current', 'step');
    rerender(<OptimizationJobProgressCard job={searching({ phase: 'ALNS' })} />);
    expect(screen.getByRole('status')).toHaveTextContent('ALNS · Cải thiện phương án');
    expect(screen.getByText(/Thử gỡ và chèn lại một nhóm đơn/)).toBeInTheDocument();
    expect(screen.getByText('Cải thiện', { exact: true })).toHaveAttribute('aria-current', 'step');
    rerender(<OptimizationJobProgressCard job={searching({ phase: 'POLISHING_3D' })} />);
    expect(screen.getByText('Đang kiểm chứng xếp dỡ 3D')).toBeInTheDocument();
    expect(screen.getByText('Hoàn tất', { exact: true })).toHaveAttribute('aria-current', 'step');
  });

  it('giữ bước khi hủy, không bật cảnh báo khi tiến độ chậm và nhận cập nhật tiếp', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T09:00:00.000Z'));
      const job = searching({ phase: 'P1_CONSTRUCT', stagnantSec: 40, patienceSec: 60, elapsedSec: 44 });
      const { rerender } = render(<OptimizationJobProgressCard job={job} />);
      expect(screen.queryByText('Chưa có phương án đã kiểm chứng')).not.toBeInTheDocument();
      expect(screen.queryByText('Phương án tốt nhất hiện tại')).not.toBeInTheDocument();
      expect(screen.queryByText('Số chuyến')).not.toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(screen.queryByText('40 / 60 giây')).not.toBeInTheDocument();
      expect(screen.queryByText(/Đồng hồ dừng sớm/)).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(30_000));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText(/Chưa nhận được tiến độ mới/)).not.toBeInTheDocument();
      expect(screen.getByText('Dựng phương án', { exact: true })).toHaveAttribute('aria-current', 'step');
      expect(screen.queryByText('40 / 60 giây')).not.toBeInTheDocument();
      rerender(<OptimizationJobProgressCard job={searching({ phase: 'CONSTRUCTION_HANDOFF', stagnantSec: 60, patienceSec: 60 })} />);
      expect(screen.queryByText(/Chưa nhận được tiến độ mới/)).not.toBeInTheDocument();
      expect(screen.getByText('Đang chuyển phương án sang ALNS')).toBeInTheDocument();
      expect(screen.queryByText(/Đồng hồ dừng sớm/)).not.toBeInTheDocument();
      rerender(<OptimizationJobProgressCard job={searching({
        phase: 'ALNS', stagnantSec: 0, patienceSec: 80, hasVerifiedSolution: true,
      })} />);
      expect(screen.getByText('0 / 80 giây')).toBeInTheDocument();
      expect(screen.getByText(/Bắt đầu hoặc đặt lại khoảng/)).toBeInTheDocument();
      rerender(<OptimizationJobProgressCard job={{ ...searching({ phase: 'P1_CONSTRUCT' }), status: 'CANCEL_REQUESTED' }} />);
      expect(screen.getByText('Dựng phương án', { exact: true })).toHaveAttribute('aria-current', 'step');
      expect(screen.getByText('Đang hủy tối ưu')).toBeInTheDocument();
      expect(screen.queryByText(/Ghép các chuỗi lấy–giao/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('đếm từng giây giữa các phản hồi ALNS, rồi đặt lại theo mốc optimizer', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T09:00:00.000Z'));
      const sample = (stagnantSec: number, elapsedSec: number, phase = 'ALNS') => searching({
        phase, stagnantSec, elapsedSec, patienceSec: 8, hasVerifiedSolution: true,
      });
      const { rerender } = render(<OptimizationJobProgressCard job={sample(0, 20)} />);
      const initialReset = screen.getByText(/Bắt đầu hoặc đặt lại khoảng/).textContent;
      for (let seconds = 1; seconds <= 4; seconds += 1) {
        act(() => vi.advanceTimersByTime(1000));
        expect(screen.getByText(`${seconds} / 8 giây`)).toBeInTheDocument();
      }

      rerender(<OptimizationJobProgressCard job={sample(3.1, 23.1)} />);
      expect(screen.getByText('4 / 8 giây')).toBeInTheDocument();
      expect(screen.getByText(/Bắt đầu hoặc đặt lại khoảng/).textContent).toBe(initialReset);
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText('5 / 8 giây')).toBeInTheDocument();

      rerender(<OptimizationJobProgressCard job={sample(0.2, 25)} />);
      expect(screen.getByText('0 / 8 giây')).toBeInTheDocument();
      expect(screen.getByText(/Bắt đầu hoặc đặt lại khoảng/).textContent).not.toBe(initialReset);
      act(() => vi.advanceTimersByTime(9000));
      expect(screen.getByText('8 / 8 giây')).toBeInTheDocument();

      rerender(<OptimizationJobProgressCard job={sample(8.2, 34, 'POLISHING_3D')} />);
      act(() => vi.advanceTimersByTime(5000));
      expect(screen.getByText('8 / 8 giây')).toBeInTheDocument();
      expect(screen.getByText('Đã ngừng đếm')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('chỉ bật dừng với phương án đã kiểm chứng và hiện tổng chi phí toàn đội nhất quán', () => {
    const onStopAndTakeBest = vi.fn();
    const { rerender } = render(
      <OptimizationJobProgressCard job={searching({ phase: 'ALNS' })} onStopAndTakeBest={onStopAndTakeBest} />,
    );
    expect(screen.getByRole('button', { name: 'Dừng và lấy phương án' })).toBeDisabled();
    expect(screen.queryByText('Phương án tốt nhất hiện tại')).not.toBeInTheDocument();
    expect(screen.queryByText('Số chuyến')).not.toBeInTheDocument();

    const job = searching({
      phase: 'ALNS', servedCount: 228, orderCount: 240, activeRoutes: 29, hasVerifiedSolution: true,
      operatingCostBasis: 'ROUTES', bestOperatingCostVnd: 1_166_104_586,
      bestCostWithLateness: { totalVnd: 1_226_104_586, latePenaltyVnd: 60_000_000, operationalLatePenaltyVnd: 60_000_000 },
      lowestOperatingCostVnd: 1_100_000_000, bestScore: 1_235_959_954,
    });
    rerender(<OptimizationJobProgressCard job={job} onStopAndTakeBest={onStopAndTakeBest} />);
    const bestPlan = screen.getByText('Phương án tốt nhất hiện tại');
    expect(screen.getByText('Số chuyến')).toBeInTheDocument();
    expect(screen.getByText('29 chuyến')).toBeInTheDocument();
    expect(screen.getByText('Tổng chi phí toàn đội')).toBeInTheDocument();
    expect(bestPlan.nextElementSibling).toHaveTextContent('1.235.959.954 đ');
    expect(screen.queryByText('1.226.104.586 đ')).not.toBeInTheDocument();
    expect(screen.queryByText('1.166.104.586 đ')).not.toBeInTheDocument();
    expect(screen.queryByText(/Chi tiết lượt chạy|Điểm chọn phương án|Mã lượt|Đã tìm|Đã chạy/)).not.toBeInTheDocument();
    expect(screen.queryByText('1.100.000.000 đ')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dừng và lấy phương án' }));
    expect(onStopAndTakeBest).toHaveBeenCalledTimes(1);
    rerender(<OptimizationJobProgressCard job={{ ...job, status: 'STOP_REQUESTED' }} onStopAndTakeBest={onStopAndTakeBest} />);
    expect(screen.getByRole('button', { name: /Đang chốt phương án/ })).toBeDisabled();
  });

  it('gắn nhãn phương án tạm khi Savings thiếu đơn và chỉ giảm khi điểm toàn đội giảm dù chi phí chuyến biến động', () => {
    const { rerender } = render(<OptimizationJobProgressCard job={searching({
      phase: 'P1_CONSTRUCT', hasVerifiedSolution: true, servedCount: 239, orderCount: 244,
      bestScore: 580_000_000,
    })} />);
    expect(screen.getByText('Phương án tạm · Chưa xếp đủ đơn')).toBeInTheDocument();

    rerender(<OptimizationJobProgressCard job={searching({
      phase: 'ALNS', hasVerifiedSolution: true, servedCount: 244, orderCount: 244,
      bestScore: 550_000_000,
      bestCostWithLateness: { totalVnd: 537_540_402, latePenaltyVnd: 0, operationalLatePenaltyVnd: 0 },
    })} />);
    expect(screen.getByText('Phương án tốt nhất hiện tại')).toBeInTheDocument();
    expect(screen.getByText('550.000.000 đ')).toBeInTheDocument();

    rerender(<OptimizationJobProgressCard job={searching({
      phase: 'ALNS', hasVerifiedSolution: true, servedCount: 244, orderCount: 244,
      bestScore: 545_000_000,
      bestCostWithLateness: { totalVnd: 550_996_674, latePenaltyVnd: 0, operationalLatePenaltyVnd: 0 },
    })} />);
    expect(screen.getByText('545.000.000 đ')).toBeInTheDocument();
    expect(screen.queryByText('550.996.674 đ')).not.toBeInTheDocument();
  });

  it('hiển thị tổng đã gồm phạt tài chính theo phản hồi máy chủ', () => {
    render(<OptimizationJobProgressCard job={searching({
      phase: 'ALNS', hasVerifiedSolution: true, operatingCostBasis: 'ROUTES', bestOperatingCostVnd: 140_000,
      bestCostWithLateness: { totalVnd: 140_000, latePenaltyVnd: 10_000, operationalLatePenaltyVnd: 0 },
    })} />);
    expect(screen.getByText('140.000 đ')).toBeInTheDocument();
    expect(screen.queryByText('150.000 đ')).not.toBeInTheDocument();
  });

  it('đặt số đơn của cùng phương án ngay dưới chi phí khi độ phủ tăng', () => {
    const sample = (servedCount: number, totalVnd: number) => searching({
      phase: 'ALNS', hasVerifiedSolution: true, servedCount, orderCount: 244,
      bestCostWithLateness: { totalVnd, latePenaltyVnd: 0, operationalLatePenaltyVnd: 0 },
    });
    const { rerender } = render(<OptimizationJobProgressCard job={sample(238, 456_067_104)} />);
    const cost = screen.getByText('456.067.104 đ').parentElement;
    expect(cost).toHaveTextContent('238 / 244 đơn đã xếp');
    rerender(<OptimizationJobProgressCard job={sample(244, 513_373_156)} />);
    expect(screen.getByText('513.373.156 đ').parentElement).toHaveTextContent('244 / 244 đơn đã xếp');
    expect(screen.queryByText('238 / 244 đơn đã xếp')).not.toBeInTheDocument();
  });

  it('bỏ nhãn chi phí vận hành khi dữ liệu cũ không ghi cơ sở tính', () => {
    render(<OptimizationJobProgressCard job={searching({
      phase: 'ALNS', hasVerifiedSolution: true, servedCount: 200, bestOperatingCostVnd: 123_000,
    })} />);
    expect(screen.getByText('Chưa có tổng chi phí gồm phạt trễ')).toBeInTheDocument();
    expect(screen.queryByText('123.000 đ')).not.toBeInTheDocument();
  });

  it('hiện hết thời gian tìm kiếm khi chưa có kết quả', () => {
    render(<OptimizationJobProgressCard job={makeRunningJob({ status: 'TIMEOUT' })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Hết thời gian tìm kiếm');
  });
});
