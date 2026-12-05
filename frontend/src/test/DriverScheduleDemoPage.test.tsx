import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tripsApi } from '../api/client';
import DriverScheduleDemoPage from '../pages/DriverScheduleDemoPage';
import type { ScheduleDemoJob, ScheduleDemoResult } from '../types/scheduleDemo';

vi.mock('../api/client', () => ({ tripsApi: {
  getDriverScheduleDemo: vi.fn(), startDriverScheduleDemo: vi.fn(), getDriverScheduleDemoJob: vi.fn(),
  applyDriverScheduleDemo: vi.fn(), replanDriverScheduleDemo: vi.fn(), applyDriverScheduleDemoDay: vi.fn(),
} }));

const daySeconds = 86_400;
const first: ScheduleDemoResult = {
  day: 1, snapshot_id: 'snapshot-day-1', dataset_name: 'deploy_267_orders.json', package_count: 2, replan_candidate_count: 0,
  drivers: [{ id: 'an', name: 'Nguyễn Văn An' }, { id: 'binh', name: 'Trần Văn Bình' }],
  catalog: [{ id: 'MOI-01', code: 'MOI-01', package_count: 1, destination: 'Điểm mới', window_start_sec: 0, window_end_sec: 700000, is_new: true }],
  orders: [
    { id: 'old-a', code: 'DH-101', package_count: 1, destination: 'Kho Tây', window_start_sec: 0, window_end_sec: 43200, is_new: false },
    { id: 'old-b', code: 'DH-102', package_count: 1, destination: 'Kho Đông', window_start_sec: 118800, window_end_sec: 126000, is_new: false },
  ],
  plan: { shifts: [
    { id: 'done', driver_id: 'an', start_sec: 28800, end_sec: 43200, locked: false, onboard_count: 0,
      deliveries: [{ order_id: 'old-a', at_sec: 36000, finished_sec: 36600, package_count: 1 }] },
    { id: 'next', driver_id: 'an', start_sec: 115200, end_sec: 128000, locked: false, onboard_count: 0,
      deliveries: [{ order_id: 'old-b', at_sec: 120600, finished_sec: 121200, package_count: 1 }] },
  ] },
  completed_order_ids: ['old-a'],
};

function withAddition(previous: ScheduleDemoResult, day: number): ScheduleDemoResult {
  const code = `N${day}-MOI-01`;
  const start = (day - 1) * daySeconds + 28800;
  const existingShifts = previous.plan.shifts.map(shift => day === 2 && shift.id === 'next' ? { ...shift, driver_id: 'binh' } : shift);
  return { ...previous, day, snapshot_id: `snapshot-day-${day}`,
    orders: [...previous.orders, { ...first.catalog[0], id: code, code }],
    completed_order_ids: [...previous.completed_order_ids, ...(day === 2 ? ['old-b'] : []), code],
    plan: { shifts: [...existingShifts, { id: code, driver_id: 'binh', start_sec: start, end_sec: start + 7200, locked: false, onboard_count: 0,
      deliveries: [{ order_id: code, at_sec: start + 1500, finished_sec: start + 2000, package_count: 1 }] }] },
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.mocked(tripsApi.getDriverScheduleDemo).mockResolvedValue({ dataset_name: first.dataset_name, order_count: 267, package_count: 1993, search_budget_sec: 132 });
  const job: ScheduleDemoJob = { id: 'edcc1aa8-ea5e-4b47-985c-4d8aca8e9831', status: 'SUCCEEDED',
    candidates: [{ number: 1, trip_count: 2, driver_count: 1, orders_day_one: 1, cost_vnd: 5000 }] };
  vi.mocked(tripsApi.startDriverScheduleDemo).mockResolvedValue({ ...job, status: 'RUNNING', candidates: [] });
  vi.mocked(tripsApi.getDriverScheduleDemoJob).mockResolvedValue(job);
  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValue(first);
});
afterEach(cleanup);

