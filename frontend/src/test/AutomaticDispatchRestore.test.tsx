import { App } from 'antd';
import { AxiosError, AxiosHeaders } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ordersApi, tripsApi } from '../api/client';
import AutomaticDispatchPage from '../pages/AutomaticDispatchPage';
import type { MapMarker } from '../components/MapboxMap';
import { dismissAutoDispatchState, getAutoDispatchState, saveAutoDispatchState } from '../utils/autoDispatchStorage';
import type { AutomaticOptimizationResponseUI, FleetOptimizationResultUI, OptimizedRouteUI } from '../types';

vi.mock('../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../api/client')>();
  return {
    ...original,
    branchesApi: {
      ...original.branchesApi,
      getAll: vi.fn().mockResolvedValue({
        data: [{ id: 'branch-dad', code: 'BRANCH-DAD', name: 'Kho Vận Miền Trung - Chi nhánh Đà Nẵng', active: true }],
      }),
    },
    ordersApi: { ...original.ordersApi, getAvailableForDispatch: vi.fn().mockResolvedValue({ data: [] }) },
    vehiclesApi: { ...original.vehiclesApi, getAvailable: vi.fn().mockResolvedValue({ data: [] }) },
    driversApi: { ...original.driversApi, getAvailable: vi.fn().mockResolvedValue({ data: [] }) },
    zonesApi: { ...original.zonesApi, list: vi.fn().mockResolvedValue({ data: [] }) },
    settingsApi: { ...original.settingsApi, getEffective: vi.fn().mockRejectedValue(new Error('skip')) },
    tripsApi: {
      ...original.tripsApi,
      getAutomaticOptimizationJob: vi.fn(),
      getLatestAutomaticOptimizationJob: vi.fn(),
      getAutomaticOptimizationCandidate: vi.fn(),
      cancelAutomaticOptimization: vi.fn(),
      applyAutomaticOptimization: vi.fn(),
      openRollingScheduleDemo: vi.fn(),
      compareRollingDedicated: vi.fn(),
      getRollingScheduleDemoSnapshot: vi.fn(),
      runAutomaticOptimization: vi.fn(),
    },
  };
});
vi.mock('../api/realtime', () => ({ getRealtimeSocket: () => null }));
const scope = vi.hoisted(() => ({ branchId: 'branch-dad' as string | undefined }));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', username: 'admin', fullName: 'Admin', role: 'ADMIN', companyScope: true, branches: [],
      grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }] },
    branchId: scope.branchId,
    setBranchId: vi.fn(),
    scopeVersion: 1,
    can: () => true,
  }),
}));
vi.mock('../components/FloorPackingVisualizer', () => ({
  default: ({ selectedStepIndex }: { selectedStepIndex: number }) => (
    <output aria-label="Bước xếp dỡ">{selectedStepIndex}</output>
  ),
}));
vi.mock('../pages/DriverScheduleDemoPage', () => ({
  default: ({ source, userId, continuation }: { source: string; userId: string; continuation?: { days: unknown[] } }) => (
    <><p>Demo {source} của {userId}</p>{continuation && <p>{continuation.days.length} ngày từ phương án thật</p>}</>
  ),
}));
vi.mock('../components/BenchmarkCostComparisonCard', () => ({ BenchmarkCostComparisonCard: () => null }));
vi.mock('../components/MapboxMap', () => ({
  MAP_ROUTE_COLORS: ['#1677ff'],
  default: ({
    markers, simulationMilestonesKm, onSimulationProgress, autoPlaySimulation,
  }: {
    markers: MapMarker[];
    simulationMilestonesKm: number[];
    onSimulationProgress: (progress: number, coordinate: [number, number], speed: number, km: number, source: 'animation') => void;
    autoPlaySimulation: boolean;
  }) => (
    <div data-testid="mapbox-map" data-pickups={JSON.stringify(markers
      .filter(marker => marker.type === 'PICKUP')
      .map(marker => [marker.longitude, marker.latitude]))}
      data-stop-labels={JSON.stringify(markers.filter(marker => marker.sequence !== undefined)
        .map(marker => [marker.sequence, marker.stopLabel]))}>
      {autoPlaySimulation && (
        <>
          <button onClick={() => onSimulationProgress(0.4, [108.209, 16.06], 40, simulationMilestonesKm[0] - 0.01, 'animation')}>
            Trước điểm nhận
          </button>
          <button onClick={(event) => {
            onSimulationProgress(0.5, [108.21, 16.06], 40, simulationMilestonesKm[0], 'animation');
            event.currentTarget.dataset.cargoStepInFrame = screen.getByLabelText('Bước xếp dỡ').textContent ?? '';
          }}>
            Tới điểm nhận
          </button>
        </>
      )}
    </div>
  ),
}));

