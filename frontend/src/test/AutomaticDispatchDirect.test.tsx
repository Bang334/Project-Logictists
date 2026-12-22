import { App } from 'antd';
import { AxiosHeaders } from 'axios';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { driversApi, mapboxApi, ordersApi, tripsApi, vehiclesApi } from '../api/client';
import AutomaticDispatchPage from '../pages/AutomaticDispatchPage';
import type { FleetOptimizationResultUI, OptimizationCandidateSummaryUI, OptimizedRouteUI } from '../types';

vi.mock('../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../api/client')>();
  return {
    ...original,
    branchesApi: { ...original.branchesApi, getAll: vi.fn().mockResolvedValue({ data: [] }) },
    ordersApi: { ...original.ordersApi, getAvailableForDispatch: vi.fn().mockResolvedValue({ data: [] }) },
    vehiclesApi: { ...original.vehiclesApi, getAvailable: vi.fn().mockResolvedValue({ data: [] }) },
    driversApi: { ...original.driversApi, getAvailable: vi.fn().mockResolvedValue({ data: [] }) },
    settingsApi: { ...original.settingsApi, getEffective: vi.fn().mockResolvedValue({ data: null }) },
    mapboxApi: { ...original.mapboxApi, getDrivingRouteThrough: vi.fn() },
    tripsApi: {
      ...original.tripsApi,
      getDemoCases: vi.fn().mockResolvedValue({ data: [] }),
      getDriverScheduleDemo: vi.fn().mockResolvedValue({
        dataset_name: 'deploy_500_orders.json',
        order_count: 500,
        package_count: 2542,
        search_budget_sec: 132,
      }),
      getLatestAutomaticOptimizationJob: vi.fn().mockResolvedValue({ data: null }),
      runDemoOptimization: vi.fn(),
    },
  };
});
vi.mock('../api/realtime', () => ({ getRealtimeSocket: () => null }));
const authScope = vi.hoisted(() => ({ branchId: undefined as string | undefined, companyScope: false }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({
  branchId: authScope.branchId, user: authScope.companyScope ? { companyScope: true } : undefined,
  can: () => true,
}) }));
vi.mock('../components/FloorPackingVisualizer', () => ({ default: () => null }));
vi.mock('../components/BenchmarkCostComparisonCard', () => ({ BenchmarkCostComparisonCard: () => null }));
vi.mock('../components/DemoScenarioControlCard', () => ({
  DemoScenarioControlCard: () => <div data-testid="demo-scenario-summary" />,
}));
vi.mock('../components/MapboxMap', () => ({
  MAP_ROUTE_COLORS: ['#1677ff'],
  default: ({ vehiclePlate, enableSimulation, routeGeometry }: {
    vehiclePlate: string; enableSimulation: boolean;
    routeGeometry: { features: { geometry: { coordinates: [number, number][] } }[] };
  }) => (
    <output aria-label="Trạng thái bản đồ" data-coordinates={JSON.stringify(routeGeometry.features[0]?.geometry.coordinates ?? [])}>
      {vehiclePlate} {enableSimulation ? 'đang chạy' : 'đang xem'}
    </output>
  ),
}));

beforeAll(() => {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => getStyle(element));
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({
    matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  }) });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  authScope.branchId = undefined;
  authScope.companyScope = false;
});

it('tải lại đơn đủ điều kiện khi quay lại tab điều phối', async () => {
  authScope.companyScope = true;
  const orders = vi.mocked(ordersApi.getAvailableForDispatch);
  orders.mockClear();
  await act(async () => { render(<App><AutomaticDispatchPage /></App>); });
  const departure = vi.mocked(driversApi.getAvailable).mock.lastCall?.[2];
  expect(departure).toMatch(/Z$/);
  expect(vehiclesApi.getAvailable).toHaveBeenLastCalledWith(expect.any(String), 'HUB_TO_HUB', undefined, undefined, departure);
  const initial = orders.mock.calls.length;
  expect(initial).toBeGreaterThan(0);
  let resolveRefresh!: () => void;
  orders.mockImplementationOnce(() => new Promise(resolve => {
    resolveRefresh = () => resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
  }));
  await act(async () => { fireEvent.focus(window); });
  expect(screen.getByText('Đơn sẵn sàng')).toBeVisible();
  expect(screen.getAllByText('Kiện vật lý')[0]).toBeVisible();
  await act(async () => { resolveRefresh(); });
  expect(orders).toHaveBeenCalledTimes(initial + 1);
  expect(orders).toHaveBeenLastCalledWith('ALL', 'HUB_TO_HUB', 'AUTOMATIC', { limit: 2000 });
});