it('adds sample orders on successive days, restores history, and reopens day 1 without them', async () => {
  const second = withAddition(first, 2);
  const third = withAddition(second, 3);
  const fourth = withAddition(third, 4);
  const fifth = withAddition(fourth, 5);
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce(second).mockResolvedValueOnce(third)
    .mockResolvedValueOnce(fourth).mockResolvedValueOnce(fifth);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(second).mockResolvedValueOnce(third)
    .mockResolvedValueOnce(fourth).mockResolvedValueOnce(fifth);
  const page = render(<DriverScheduleDemoPage userId="dispatcher" />);
  expect(await screen.findByText(/267 đơn · 1.993 kiện/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  expect(tripsApi.startDriverScheduleDemo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu tất cả/ }));
  const apply = await screen.findByRole('button', { name: 'Áp dụng #1' });
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  fireEvent.click(apply);
  for (const day of [2, 3, 4, 5]) {
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Chốt kết quả ngày ${day - 1}`) }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm MOI-01' }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Tối ưu ngày ${day}`) }));
    const applyDay = await screen.findByRole('button', { name: new RegExp(`Áp dụng lịch ngày ${day}`) });
    expect(screen.getByRole('button', { name: `Ngày ${day}` })).toBeDisabled();
    fireEvent.click(applyDay);
    const changes = await screen.findByRole('region', { name: 'Các đơn có thay đổi' });
    expect(await within(changes).findByText(`N${day}-MOI-01`)).toBeInTheDocument();
    expect(within(changes).getByRole('columnheader', { name: `Lịch ngày ${day - 1}` })).toBeInTheDocument();
    expect(within(changes).getByRole('columnheader', { name: `Lịch ngày ${day}` })).toBeInTheDocument();
    expect(tripsApi.replanDriverScheduleDemo).toHaveBeenLastCalledWith({ day, addedOrderIds: ['MOI-01'],
      previousSnapshotId: `snapshot-day-${day - 1}` });
  }
  expect(screen.getByRole('heading', { name: 'Dự kiến giao ngày 5' })).toBeInTheDocument();
  page.unmount();
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục lượt trước' }));
  expect(screen.getByRole('heading', { name: 'Dự kiến giao ngày 5' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Ngày 2' }));
  expect(screen.getByRole('heading', { name: 'Giao xong ngày 2' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Lượt demo mới/ }));
  expect(await screen.findByRole('heading', { name: 'Đơn chờ điều phối' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  expect(tripsApi.startDriverScheduleDemo).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('N2-MOI-01')).toBeNull();
});

it('keeps selected sample orders after a failed solve, then retries', async () => {
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(withAddition(first, 2));
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(withAddition(first, 2));
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu tất cả/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áp dụng #1' }));
  fireEvent.click(await screen.findByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thêm MOI-01' }));
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2/ }));
  expect(await screen.findByText('Không thể tính lịch demo. Bạn có thể thử lại.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Bỏ MOI-01' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Áp dụng lịch ngày 2/ }));
  expect(await screen.findByRole('button', { name: /Chốt kết quả ngày 2/ })).toBeInTheDocument();
});

