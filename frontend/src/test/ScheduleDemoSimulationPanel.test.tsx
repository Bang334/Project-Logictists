import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapboxApi } from '../api/client';
import { fetchRealRoad } from '../utils/scheduleDemoMap';
import ScheduleDemoSimulationPanel from '../components/ScheduleDemoSimulationPanel';
import DriverScheduleCompareModal from '../components/DriverScheduleCompareModal';
import type { ScheduleDemoResult } from '../types/scheduleDemo';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    mapboxApi: {
      ...actual.mapboxApi,
      getDrivingRouteThrough: vi.fn(),
    },
  };
});

vi.mock('../components/MapboxMap', () => ({
  MAP_ROUTE_COLORS: ['#2563eb', '#059669', '#d97706'],
  default: ({
    markers,
    routeGeometry,
    loading,
    enableSimulation,
    completedStopSequence,
    onSimulationProgress,
    onMarkerClick,
  }: {
    markers?: Array<{ id: string; type: string; routeIndex?: number; sequence?: number }>;
    routeGeometry?: { features?: unknown[] };
    loading?: boolean;
    enableSimulation?: boolean;
    completedStopSequence?: number;
    onSimulationProgress?: (
      progress: number,
      coord: [number, number],
      speed: number,
      km: number,
      source: 'animation',
    ) => void;
    onMarkerClick?: (marker: { id: string; type: string; routeIndex?: number; sequence?: number }) => void;
  }) => (
    <div
      data-testid="mock-mapbox"
      data-markers={markers?.length ?? 0}
      data-features={routeGeometry?.features?.length ?? 0}
      data-loading={String(Boolean(loading))}
      data-simulating={String(Boolean(enableSimulation))}
      data-completed-step={completedStopSequence ?? 0}
    >
      {enableSimulation && (
        <button
          type="button"
          onClick={() => onSimulationProgress?.(1, [106, 20], 0, 500, 'animation')}
        >
          Chạy tới cuối tuyến
        </button>
      )}
      {markers
        ?.filter(m => m.type !== 'DEPOT')
        .map(m => (
          <button key={m.id} type="button" onClick={() => onMarkerClick?.(m)}>
            Mốc #{m.sequence ?? 0} ({m.id})
          </button>
        ))}
    </div>
  ),
}));

vi.mock('../components/FloorPackingVisualizer', () => ({
  default: ({
    selectedStepIndex,
    route,
    onStepChange,
    isSimulating,
  }: {
    selectedStepIndex?: number;
    route?: { plate_number?: string };
    onStepChange?: (step: number) => void;
    isSimulating?: boolean;
  }) => (
    <div
      data-testid="mock-floor-packing"
      data-plate={route?.plate_number ?? ''}
      data-sim={String(Boolean(isSimulating))}
    >
      <output>3D xe {route?.plate_number} bước {selectedStepIndex ?? 0}</output>
      <button type="button" onClick={() => onStepChange?.((selectedStepIndex ?? 0) + 1)}>
        Bước 3D kế tiếp
      </button>
    </div>
  ),
}));

