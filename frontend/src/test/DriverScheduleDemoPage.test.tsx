import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mapboxApi, tripsApi } from '../api/client';
import DriverScheduleDemoPage from '../pages/DriverScheduleDemoPage';
import { demoCostLabels, parseScheduleDemoJob, type ScheduleDemoJob, type ScheduleDemoResult } from '../types/scheduleDemo';

vi.mock('../api/client', () => ({
  tripsApi: {
    openRollingScheduleDemo: vi.fn(),
    getDriverScheduleDemo: vi.fn(), startDriverScheduleDemo: vi.fn(), getDriverScheduleDemoJob: vi.fn(),
    applyDriverScheduleDemo: vi.fn(), replanDriverScheduleDemo: vi.fn(), resumeDriverScheduleDemoReplan: vi.fn(),
    stopDriverScheduleDemo: vi.fn(), stopDriverScheduleDemoReplan: vi.fn(),
    cancelDriverScheduleDemoReplan: vi.fn(), applyDriverScheduleDemoDay: vi.fn(),
  },
  mapboxApi: {
    getDrivingRouteThrough: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock('../components/MapboxMap', () => ({
  MAP_ROUTE_COLORS: ['#2563eb', '#059669'],
  default: ({ markers, routeGeometry }: { markers?: unknown[]; routeGeometry?: unknown }) => (
    <div data-testid="mock-mapbox-map" data-markers={markers?.length ?? 0}
      data-has-route={Boolean(routeGeometry)} data-geometry={JSON.stringify(routeGeometry)} />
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

const schedule = () => within(screen.getByRole('region', { name: 'Sơ đồ lịch theo tài xế' }));

it('requests all orders separately from rolling day one', async () => {
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(await screen.findByRole('button', { name: /Tối ưu tất cả$/ }));
  expect(tripsApi.startDriverScheduleDemo).toHaveBeenCalledWith(expect.any(String), 'file', '500', true);
  expect(await screen.findByText('Áp dụng #1')).toBeInTheDocument();
});

it('refreshes live orders before scheduling day two without adding synthetic codes', async () => {
  const seed = { ...first, daily_dispatch: true, catalog: [], pending_order_ids: ['old-b'] };
  const fresh = { ...seed, orders: [...seed.orders, { ...seed.orders[0], id: 'new', code: 'DH-103', is_new: true }],
    pending_order_ids: ['old-b', 'new'], snapshot_id: 'fresh' };
  vi.mocked(tripsApi.openRollingScheduleDemo).mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce({ ...fresh, snapshot_id: 'latest' });
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce({ ...fresh, day: 2 });
  render(<DriverScheduleDemoPage embedded userId="dispatcher"
    continuation={{ days: [seed], closedThrough: 1, sourceJobId: 'source-job', candidateNumber: 2 }} />);
  fireEvent.click(screen.getByText('Cập nhật đơn mới'));
  expect(await screen.findByText(/2 đơn chờ xếp, gồm 1 đơn mới/)).toBeInTheDocument();
  expect(screen.queryByText('Demo đơn mới')).toBeNull();
  fireEvent.click(screen.getByText('Tối ưu ngày 2'));
  expect(await screen.findByText('Áp dụng lịch ngày 2')).toBeInTheDocument();
  expect(tripsApi.openRollingScheduleDemo).toHaveBeenLastCalledWith('source-job', 2, expect.any(AbortSignal));
  expect(tripsApi.replanDriverScheduleDemo).toHaveBeenCalledWith(
    { day: 2, previousSnapshotId: 'latest', addedOrderIds: [], sourceJobId: 'source-job' },
    expect.any(AbortSignal), expect.any(Function));
});

it('continues day two directly from an imported day-one snapshot without starting the sample solver', async () => {
  const seed = { ...first, daily_dispatch: true, catalog: [], pending_order_ids: ['old-b'] };
  const dayTwo = { ...seed, day: 2, snapshot_id: 'rolling-day-2', pending_order_ids: [] };
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce(dayTwo);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(dayTwo);

  render(<DriverScheduleDemoPage embedded userId="dispatcher" continuation={{ days: [seed], closedThrough: 1, sourceJobId: 'source-job' }} />);
  expect(screen.getByText('Tiếp tục lịch từ ngày 1')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Tối ưu ngày 2'));
  expect(await screen.findByText('Áp dụng lịch ngày 2')).toBeInTheDocument();
  expect(tripsApi.replanDriverScheduleDemo).toHaveBeenCalledWith(
    { day: 2, previousSnapshotId: seed.snapshot_id, addedOrderIds: [], sourceJobId: 'source-job' },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(tripsApi.getDriverScheduleDemo).not.toHaveBeenCalled();
  expect(tripsApi.startDriverScheduleDemo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Áp dụng lịch ngày 2'));
  expect(await screen.findByText('Chốt kết quả ngày 2')).toBeInTheDocument();
  expect(tripsApi.applyDriverScheduleDemoDay).toHaveBeenCalledWith(dayTwo.snapshot_id, undefined, 'source-job');
  expect(localStorage.getItem('tms.driver-schedule-demo.v4.dispatcher')).toBeNull();
});

it('previews and queues ten demo orders for the same day-two optimization request', async () => {
  const demoOrders = Array.from({ length: 10 }, (_, index) => {
    const id = `DEMO-${String(index + 1).padStart(2, '0')}`;
    return {
      ...first.catalog[0], id, code: `N2-${id}`, pickup: 'Kho nhận mẫu', total_weight_kg: 12,
      packages: [{ id: `${id}-pkg`, description: 'Kiện mẫu', length_cm: 30, width_cm: 20, height_cm: 10, weight_kg: 12 }],
    };
  });
  const seed = { ...first, daily_dispatch: true, catalog: [], pending_order_ids: ['old-b'], demo_new_orders: demoOrders };
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce({
    ...seed, day: 2, snapshot_id: 'demo-day-2', demo_new_orders: [],
  });
  render(<DriverScheduleDemoPage embedded userId="dispatcher" continuation={{ days: [seed], closedThrough: 1, sourceJobId: 'source-job' }} />);
  fireEvent.click(screen.getByRole('button', { name: /Demo đơn mới/ }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getAllByText(/N2-DEMO-/)).toHaveLength(10);
  const firstOrder = within(dialog).getByText('N2-DEMO-01').closest('details')!;
  expect(firstOrder).toHaveAttribute('open');
  expect(within(firstOrder).getByText(/Kiện mẫu · 30 × 20 × 10 cm · 12 kg/)).toBeInTheDocument();
  expect(tripsApi.replanDriverScheduleDemo).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 10 đơn' }));
  expect(screen.getByText('11 đơn chờ xếp, gồm 10 đơn demo mới.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Demo đơn mới/ }));
  expect(await screen.findByRole('button', { name: 'Đã thêm' })).toBeDisabled();
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2.*10 đơn mới/ }));
  expect(tripsApi.replanDriverScheduleDemo).toHaveBeenCalledWith(
    { day: 2, previousSnapshotId: seed.snapshot_id, sourceJobId: 'source-job', addedOrderIds: demoOrders.map(order => order.id) },
    expect.any(AbortSignal), expect.any(Function),
  );
  expect(await screen.findByText('Áp dụng lịch ngày 2')).toBeInTheDocument();
});

it('shows the balanced proposal and applies the displayed candidate number', async () => {
  const job = parseScheduleDemoJob({ id: 'balance-job', status: 'SUCCEEDED', candidates: [
    { number: 1, trip_count: 1, driver_count: 1, orders_day_one: 1, cost_vnd: 10000,
      comparison_role: 'ECONOMY', peak_driving_sec: 28800, p90_driving_sec: 28800 },
    { number: 2, trip_count: 2, driver_count: 2, orders_day_one: 1, cost_vnd: 10500,
      comparison_role: 'BALANCED', peak_driving_sec: 18000, p90_driving_sec: 18000 },
  ] });
  vi.mocked(tripsApi.getDriverScheduleDemoJob).mockResolvedValue(job);
  render(<DriverScheduleDemoPage userId="balance-test" />);
  fireEvent.click(await screen.findByRole('button', { name: /Tối ưu ngày 1/ }));
  expect(await screen.findByText('Phương án #2 · Cân bằng giờ lái')).toBeInTheDocument();
  expect(screen.getByText(/Giờ lái cao nhất 5 giờ/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Áp dụng #2' }));
  expect(tripsApi.applyDriverScheduleDemo).toHaveBeenCalledTimes(1);
  expect(vi.mocked(tripsApi.applyDriverScheduleDemo).mock.calls[0]?.[1]).toBe(2);
});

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
  fireEvent.click(schedule().getByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(schedule().getByRole('button', { name: /Tối ưu ngày 2/ }));
  const apply = await schedule().findByRole('button', { name: /Áp dụng lịch ngày 2/ });
  expect(tripsApi.replanDriverScheduleDemo).toHaveBeenCalledWith({ day: 2, previousSnapshotId: first.snapshot_id,
    addedOrderIds: [] }, expect.any(AbortSignal), expect.any(Function));
  expect(tripsApi.applyDriverScheduleDemoDay).not.toHaveBeenCalled();
  fireEvent.click(apply);
  expect(await schedule().findByRole('button', { name: /Chốt kết quả ngày 2/ })).toBeInTheDocument();
});

it('requests server cancellation and waits for confirmation before returning to the day-one plan', async () => {
  const dayOne = { ...first, daily_dispatch: true };
  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValueOnce(dayOne);
  let finish: (value: null) => void = () => {};
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockImplementationOnce((_step, _signal, onJob) => {
    onJob?.({ id: 'next-job', status: 'RUNNING', progress: undefined });
    return new Promise(resolve => { finish = resolve; });
  });
  vi.mocked(tripsApi.cancelDriverScheduleDemoReplan).mockResolvedValueOnce({
    id: 'next-job', status: 'CANCEL_REQUESTED', progress: undefined,
  });
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áp dụng #1' }));
  fireEvent.click(await screen.findByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 2/ }));
  const cancel = await screen.findByRole('button', { name: /Dừng tính lịch ngày 2/ });
  fireEvent.click(cancel);
  expect(tripsApi.cancelDriverScheduleDemoReplan).toHaveBeenCalledWith('next-job', expect.any(AbortSignal));
  expect(cancel).toBeDisabled();
  expect(screen.queryByText('Đã dừng tính lịch ngày 2.')).not.toBeInTheDocument();
  finish(null);
  expect(await screen.findByText('Đã dừng tính lịch ngày 2.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Tối ưu ngày 2/ })).toBeEnabled();
  expect(tripsApi.applyDriverScheduleDemoDay).not.toHaveBeenCalled();
});

it('reattaches to the saved replan after reload and restores its unapplied proposal', async () => {
  const id = 'edcc1aa8-ea5e-4b47-985c-4d8aca8e9832';
  const proposal = { ...withAddition(first, 2), daily_dispatch: true, pending_order_ids: [] };
  localStorage.setItem('tms.driver-schedule-demo.v4.dispatcher', JSON.stringify({
    days: [{ ...first, daily_dispatch: true, pending_order_ids: [] }], selected: ['MOI-01'], jobId: null, replanJobId: id, closedThrough: 1,
  }));
  vi.mocked(tripsApi.resumeDriverScheduleDemoReplan).mockResolvedValue(proposal);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValue(proposal);
  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục lượt trước' }));
  await screen.findByRole('region', { name: 'Sơ đồ lịch theo tài xế' });
  const apply = await schedule().findByRole('button', { name: /Áp dụng lịch ngày 2/ });
  expect(tripsApi.resumeDriverScheduleDemoReplan).toHaveBeenCalledWith(id, expect.any(AbortSignal), expect.any(Function));
  expect(tripsApi.replanDriverScheduleDemo).not.toHaveBeenCalled();
  expect(tripsApi.applyDriverScheduleDemoDay).not.toHaveBeenCalled();
  fireEvent.click(apply);
  expect(await schedule().findByRole('button', { name: /Chốt kết quả ngày 2/ })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('tms.driver-schedule-demo.v4.dispatcher') ?? '{}').replanJobId).toBeNull();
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
  const demo = <ConfigProvider theme={{ token: { motion: false } }}><DriverScheduleDemoPage userId="dispatcher" /></ConfigProvider>;
  const page = render(demo);
  expect(await screen.findByText(/500 đơn · 2.542 kiện/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  expect(tripsApi.startDriverScheduleDemo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  const apply = await screen.findByRole('button', { name: 'Áp dụng #1' });
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  fireEvent.click(apply);
  const calendar = () => within(screen.getByRole('region', { name: 'Các ngày trong lượt demo' }));
  await screen.findByRole('region', { name: 'Sơ đồ lịch theo tài xế' });
  for (const day of [2, 3, 4, 5]) {
    fireEvent.click(await schedule().findByText(`Chốt kết quả ngày ${day - 1}`, { exact: true }));
    fireEvent.click(schedule().getByRole('button', { name: 'Thêm MOI-01' }));
    fireEvent.click(schedule().getByText(`Tối ưu ngày ${day} (1 đơn mới)`, { exact: true }));
    const applyDay = await schedule().findByText(`Áp dụng lịch ngày ${day}`, { exact: true });
    expect(applyDay.closest('button')).toBeEnabled();
    expect(calendar().getByRole('button', { name: `Ngày ${day}` })).toBeDisabled();
    fireEvent.click(applyDay);
    const changes = await screen.findByRole('region', { name: 'Đơn mới và đơn đổi lịch' });
    expect(await within(changes).findByText(`N${day}-MOI-01`)).toBeInTheDocument();
    expect(within(changes).getByRole('columnheader', { name: `Lịch ngày ${day - 1}` })).toBeInTheDocument();
    expect(within(changes).getByRole('columnheader', { name: `Lịch ngày ${day}` })).toBeInTheDocument();
    expect(tripsApi.replanDriverScheduleDemo).toHaveBeenLastCalledWith({ day, addedOrderIds: ['MOI-01'],
      previousSnapshotId: `snapshot-day-${day - 1}` }, expect.any(AbortSignal), expect.any(Function));
  }
  expect(screen.getByText('Dự kiến giao ngày 5')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: /Giao xong ngày|Dự kiến giao ngày/ })).toBeNull();
  expect(schedule().getByRole('button', { name: /Chốt kết quả ngày 5/ })).toBeInTheDocument();
  page.unmount();
  render(demo);
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục lượt trước' }));
  expect(screen.getByText('Dự kiến giao ngày 5')).toBeInTheDocument();
  fireEvent.click(calendar().getByRole('button', { name: 'Ngày 2' }));
  expect(screen.getByText('Đã giao ngày 2')).toBeInTheDocument();
  expect(screen.getByText(/Toàn bộ hành trình nhiều ngày của từng tài xế \(đang xem Ngày 2\)/)).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Giao xong ngày 2' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Lượt demo mới/ }));
  expect(await screen.findByRole('heading', { name: 'Đơn chờ điều phối' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ngày 1' })).toBeNull();
  expect(tripsApi.startDriverScheduleDemo).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('N2-MOI-01')).toBeNull();
}, 60_000);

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
}, 40_000);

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
}, 40_000);

it('displays warehouse transfers, multi-vehicle splits, and cross-day trip reassignments with timeline focus', async () => {
  const dayOneRich: ScheduleDemoResult = {
    ...first,
    drivers: [
      { id: 'an', name: 'Nguyễn Văn An' },
      { id: 'binh', name: 'Trần Văn Bình' },
      { id: 'cuong', name: 'Lê Quốc Cường' },
    ],
    orders: [
      { id: 'ord-xfer', code: 'DH-XFER-01', package_count: 2, destination: 'Kho Hải Phòng', window_start_sec: 0, window_end_sec: 2 * daySeconds, is_new: false },
      { id: 'ord-split', code: 'DH-SPLIT-01', package_count: 4, total_weight_kg: 16800, destination: 'Kho Đà Nẵng', window_start_sec: 0, window_end_sec: daySeconds, is_new: false },
      { id: 'ord-move', code: 'DH-MOVE-01', package_count: 1, destination: 'Kho Vinh', window_start_sec: 0, window_end_sec: 2 * daySeconds, is_new: false },
    ],
    plan: {
      shifts: [
        {
          id: 'r-in-28800-an',
          driver_id: 'an',
          vehicle_plate: '29C-111.11',
          start_sec: 28800,
          end_sec: 54000,
          locked: false,
          onboard_count: 0,
          stops: [
            { stop_type: 'PICKUP', order_id: 'ord-xfer', location_name: 'Kho Nội Bài', at_sec: 30000, finished_sec: 31200, package_count: 2, longitude: 105.80, latitude: 21.21 },
            { stop_type: 'DELIVERY', transfer_role: 'HANDOFF_OUT', order_id: 'ord-xfer', location_name: 'Kho Trung Chuyển Hải Dương', at_sec: 39000, finished_sec: 39600, package_count: 2 },
            { stop_type: 'PICKUP', order_id: 'ord-split', location_name: 'Kho Liên Chiểu', at_sec: 42000, finished_sec: 43200, package_count: 2 },
            { stop_type: 'DELIVERY', order_id: 'ord-split', location_name: 'Kho Đà Nẵng', at_sec: 48000, finished_sec: 49200, package_count: 2 },
          ],
          deliveries: [
            { order_id: 'ord-split', at_sec: 48000, finished_sec: 49200, package_count: 2 },
          ],
        },
        {
          id: 'r-out-45000-binh',
          driver_id: 'binh',
          vehicle_plate: '15C-222.22',
          start_sec: 45000,
          end_sec: 68000,
          locked: false,
          onboard_count: 0,
          stops: [
            { stop_type: 'PICKUP', transfer_role: 'HANDOFF_IN', order_id: 'ord-xfer', location_name: 'Kho Trung Chuyển Hải Dương', at_sec: 46800, finished_sec: 47400, package_count: 2 },
            { stop_type: 'DELIVERY', order_id: 'ord-xfer', location_name: 'Kho Hải Phòng', at_sec: 57600, finished_sec: 58800, package_count: 2, longitude: 106.68, latitude: 20.85 },
            { stop_type: 'PICKUP', order_id: 'ord-split', location_name: 'Kho Liên Chiểu', at_sec: 59000, finished_sec: 60000, package_count: 2 },
            { stop_type: 'DELIVERY', order_id: 'ord-split', location_name: 'Kho Đà Nẵng', at_sec: 64000, finished_sec: 65200, package_count: 2 },
          ],
          deliveries: [
            { order_id: 'ord-xfer', at_sec: 57600, finished_sec: 58800, package_count: 2 },
            { order_id: 'ord-split', at_sec: 64000, finished_sec: 65200, package_count: 2 },
          ],
        },
        {
          id: 'r-move-d1-cuong',
          driver_id: 'cuong',
          vehicle_plate: '37C-333.33',
          start_sec: daySeconds + 28800,
          end_sec: daySeconds + 46800,
          locked: false,
          onboard_count: 0,
          deliveries: [
            { order_id: 'ord-move', at_sec: daySeconds + 39600, finished_sec: daySeconds + 40800, package_count: 1 },
          ],
        },
      ],
      handoffs: [
        {
          order_id: 'ord-xfer',
          package_count: 2,
          package_ids: ['p1', 'p2'],
          warehouse_id: 'wh-hd',
          warehouse_name: 'Kho Trung Chuyển Hải Dương',
          warehouse_latitude: 20.9373,
          warehouse_longitude: 106.3146,
          inbound_route_id: 'r-in',
          outbound_route_id: 'r-out',
          inbound_driver_id: 'an',
          outbound_driver_id: 'binh',
          inbound_vehicle_plate: '29C-111.11',
          outbound_vehicle_plate: '15C-222.22',
          received_sec: 39600,
          ready_sec: 41400,
          outbound_pickup_sec: 46800,
          delivered_sec: 58800,
          fee_vnd: 50000,
        },
      ],
    },
    completed_order_ids: ['ord-xfer', 'ord-split'],
  };

  const dayTwoReassigned: ScheduleDemoResult = {
    ...dayOneRich,
    day: 2,
    snapshot_id: 'snapshot-day-2-rich',
    plan: {
      ...dayOneRich.plan,
      shifts: dayOneRich.plan.shifts.map(shift =>
        shift.id === 'r-move-d1-cuong'
          ? { ...shift, id: 'r-move-d2-an', driver_id: 'an', vehicle_plate: '29C-111.11' }
          : shift,
      ),
    },
    completed_order_ids: ['ord-xfer', 'ord-split', 'ord-move'],
  };

  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValueOnce(dayOneRich);
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce(dayTwoReassigned);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(dayTwoReassigned);

  render(<DriverScheduleDemoPage userId="dispatcher" />);
  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Áp dụng #1' }));

  const xferPanel = await screen.findByRole('region', { name: /Đơn hàng chuyển chuyến/ });
  expect(within(xferPanel).getByText('DH-XFER-01')).toBeInTheDocument();
  expect(within(xferPanel).getAllByText(/Kho Trung Chuyển Hải Dương/).length).toBeGreaterThanOrEqual(1);
  expect(within(xferPanel).getByText('DH-SPLIT-01')).toBeInTheDocument();

  const statsBand = screen.getByRole('region', { name: 'Tổng quan đơn và lịch demo' });
  expect(within(statsBand).getByText('Trung chuyển qua kho')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Tóm tắt đơn trung chuyển qua kho đầu mối' })).toBeNull();

  const timeline = screen.getByRole('region', { name: 'Sơ đồ lịch theo tài xế' });
  const tlFilterGroup = within(timeline).getByRole('group', { name: 'Lọc tài xế' });
  expect(within(tlFilterGroup).getByRole('button', { name: /Trung chuyển kho \(2\)/ })).toBeInTheDocument();
  expect(within(timeline).getByText('Giao kho TC (1)')).toBeInTheDocument();
  expect(within(timeline).getByText('Nhận kho TC (1)')).toBeInTheDocument();

  fireEvent.click(within(tlFilterGroup).getByRole('button', { name: /Trung chuyển kho \(2\)/ }));
  expect(within(timeline).getByText('Nguyễn Văn An')).toBeInTheDocument();
  expect(within(timeline).getByText('Trần Văn Bình')).toBeInTheDocument();
  expect(within(timeline).queryByText('Lê Quốc Cường')).toBeNull();
  fireEvent.click(within(tlFilterGroup).getByRole('button', { name: /Tất cả \(3\)/ }));

  const xferItem = within(xferPanel).getByText('DH-XFER-01').closest('li');
  if (!xferItem) throw new Error('Missing transfer list item');
  vi.mocked(mapboxApi.getDrivingRouteThrough).mockImplementation(async (points) => ({
    coordinates: [points[0], [106.20, 21.0], points[points.length - 1]],
    distanceMeters: 71_000,
    durationSeconds: 4_200,
  }));
  fireEvent.click(within(xferItem).getByRole('button', { name: /Xem trên bản đồ/ }));
  const transferMap = within(await screen.findByRole('dialog', { name: /Bản đồ trung chuyển/ }));
  expect(transferMap.getByText('Nguyễn Văn An · 29C-111.11')).toBeInTheDocument();
  expect(transferMap.getByText('Trần Văn Bình · 15C-222.22')).toBeInTheDocument();
  expect(transferMap.getByText(/Ngày 1.*13:00/)).toBeInTheDocument();
  expect(transferMap.getByTestId('mock-mapbox-map')).toHaveAttribute('data-markers', '3');
  expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledWith([[105.80, 21.21], [106.3146, 20.9373]], expect.any(AbortSignal));
  expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledWith([[106.3146, 20.9373], [106.68, 20.85]], expect.any(AbortSignal));
  await waitFor(() => {
    const geometry = JSON.parse(transferMap.getByTestId('mock-mapbox-map').getAttribute('data-geometry') ?? '{}');
    expect(geometry.features.map((feature: { properties: { routeIndex: number } }) => feature.properties.routeIndex))
      .toEqual([0, 1]);
  });
  fireEvent.click(transferMap.getByText('Chặng 2', { exact: true }));
  expect(transferMap.getByTestId('mock-mapbox-map')).toHaveAttribute('data-markers', '2');
  fireEvent.click(transferMap.getByRole('button', { name: 'Đánh dấu trên lịch' }));

  expect(within(timeline).getByText(/Chặng 1: Nguyễn Văn An/)).toBeInTheDocument();
  expect(within(timeline).getByText(/Chặng 2: Trần Văn Bình/)).toBeInTheDocument();
  expect(within(timeline).getByText('Nguyễn Văn An')).toBeInTheDocument();
  expect(within(timeline).getByText('Trần Văn Bình')).toBeInTheDocument();
  expect(within(timeline).queryByText('Lê Quốc Cường')).toBeNull();
  fireEvent.click(within(timeline).getByRole('button', { name: /Hiện lại tất cả/ }));
  expect(within(timeline).getByText('Lê Quốc Cường')).toBeInTheDocument();

  // Advance to Day 2 so DH-MOVE-01 is reassigned from Cường to An
  fireEvent.click(screen.getByRole('button', { name: /Chốt kết quả ngày 1/ }));
  fireEvent.click(screen.getByRole('button', { name: /Giữ lịch sang ngày 2/ }));
  // Switch back to single-day view: the transferred orders panel still surfaces all 3 categories!
  fireEvent.click(await screen.findByRole('button', { name: /Xem 1 phiên bản/ }));
  const filterGroup = within(xferPanel).getByRole('group', { name: 'Lọc nhóm chuyển chuyến' });
  expect(within(filterGroup).getByRole('button', { name: /Tất cả \(3\)/ })).toBeInTheDocument();
  fireEvent.click(within(filterGroup).getByRole('button', { name: /Đổi chuyến giữa các ngày \(1\)/ }));
  expect(within(xferPanel).getByText('DH-MOVE-01')).toBeInTheDocument();
  expect(within(xferPanel).getByText(/Lê Quốc Cường \(37C-333.33\)/)).toBeInTheDocument();
  expect(within(xferPanel).getByText(/Nguyễn Văn An \(29C-111.11\)/)).toBeInTheDocument();
}, 60_000);

it('renders live elapsed timer, step progress, and retry input reload when initial fetch fails once', async () => {
  vi.mocked(tripsApi.getDriverScheduleDemo)
    .mockRejectedValueOnce(new Error('503 temporary'))
    .mockResolvedValueOnce({
      dataset_name: first.dataset_name,
      order_count: 500,
      package_count: 2542,
      search_budget_sec: 126,
      max_time_sec: 200,
    });

  const runningWithProgress: ScheduleDemoJob = {
    id: 'edcc1aa8-ea5e-4b47-985c-4d8aca8e9831',
    status: 'RUNNING',
    candidates: [],
    progress: {
      elapsed_sec: 24,
      search_budget_sec: 126,
      max_time_sec: 200,
      step_index: 1,
      progress_percent: 38,
      stage_title: 'Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D',
      stage_detail: 'Đang giải 185/500 đơn ứng viên ca 1 trên đa luồng seed & kiểm tra xếp dỡ 3D…',
      pool_order_count: 185,
    },
  };
  const completedWithDuration: ScheduleDemoJob = {
    id: 'edcc1aa8-ea5e-4b47-985c-4d8aca8e9831',
    status: 'SUCCEEDED',
    candidates: [{ number: 1, trip_count: 2, driver_count: 1, orders_day_one: 1, cost_vnd: 5000 }],
    progress: {
      elapsed_sec: 42,
      search_budget_sec: 126,
      max_time_sec: 200,
      step_index: 3,
      progress_percent: 100,
      stage_title: 'Hoàn tất kiểm chứng & tổng hợp phương án',
      stage_detail: '',
      pool_order_count: 185,
      duration_sec: 42.5,
    },
  };
  vi.mocked(tripsApi.startDriverScheduleDemo).mockResolvedValueOnce(runningWithProgress);
  vi.mocked(tripsApi.getDriverScheduleDemoJob)
    .mockResolvedValueOnce(runningWithProgress)
    .mockResolvedValue(completedWithDuration);

  render(<DriverScheduleDemoPage userId="dispatcher" />);

  expect(await screen.findByText('Chưa đọc được tệp đầu vào demo.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Tải lại/ }));
  expect(await screen.findByText(/Ngân sách tìm kiếm ~126s · Trần tối đa 200s/)).toBeInTheDocument();
  expect(screen.queryByText('Chưa đọc được tệp đầu vào demo.')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  expect(await screen.findByText('Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D')).toBeInTheDocument();
  expect(screen.getByText(/Đã chạy 24 giây/)).toBeInTheDocument();
  expect(screen.getByText(/Ứng viên ca 1: 185 đơn/)).toBeInTheDocument();

  expect(await screen.findByRole('button', { name: 'Áp dụng #1' }, { timeout: 5000 })).toBeInTheDocument();
  expect(screen.getByText(/Hoàn tất trong 42,5s · 1 phương án/)).toBeInTheDocument();
}, 30_000);

it('allows switching between 500-order and 200-order datasets and forwards datasetId through the demo flow', async () => {
  const datasets = [
    { id: '500', label: 'Bộ 500 đơn toàn quốc', dataset_name: 'deploy_500_orders.json', order_count: 500, package_count: 2542 },
    { id: '200', label: 'Bộ 200 đơn · 30 kho (17 xe/tài xế · ~5 ngày)', dataset_name: 'deploy_200_orders.json', order_count: 200, package_count: 800 },
    { id: 'rolling_500_20_30', label: 'Bộ 500 đơn · 20 kho (30 xe/tài xế · 7 ngày cuốn chiếu)', dataset_name: 'rolling_500_orders_20_warehouses_30_crews.json', order_count: 500, package_count: 2542 },
  ];
  vi.mocked(tripsApi.getDriverScheduleDemo)
    .mockResolvedValueOnce({ dataset_id: '500', dataset_name: 'deploy_500_orders.json', order_count: 500, package_count: 2542, search_budget_sec: 126, available_datasets: datasets })
    .mockResolvedValueOnce({ dataset_id: '200', dataset_name: 'deploy_200_orders.json', order_count: 200, package_count: 800, search_budget_sec: 60, available_datasets: datasets });
  const result200Day1: ScheduleDemoResult = {
    ...first,
    dataset_id: '200',
    dataset_name: 'deploy_200_orders.json',
    snapshot_id: 'snap-200-d1',
    daily_dispatch: true,
    pending_order_ids: ['old-b'],
  };
  const result200Day2: ScheduleDemoResult = {
    ...result200Day1,
    day: 2,
    snapshot_id: 'snap-200-d2',
    pending_order_ids: [],
    completed_order_ids: ['old-a', 'old-b'],
  };
  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValueOnce(result200Day1);
  vi.mocked(tripsApi.replanDriverScheduleDemo).mockResolvedValueOnce(result200Day2);
  vi.mocked(tripsApi.applyDriverScheduleDemoDay).mockResolvedValueOnce(result200Day2);

  render(<DriverScheduleDemoPage userId="dispatcher" />);
  const select = await screen.findByLabelText('Bộ dữ liệu');
  fireEvent.change(select, { target: { value: '200' } });
  expect(await screen.findByText(/200 đơn · 800 kiện · deploy_200_orders\.json/)).toBeInTheDocument();
  expect(tripsApi.getDriverScheduleDemo).toHaveBeenLastCalledWith(expect.any(AbortSignal), 'file', '200');

  fireEvent.click(screen.getByText(/Tối ưu ngày 1/).closest('button')!);
  expect(tripsApi.startDriverScheduleDemo).toHaveBeenCalledWith(expect.any(String), 'file', '200');
  fireEvent.click((await screen.findByText('Áp dụng #1')).closest('button')!);
  expect(tripsApi.applyDriverScheduleDemo).toHaveBeenCalledWith('edcc1aa8-ea5e-4b47-985c-4d8aca8e9831', 1, '200');

  fireEvent.click((await screen.findByText(/Chốt kết quả ngày 1/)).closest('button')!);
  fireEvent.click(screen.getByText(/Tối ưu ngày 2/).closest('button')!);
  const applyDay2 = (await screen.findByText(/Áp dụng lịch ngày 2/)).closest('button')!;
  expect(tripsApi.replanDriverScheduleDemo).toHaveBeenCalledWith(
    { day: 2, previousSnapshotId: 'snap-200-d1', addedOrderIds: [], datasetId: '200' },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  fireEvent.click(applyDay2);
  await screen.findByText(/Chốt kết quả ngày 2/);
  expect(tripsApi.applyDriverScheduleDemoDay).toHaveBeenCalledWith('snap-200-d2', '200');
});

it('opens directly on rolling_500_20_30 when initialDatasetId is provided and renders empty catalog day-2 wording cleanly', async () => {
  const datasets = [
    { id: '500', label: 'Bộ 500 đơn toàn quốc', dataset_name: 'deploy_500_orders.json', order_count: 500, package_count: 2542 },
    { id: 'rolling_500_20_30', label: 'Bộ 500 đơn · 20 kho (30 xe/tài xế · 7 ngày cuốn chiếu)', dataset_name: 'rolling_500_orders_20_warehouses_30_crews.json', order_count: 500, package_count: 2542 },
  ];
  vi.mocked(tripsApi.getDriverScheduleDemo).mockResolvedValueOnce({
    dataset_id: 'rolling_500_20_30',
    dataset_name: 'rolling_500_orders_20_warehouses_30_crews.json',
    order_count: 500,
    package_count: 2542,
    search_budget_sec: 132,
    available_datasets: datasets,
  });
  vi.mocked(tripsApi.applyDriverScheduleDemo).mockResolvedValueOnce({
    ...first,
    dataset_id: 'rolling_500_20_30',
    dataset_name: 'rolling_500_orders_20_warehouses_30_crews.json',
    snapshot_id: 'snap-roll500-d1',
    catalog: [],
    daily_dispatch: true,
    pending_order_ids: ['old-b'],
  });

  render(<DriverScheduleDemoPage embedded source="file" initialDatasetId="rolling_500_20_30" userId="admin-1" />);
  expect(await screen.findByText(/500 đơn · 2\.542 kiện · rolling_500_orders_20_warehouses_30_crews\.json/)).toBeInTheDocument();
  expect(tripsApi.getDriverScheduleDemo).toHaveBeenCalledWith(expect.any(AbortSignal), 'file', 'rolling_500_20_30');

  fireEvent.click(screen.getByText(/Tối ưu ngày 1/).closest('button')!);
  fireEvent.click((await screen.findByText('Áp dụng #1')).closest('button')!);
  fireEvent.click((await screen.findByText(/Chốt kết quả ngày 1/)).closest('button')!);
  expect(screen.getByText('Đơn chờ ngày 2')).toBeInTheDocument();
  expect(screen.getByText('1 đơn đang chờ phân cho đợt ngày 2.')).toBeInTheDocument();
});

it('hiển thị chế độ Hội tụ tự động và cho phép bấm Dừng & lấy phương án tốt nhất khi đã có phương án hợp lệ', async () => {
  vi.mocked(tripsApi.getDriverScheduleDemo).mockResolvedValueOnce({
    dataset_id: '500',
    dataset_name: 'deploy_500_orders.json',
    order_count: 500,
    package_count: 2542,
    stop_mode: 'CONVERGENCE',
    search_budget_sec: 0,
    max_time_sec: 3600,
  });

  const jobId = 'conv-demo-stop-1';
  const unverifiedJob: ScheduleDemoJob = {
    id: jobId,
    status: 'RUNNING',
    candidates: [],
    progress: {
      stop_mode: 'CONVERGENCE',
      elapsed_sec: 12,
      search_budget_sec: 0,
      max_time_sec: 3600,
      step_index: 1,
      progress_percent: 32,
      stage_title: 'Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D',
      stage_detail: 'Đang giải…',
      phase: 'P1_CONSTRUCT',
      cycle: 1,
      min_cycles: 2,
      stagnant_cycles: 0,
      patience: 3,
      restart_count: 0,
      max_restarts: 1,
      has_verified_solution: false,
    },
  };
  const verifiedJob: ScheduleDemoJob = {
    ...unverifiedJob,
    progress: {
      ...unverifiedJob.progress!,
      elapsed_sec: 48,
      phase: 'ALNS',
      cycle: 2,
      stagnant_cycles: 1,
      best_score: 1_250_000,
      best_operating_cost_vnd: 1_200_000,
      served_count: 165,
      has_verified_solution: true,
    },
  };
  const stoppingJob: ScheduleDemoJob = {
    ...verifiedJob,
    status: 'STOP_REQUESTED',
  };

  vi.mocked(tripsApi.startDriverScheduleDemo).mockResolvedValueOnce(unverifiedJob);
  vi.mocked(tripsApi.getDriverScheduleDemoJob)
    .mockResolvedValueOnce(unverifiedJob)
    .mockResolvedValue(verifiedJob);
  vi.mocked(tripsApi.stopDriverScheduleDemo).mockResolvedValueOnce(stoppingJob);

  render(<DriverScheduleDemoPage userId="dispatcher" />);
  expect(await screen.findByText(/Hội tụ tự động/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /Tối ưu ngày 1/ }));
  expect(await screen.findByText('Savings · Dựng phương án ban đầu')).toBeInTheDocument();
  const stopBtnBefore = await screen.findByRole('button', { name: /Dừng & lấy phương án tốt nhất/ });
  expect(stopBtnBefore).toBeDisabled();

  const stopBtnReady = await screen.findByRole('button', { name: /Dừng & lấy phương án tốt nhất/ }, { timeout: 5000 });
  // Wait for verified poll tick enabling the button
  await vi.waitFor(() => expect(stopBtnReady).toBeEnabled(), { timeout: 5000 });
  expect(screen.getByText('ALNS · Cải thiện phương án')).toBeInTheDocument();
  fireEvent.click(stopBtnReady);

  await vi.waitFor(() => {
    expect(tripsApi.stopDriverScheduleDemo).toHaveBeenCalledWith(jobId);
  });
});