it('renders multi-day pickup/transit/delivery itinerary without empty days and shows 2-part comparison on day 2', async () => {
  const multiDayFirst: ScheduleDemoResult = {
    ...first,
    drivers: [
      { id: 'tuan', name: 'Hoàng Quốc Tuấn' },
      { id: 'nam', name: 'Hoàng Văn Nam' },
    ],
    orders: [
      { id: 'long-1', code: 'DH-LONG-1', package_count: 3, destination: 'Kho Yên Bái', window_start_sec: 0, window_end_sec: 3 * daySeconds, is_new: false },
      { id: 'short-1', code: 'DH-SHORT-1', package_count: 1, destination: 'Kho Hải Phòng', window_start_sec: 0, window_end_sec: daySeconds, is_new: false },
    ],
    plan: {
      shifts: [
        {
          id: 'tuan-d1-d3',
          driver_id: 'tuan',
          start_sec: 28800,
          end_sec: 2 * daySeconds + 50400,
          total_driving_sec: 54000,
          locked: false,
          onboard_count: 0,
          stops: [
            { stop_type: 'PICKUP', order_id: 'long-1', location_name: 'Kho Nha Trang', at_sec: 54000, finished_sec: 55200, package_count: 3 },
            { stop_type: 'DELIVERY', order_id: 'long-1', location_name: 'Kho Yên Bái', at_sec: 2 * daySeconds + 36000, finished_sec: 2 * daySeconds + 37800, package_count: 3 },
          ],
          deliveries: [{ order_id: 'long-1', at_sec: 2 * daySeconds + 36000, finished_sec: 2 * daySeconds + 37800, package_count: 3 }],
        },
        {
          id: 'nam-d1',
          driver_id: 'nam',
          start_sec: 28800,
          end_sec: 54000,
          total_driving_sec: 14400,
          locked: false,
          onboard_count: 0,
          stops: [
            { stop_type: 'PICKUP', order_id: 'short-1', location_name: 'Kho Hà Nội', at_sec: 32400, finished_sec: 33600, package_count: 1 },
            { stop_type: 'DELIVERY', order_id: 'short-1', location_name: 'Kho Hải Phòng', at_sec: 46800, finished_sec: 48000, package_count: 1 },
          ],
          deliveries: [{ order_id: 'short-1', at_sec: 46800, finished_sec: 48000, package_count: 1 }],
        },
      ],
    },
    completed_order_ids: ['short-1'],
  };

  const multiDaySecond: ScheduleDemoResult = {
    ...multiDayFirst,
    day: 2,
    snapshot_id: 'snapshot-day-2',
    orders: [...multiDayFirst.orders, { ...first.catalog[0], id: 'N2-MOI-01', code: 'N2-MOI-01' }],
    plan: {
      shifts: [
        { ...multiDayFirst.plan.shifts[0], locked: true, onboard_count: 3 },
        multiDayFirst.plan.shifts[1],
        {
          id: 'nam-d2',
          driver_id: 'nam',
          start_sec: daySeconds + 28800,
          end_sec: daySeconds + 43200,
          total_driving_sec: 7200,
          locked: false,
          onboard_count: 0,
          stops: [
            { stop_type: 'PICKUP', order_id: 'N2-MOI-01', location_name: 'Kho Đà Nẵng', at_sec: daySeconds + 30600, finished_sec: daySeconds + 31800, package_count: 1 },
            { stop_type: 'DELIVERY', order_id: 'N2-MOI-01', location_name: 'Điểm mới', at_sec: daySeconds + 37800, finished_sec: daySeconds + 39000, package_count: 1 },
          ],
          deliveries: [{ order_id: 'N2-MOI-01', at_sec: daySeconds + 37800, finished_sec: daySeconds + 39000, package_count: 1 }],
        },
      ],
    },
    completed_order_ids: ['short-1', 'N2-MOI-01'],
  };

  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValueOnce(multiDayFirst);
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce(multiDaySecond);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(multiDaySecond);

  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu tất cả/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áp dụng #1' }));

  const timeline = await screen.findByRole('region', { name: 'Sơ đồ lịch theo tài xế' });
  expect(within(timeline).getByText('Hoàng Quốc Tuấn')).toBeInTheDocument();
  expect(within(timeline).getByText('Nhiều ngày')).toBeInTheDocument();

  // Expand Hoàng Quốc Tuấn: Day 1 pickup, Day 2 transit note, Day 3 delivery are all visible (never empty)
  fireEvent.click(within(timeline).getByRole('button', { name: /Hoàng Quốc Tuấn/ }));
  const detail = within(timeline).getByRole('region', { name: 'Chi tiết lịch của Hoàng Quốc Tuấn' });
  expect(within(detail).getByText('Kho Nha Trang')).toBeInTheDocument();
  expect(within(detail).getByText(/Di chuyển đường dài/)).toBeInTheDocument();
  expect(within(detail).getByText('Kho Yên Bái')).toBeInTheDocument();

  // Close Day 1 and run Day 2 -> proposal preview shows 1 locked Day-1 block + 2 comparison parts from Day 2 onward
  fireEvent.click(screen.getByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Thêm MOI-01' }));
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2/ }));
  expect(await screen.findByRole('button', { name: /Áp dụng lịch ngày 2/ })).toBeInTheDocument();
  expect(within(detail).getByText('Lịch sử đã chốt (Ngày 1) — cố định')).toBeInTheDocument();
  expect(within(detail).getByText('Phần 1 · Lịch ngày 1')).toBeInTheDocument();
  expect(within(detail).getByText('Phần 2 · Đề xuất ngày 2')).toBeInTheDocument();

  // Apply Day 2 -> closed past shows single "Đã chốt" lane, future splits into N1 · Trước / N2 · Sau
  fireEvent.click(screen.getByRole('button', { name: /Áp dụng lịch ngày 2/ }));
  expect(await within(detail).findByText('Phần 2 · Lịch ngày 2')).toBeInTheDocument();
  expect(within(timeline).getAllByText('Đã chốt').length).toBeGreaterThanOrEqual(1);
  expect(within(timeline).getAllByText('N1 · Trước').length).toBeGreaterThanOrEqual(1);
  expect(within(timeline).getAllByText('N2 · Sau').length).toBeGreaterThanOrEqual(1);

  // Hovering an individual stop block shows ONLY that stop's order details (not other orders)
  const stopMarkers = timeline.querySelectorAll('.demo-tl-stop-marker');
  expect(stopMarkers.length).toBeGreaterThan(0);
  fireEvent.mouseEnter(stopMarkers[0]);
  expect(await screen.findByText('DH-SHORT-1')).toBeInTheDocument();
  fireEvent.mouseLeave(stopMarkers[0]);

  // Filter to multi-day drivers only
  const filterGroup = screen.getByRole('group', { name: 'Lọc tài xế' });
  fireEvent.click(within(filterGroup).getByRole('button', { name: /Nhiều ngày/ }));
  expect(within(timeline).getByText('Hoàng Quốc Tuấn')).toBeInTheDocument();
});
