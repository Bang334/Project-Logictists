import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ScheduleDemoProgressCard from '../components/ScheduleDemoProgressCard';
import type { ScheduleDemoProgress } from '../types/scheduleDemo';

afterEach(cleanup);

it('giữ số giây backend báo khi dừng vì hết ngân sách trước ngưỡng hội tụ', () => {
  render(<ScheduleDemoProgressCard mode="replan" day={2} progress={{
    elapsed_sec: 70, search_budget_sec: 60, max_time_sec: 90, step_index: 3,
    progress_percent: 95, stage_title: 'Kiểm chứng lịch', stage_detail: '',
    stop_mode: 'CONVERGENCE', phase: 'FINALIZING', has_verified_solution: true,
    stagnant_sec: 17, patience_sec: 50, stop_reason: 'SAFETY_LIMIT',
  }} />);
  expect(screen.getByText('17 / 50 giây')).toBeInTheDocument();
  expect(screen.getByText('Đã hết ngân sách tìm kiếm')).toBeInTheDocument();
});

it('hiện bước kiểm chứng khi dừng ALNS ngày 2', () => {
  render(<ScheduleDemoProgressCard mode="replan" day={2} status="STOP_REQUESTED" progress={{
    elapsed_sec: 90, search_budget_sec: 0, max_time_sec: 600, step_index: 3,
    progress_percent: 98, stage_title: 'Kiểm chứng phương án tốt nhất', stage_detail: '',
    stop_mode: 'CONVERGENCE', phase: 'FINALIZING', has_verified_solution: true,
  }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Kiểm chứng phương án tốt nhất');
  expect(screen.getByText('Kiểm chứng lịch').closest('li')).toHaveAttribute('aria-current', 'step');
  expect(screen.getByText('Trung chuyển Hub').closest('li')).not.toHaveAttribute('aria-current', 'step');
});

it('keeps the probe and Savings in step one until the main ALNS clock is ready', () => {
  const progress: ScheduleDemoProgress = {
    elapsed_sec: 56, search_budget_sec: 0, max_time_sec: 3600, step_index: 1,
    progress_percent: 40, stage_title: 'Bước 2/4', stage_detail: '', stop_mode: 'CONVERGENCE',
    phase: 'EXPLORING', pool_order_count: 207, served_count: 151, active_routes: 9,
    has_verified_solution: true, patience_sec: 0, stagnant_sec: 0,
  };
  const card = (update: Partial<ScheduleDemoProgress>) => (
    <ScheduleDemoProgressCard mode="replan" day={2} progress={{ ...progress, ...update }}
      onStopAndTakeBest={vi.fn()} onCancel={vi.fn()} />
  );
  const { rerender } = render(card({}));
  expect(screen.getByText('Đã chạy 56 giây')).toBeInTheDocument();
  expect(screen.queryByText(/207 đơn/)).not.toBeInTheDocument();
  for (const phase of ['EXPLORING', 'P1_CONSTRUCT', 'CONSTRUCTION_HANDOFF', 'ALNS']) {
    rerender(card({ phase, has_verified_solution: phase !== 'P1_CONSTRUCT' }));
    expect(screen.getByText('Khóa chuyến & dựng phương án').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.queryByText('Phương án tốt nhất hiện tại')).not.toBeInTheDocument();
    expect(screen.queryByText(/Dừng & lấy/)).not.toBeInTheDocument();
    expect(screen.getByText('Dừng tính lịch ngày 2')).toBeInTheDocument();
  }
  rerender(card({ phase: 'ALNS', patience_sec: 80, pool_order_count: 138, served_count: 131 }));
  expect(screen.getByText('ALNS').closest('li')).toHaveAttribute('aria-current', 'step');
  expect(screen.getByText('0 / 80 giây')).toBeInTheDocument();
  expect(screen.getByText('131 / 138 đơn đã xếp')).toBeInTheDocument();
  expect(screen.getByText('Phương án tạm · Chưa xếp đủ đơn')).toBeInTheDocument();
  rerender(card({ phase: 'ALNS', patience_sec: 80, pool_order_count: 138, served_count: 138,
    best_score: 410_000_000, best_operating_cost_vnd: 395_000_000,
    day1_cost_vnd: 100_000_000, future_cost_vnd: 310_000_000,
    last_reset_reason: 'SCHEDULE_PENALTY_IMPROVED' }));
  expect(screen.getByText('Phương án tốt nhất hiện tại')).toBeInTheDocument();
  expect(screen.getByText('410.000.000 đ')).toBeInTheDocument();
  expect(screen.getByText('138 / 138 đơn đã xếp')).toBeInTheDocument();
  expect(screen.queryByText(/Ngày 1:|Dự kiến từ Ngày 2:/)).not.toBeInTheDocument();
  expect(screen.getByText('Tổng chi phí toàn đội')).toBeInTheDocument();
  expect(screen.getByText(/Điểm phạt lịch giảm/)).toBeInTheDocument();
});

it('uses the backend clock and moves to verification when the day-two search ends', () => {
  vi.useFakeTimers();
  try {
    const progress: ScheduleDemoProgress = {
      elapsed_sec: 110,
      search_budget_sec: 120,
      max_time_sec: 3600,
      step_index: 1,
      progress_percent: 62,
      stage_title: 'Tối ưu đợt mới',
      stage_detail: '',
      phase: 'ALNS',
      stop_mode: 'CONVERGENCE',
      patience_sec: 80,
      stagnant_sec: 79,
      has_verified_solution: true,
      pool_order_count: 138,
      served_count: 130,
    };
    const { rerender } = render(<ScheduleDemoProgressCard mode="replan" day={2}
      progress={{ ...progress, elapsed_sec: 1, stagnant_sec: 1 }} />);
    for (let second = 2; second <= 7; second++) {
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.getByText(`${second} / 80 giây`)).toBeInTheDocument();
    }
    rerender(<ScheduleDemoProgressCard mode="replan" day={2}
      progress={{ ...progress, elapsed_sec: 8, stagnant_sec: 0 }} />);
    expect(screen.getByText('0 / 80 giây')).toBeInTheDocument();
    rerender(<ScheduleDemoProgressCard mode="replan" day={2} progress={progress} />);
    expect(screen.getByText('79 / 80 giây')).toBeInTheDocument();
    expect(screen.getByText('130 / 138 đơn đã xếp')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText('79 / 80 giây')).toBeInTheDocument();
    expect(screen.queryByText('80 / 80 giây')).not.toBeInTheDocument();

    rerender(<ScheduleDemoProgressCard mode="replan" day={2} progress={{
      ...progress,
      elapsed_sec: 111,
      step_index: 3,
      phase: 'POLISHING_3D',
      stagnant_sec: 80,
      stage_title: 'Kiểm chứng phương án tốt nhất',
    }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Kiểm chứng phương án tốt nhất');
    expect(screen.getByText('Kiểm chứng lịch').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('80 / 80 giây')).toBeInTheDocument();
    expect(screen.getByText('Đã ngừng đếm')).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