it.each([
  ['toàn công ty', undefined],
  ['một chi nhánh', 'ee01ca9a-24a1-4106-8c35-3383adb2e415'],
])('gửi đúng phạm vi cấu hình khi chạy demo trung chuyển ở %s', async (_label, branchId) => {
  authScope.branchId = branchId;
  authScope.companyScope = true;
  vi.mocked(tripsApi.runDemoOptimization).mockClear().mockRejectedValueOnce(new Error('Kết thúc mô phỏng request'));

  render(<App><AutomaticDispatchPage /></App>);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' }));
  fireEvent.click(await screen.findByText(/Trung chuyển 2 chặng qua kho Hub/));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chạy tối ưu Demo/ })); });

  const request = vi.mocked(tripsApi.runDemoOptimization).mock.calls[0]?.[0];
  expect(request?.caseId).toBe('transfer_workshop_60');
  expect(request?.branchId).toBe(branchId);
}, 25_000);

it('gộp các kịch bản test Demo vào chung dropdown Phạm vi tối ưu (không chứa trang Demo lịch tài xế riêng)', async () => {
  authScope.companyScope = true;
  render(<App><AutomaticDispatchPage /></App>);

  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' }));
  expect(await screen.findByText(/Kịch bản Demo & Mô phỏng/)).toBeInTheDocument();
  expect(screen.queryByText(/Lịch tài xế cuốn chiếu/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText(/Tải lên tệp JSON riêng/));

  expect(await screen.findByTestId('demo-scenario-summary')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Chạy tối ưu Demo/ })).toBeInTheDocument();
}, 20_000);

