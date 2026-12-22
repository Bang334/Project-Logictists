import { App } from 'antd';
import { AxiosError, AxiosHeaders } from 'axios';
import dayjs from 'dayjs';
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
    settingsApi: { ...original.settingsApi, getEffective: vi.fn().mockRejectedValue(new Error('skip')) },
    tripsApi: {
      ...original.tripsApi,
      getAutomaticOptimizationJob: vi.fn(),
      getLatestAutomaticOptimizationJob: vi.fn(),
      getAutomaticOptimizationCandidate: vi.fn(),
      cancelAutomaticOptimization: vi.fn(),
      applyAutomaticOptimization: vi.fn(),
      openRollingScheduleDemo: vi.fn(),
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
  default: ({ source, userId, initialDatasetId, continuation }: { source: string; userId: string; initialDatasetId?: string; continuation?: { days: unknown[] } }) => (
    <><p>Demo {source} {initialDatasetId ?? 'default'} của {userId}</p>{continuation && <p>{continuation.days.length} ngày từ phương án thật</p>}</>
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
  it('opens day two from the current plan without running optimization and keeps the live plan intact', async () => {
    const job = makeJob();
    job.result!.rolling_dispatch = {
      readyOrderCount: 10, estimatedOrderCount: 2, candidateOrderCount: 4,
      scheduledOrderCount: 1, outsideCandidateCount: 6, deferredOrders: [], deferredLatePenaltyEstimateVnd: 0,
    };
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    vi.mocked(tripsApi.openRollingScheduleDemo).mockResolvedValue({
      day: 1, snapshot_id: 'current-plan-day-1', dataset_name: 'Phương án hiện tại',
      package_count: 2, replan_candidate_count: 0, drivers: [], catalog: [], orders: [],
      plan: { shifts: [] }, completed_order_ids: [],
    });
    render(<App><AutomaticDispatchPage /></App>);

    const apply = await screen.findByText('Áp dụng');
    expect(apply.closest('button')).toBeEnabled();
    expect(screen.queryByText('Xem demo lịch tài xế')).toBeNull();
    expect(screen.queryByText('Tối ưu theo đợt')).toBeNull();
    expect(await screen.findByTestId('mapbox-map')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Demo tối ưu ngày 2'));
    expect(await screen.findByText('1 ngày từ phương án thật')).toBeInTheDocument();
    expect(tripsApi.openRollingScheduleDemo).toHaveBeenCalledWith(job.id, 1, expect.any(AbortSignal));
    expect(tripsApi.runAutomaticOptimization).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Quay lại điều phối'));

    const scopeSelect = screen.getByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' });
    fireEvent.mouseDown(scopeSelect);
    fireEvent.click(await screen.findByText('Bộ demo cuốn chiếu 500 đơn · 20 kho (30 xe/tài xế)'));
    expect(await screen.findByText('Demo file rolling_500_20_30 của admin-1')).toBeInTheDocument();
    expect(tripsApi.runAutomaticOptimization).not.toHaveBeenCalled();

    const demoScopeSelect = screen.getByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' });
    fireEvent.mouseDown(demoScopeSelect);
    fireEvent.click(await screen.findByText('BRANCH-DAD · Kho Vận Miền Trung - Chi nhánh Đà Nẵng'));

    expect((await screen.findByText('Áp dụng')).closest('button')).toBeEnabled();
    expect(screen.getByText('Demo tối ưu ngày 2').closest('button')).toBeInTheDocument();
    expect(tripsApi.applyAutomaticOptimization).not.toHaveBeenCalled();
  });

  it('opens lk200 in the rolling file demo without running operational dispatch', async () => {
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    render(<App><AutomaticDispatchPage /></App>);
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' }));
    fireEvent.click(await screen.findByText('Bộ liên kho 200 đơn · 38 kho · 24 xe và 24 tài xế'));
    expect(await screen.findByText('Demo file lk200 của admin-1')).toBeInTheDocument();
    expect(tripsApi.runAutomaticOptimization).not.toHaveBeenCalled();
  });

  it('opens the new rolling 500-order 20-warehouse 30-crew dataset from the scope dropdown without touching operational data', async () => {
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    render(<App><AutomaticDispatchPage /></App>);

    const scopeSelect = await screen.findByRole('combobox', { name: 'Chọn chi nhánh điều phối tự động' });
    fireEvent.mouseDown(scopeSelect);
    fireEvent.click(await screen.findByText('Bộ demo cuốn chiếu 500 đơn · 20 kho (30 xe/tài xế)'));
    expect(await screen.findByText('Demo file rolling_500_20_30 của admin-1')).toBeInTheDocument();
  });

  it('requests the automatic dispatch preview for the selected branch', async () => {
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    render(<App><AutomaticDispatchPage /></App>);
    await waitFor(() => expect(ordersApi.getAvailableForDispatch).toHaveBeenCalledWith('branch-dad', 'HUB_TO_HUB', 'AUTOMATIC', { limit: 2000 }));
  });

  it('keeps ready orders and packages visible while optimization runs and switches to the final plan', async () => {
    const completed = makeJob();
    const pending = makeJob({
      status: 'PENDING', progress: null, result: null, candidates: [], completedAt: null,
    });
    const running: AutomaticOptimizationResponseUI = {
      ...pending,
      status: 'RUNNING',
      progress: { stage: 'SEARCHING_SOLUTIONS', updatedAt: null, details: { phase: 'ALNS' } },
    };
    vi.mocked(ordersApi.getAvailableForDispatch).mockResolvedValueOnce(axiosResponse([{
      id: 'preview-order', orderNumber: 'ORDER-PREVIEW', branchId: 'branch-dad',
      totalWeightKg: 1, totalVolumeM3: 0.001, totalPackages: 1, stops: [],
      packages: [{ id: 'preview-package', packageCode: 'PKG-PREVIEW', lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }],
    }]));
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    vi.mocked(tripsApi.runAutomaticOptimization).mockResolvedValueOnce(axiosResponse(pending));
    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockResolvedValue(axiosResponse(running));

    render(<App><AutomaticDispatchPage /></App>);
    await screen.findByText('ORDER-PREVIEW');
    const run = screen.getByRole('button', { name: 'Tối ưu theo đợt' });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);

    await screen.findByText('Đang chờ xử lý');
    expect(screen.getByText('ORDER-PREVIEW')).toBeVisible();
    await screen.findByText('ALNS · Cải thiện phương án');
    const requests = vi.mocked(ordersApi.getAvailableForDispatch).mock.calls.length;
    fireEvent.focus(window);
    fireEvent.focus(window);
    expect(ordersApi.getAvailableForDispatch).toHaveBeenCalledTimes(requests);
    const row = screen.getByRole('row', { name: /ORDER-PREVIEW/ });
    fireEvent.click(within(row).getByRole('button', { name: /expand row/i }));
    expect(screen.getByText('PKG-PREVIEW')).toBeVisible();

    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockResolvedValue(axiosResponse(completed));
    expect(await screen.findByText('Chi tiết chi phí phương án tốt nhất', {}, { timeout: 15_000 })).toBeVisible();
    expect(screen.queryByText('ORDER-PREVIEW')).not.toBeInTheDocument();
    await waitFor(() => expect(ordersApi.getAvailableForDispatch).toHaveBeenCalledTimes(requests + 1));
  }, 60_000);

  it('submits an Admin optimization for the whole company without a branch filter', async () => {
    scope.branchId = undefined;
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(null));
    vi.mocked(tripsApi.runAutomaticOptimization).mockResolvedValue(axiosResponse(makeJob({
      branchId: 'ALL', status: 'PENDING', result: null, candidates: [], completedAt: null,
    })));

    render(<App><AutomaticDispatchPage /></App>);
    const run = screen.getByRole('button', { name: 'Tối ưu tất cả' });
    await waitFor(() => expect(run).toBeEnabled());
    expect(ordersApi.getAvailableForDispatch).toHaveBeenCalledWith('ALL', 'HUB_TO_HUB', 'AUTOMATIC', { limit: 2000 });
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
    expect(screen.getByText('Chi tiết chi phí phương án tốt nhất')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Phương án #1' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Phương án #2' })).not.toBeInTheDocument();
    expect(screen.queryByText('So sánh phương án điều phối')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Áp dụng$/ })).toBeEnabled();
    expect(tripsApi.getAutomaticOptimizationCandidate).not.toHaveBeenCalled();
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
    const cancel = await screen.findByRole('button', { name: 'Hủy tối ưu' });
    expect(screen.queryByText('Xóa phương án')).not.toBeInTheDocument();
    fireEvent.click(cancel);
    await screen.findByText('Chưa hủy được lượt tối ưu. Vui lòng thử lại.');
    expect(getAutoDispatchState('branch-dad')?.optimizationJobId).toBe(running.id);

    await waitFor(() => expect(cancel).toBeEnabled());
    fireEvent.click(cancel);
    expect(await screen.findByText('Đang hủy tối ưu')).toBeInTheDocument();
    expect(cancel).toBeDisabled();
    const optimizeBatch = screen.getByRole('button', { name: 'Tối ưu theo đợt' });
    expect(optimizeBatch).toBeDisabled();
    expect(tripsApi.cancelAutomaticOptimization).toHaveBeenCalledTimes(2);

    vi.mocked(tripsApi.getAutomaticOptimizationJob).mockResolvedValue(axiosResponse({ ...running, status: 'CANCELLED' }));
    const optimizeAll = await screen.findByRole('button', { name: 'Tối ưu tất cả' }, { timeout: 5000 });
    await waitFor(() => expect(optimizeAll).toBeEnabled(), { timeout: 5000 });
    expect(optimizeBatch).toBeEnabled();
    expect(screen.queryByText('Đóng lượt tối ưu')).not.toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: /Áp dụng$/ })).toBeDisabled();
  }, 30_000);

  it('opens the exact order in vehicle playback and preserves the step on a miss', async () => {
    const job = makeJob();
    job.result!.routes[0].stops = (['PICKUP', 'DELIVERY'] as const).map((stop_type, index) => ({
      sequence: index + 1, order_id: 'order-1', stop_type, location_id: String(index),
      location_name: 'Kho ' + index, latitude: 16.05 + index * 0.01, longitude: 108.2 + index * 0.01,
      arrival_time_sec: 29000 + index * 600, departure_time_sec: 29100 + index * 600,
      items_loaded: [], items_unloaded: [], current_weight_kg: 0,
    }));
    vi.mocked(ordersApi.getAvailableForDispatch).mockResolvedValueOnce(axiosResponse([{
      id: 'order-1', orderNumber: 'LK200-001', branchId: 'branch-dad',
      totalWeightKg: 1, totalVolumeM3: 0.001, totalPackages: 1, stops: [], packages: [],
    }]));
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);
    const input = await screen.findByLabelText('Tìm mã đơn trong phương án');
    fireEvent.change(input, { target: { value: ' lk200-001 ' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    fireEvent.keyUp(input, { key: 'Enter', keyCode: 13 });
    expect(await screen.findByLabelText('Bước xếp dỡ')).toHaveTextContent('1');
    fireEvent.click(screen.getByText(/Giao · Điểm 2/));
    expect(screen.getByLabelText('Bước xếp dỡ')).toHaveTextContent('2');
    fireEvent.change(input, { target: { value: 'LK200-00' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    fireEvent.keyUp(input, { key: 'Enter', keyCode: 13 });
    expect(await screen.findByText(/Không tìm thấy mã đơn/)).toBeInTheDocument();
    expect(screen.getByLabelText('Bước xếp dỡ')).toHaveTextContent('2');
  }, 30000);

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

  it('shows the included penalty once and keeps the pre-penalty cost separate', async () => {
    const job = makeJob();
    if (!job.result) throw new Error('Missing fixture');
    job.result.planning_objective = {
      planning_span_days: 6, driver_calendar_salary_vnd: 100000000,
      driver_idle_salary_allocation_vnd: 26883253, operational_late_penalty_vnd: 247340949,
      selection_score_vnd: 564751259, estimated_late_order_count: 164,
      estimated_late_penalty_vnd: 247340949,
    };
    job.result.total_cost_vnd = 290527057;
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);
    expect(await screen.findByText(/164 đơn dự kiến trễ.*đã tính vào điểm xếp hạng/)).toBeInTheDocument();
    expect(screen.queryByText(/không cộng vào tổng/)).not.toBeInTheDocument();
    expect(screen.getByText(/247\.340\.949/)).toBeInTheDocument();
    expect(screen.getAllByText(/317\.410\.310/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/564\.751\.259/).length).toBeGreaterThan(0);
  });

  it('shows forecast lateness separately after restoring a rolling job', async () => {
    const job = makeJob();
    if (!job.result) throw new Error('Missing fixture');
    job.result.planning_objective = {
      planning_span_days: 7, driver_calendar_salary_vnd: 126984417,
      driver_idle_salary_allocation_vnd: 61286103, operational_late_penalty_vnd: 0,
      departure_day_work_sec: 610205, departure_day_driver_count: 15,
      selection_score_vnd: 287131640, estimated_late_order_count: 119, departure_day_deliveries: 25,
      estimated_late_penalty_vnd: 248617914,
    };
    job.result.total_cost_vnd = 225845537;
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);
    expect(await screen.findByText(/Ngày đầu · 15 tài xế · 169 giờ 30 phút/)).toBeInTheDocument();
    expect(await screen.findByText(/Giao xong ngày đầu dự kiến 25 đơn/)).toBeInTheDocument();
    expect(await screen.findByText(/119 đơn dự kiến trễ.*không cộng vào tổng/)).toBeInTheDocument();
    expect(screen.getByText(/248\.617\.914/)).toBeInTheDocument();
    expect(screen.getAllByText(/287\.131\.640/).length).toBeGreaterThan(0);
  });

  it('shows route late penalty once without duplicate reference row when fixed financial penalty is enabled', async () => {
    const job = makeJob();
    if (!job.result) throw new Error('Missing fixture');
    job.result.routes[0].cost = {
      base_fuel_cost_vnd: 230_000_000,
      load_fuel_surcharge_vnd: 8_411_138,
      fuel_cost_vnd: 238_411_138,
      cargo_holding_cost_vnd: 6_199_243,
      late_delivery_penalty_vnd: 1_234_567,
      cargo_distance_ton_km: 1200,
      cargo_time_ton_hours: 30,
      vehicle_fixed_cost_vnd: 4_970_000,
      driver_fixed_salary_allocation_vnd: 72_521_127,
      driver_trip_pay_vnd: 48_381_087,
      total_cost_vnd: 384_532_595,
      overnight_allowance_vnd: 13_650_000,
    };
    job.result.planning_objective = {
      planning_span_days: 4, driver_calendar_salary_vnd: 72_562_524,
      driver_idle_salary_allocation_vnd: 41_397, operational_late_penalty_vnd: 0,
      selection_score_vnd: 384_573_992, estimated_late_order_count: 2,
      estimated_late_penalty_vnd: 1_234_567,
    };
    job.result.total_cost_vnd = 384_532_595;
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    render(<App><AutomaticDispatchPage /></App>);
    const lateRow = await screen.findByText(/2 đơn dự kiến trễ · Phạt giao trễ tính vào chuyến/);
    expect(lateRow).toBeInTheDocument();
    expect(screen.queryByText(/không cộng vào tổng/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/1\.234\.567/).length).toBeGreaterThan(0);
  });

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

  it('keeps reset available without a publish link when an APPLIED job is restored', async () => {
    const job = makeJob({ status: 'APPLIED' });
    const onNavigate = vi.fn();
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage onNavigate={onNavigate} /></App>);

    await waitFor(() => {
      expect(screen.getByText('Đã áp dụng phương án')).toBeInTheDocument();
    });
    expect(screen.queryByText('Mở trang Phát hành chuyến')).not.toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalledWith('dispatch-publish');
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
    const approve = await screen.findByRole('button', { name: /Áp dụng$/ });
    expect(approve).toBeEnabled();
    fireEvent.click(approve);
    expect(tripsApi.applyAutomaticOptimization).toHaveBeenCalledExactlyOnceWith(job.id, 1, undefined);
    expect(await screen.findByText('Đã duyệt phương án sau điểm hiện tại')).toBeInTheDocument();
    expect(screen.queryByText('Mở trang Phát hành chuyến')).toBeNull();
  });

  it('uses 06:00 tomorrow for a new request without reusing the restored departure time', async () => {
    const job = makeJob({
      scheduleMode: 'CURRENT_TIME',
      earliestDepartureAt: '2026-11-21T02:22:00.000Z',
    });
    vi.mocked(tripsApi.getLatestAutomaticOptimizationJob).mockResolvedValue(axiosResponse(job));
    vi.mocked(tripsApi.runAutomaticOptimization).mockResolvedValue(axiosResponse(job));

    render(<App><AutomaticDispatchPage /></App>);

    await waitFor(() => expect(tripsApi.getLatestAutomaticOptimizationJob).toHaveBeenCalled());
    const tomorrow = dayjs().tz('Asia/Ho_Chi_Minh').add(1, 'day').startOf('day').hour(6);
    expect(screen.getByLabelText('Ngày, giờ khởi hành yêu cầu')).toHaveValue(tomorrow.format('DD/MM/YYYY HH:mm'));
    const run = screen.getByRole('button', { name: 'Tối ưu theo đợt' });
    await waitFor(() => expect(run).toBeEnabled());
    expect(screen.queryByText(/Múi giờ lập kế hoạch/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Mốc sớm nhất của phương án đang xem/)).not.toBeInTheDocument();
    fireEvent.click(run);
    await waitFor(() => expect(tripsApi.runAutomaticOptimization).toHaveBeenCalledWith(expect.objectContaining({
      customStartTime: tomorrow.toISOString(), rollingDispatch: true,
    })));
  });
});
