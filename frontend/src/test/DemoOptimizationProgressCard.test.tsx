import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import DemoOptimizationProgressCard from '../components/DemoOptimizationProgressCard';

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

describe('DemoOptimizationProgressCard', () => {
  it('hiển thị thanh phần trăm, 4 bước quy trình, thông số đơn/xe và nút dừng', () => {
    const onCancel = vi.fn();
    render(
      <DemoOptimizationProgressCard
        caseName="Đà Nẵng 3D tải cao"
        ordersCount={8}
        vehiclesCount={1}
        progress={{
          elapsed_sec: 12,
          search_budget_sec: 126,
          max_time_sec: 200,
          step_index: 1,
          progress_percent: 42,
          stage_title: 'Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D',
          stage_detail: 'Đang giải 8 đơn (16 kiện) trên 1 xe…',
          order_count: 8,
          vehicle_count: 1,
        }}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText('Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D')).toBeInTheDocument();
    expect(screen.getByText('Đang giải 8 đơn (16 kiện) trên 1 xe…')).toBeInTheDocument();
    expect(screen.getByText('42%')).toBeInTheDocument();
    expect(screen.getByText('8 đơn · 1 xe')).toBeInTheDocument();
    expect(screen.getByText('Tìm kiếm ~126s · Trần 200s')).toBeInTheDocument();

    const stepList = screen.getByLabelText('Các bước tiến trình tối ưu demo');
    const items = stepList.querySelectorAll('li');
    expect(items).toHaveLength(4);
    expect(items[0].className).toContain('is-done');
    expect(items[1].className).toContain('is-active');
    expect(items[2].className).toContain('is-pending');
    expect(items[3].className).toContain('is-pending');

    fireEvent.click(screen.getByRole('button', { name: /Hủy tối ưu Demo/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('hiển thị trạng thái đang hủy và khóa nút khi isCanceling=true', () => {
    render(
      <DemoOptimizationProgressCard
        caseName="Đà Nẵng 3D tải cao"
        isCanceling={true}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText('Đang hủy lượt tối ưu demo theo yêu cầu…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hủy tối ưu Demo/i })).toBeDisabled();
  });

  it('gọi đúng tên pha tìm kiếm khi bộ giải báo tiến độ hội tụ', () => {
    const progress = {
      elapsed_sec: 12,
      search_budget_sec: 0,
      max_time_sec: 200,
      step_index: 1,
      progress_percent: 38,
      stage_title: 'Bước 2/4 · Tối ưu lộ trình',
      stage_detail: 'Đang tìm phương án…',
    };
    const { rerender } = render(
      <DemoOptimizationProgressCard caseName="Demo" progress={{ ...progress, phase: 'P1_CONSTRUCT' }} />,
    );
    expect(screen.getByText('Savings · Dựng phương án ban đầu')).toBeInTheDocument();
    expect(screen.getByText(/Ghép các chuỗi lấy–giao/)).toBeInTheDocument();

    rerender(<DemoOptimizationProgressCard caseName="Demo" progress={{ ...progress, phase: 'ALNS' }} />);
    expect(screen.getByText('ALNS · Cải thiện phương án')).toBeInTheDocument();
    expect(screen.getByText(/Thử gỡ và chèn lại một nhóm đơn/)).toBeInTheDocument();
    expect(screen.queryByText('Savings · Dựng phương án ban đầu')).not.toBeInTheDocument();

    rerender(
      <DemoOptimizationProgressCard
        caseName="Demo"
        progress={{ ...progress, phase: 'ALNS', step_index: 2, stage_title: 'Đang kiểm tra trung chuyển' }}
      />,
    );
    expect(screen.getByText('Đang kiểm tra trung chuyển')).toBeInTheDocument();
    expect(screen.queryByText('ALNS · Cải thiện phương án')).not.toBeInTheDocument();
  });

  it('hiển thị cảnh báo khi mất kết nối poll tạm thời', () => {
    render(
      <DemoOptimizationProgressCard
        caseName="Đà Nẵng 3D tải cao"
        pollFailed={true}
      />,
    );

    expect(screen.getByText('Tạm gián đoạn khi đọc tiến độ tối ưu demo.')).toBeInTheDocument();
  });

  it('đếm theo giây ở ALNS giữa các lần nhận tiến độ demo', () => {
    vi.useFakeTimers();
    try {
      const progress = {
        elapsed_sec: 12, search_budget_sec: 0, max_time_sec: 200, step_index: 1,
        progress_percent: 38, stage_title: 'Đang tìm phương án', stage_detail: '',
        phase: 'ALNS', stagnant_sec: 1, patience_sec: 80,
      };
      const { rerender } = render(<DemoOptimizationProgressCard caseName="Demo" progress={progress} />);
      expect(screen.getByText('Đứng yên 1/80s')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText('Đứng yên 2/80s')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText('Đứng yên 3/80s')).toBeInTheDocument();
      rerender(<DemoOptimizationProgressCard caseName="Demo" progress={{ ...progress, stagnant_sec: 0 }} />);
      expect(screen.getByText('Đứng yên 0/80s')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText('Đứng yên 1/80s')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('đếm đồng bộ Cải thiện gần nhất và giải thích khi giảm nhỏ dưới 0,1% chưa reset mốc 80s', () => {
    vi.useFakeTimers();
    try {
      const progress = {
        elapsed_sec: 471, search_budget_sec: 0, max_time_sec: 3600, step_index: 1,
        progress_percent: 62, stage_title: 'ALNS · Cải thiện phương án', stage_detail: '',
        phase: 'ALNS', has_verified_solution: true,
        stagnant_sec: 51, patience_sec: 80,
        last_improved_sec_ago: 12, last_reset_reason: 'COST_IMPROVED',
      };
      render(<DemoOptimizationProgressCard caseName="Ngày 2" progress={progress} />);
      expect(screen.getByText('Đứng yên 51/80s')).toBeInTheDocument();
      expect(screen.getByText('12 giây trước')).toBeInTheDocument();
      expect(screen.getByText(/giảm < 0,1% · chưa đặt lại mốc 80s/)).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(2000));
      expect(screen.getByText('Đứng yên 53/80s')).toBeInTheDocument();
      expect(screen.getByText('14 giây trước')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