it('hiển thị chi phí phương án tốt nhất và vẫn cho mô phỏng tuyến đã chọn', async () => {
  const hybridRoute: OptimizedRouteUI = {
    route_id: 'hybrid-1', vehicle_id: 'vehicle-1', plate_number: 'HYBRID-01',
    driver_name: 'Tài xế A', service_day_index: 0, start_time_sec: 28_800, end_time_sec: 29_400,
    total_distance_km: 3, total_duration_minutes: 10, stops: [], vehicle_length_cm: 400, vehicle_width_cm: 200,
    depot: { id: 'depot', name: 'Kho', longitude: 105, latitude: 21 },
    route_geometry: { type: 'LineString', coordinates: [[105, 21], [105.01, 21.01]] },
    spatial_validation: { is_valid: true, step_states: [], max_area_cm2: 0, max_weight_kg: 0 },
  };
  const directRoute: OptimizedRouteUI = {
    ...hybridRoute, route_id: 'direct:vehicle-2', vehicle_id: 'vehicle-2', plate_number: 'DIRECT-02',
    end_location: { id: 'delivery', name: 'Điểm giao hàng', longitude: 105.02, latitude: 21.02 },
    return_travel_time_sec: 0,
    stops: [
      { sequence: 1, location_id: 'pickup', location_name: 'Kho lấy hàng', stop_type: 'PICKUP', longitude: 105.01, latitude: 21.01,
        arrival_time_sec: 28_900, departure_time_sec: 28_910, items_loaded: ['kiện'], items_unloaded: [], current_weight_kg: 10 },
      { sequence: 2, location_id: 'delivery', location_name: 'Điểm giao hàng', stop_type: 'DELIVERY', longitude: 105.02, latitude: 21.02,
        arrival_time_sec: 29_100, departure_time_sec: 29_110, items_loaded: [], items_unloaded: ['kiện'], current_weight_kg: 0 },
    ],
  };
  const metric = {
    method_name: 'Đối chuẩn', description: 'Đối chuẩn trong demo',
    total_cost_vnd: 200, total_distance_km: 3, total_duration_minutes: 10, vehicles_used: 1,
    fuel_cost_vnd: 100, driver_cost_vnd: 100, vehicle_fixed_cost_vnd: 0, cargo_holding_cost_vnd: 0,
    late_delivery_penalty_vnd: 0, is_feasible: true, violations: [],
  };
  const result: FleetOptimizationResultUI = {
    job_id: 'demo-1', status: 'SUCCESS', routes: [hybridRoute], unassigned_orders: [], diagnostics: [],
    total_cost_vnd: 200, total_distance_km: 3, total_duration_minutes: 10,
    benchmarks: { or_tools: metric, direct_dedicated: { ...metric, routes: [directRoute] }, savings_vs_direct_vnd: 0, savings_vs_direct_percent: 0 },
  };
  const candidate: OptimizationCandidateSummaryUI = {
    candidateNumber: 1, solverObjective: 200, totalCostVnd: 200, planningSpanDays: 1,
    driverCalendarSalaryVnd: 0, driverIdleSalaryAllocationVnd: 0, operationalLatePenaltyVnd: 0,
    totalDistanceKm: 3, totalDurationMinutes: 10, routeCount: 1, unassignedOrderCount: 0,
    improvementSequence: 1, isBestFound: true, feasibilityStatus: 'SUCCESS',
  };
  vi.mocked(tripsApi.runDemoOptimization).mockResolvedValue({
    status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() },
    data: {
      id: 'demo-1', branchId: 'demo-branch', status: 'SUCCEEDED', planningEpochIso: '2026-11-08T00:00:00Z',
      schemaVersion: '1', scheduleMode: null, searchBudgetSeconds: null, progress: null, error: null,
      attemptCount: 1, startedAt: null, completedAt: null,
      createdAt: '2026-11-08T00:00:00Z', updatedAt: '2026-11-08T00:00:00Z',
      candidates: [candidate], candidateResults: { 1: result }, result,
    },
  });

  render(<App><AutomaticDispatchPage /></App>);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' }));
  fireEvent.click(await screen.findByText(/Đà Nẵng 3D/));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chạy tối ưu Demo/ })); });
  expect(screen.getAllByText(/HYBRID-01/).length).toBeGreaterThan(0);
  expect(screen.getByText('Chi tiết chi phí phương án tốt nhất')).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: 'Phương án #1' })).toBeInTheDocument();
  expect(within(screen.getByRole('row', { name: /Nhiên liệu xăng dầu/ })).getByText(/100/)).toBeInTheDocument();
  expect(screen.queryByText('So sánh phương án điều phối')).not.toBeInTheDocument();
  expect(screen.queryByText(/Chuyến Đơn Lẻ/i)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Tổng quan lịch tài xế/ }));
  expect(screen.getByText('Tổng quan lịch tài xế · Phương án #1')).toBeInTheDocument();
  expect(within(screen.getByLabelText('Sơ đồ lịch theo tài xế')).getByText('HYBRID-01')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Close', { selector: 'button' }));
  expect(screen.getByText('Mô phỏng xe').closest('button')).toBeDisabled();
  fireEvent.click(screen.getByText('Xem trên bản đồ ↑'));
  fireEvent.click(screen.getByText('Mô phỏng xe'));
  expect(screen.getByLabelText('Trạng thái bản đồ')).toHaveTextContent('HYBRID-01 đang chạy');
  fireEvent.click(screen.getByText('Xem tất cả'));
  expect(screen.getByLabelText('Trạng thái bản đồ')).not.toHaveTextContent('đang chạy');
  expect(screen.getByText('Mô phỏng xe').closest('button')).toBeDisabled();

  expect(mapboxApi.getDrivingRouteThrough).not.toHaveBeenCalled();
}, 40_000);

it('gắn bộ 100 đơn DB và bộ 512 đơn xuất từ DB cũ trong dropdown Phạm vi tối ưu', async () => {
  authScope.companyScope = true;
  vi.mocked(tripsApi.runDemoOptimization).mockClear().mockRejectedValueOnce(new Error('Kết thúc mô phỏng request'));

  render(<App><AutomaticDispatchPage /></App>);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' }));

  expect(await screen.findByText(/Bộ demo 100 đơn từ database \(10 kho · 8 tài xế\)/)).toBeInTheDocument();
  fireEvent.click(await screen.findByText(/Bộ 512 đơn xuất từ DB cũ \(toàn quốc\)/));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chạy tối ưu Demo/ })); });

  const request = vi.mocked(tripsApi.runDemoOptimization).mock.calls[0]?.[0];
  expect(request?.caseId).toBe('db_legacy_512_orders_demo');
  expect(request?.customRequest).toBeUndefined();
}, 25_000);
