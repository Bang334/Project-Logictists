import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tripsApi } from '../api/client';
import DriverScheduleDemoPage from '../pages/DriverScheduleDemoPage';
import { demoCostLabels, parseScheduleDemoJob, type ScheduleDemoJob, type ScheduleDemoResult } from '../types/scheduleDemo';

vi.mock('../api/client', () => ({
  tripsApi: {
    getDriverScheduleDemo: vi.fn(), startDriverScheduleDemo: vi.fn(), getDriverScheduleDemoJob: vi.fn(),
    applyDriverScheduleDemo: vi.fn(), replanDriverScheduleDemo: vi.fn(), applyDriverScheduleDemoDay: vi.fn(),
  },
  mapboxApi: {
    getDrivingRouteThrough: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock('../components/MapboxMap', () => ({
  default: ({ markers, routeGeometry }: { markers?: unknown[]; routeGeometry?: unknown }) => (
    <div data-testid="mock-mapbox-map" data-markers={markers?.length ?? 0} data-has-route={Boolean(routeGeometry)} />
  ),
}));

const daySeconds = 86_400;
const first: ScheduleDemoResult = {
  day: 1, snapshot_id: 'snapshot-day-1', dataset_name: 'deploy_500_orders.json', package_count: 2, replan_candidate_count: 0,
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
  vi.mocked(tripsApi.getDriverScheduleDemo).mockResolvedValue({ dataset_name: first.dataset_name, order_count: 500, package_count: 2542, search_budget_sec: 132 });
  const job: ScheduleDemoJob = { id: 'edcc1aa8-ea5e-4b47-985c-4d8aca8e9831', status: 'SUCCEEDED',
    candidates: [{ number: 1, trip_count: 2, driver_count: 1, orders_day_one: 1, cost_vnd: 5000 }] };
  vi.mocked(tripsApi.startDriverScheduleDemo).mockResolvedValue({ ...job, status: 'RUNNING', candidates: [] });
  vi.mocked(tripsApi.getDriverScheduleDemoJob).mockResolvedValue(job);
  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValue(first);
});
afterEach(cleanup);

it('optimizes the next day with pending original orders even when no sample is selected', async () => {
  const dayOne = { ...first, daily_dispatch: true, pending_order_ids: ['old-b'], plan: { shifts: first.plan.shifts.slice(0, 1) } };
  const dayTwo = { ...first, day: 2, snapshot_id: 'day-two', daily_dispatch: true, pending_order_ids: [],
    completed_order_ids: ['old-a', 'old-b'] };
  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValueOnce(dayOne);
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce(dayTwo);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(dayTwo);
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áp dụng #1' }));
  expect(await screen.findByText('Đơn chờ phân')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2/ }));
  const apply = await screen.findByRole('button', { name: /Áp dụng lịch ngày 2/ });
  expect(tripsApi.replanDriverScheduleDemo).toHaveBeenCalledWith({ day: 2, previousSnapshotId: first.snapshot_id,
    addedOrderIds: [] }, expect.any(AbortSignal));
  expect(tripsApi.applyDriverScheduleDemoDay).not.toHaveBeenCalled();
  fireEvent.click(apply);
  expect(await screen.findByRole('button', { name: /Chốt kết quả ngày 2/ })).toBeInTheDocument();
});

it('shows the real cost breakdown for each candidate before applying it', async () => {
  const emptyCost = Object.fromEntries(Object.keys(demoCostLabels).map(key => [key, 0]));
  const candidate = { trip_count: 2, driver_count: 1, orders_day_one: 1 };
  const job = parseScheduleDemoJob({ id: 'cost-job', status: 'SUCCEEDED', candidates: [
    { ...candidate, number: 1, cost_vnd: 5000, cost_breakdown: { ...emptyCost, base_fuel_cost_vnd: 4000, toll_cost_vnd: 1000 },
      planning_objective: { driver_idle_salary_allocation_vnd: 1500, operational_late_penalty_vnd: 100, selection_score_vnd: 6600 } },
    { ...candidate, number: 2, cost_vnd: 6000, cost_breakdown: { ...emptyCost, base_fuel_cost_vnd: 6000 } },
    { ...candidate, number: 3, cost_vnd: 7000 },
  ] });
  vi.mocked(tripsApi.getDriverScheduleDemoJob).mockResolvedValue(job);
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  await screen.findByRole('button', { name: 'Áp dụng #1' });
  const summaries = screen.getAllByText(/Chi tiết chi phí/, { selector: 'summary' });
  expect(summaries).toHaveLength(3);
  const details = summaries.map(summary => {
    fireEvent.click(summary);
    if (!(summary.parentElement instanceof HTMLDetailsElement)) throw new Error('Missing candidate breakdown');
    return summary.parentElement;
  });
  expect(within(details[0]).getByText('4.000 đ')).toBeInTheDocument();
  expect(within(details[0]).getByText('6.600 đ')).toBeInTheDocument();
  expect(within(details[1]).getByText('Nhiên liệu cơ bản').nextElementSibling).toHaveTextContent('6.000 đ');
  expect(within(details[2]).getByText(/Lượt này chỉ có tổng chi phí/)).toBeInTheDocument();
  expect(tripsApi.applyDriverScheduleDemo).not.toHaveBeenCalled();
});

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
  expect(await screen.findByText(/500 đơn · 2.542 kiện/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  expect(tripsApi.startDriverScheduleDemo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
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
    const changes = await screen.findByRole('region', { name: 'Đơn mới và đơn đổi lịch' });
    expect(await within(changes).findByText(`N${day}-MOI-01`)).toBeInTheDocument();
    expect(within(changes).getByRole('columnheader', { name: `Lịch ngày ${day - 1}` })).toBeInTheDocument();
    expect(within(changes).getByRole('columnheader', { name: `Lịch ngày ${day}` })).toBeInTheDocument();
    expect(tripsApi.replanDriverScheduleDemo).toHaveBeenLastCalledWith({ day, addedOrderIds: ['MOI-01'],
      previousSnapshotId: `snapshot-day-${day - 1}` }, expect.any(AbortSignal));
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
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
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

it('compares an insertion into a planned trip and keeps a separate new trip on the existing row', async () => {
  const multiDayFirst: ScheduleDemoResult = {
    ...first,
    drivers: [
      { id: 'tuan', name: 'Hoàng Quốc Tuấn' },
      { id: 'nam', name: 'Hoàng Văn Nam' },
    ],
    orders: [
      { id: 'long-1', code: 'DH-LONG-1', package_count: 3, destination: 'Kho Yên Bái', window_start_sec: 0, window_end_sec: 3 * daySeconds, is_new: false },
      { id: 'short-1', code: 'DH-SHORT-1', package_count: 1, destination: 'Kho Hải Phòng', window_start_sec: 0, window_end_sec: daySeconds, is_new: false },
      { id: 'old-same-day', code: 'DH-BASE-2', package_count: 1, destination: 'Kho đã xếp',
        window_start_sec: daySeconds, window_end_sec: 2 * daySeconds, is_new: false },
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
        {
          id: 'nam-existing-d2', driver_id: 'nam', start_sec: daySeconds + 46800, end_sec: daySeconds + 54000,
          locked: false, onboard_count: 0,
          deliveries: [{ order_id: 'old-same-day', at_sec: daySeconds + 49000, finished_sec: daySeconds + 49900, package_count: 1 }],
        },
      ],
    },
    completed_order_ids: ['short-1'],
  };

  const multiDaySecond: ScheduleDemoResult = {
    ...multiDayFirst,
    day: 2,
    snapshot_id: 'snapshot-day-2',
    orders: [...multiDayFirst.orders,
      { ...first.catalog[0], id: 'N2-MOI-01', code: 'N2-MOI-01' },
      { ...first.catalog[0], id: 'N2-MOI-02', code: 'N2-MOI-02' }],
    plan: {
      shifts: [
        {
          ...multiDayFirst.plan.shifts[0], locked: true, onboard_count: 3,
          stops: [
            ...(multiDayFirst.plan.shifts[0].stops ?? []),
            { stop_type: 'PICKUP', order_id: 'N2-MOI-02', location_name: 'Điểm lấy thêm',
              at_sec: 2 * daySeconds + 30000, finished_sec: 2 * daySeconds + 31200, package_count: 1 },
            { stop_type: 'DELIVERY', order_id: 'N2-MOI-02', location_name: 'Điểm giao thêm',
              at_sec: 2 * daySeconds + 40200, finished_sec: 2 * daySeconds + 40800, package_count: 1 },
          ],
          deliveries: [...multiDayFirst.plan.shifts[0].deliveries,
            { order_id: 'N2-MOI-02', at_sec: 2 * daySeconds + 40200, finished_sec: 2 * daySeconds + 40800, package_count: 1 }],
        },
        ...multiDayFirst.plan.shifts.slice(1),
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
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áp dụng #1' }));

  const timeline = await screen.findByRole('region', { name: 'Sơ đồ lịch theo tài xế' });
  // Expand Hoàng Quốc Tuấn: Day 1 pickup, Day 2 transit note, Day 3 delivery are all visible (never empty)
  const tuanToggle = within(timeline).getByRole('button', { name: /Hoàng Quốc Tuấn/ });
  expect(within(tuanToggle).getByText('Nhiều ngày')).toBeInTheDocument();
  fireEvent.click(tuanToggle);
  const detail = within(timeline).getByRole('region', { name: 'Chi tiết lịch của Hoàng Quốc Tuấn' });
  expect(within(detail).getByText('Kho Nha Trang')).toBeInTheDocument();
  expect(within(detail).getByText(/Di chuyển đường dài/)).toBeInTheDocument();
  expect(within(detail).getByText('Kho Yên Bái')).toBeInTheDocument();

  // The old delivery stays at its original time, with new stops inserted into that trip.
  fireEvent.click(screen.getByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Thêm MOI-01' }));
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2/ }));
  expect(await screen.findByRole('button', { name: /Áp dụng lịch ngày 2/ })).toBeInTheDocument();
  const tuanRow = within(timeline).getByRole('button', { name: /Hoàng Quốc Tuấn/ }).closest('.demo-tl-row');
  expect(tuanRow?.querySelectorAll('[data-start-day="1"] .demo-tl-track')).toHaveLength(1);
  expect(tuanRow?.querySelectorAll('[data-start-day="2"] .demo-tl-track')).toHaveLength(1);
  expect(tuanRow?.querySelectorAll('[data-start-day="3"] .demo-tl-track')).toHaveLength(2);
  const namRow = within(timeline).getByRole('button', { name: /Hoàng Văn Nam/ }).closest<HTMLElement>('.demo-tl-row');
  if (!namRow) throw new Error('Missing Nam timeline row');
  expect(namRow.querySelectorAll('[data-start-day="2"] .demo-tl-track')).toHaveLength(1);
  expect(namRow.querySelectorAll('[data-start-day="2"] .demo-tl-bar')).toHaveLength(2);
  expect(within(namRow).getByRole('button', { name: /^Chuyến mới ·/ })).toBeInTheDocument();
  expect(within(namRow).queryByText('Có thay đổi')).toBeNull();
  expect(within(timeline).getByText(/1 tài xế đổi lịch cũ · 1 chuyến mới chạy riêng/)).toBeInTheDocument();
  expect(within(timeline).getByRole('button', { name: /Có thay đổi \(1\)/ })).toBeInTheDocument();
  expect(within(detail).getByText('Ngày 1 · Đã chốt')).toBeInTheDocument();
  expect(within(detail).getByText('Ngày 2 · Giữ nguyên')).toBeInTheDocument();
  expect(within(detail).getByText('Ngày 3 · Lịch ngày 1')).toBeInTheDocument();
  expect(within(detail).getByText('Ngày 3 · Đề xuất ngày 2')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Áp dụng lịch ngày 2/ }));
  expect(await within(detail).findByText('Ngày 3 · Lịch ngày 2')).toBeInTheDocument();
  expect(within(timeline).getAllByText('Đã chốt').length).toBeGreaterThanOrEqual(1);
  expect(within(timeline).getAllByText('N1 · Trước').length).toBeGreaterThanOrEqual(1);
  expect(within(timeline).getAllByText('N2 · Sau').length).toBeGreaterThanOrEqual(1);

  // Hovering an individual stop block shows ONLY that stop's order details (not other orders)
  const namMarker = namRow.querySelector('.demo-tl-stop-marker');
  expect(namMarker).not.toBeNull();
  if (!namMarker) throw new Error('Missing Nam stop marker');
  fireEvent.mouseEnter(namMarker);
  expect(await screen.findByText('DH-SHORT-1')).toBeInTheDocument();
  fireEvent.mouseLeave(namMarker);

  // Clicking a changed trip bar opens the comparison modal with real KPIs & stop diff
  const tuanChangedBar = tuanRow?.querySelector<HTMLButtonElement>('[data-start-day="3"] .demo-tl-bar.is-changed');
  expect(tuanChangedBar).not.toBeNull();
  if (tuanChangedBar) {
    fireEvent.click(tuanChangedBar);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/So sánh lộ trình · Hoàng Quốc Tuấn/)).toBeInTheDocument();
    expect(within(dialog).getByText('Chi phí chuyến')).toBeInTheDocument();
    expect(within(dialog).getByText('Quãng đường thực tế')).toBeInTheDocument();
    expect(within(dialog).getByText('+1 thêm vào')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  }

  const filterGroup = screen.getByRole('group', { name: 'Lọc tài xế' });
  fireEvent.click(within(filterGroup).getByRole('button', { name: /Có thay đổi \(1\)/ }));
  expect(within(timeline).queryByText('Hoàng Văn Nam')).toBeNull();
  expect(within(timeline).getByText('Hoàng Quốc Tuấn')).toBeInTheDocument();
  fireEvent.click(within(filterGroup).getByRole('button', { name: /Nhiều ngày/ }));
  expect(within(timeline).getByText('Hoàng Quốc Tuấn')).toBeInTheDocument();
});
