import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

    fireEvent.click(screen.getByRole('button', { name: /Dừng tối ưu Demo/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('hiển thị trạng thái đang dừng và khóa nút khi isCanceling=true', () => {
    render(
      <DemoOptimizationProgressCard
        caseName="Đà Nẵng 3D tải cao"
        isCanceling={true}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText('Đang dừng lượt tối ưu demo theo yêu cầu…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dừng tối ưu Demo/i })).toBeDisabled();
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
});