function makeSpatialResult(): ScheduleDemoResult {
  const mkSteps = (orderCode: string) => [
    {
      step_index: 1,
      stop_id: `${orderCode}-pickup`,
      stop_type: 'PICKUP' as const,
      action_description: `Lấy ${orderCode}`,
      placed_items: [],
      current_weight_kg: 100,
      current_occupied_area_cm2: 4000,
      floor_area_cm2: 144_000,
      weight_utilization_percent: 10,
      area_utilization_percent: 3,
      is_valid: true,
    },
    {
      step_index: 2,
      stop_id: `${orderCode}-delivery`,
      stop_type: 'DELIVERY' as const,
      action_description: `Giao ${orderCode}`,
      placed_items: [],
      current_weight_kg: 0,
      current_occupied_area_cm2: 0,
      floor_area_cm2: 144_000,
      weight_utilization_percent: 0,
      area_utilization_percent: 0,
      is_valid: true,
    },
  ];

  return {
    day: 1,
    snapshot_id: 'snap-1',
    dataset_name: 'rolling_500_20_30.json',
    package_count: 4,
    replan_candidate_count: 0,
    drivers: [
      { id: 'd1', name: 'Nguyễn Văn An' },
      { id: 'd2', name: 'Trần Văn Bình' },
    ],
    catalog: [],
    orders: [
      {
        id: 'o1',
        code: 'DH-001',
        destination: 'Kho Hải Phòng',
        window_start_sec: 28800,
        window_end_sec: 60000,
        is_new: false,
        package_count: 2,
      },
      {
        id: 'o2',
        code: 'DH-002',
        destination: 'Kho Bắc Ninh',
        window_start_sec: 30000,
        window_end_sec: 62000,
        is_new: false,
        package_count: 2,
      },
    ],
    plan: {
      shifts: [
        {
          id: 'shift-1',
          driver_id: 'd1',
          vehicle_plate: '29H-111.11',
          depot_name: 'Kho Hà Nội',
          depot_latitude: 21.0285,
          depot_longitude: 105.8542,
          start_sec: 28800,
          end_sec: 43200,
          total_distance_meters: 120_000,
          cost_vnd: 1_500_000,
          locked: false,
          onboard_count: 0,
          deliveries: [{ order_id: 'o1', at_sec: 36000, finished_sec: 36600, package_count: 2 }],
          stops: [
            {
              stop_type: 'PICKUP',
              order_id: 'o1',
              location_name: 'Kho Long Biên',
              at_sec: 30000,
              finished_sec: 30600,
              package_count: 2,
              latitude: 21.045,
              longitude: 105.89,
            },
            {
              stop_type: 'DELIVERY',
              order_id: 'o1',
              location_name: 'Kho Hải Phòng',
              at_sec: 36000,
              finished_sec: 36600,
              package_count: 2,
              latitude: 20.8449,
              longitude: 106.6881,
            },
          ],
          packing: {
            length_cm: 600,
            width_cm: 240,
            height_cm: 220,
            max_top_load_percent: 30,
            steps: mkSteps('o1'),
          },
        },
        {
          id: 'shift-2',
          driver_id: 'd2',
          vehicle_plate: '51D-222.22',
          depot_name: 'Kho Hà Nội',
          depot_latitude: 21.0285,
          depot_longitude: 105.8542,
          start_sec: 29400,
          end_sec: 45000,
          total_distance_meters: 65_000,
          cost_vnd: 900_000,
          locked: false,
          onboard_count: 0,
          deliveries: [{ order_id: 'o2', at_sec: 38000, finished_sec: 38600, package_count: 2 }],
          stops: [
            {
              stop_type: 'PICKUP',
              order_id: 'o2',
              location_name: 'Kho Đông Anh',
              at_sec: 31000,
              finished_sec: 31600,
              package_count: 2,
              latitude: 21.14,
              longitude: 105.84,
            },
            {
              stop_type: 'DELIVERY',
              order_id: 'o2',
              location_name: 'Kho Bắc Ninh',
              at_sec: 38000,
              finished_sec: 38600,
              package_count: 2,
              latitude: 21.1861,
              longitude: 106.0763,
            },
          ],
          packing: {
            length_cm: 420,
            width_cm: 200,
            height_cm: 190,
            max_top_load_percent: 30,
            steps: mkSteps('o2'),
          },
        },
      ],
    },
    completed_order_ids: ['o1', 'o2'],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('ScheduleDemoSimulationPanel', () => {
  it('loads Valhalla road for default shift, syncs playback with 3D steps, and allows switching to fleet overview', async () => {
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockResolvedValue({
      coordinates: [
        [105.8542, 21.0285],
        [105.89, 21.045],
        [106.6881, 20.8449],
      ],
      distanceMeters: 120_000,
      durationSeconds: 7200,
    });

    const result = makeSpatialResult();
    render(
      <ScheduleDemoSimulationPanel
        activeResult={result}
        drivers={result.drivers}
        orders={new Map(result.orders.map(o => [o.id, o]))}
      />,
    );

    expect(screen.getByText('3D xe 29H-111.11 bước 0')).toBeInTheDocument();
    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('mock-mapbox')).toHaveAttribute('data-loading', 'false'));

    const playBtn = screen.getByRole('button', { name: /Mô phỏng xe/i });
    expect(playBtn).not.toBeDisabled();
    fireEvent.click(playBtn);

    fireEvent.click(await screen.findByRole('button', { name: 'Chạy tới cuối tuyến' }));
    expect(screen.getByText('3D xe 29H-111.11 bước 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Xem tất cả/i }));
    expect(screen.getByText(/Danh sách chuyến có thể mô phỏng \(2\)/)).toBeInTheDocument();
    expect(screen.getByTestId('mock-mapbox')).toHaveAttribute('data-features', '2');

    fireEvent.click(screen.getByRole('button', { name: /51D-222\.22/ }));
    expect(screen.getByText('3D xe 51D-222.22 bước 0')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bước 3D kế tiếp' }));
    expect(screen.getByText('3D xe 51D-222.22 bước 1')).toBeInTheDocument();
  });

  it('shows retry banner when Valhalla routing fails and supports version comparison toggle', async () => {
    vi.mocked(mapboxApi.getDrivingRouteThrough)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        coordinates: [
          [105.8542, 21.0285],
          [105.89, 21.045],
          [106.6881, 20.8449],
        ],
        distanceMeters: 120_000,
        durationSeconds: 7200,
      });

    const before = makeSpatialResult();
    const after: ScheduleDemoResult = {
      ...makeSpatialResult(),
      day: 2,
      snapshot_id: 'snap-2',
      plan: {
        shifts: [makeSpatialResult().plan.shifts[1]],
      },
    };

    render(
      <ScheduleDemoSimulationPanel
        activeResult={after}
        beforeResult={before}
        beforeLabel="Lịch ngày 1"
        afterLabel="Đề xuất ngày 2"
        drivers={after.drivers}
        orders={new Map(after.orders.map(o => [o.id, o]))}
      />,
    );

    expect(
      await screen.findByText(/Không tải được đường bộ từ Valhalla/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();

    expect(screen.getByText('3D xe 51D-222.22 bước 0')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Lịch ngày 1'));
    expect(screen.getByText('3D xe 29H-111.11 bước 0')).toBeInTheDocument();
  });

  it('renders an empty placeholder without calling Valhalla when shifts have no map or 3D data', () => {
    const plain = makeSpatialResult();
    plain.plan.shifts = [
      {
        id: 'plain-1',
        driver_id: 'd1',
        start_sec: 28800,
        end_sec: 36000,
        locked: false,
        onboard_count: 0,
        deliveries: [{ order_id: 'o1', at_sec: 34000, finished_sec: 34600, package_count: 1 }],
      },
    ];

    render(
      <ScheduleDemoSimulationPanel
        activeResult={plain}
        drivers={plain.drivers}
        orders={new Map(plain.orders.map(o => [o.id, o]))}
      />,
    );

    expect(
      screen.getByText(/Lượt demo này chưa có tọa độ tuyến đường hoặc dữ liệu xếp hàng 3D chi tiết/i),
    ).toBeInTheDocument();
    expect(mapboxApi.getDrivingRouteThrough).not.toHaveBeenCalled();
  });

  it('syncs journey stepper clicks and map marker clicks with 3D steps and fullscreen toggle', async () => {
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockResolvedValue({
      coordinates: [
        [105.8542, 21.0285],
        [105.89, 21.045],
        [106.6881, 20.8449],
      ],
      distanceMeters: 120_000,
      durationSeconds: 7200,
    });

    const result = makeSpatialResult();
    render(
      <ScheduleDemoSimulationPanel
        activeResult={result}
        drivers={result.drivers}
        orders={new Map(result.orders.map(o => [o.id, o]))}
      />,
    );

    const stop2Btn = screen.getByRole('button', { name: /Giao hàng DH-001 tại Kho Hải Phòng, điểm dừng 2/i });
    fireEvent.click(stop2Btn);
    expect(screen.getByText('3D xe 29H-111.11 bước 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Xem tất cả/i }));
    fireEvent.click(screen.getByRole('button', { name: /Mốc #1 \(overview-shift-2-stop-0-o2-PICKUP\)/ }));
    expect(screen.getByText('3D xe 51D-222.22 bước 1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mở rộng bản đồ' }));
    expect(screen.getByRole('button', { name: 'Thu nhỏ bản đồ' })).toBeInTheDocument();
  });

  it('opens the exact order on another vehicle and jumps to delivery', async () => {
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockResolvedValue({
      coordinates: [[105.8542, 21.0285], [105.89, 21.045], [106.6881, 20.8449]],
      distanceMeters: 120_000, durationSeconds: 7200,
    });
    const result = makeSpatialResult();
    render(<ScheduleDemoSimulationPanel activeResult={result} drivers={result.drivers}
      orders={new Map(result.orders.map(order => [order.id, order]))} />);
    expect(screen.getByText('3D xe 29H-111.11 bước 0')).toBeInTheDocument();
    const search = screen.getByLabelText('Tìm mã đơn trong phương án');
    fireEvent.change(search, { target: { value: 'dh-002' } });
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 13 });
    expect(await screen.findByText('3D xe 51D-222.22 bước 1')).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Giao · Điểm 2/));
    expect(screen.getByText('3D xe 51D-222.22 bước 2')).toBeInTheDocument();
  });

  it('auto-opens 2-column vehicle playback and 3D inside DriverScheduleCompareModal when autoOpenPlayback is enabled', async () => {
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockResolvedValue({
      coordinates: [
        [105.8542, 21.0285],
        [105.89, 21.045],
        [106.6881, 20.8449],
      ],
      distanceMeters: 120_000,
      durationSeconds: 7200,
    });

    const result = makeSpatialResult();
    render(
      <DriverScheduleCompareModal
        open
        autoOpenPlayback
        onClose={() => {}}
        driverName="Nguyễn Văn An"
        afterShift={result.plan.shifts[0]}
        beforeLabel="Ngày 1"
        afterLabel="Lịch ngày 1"
        orders={new Map(result.orders.map(o => [o.id, o]))}
        checkpointSec={null}
      />,
    );

    expect(screen.getByText('3D xe 29H-111.11 bước 0')).toBeInTheDocument();
    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Đóng mô phỏng' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Chạy tới cuối tuyến' }));
    expect(screen.getByText('3D xe 29H-111.11 bước 2')).toBeInTheDocument();
  });

  it('shows explicit minus/plus order movement breakdown in DriverScheduleCompareModal', () => {
    const mkShift = (id: string, driverId: string, orderIds: string[]) => ({
      id,
      driver_id: driverId,
      vehicle_plate: id,
      start_sec: 28800,
      end_sec: 50000,
      locked: false,
      onboard_count: 0,
      stops: orderIds.map((orderId, idx) => ({
        stop_type: 'DELIVERY' as const,
        order_id: orderId,
        location_name: `Kho ${orderId}`,
        at_sec: 30000 + idx * 1200,
        finished_sec: 30600 + idx * 1200,
        package_count: 1,
      })),
      deliveries: orderIds.map((orderId, idx) => ({
        order_id: orderId,
        at_sec: 30000 + idx * 1200,
        finished_sec: 30600 + idx * 1200,
        package_count: 1,
      })),
    });

    const beforeShift = mkShift('v1', 'd1', ['o1', 'o2', 'o3', 'o4', 'o5']);
    const afterShift = mkShift('v1', 'd1', ['o5', 'n1', 'n2', 'n3']);
    const otherAfterShift = mkShift('v2', 'd2', ['o1', 'o2', 'o3', 'o4']);
    const orderMap = new Map(
      ['o1', 'o2', 'o3', 'o4', 'o5', 'n1', 'n2', 'n3'].map(id => [
        id,
        {
          id,
          code: id.toUpperCase(),
          destination: `Kho ${id}`,
          window_start_sec: 0,
          window_end_sec: 86400,
          is_new: id.startsWith('n'),
          package_count: 1,
        },
      ]),
    );

    render(
      <DriverScheduleCompareModal
        open
        onClose={() => {}}
        driverName="Demo Driver 10"
        beforeShift={beforeShift}
        afterShift={afterShift}
        beforeLabel="Lịch ngày 1"
        afterLabel="Đề xuất ngày 2"
        orders={orderMap}
        checkpointSec={null}
        beforePlan={{ shifts: [beforeShift] }}
        afterPlan={{ shifts: [afterShift, otherAfterShift] }}
      />,
    );

    expect(screen.getByText('5 đơn')).toBeInTheDocument();
    expect(screen.getByText('4 đơn')).toBeInTheDocument();
    expect(screen.getByText('−4 qua xe khác')).toBeInTheDocument();
    expect(screen.getByText('+3 thêm vào')).toBeInTheDocument();
    expect(screen.getByText('Giữ 1 đơn · +3 đơn mới')).toBeInTheDocument();
  });

  it('keeps map in loading state with no crow-flies route until Valhalla road resolves', async () => {
    let resolveRoad: (value: { coordinates: [number, number][]; distanceMeters: number; durationSeconds: number } | null) => void;
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockImplementation(
      () =>
        new Promise(resolve => {
          resolveRoad = resolve;
        }),
    );

    const result = makeSpatialResult();
    render(
      <ScheduleDemoSimulationPanel
        activeResult={result}
        drivers={result.drivers}
        orders={new Map(result.orders.map(o => [o.id, o]))}
      />,
    );

    const mapBefore = screen.getByTestId('mock-mapbox');
    expect(mapBefore).toHaveAttribute('data-loading', 'true');
    expect(mapBefore).toHaveAttribute('data-features', '0');

    resolveRoad!({
      coordinates: [
        [105.8542, 21.0285],
        [105.89, 21.045],
        [106.6881, 20.8449],
      ],
      distanceMeters: 120_000,
      durationSeconds: 7200,
    });

    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();
    const mapAfter = screen.getByTestId('mock-mapbox');
    expect(mapAfter).toHaveAttribute('data-loading', 'false');
    expect(mapAfter).toHaveAttribute('data-features', '1');
  });

  it('reuses cached road geometry when revisiting a shift and fetches >24 waypoints chunks in parallel', async () => {
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockResolvedValue({
      coordinates: [
        [105.8542, 21.0285],
        [105.89, 21.045],
        [106.6881, 20.8449],
      ],
      distanceMeters: 120_000,
      durationSeconds: 7200,
    });

    const result = makeSpatialResult();
    render(
      <ScheduleDemoSimulationPanel
        activeResult={result}
        drivers={result.drivers}
        orders={new Map(result.orders.map(o => [o.id, o]))}
      />,
    );

    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();
    expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Xem tất cả/i }));
    fireEvent.click(screen.getByRole('button', { name: /51D-222\.22/ }));
    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();
    expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: /Xem tất cả/i }));
    fireEvent.click(screen.getByRole('button', { name: /29H-111\.11/ }));
    expect(await screen.findByText('Tuyến đường bộ Valhalla')).toBeInTheDocument();
    expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledTimes(2);

    vi.mocked(mapboxApi.getDrivingRouteThrough).mockClear();
    const resolvers: Array<(value: { coordinates: [number, number][]; distanceMeters: number; durationSeconds: number }) => void> = [];
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockImplementation(
      () =>
        new Promise(resolve => {
          resolvers.push(resolve);
        }),
    );

    const manyWaypoints: Array<[number, number]> = Array.from({ length: 30 }, (_, idx) => [
      105 + idx * 0.05,
      21,
    ]);
    const pending = fetchRealRoad(manyWaypoints, new AbortController().signal);
    expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledTimes(2);

    resolvers[0]({
      coordinates: manyWaypoints.slice(0, 24),
      distanceMeters: 1000,
      durationSeconds: 60,
    });
    resolvers[1]({
      coordinates: manyWaypoints.slice(23),
      distanceMeters: 500,
      durationSeconds: 30,
    });
    await expect(pending).resolves.toEqual({
      coordinates: manyWaypoints,
      distanceMeters: 1500,
    });
  });
});