beforeAll(() => {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => getStyle(element));
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  scope.branchId = 'branch-dad';
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(cleanup);

function makeJob(overrides: Partial<AutomaticOptimizationResponseUI> = {}): AutomaticOptimizationResponseUI {
  const route: OptimizedRouteUI = {
    route_id: 'route-dad-1',
    vehicle_id: 'veh-1',
    plate_number: '43C-123.45',
    driver_name: 'Nguyễn Văn A',
    service_day_index: 0,
    start_time_sec: 28_800,
    end_time_sec: 32_400,
    total_distance_km: 12.5,
    total_duration_minutes: 60,
    stops: [],
    vehicle_length_cm: 400,
    vehicle_width_cm: 200,
    depot: { id: 'depot', name: 'Kho Đà Nẵng', longitude: 108.2, latitude: 16.05 },
    route_geometry: { type: 'LineString', coordinates: [[108.2, 16.05], [108.21, 16.06]] },
    spatial_validation: { is_valid: true, step_states: [], max_area_cm2: 0, max_weight_kg: 0 },
  };
  const result: FleetOptimizationResultUI = {
    job_id: 'job-dad-1',
    status: 'SUCCESS',
    routes: [route],
    unassigned_orders: [],
    diagnostics: [],
    total_cost_vnd: 64_920_618,
    total_distance_km: 12.5,
    total_duration_minutes: 60,
  };
  return {
    id: 'job-dad-1', transportMode: 'HUB_TO_HUB',
    branchId: 'branch-dad',
    status: 'SUCCEEDED',
    schemaVersion: '2',
    planningEpochIso: '2026-11-20T00:00:00.000Z',
    scheduleMode: 'CURRENT_TIME',
    searchBudgetSeconds: 20,
    progress: { stage: 'COMPLETED', details: {}, updatedAt: '2026-11-20T03:10:45.870Z' },
    result,
    candidates: [
      {
        candidateNumber: 1,
        solverObjective: 174_116_243,
        totalCostVnd: 64_920_618,
        planningSpanDays: 3,
        driverCalendarSalaryVnd: 39_454_433,
        driverIdleSalaryAllocationVnd: 24_262_673,
        operationalLatePenaltyVnd: 84_932_952,
        totalDistanceKm: 12.5,
        totalDurationMinutes: 60,
        routeCount: 1,
        unassignedOrderCount: 0,
        improvementSequence: 1,
        isBestFound: true,
        feasibilityStatus: 'SUCCESS',
      },
    ],
    error: null,
    attemptCount: 1,
    startedAt: '2026-11-20T03:05:27.000Z',
    completedAt: '2026-11-20T03:10:45.870Z',
    createdAt: '2026-11-20T03:05:26.812Z',
    updatedAt: '2026-11-20T03:10:45.870Z',
    ...overrides,
  };
}

function axiosResponse<T>(data: T) {
  return {
    status: 200,
    statusText: 'OK',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data,
  };
}

describe('AutomaticDispatchPage reload restore', () => {
  it('opens the sample schedule beside rolling dispatch and returns to the same live plan', async () => {
    const job = makeJob();
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);

    const apply = await screen.findByText('Áp dụng phương án #1');
    expect(apply.closest('button')).toBeEnabled();
    fireEvent.click(screen.getByText('Xem demo lịch tài xế'));

    const demo = screen.getByRole('main', { name: /Tối ưu theo đợt · Demo lịch tài xế/ });
    expect(await within(demo).findByText('Demo file của admin-1')).toBeInTheDocument();
    expect(screen.queryByText('Áp dụng phương án #1')).not.toBeInTheDocument();
    expect(tripsApi.runAutomaticOptimization).not.toHaveBeenCalled();

    fireEvent.click(within(demo).getByRole('button', { name: /Quay lại điều phối/ }));
    expect(screen.getByText('Áp dụng phương án #1').closest('button')).toBeEnabled();
    expect(screen.getByText('Tối ưu theo đợt').closest('button')).toBeInTheDocument();
    expect(tripsApi.applyAutomaticOptimization).not.toHaveBeenCalled();
  });

  it('opens day two from the selected rolling job after the batch finishes', async () => {
    const job = makeJob();
    job.result!.rolling_dispatch = {
      readyOrderCount: 10, estimatedOrderCount: 2, candidateOrderCount: 4,
      scheduledOrderCount: 1, outsideCandidateCount: 6, deferredOrders: [], deferredLatePenaltyEstimateVnd: 0,
    };
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    vi.mocked(tripsApi.openRollingScheduleDemo).mockResolvedValue({
      day: 1, snapshot_id: 'rolling-day-one', dataset_name: 'Phương án tối ưu theo đợt',
      package_count: 10, replan_candidate_count: 0, drivers: [], orders: [], catalog: [],
      plan: { shifts: [] }, completed_order_ids: [], daily_dispatch: true,
    });
    render(<App><AutomaticDispatchPage /></App>);

    fireEvent.click(await screen.findByText('Tiếp tục tối ưu ngày 2'));
    expect(await screen.findByText(/Lịch ngày 1 lấy từ phương án tối ưu đã chọn/)).toBeInTheDocument();
    expect(await screen.findByText('1 ngày từ phương án thật')).toBeInTheDocument();
    expect(tripsApi.openRollingScheduleDemo).toHaveBeenCalledWith(job.id, 1, expect.any(AbortSignal));
    expect(tripsApi.applyAutomaticOptimization).not.toHaveBeenCalled();
  });

  it('requests a dedicated comparison for the active rolling candidate and displays the result', async () => {
    const job = makeJob();
    job.result!.rolling_dispatch = {
      readyOrderCount: 10, estimatedOrderCount: 2, candidateOrderCount: 4,
      scheduledOrderCount: 1, outsideCandidateCount: 6, deferredOrders: [], deferredLatePenaltyEstimateVnd: 0,
    };
    const metric = {
      method_name: 'Chuyến đơn lẻ', description: 'Mỗi chuyến chở một đơn',
      total_cost_vnd: 5_000, total_distance_km: 25, total_duration_minutes: 60, vehicles_used: 1,
      fuel_cost_vnd: 3_000, vehicle_fixed_cost_vnd: 1_000, driver_cost_vnd: 1_000,
      cargo_holding_cost_vnd: 0, late_delivery_penalty_vnd: 0,
      is_feasible: true, violations: [], routes: job.result!.routes,
    };
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    vi.mocked(tripsApi.compareRollingDedicated).mockResolvedValue({
      direct_dedicated: metric, or_tools: metric, savings_vs_direct_vnd: 0, savings_vs_direct_percent: 0,
    });
    render(<App><AutomaticDispatchPage /></App>);

    fireEvent.click(await screen.findByText('Chạy từng đơn'));
    expect(await screen.findByText('Chạy lại từng đơn')).toBeInTheDocument();
    expect(tripsApi.compareRollingDedicated).toHaveBeenCalledWith(job.id, 1);
    expect(screen.getByLabelText('So sánh Chuyến đơn lẻ')).toBeInTheDocument();
  });

  it('requests the automatic dispatch preview for the selected branch', async () => {
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    render(<App><AutomaticDispatchPage /></App>);
    await waitFor(() => expect(ordersApi.getAvailableForDispatch).toHaveBeenCalledWith('branch-dad', 'HUB_TO_HUB', 'AUTOMATIC'));
  });

  it('submits an Admin optimization for the whole company without a branch filter', async () => {
    scope.branchId = undefined;
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    vi.mocked(tripsApi.runAutomaticOptimization).mockResolvedValue(axiosResponse(makeJob({
      branchId: 'ALL', status: 'PENDING', result: null, candidates: [], completedAt: null,
    })));

    render(<App><AutomaticDispatchPage /></App>);
    const run = screen.getByRole('button', { name: 'Tối ưu tất cả' });
    await waitFor(() => expect(run).toBeEnabled());
    expect(ordersApi.getAvailableForDispatch).toHaveBeenCalledWith('ALL', 'HUB_TO_HUB', 'AUTOMATIC');
    fireEvent.click(run);

    await waitFor(() => expect(tripsApi.runAutomaticOptimization).toHaveBeenCalledTimes(1));
    const [request] = vi.mocked(tripsApi.runAutomaticOptimization).mock.calls[0];
    expect(request).toMatchObject({ companyWide: true, transportMode: 'HUB_TO_HUB' });
    expect(request).not.toHaveProperty('branchId');
  });

  it('restores a saved company optimization across branches without rerunning the job', async () => {
    scope.branchId = undefined;
    const job = makeJob({ branchId: 'ALL' });
    const result = job.result!;
    const route = result.routes[0];
    result.routes = [
      { ...route, managing_branch_id: 'branch-dad' },
      { ...route, route_id: 'route-han', vehicle_id: 'veh-han',
        managing_branch_id: 'branch-han', plate_number: '29H-987.65' },
    ];
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);
    await waitFor(() => expect(screen.getAllByText(/29H-987\.65/).length).toBeGreaterThan(0));
    expect(tripsApi.getLatestAutomaticOptimizationJob).toHaveBeenCalledWith('ALL', 'HUB_TO_HUB');
    expect(screen.getAllByText(/43C-123\.45/).length).toBeGreaterThan(0);
    expect(tripsApi.runAutomaticOptimization).not.toHaveBeenCalled();
  }, 20_000);

  it('compares rolling candidates and keeps each verified subset applicable', async () => {
    const job = makeJob();
    if (!job.result) throw new Error('Missing result fixture');
    job.result.rolling_dispatch = {
      readyOrderCount: 5, candidateOrderCount: 2, estimatedOrderCount: 1,
      scheduledOrderCount: 1, outsideCandidateCount: 3, deferredLatePenaltyEstimateVnd: 0,
      deferredOrders: [{ order_id: 'waiting-order', order_number: 'KH-02',
        reason_code: 'DEFERRED_ROLLING_DISPATCH', reason_message: 'Chờ đợt điều phối tiếp theo.' }],
    };
    job.candidates[0].deferredOrderCount = 1;
    job.candidates.push({
      ...job.candidates[0], candidateNumber: 2, isBestFound: false, deferredOrderCount: 0,
    });
    vi.mocked(tripsApi.getAutomaticOptimizationCandidate).mockResolvedValue(axiosResponse({
      jobId: job.id,
      candidateNumber: 2,
      summary: job.candidates[1],
      result: {
        ...job.result,
        rolling_dispatch: {
          ...job.result.rolling_dispatch, scheduledOrderCount: 2, deferredOrders: [],
        },
      },
    }));
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);

    expect(await screen.findByText('Đã xếp 1/2 đơn ứng viên')).toBeInTheDocument();
    expect(screen.getByText(/3 đơn ngoài đợt xét/)).toBeInTheDocument();
    expect(screen.getByText('KH-02')).toBeInTheDocument();
    const candidateCard = screen.getByText('So sánh phương án điều phối').closest('.ant-card') as HTMLElement | null;
    if (!candidateCard) throw new Error('Missing candidate card');
    const approve1 = screen.getByText(/Áp dụng phương án #1/).closest('button');
    if (!approve1) throw new Error('Missing apply button #1');
    expect(approve1).toBeEnabled();
    expect(within(candidateCard).getByRole('columnheader', { name: 'Đơn chờ đợt sau' })).toBeInTheDocument();
    fireEvent.click(within(candidateCard).getByRole('button', { name: 'So sánh phương án #2' }));
    expect(await screen.findByText('Đã xếp 2/2 đơn ứng viên')).toBeInTheDocument();
    expect(screen.queryByText('KH-02')).not.toBeInTheDocument();
    const approve2 = screen.getByText(/Áp dụng phương án #2/).closest('button');
    if (!approve2) throw new Error('Missing apply button #2');
    expect(approve2).toBeEnabled();
  }, 45_000);

  it('enables both run modes after cancellation and keeps retries scoped to the selected mode', async () => {
    const running = makeJob({ status: 'RUNNING', result: null, candidates: [], completedAt: null });
    const replanned = makeJob({ id: 'job-dad-2', createdAt: '2026-11-20T03:12:00.000Z' });
    if (!replanned.result) throw new Error('Missing result fixture');
    replanned.result.remaining_replan = {
      replacedTripCount: 2, replannedOrderCount: 3, newOrderCount: 1, previousDistanceKm: 20,
    };
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(running));
    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockResolvedValue(axiosResponse(running));
    vi.mocked(tripsApi.cancelAutomaticOptimization)
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce(axiosResponse({ ...running, status: 'CANCEL_REQUESTED' }));
    vi.mocked(tripsApi.runAutomaticOptimization)
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce(axiosResponse(replanned));
    vi.mocked(ordersApi.getAvailableForDispatch).mockResolvedValueOnce(axiosResponse([{
      id: 'order-1', orderNumber: 'ORDER-1', branchId: 'branch-dad',
      totalWeightKg: 1, totalVolumeM3: 0.001, totalPackages: 1,
      stops: [], packages: [{ id: 'p1', packageCode: 'PKG-1', lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }],
    }]));

    render(<App><AutomaticDispatchPage /></App>);
    const confirmDeletion = async () => {
      const [trigger] = await screen.findAllByText('Xóa phương án');
      fireEvent.click(trigger);
      const choices = screen.getAllByText('Xóa phương án');
      const confirm = choices[choices.length - 1];
      if (!confirm) throw new Error('Missing cancellation confirmation');
      fireEvent.click(confirm);
    };
    await confirmDeletion();
    await screen.findByText('Chưa hủy được lượt tối ưu. Vui lòng thử lại.');
    expect(getAutoDispatchState('branch-dad')?.optimizationJobId).toBe(running.id);

    await confirmDeletion();
    const canceling = await screen.findByText('Đang hủy lượt tối ưu…');
    expect(canceling.closest('button')).toBeDisabled();
    const optimizeBatch = screen.getByRole('button', { name: 'Tối ưu theo đợt' });
    expect(optimizeBatch).toBeDisabled();
    expect(tripsApi.cancelAutomaticOptimization).toHaveBeenCalledTimes(2);

    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockResolvedValue(axiosResponse({ ...running, status: 'CANCELLED' }));
    const optimizeAll = await screen.findByRole('button', { name: 'Tối ưu tất cả' }, { timeout: 5000 });
    expect(optimizeAll).toBeEnabled();
    expect(optimizeBatch).toBeEnabled();
    expect(screen.queryByText('Xóa phương án lỗi')).not.toBeInTheDocument();
    fireEvent.click(optimizeBatch);
    await waitFor(() => expect(optimizeBatch).toBeEnabled());
    fireEvent.click(optimizeBatch);
    await waitFor(() => expect(optimizeAll).toBeEnabled());
    fireEvent.click(optimizeAll);
    const requests = vi.mocked(tripsApi.runAutomaticOptimization).mock.calls.map(([payload]) => payload);
    expect(requests).toHaveLength(3);
    const [batch, retry, all] = requests;
    if (typeof batch !== 'object' || typeof all !== 'object') throw new Error('Missing dispatch payload');
    expect(batch).toMatchObject({ branchId: 'branch-dad', rollingDispatch: true, reoptimizeRemaining: true });
    expect(retry).toEqual(batch);
    expect(all).toMatchObject({ branchId: 'branch-dad', reoptimizeRemaining: true });
    expect(all).not.toHaveProperty('rollingDispatch');
    expect(all.idempotencyKey).not.toBe(batch.idempotencyKey);
    expect(await screen.findByText(/Phương án mới gồm 3 đơn đã có lịch và 1 đơn chờ/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Thay lịch chưa phát hành/ })).toBeEnabled();
  }, 45_000);

  it('uses the same road waypoint for the pickup marker and the cargo arrival', async () => {
    const job = makeJob();
    const route = job.result!.routes[0];
    route.route_geometry = {
      type: 'LineString', coordinates: [[108.2, 16.05], [108.21, 16.06], [108.22, 16.06]],
      waypoint_indices: [0, 1, 2],
    };
    route.stops = [{
      sequence: 1, location_id: 'pickup', location_name: 'Kho lấy hàng', stop_type: 'PICKUP',
      longitude: 108.212, latitude: 16.06, arrival_time_sec: 29_000, departure_time_sec: 29_100,
      items_loaded: ['kiện'], items_unloaded: [], current_weight_kg: 10,
    }];
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);
    fireEvent.click(await screen.findByText('Xem trên bản đồ ↑'));
    fireEvent.click(screen.getByText('Mô phỏng xe'));
    expect(screen.getByTestId('mapbox-map')).toHaveAttribute('data-pickups', '[[108.21,16.06]]');
    fireEvent.click(screen.getByText('Trước điểm nhận'));
    expect(screen.getByLabelText('Bước xếp dỡ')).toHaveTextContent('0');
    const arrival = screen.getByText('Tới điểm nhận');
    fireEvent.click(arrival);
    expect(arrival).toHaveAttribute('data-cargo-step-in-frame', '1');
    expect(screen.getByLabelText('Bước xếp dỡ')).toHaveTextContent('1');
  }, 20_000);

  it('shows an actionable warning when a completed job has no result to display', async () => {
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(
      axiosResponse(makeJob({
        result: null,
        error: { code: 'OPTIMIZATION_RESULT_UNAVAILABLE', message: 'Hãy tải lại trang hoặc chạy tối ưu mới.' },
      })),
    );

    render(<App><AutomaticDispatchPage /></App>);

    expect(await screen.findByText('Không tải được phương án tối ưu đã lưu')).toBeInTheDocument();
    expect(screen.getByText('Hãy tải lại trang hoặc chạy tối ưu mới.')).toBeInTheDocument();
    expect(screen.queryByText('Job tối ưu: SUCCEEDED')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Áp dụng phương án #1/ })).toBeDisabled();
  }, 30_000);

  it('matches delivery numbers to pickups without changing the simulated stop sequence', async () => {
    const job = makeJob();
    const route = job.result!.routes[0];
    route.stops = [
      ['A', 'PICKUP'], ['B', 'PICKUP'], ['C', 'PICKUP'], ['D', 'PICKUP'],
      ['A', 'DELIVERY'], ['C', 'DELIVERY'], ['B', 'DELIVERY'], ['D', 'DELIVERY'],
    ].map(([order, type], index) => ({
      sequence: index + 1, order_id: order, allocation_id: order,
      location_id: `stop-${index}`, location_name: `Kho ${index + 1}`,
      stop_type: type === 'PICKUP' ? 'PICKUP' : 'DELIVERY',
      latitude: 16.05 + index * 0.005, longitude: 108.2 + index * 0.005,
      arrival_time_sec: 29_000 + index * 300, departure_time_sec: 29_100 + index * 300,
      items_loaded: type === 'PICKUP' ? [`package-${order}`] : [],
      items_unloaded: type === 'DELIVERY' ? [`package-${order}`] : [],
      current_weight_kg: 10,
    }));
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);
    fireEvent.click(await screen.findByText('Xem trên bản đồ ↑'));

    expect(screen.getByTestId('mapbox-map')).toHaveAttribute(
      'data-stop-labels', '[[1,"1"],[2,"2"],[3,"3"],[4,"4"],[5,"1"],[6,"3"],[7,"2"],[8,"4"]]',
    );
    expect(screen.getByRole('button', { name: /Nhận hàng 1 tại Kho 1/ })).toHaveClass('journey-node-pickup');
    const delivery = screen.getByRole('button', { name: /Trả hàng 1 tại Kho 5, điểm dừng 5/ });
    expect(delivery).toHaveClass('journey-node-delivery');
    fireEvent.click(delivery);
    expect(delivery).toHaveAttribute('aria-current', 'step');
    expect(screen.getByLabelText('Bước xếp dỡ')).toHaveTextContent('5');
  }, 30_000);

  it('restores the latest branch job from the server when localStorage is empty', async () => {
    const job = makeJob();
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);

    await waitFor(() => {
      expect(screen.getAllByText(/43C-123\.45/).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('Đã khôi phục từ phiên trước')).not.toBeInTheDocument();
    expect(tripsApi.getLatestAutomaticOptimizationJob).toHaveBeenCalledWith('branch-dad', 'HUB_TO_HUB');
    expect(getAutoDispatchState('branch-dad')?.optimizationJobId).toBe('job-dad-1');
  });

  it('keeps localStorage pointer on transient errors and falls back to the latest job', async () => {
    const job = makeJob();
    saveAutoDispatchState({
      branchId: 'branch-dad',
      optimizationJobId: 'job-dad-1',
      appliedTripCount: null,
      scheduleMode: 'CURRENT_TIME',
      customStartTimeStr: null,
      useCustomTime: false,
      savedAt: '2026-11-20T03:10:46.000Z',
    });
    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockRejectedValue(new Error('Network glitch'));
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockRejectedValue(new Error('Server restarting'));

    render(<App><AutomaticDispatchPage /></App>);

    await waitFor(() => {
      expect(tripsApi.getLatestAutomaticOptimizationJob).toHaveBeenCalledWith('branch-dad', 'HUB_TO_HUB');
    });
    expect(getAutoDispatchState('branch-dad')?.optimizationJobId).toBe('job-dad-1');

    cleanup();
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);
    await waitFor(() => {
      expect(screen.getAllByText(/43C-123\.45/).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('Đã khôi phục từ phiên trước')).not.toBeInTheDocument();
  });

  it('does not resurrect a job after the user dismissed it', async () => {
    const job = makeJob();
    dismissAutoDispatchState('branch-dad', job.createdAt);
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);

    await waitFor(() => {
      expect(tripsApi.getLatestAutomaticOptimizationJob).toHaveBeenCalledWith('branch-dad', 'HUB_TO_HUB');
    });
    expect(screen.queryByText('Đã khôi phục từ phiên trước')).not.toBeInTheDocument();
    expect(screen.queryByText(/43C-123\.45/)).not.toBeInTheDocument();
  });

  it('clears stale localStorage pointer when server reports 404 and no restorable job exists', async () => {
    saveAutoDispatchState({
      branchId: 'branch-dad',
      optimizationJobId: 'deleted-job',
      appliedTripCount: null,
      scheduleMode: 'CURRENT_TIME',
      customStartTimeStr: null,
      useCustomTime: false,
      savedAt: '2026-11-20T03:10:46.000Z',
    });
    const notFound = new AxiosError('Not Found', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 404,
      statusText: 'Not Found',
      headers: {},
      config: { headers: new AxiosHeaders() },
      data: {},
    });
    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockRejectedValue(notFound);
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));

    render(<App><AutomaticDispatchPage /></App>);

    await waitFor(() => {
      expect(tripsApi.getLatestAutomaticOptimizationJob).toHaveBeenCalledWith('branch-dad', 'HUB_TO_HUB');
    });
    expect(getAutoDispatchState('branch-dad')).toBeNull();
  });

  it('displays applied actions when an APPLIED job is restored without localStorage', async () => {
    const job = makeJob({ status: 'APPLIED' });
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);

    await waitFor(() => {
      expect(screen.getByText('Đã áp dụng phương án')).toBeInTheDocument();
    });
    expect(screen.getByText('Mở Bàn điều phối để Phát hành')).toBeInTheDocument();
    const resetBtn = screen.getByText('Bắt đầu đợt điều phối mới');
    expect(resetBtn).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(resetBtn);
    });
    expect(getAutoDispatchState('branch-dad')).toBeNull();
  });

  it('can approve a change after A1 when no new trip is created', async () => {
    const job = makeJob();
    if (!job.result) throw new Error('Missing fixture result');
    job.result = { ...job.result, routes: [], active_trip_suffixes: {
      plans: [{ tripNumber: 'CHUYEN-A', anchorAddress: 'Điểm A1', deliveryStopCount: 3, savedDistanceKm: 2.1 }],
      unavailableCount: 0,
    } };
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    vi.mocked(tripsApi.applyAutomaticOptimization).mockResolvedValue(axiosResponse({
      jobId: job.id, status: 'APPLIED', appliedAt: '2026-11-20T03:10:45.870Z', trips: [], pendingActiveTripCount: 1,
    }));

    render(<App><AutomaticDispatchPage /></App>);
    expect(await screen.findByText(/CHUYEN-A · sau Điểm A1/)).toBeInTheDocument();
    const approve = await screen.findByRole('button', { name: /Áp dụng phương án #1/ });
    expect(approve).toBeEnabled();
    fireEvent.click(approve);
    expect(tripsApi.applyAutomaticOptimization).toHaveBeenCalledExactlyOnceWith(job.id, 1, undefined);
    expect(await screen.findByText('Đã duyệt phương án sau điểm hiện tại')).toBeInTheDocument();
    expect(screen.queryByText('Mở Bàn điều phối để Phát hành')).toBeNull();
  });

  it('omits earliestDepartureAt tag when restoring a CURRENT_TIME job', async () => {
    const job = makeJob({
      scheduleMode: 'CURRENT_TIME',
      earliestDepartureAt: '2026-11-21T02:22:00.000Z',
    });
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);

    expect(await screen.findByLabelText('Ngày, giờ bắt đầu tối ưu')).toBeInTheDocument();
    expect(screen.queryByText(/Xuất phát sớm nhất lúc/)).not.toBeInTheDocument();
    expect(screen.queryByText('Giờ hiện tại (hôm nay)')).not.toBeInTheDocument();
    expect(screen.queryByText('Ngày tiếp theo (ca mai)')).not.toBeInTheDocument();
  });
});
