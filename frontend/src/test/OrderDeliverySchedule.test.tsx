import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DispatchScheduleControls } from '../components/DispatchScheduleControls';
import { HubTransferSummaryCard } from '../components/HubTransferSummaryCard';
import type { MapMarker } from '../components/MapboxMap';
import type { FleetOptimizationResultUI, OptimizedRouteUI, OptimizedStopUI } from '../types';

vi.mock('../api/client', async importOriginal => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    mapboxApi: {
      ...actual.mapboxApi,
      getDrivingRouteThrough: vi.fn().mockResolvedValue(null),
    },
  };
});

vi.mock('../components/MapboxMap', () => ({
  default: ({
    markers = [],
    routeGeometry,
  }: {
    markers?: MapMarker[];
    routeGeometry?: { type?: string; features?: Array<{ geometry?: { coordinates?: number[][] } }> };
  }) => (
    <output
      aria-label="Hình tuyến đơn hàng"
      data-feature-count={String(routeGeometry?.features?.length ?? 0)}
      data-coords={JSON.stringify(routeGeometry?.features?.map(f => f.geometry?.coordinates ?? []) ?? [])}
    >
      {markers.map(marker => marker.title).join(' | ')}
    </output>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const stop = (
  order: string,
  allocation: string,
  location: string,
  type: 'PICKUP' | 'DELIVERY',
  seconds: number,
  sequence: number,
  coord: [number, number] = [105 + sequence * 0.1, 21 + sequence * 0.05],
): OptimizedStopUI => ({
  sequence,
  order_id: order,
  allocation_id: allocation,
  location_id: location,
  location_name: location,
  longitude: coord[0],
  latitude: coord[1],
  stop_type: type,
  arrival_time_sec: seconds,
  departure_time_sec: seconds + 60,
  items_loaded: type === 'PICKUP' ? [allocation + '-kiện'] : [],
  items_unloaded: type === 'DELIVERY' ? [allocation + '-kiện'] : [],
  current_weight_kg: type === 'PICKUP' ? 100 : 0,
});

function route(plate: string, stops: OptimizedStopUI[]): OptimizedRouteUI {
  return {
    route_id: plate,
    vehicle_id: plate,
    plate_number: plate,
    driver_id: plate,
    driver_name: `Tài xế ${plate}`,
    start_time_sec: stops[0].arrival_time_sec,
    end_time_sec: stops[stops.length - 1].departure_time_sec,
    service_day_index: 0,
    vehicle_length_cm: 400,
    vehicle_width_cm: 200,
    total_distance_km: 10,
    total_duration_minutes: 60,
    stops,
    spatial_validation: { is_valid: true, step_states: [], max_area_cm2: 0, max_weight_kg: 0 },
  };
}

function setupDomMocks() {
  const getStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => getStyle(element));
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({ matches: false, addListener() {}, removeListener() {} }),
  });
}

it('cho xem đơn trung chuyển, đơn giao thẳng, đơn tách chuyến và hai tài xế bàn giao', () => {
  setupDomMocks();
  const base: FleetOptimizationResultUI = {
    job_id: 'case-60',
    status: 'SUCCESS',
    unassigned_orders: [],
    diagnostics: [],
    total_cost_vnd: 100,
    total_distance_km: 100,
    total_duration_minutes: 120,
    routes: [
      route('GỐC', [
        stop('A01', 'A01', 'Kho A', 'PICKUP', 36000, 1),
        stop('A01', 'A01', 'Khách A', 'DELIVERY', 40000, 2),
      ]),
    ],
  };
  const transferRoutes = [
    route('XE-1', [
      stop('A01', 'in', 'Kho A', 'PICKUP', 36000, 1, [105.8, 21.0]),
      stop('A01', 'in', 'Kho H', 'DELIVERY', 68400, 2, [106.2, 20.5]),
      stop('A03', 'part-1', 'Khách C', 'DELIVERY', 72000, 3, [106.4, 20.4]),
    ]),
    route('XE-2', [
      stop('A01', 'out', 'Kho H', 'PICKUP', 111600, 1, [106.2, 20.5]),
      stop('A01', 'out', 'Khách A', 'DELIVERY', 120540, 2, [106.7, 19.9]),
      stop('A02', 'A02', 'Kho B', 'PICKUP', 122400, 3, [106.8, 19.8]),
      stop('A02', 'A02', 'Khách B', 'DELIVERY', 126000, 4, [106.9, 19.7]),
      stop('A03', 'part-2', 'Khách C', 'DELIVERY', 129600, 5, [106.4, 20.4]),
    ]),
  ];
  render(
    <DispatchScheduleControls
      result={base}
      orders={[]}
      planLabel="Phương án #1"
      transferSchedule={{
        plan: { ...base, routes: transferRoutes },
        handoffs: [
          {
            order_id: 'A01',
            package_ids: ['kiện 1'],
            warehouse_id: 'Kho H',
            inbound_allocation_id: 'in',
            outbound_allocation_id: 'out',
            received_sec: 68460,
            ready_sec: 69600,
            outbound_pickup_sec: 111600,
          },
        ],
      }}
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Lịch giao theo đơn' }));
  const modal = within(screen.getByRole('dialog', { name: /Demo có trung chuyển/ }));
  expect(modal.getByText('3 / 3 đơn')).toBeInTheDocument();
  expect(modal.getAllByText('Trung chuyển').length).toBeGreaterThan(0);
  expect(modal.getByText('Tách chuyến')).toBeInTheDocument();

  fireEvent.click(modal.getByRole('button', { name: 'Xem lịch A01' }));
  const transfer = within(modal.getByRole('region', { name: 'Các chặng của đơn A01' }));
  expect(transfer.getByText('Bàn giao vào kho · Kho H')).toBeInTheDocument();
  expect(transfer.getByText('Nhận hàng tại kho · Kho H')).toBeInTheDocument();
  expect(transfer.getByText(/Sẵn sàng để xe sau nhận lúc Ngày 1 · 19:20/)).toBeInTheDocument();
  expect(transfer.getByText('Giao cho khách · Khách A')).toBeInTheDocument();
  expect(transfer.getByRole('region', { name: 'Bản đồ lộ trình thực tế của đơn hàng' })).toBeInTheDocument();
  expect(transfer.getByLabelText('Hình tuyến đơn hàng')).toHaveTextContent('Lấy hàng · Kho A');
  expect(transfer.getByLabelText('Hình tuyến đơn hàng')).toHaveTextContent('Trung chuyển · Kho H');
  expect(transfer.getByLabelText('Hình tuyến đơn hàng')).toHaveTextContent('Giao hàng · Khách A');
  expect(modal.getAllByText(/Ngày 2 · 09:30/).length).toBeGreaterThan(0);

  fireEvent.change(modal.getByRole('searchbox', { name: 'Tìm mã đơn' }), { target: { value: 'a02' } });
  expect(modal.getByText('1 / 3 đơn')).toBeInTheDocument();
  fireEvent.click(modal.getByRole('button', { name: 'Xem lịch A02' }));
  const direct = within(modal.getByRole('region', { name: 'Các chặng của đơn A02' }));
  expect(direct.getByText('Lấy hàng · Kho B')).toBeInTheDocument();
  expect(direct.getByText('Giao cho khách · Khách B')).toBeInTheDocument();
  fireEvent.click(modal.getByRole('button', { name: 'Close' }));

  fireEvent.click(screen.getByRole('button', { name: /Tổng quan lịch tài xế/ }));
  const timeline = within(screen.getByRole('dialog', { name: /Demo có trung chuyển/ }));
  expect(timeline.getByRole('button', { name: /Trung chuyển · Bàn giao vào kho · XE-1.*A01/ })).toBeInTheDocument();
  expect(timeline.getByRole('button', { name: /Trung chuyển · Nhận hàng tại kho · XE-2.*A01/ })).toBeInTheDocument();
  fireEvent.click(timeline.getByRole('button', { name: 'Close' }));

  fireEvent.click(screen.getByText('Phương án #1', { exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Lịch giao theo đơn' }));
  const baseModal = within(screen.getByRole('dialog', { name: /Phương án #1/ }));
  fireEvent.mouseDown(baseModal.getByRole('combobox', { name: 'Lọc cách giao' }));
  fireEvent.click(screen.getByTitle('Trung chuyển'));
  expect(baseModal.getByText('Phương án đang xem chưa có dữ liệu bàn giao qua kho.')).toBeInTheDocument();
  expect(baseModal.getByText('0 / 1 đơn')).toBeInTheDocument();
}, 45_000);

it('hiển thị Gantt ngày đặt, mốc hạn trễ, mức trễ, bản đồ đường bộ thực tế và các đơn chưa giao', () => {
  setupDomMocks();
  const epochIso = '2026-12-05T01:00:00Z'; // 08:00 05/12/2026 GMT+7
  const roadSlice: [number, number][] = [
    [105.8, 21.0],
    [105.95, 20.95],
    [106.1, 20.9],
  ];
  const planRoute: OptimizedRouteUI = {
    ...route('29H-842.15', [
      stop('ord-late', 'ord-late', 'Kho Hà Nội', 'PICKUP', 3600, 1, [105.8, 21.0]),
      stop('ord-late', 'ord-late', 'Kho Hải Phòng', 'DELIVERY', 28800, 2, [106.1, 20.9]),
    ]),
    route_geometry: {
      type: 'LineString',
      coordinates: [[105.7, 21.05], ...roadSlice],
      waypoint_indices: [0, 1, 3],
    },
  };

  const result: FleetOptimizationResultUI = {
    job_id: 'rolling-job',
    status: 'SUCCESS',
    unassigned_orders: [],
    diagnostics: [],
    total_cost_vnd: 500_000,
    total_distance_km: 120,
    total_duration_minutes: 420,
    routes: [planRoute],
    rolling_dispatch: {
      readyOrderCount: 3,
      estimatedOrderCount: 2,
      candidateOrderCount: 2,
      scheduledOrderCount: 1,
      outsideCandidateCount: 1,
      deferredLatePenaltyEstimateVnd: 0,
      deferredOrders: [
        {
          order_id: 'ord-deferred',
          order_number: 'DEMO-HN-002',
          reason_code: 'DEFERRED_ROLLING_DISPATCH',
          reason_message: 'Chờ đợt điều phối tiếp theo.',
        },
      ],
    },
  };

  const orders = [
    {
      id: 'ord-late',
      orderNumber: 'DEMO-HN-001',
      // Đặt trước planningEpoch 2 ngày -> với graceDays=2, hạn trễ đúng lúc planningEpoch (0s), giao ở 28860s (~8 giờ 1 phút) => Trễ 8 giờ 1 phút
      orderedAt: '2026-12-03T01:00:00Z',
    },
    {
      id: 'ord-deferred',
      orderNumber: 'DEMO-HN-002',
      // Đặt trước 3 ngày -> với graceDays=2, đã quá hạn 1 ngày ngay từ đầu đợt
      orderedAt: '2026-12-02T01:00:00Z',
    },
    {
      id: 'ord-outside',
      orderNumber: 'DEMO-HN-003',
      // Đặt hôm nay -> còn 2 ngày tới hạn, nằm ngoài tập ứng viên
      orderedAt: '2026-12-05T01:00:00Z',
    },
  ];

  render(
    <DispatchScheduleControls
      result={result}
      orders={orders}
      planningEpochIso={epochIso}
      deliveryGraceDays={2}
      planLabel="Phương án #1"
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Lịch giao theo đơn' }));
  const modal = within(screen.getByRole('dialog', { name: /Phương án #1/ }));

  // Hiển thị đủ cả 3 đơn: 1 đã xếp + 1 chờ đợt sau + 1 ngoài đợt xét chưa xếp
  expect(modal.getByText('3 / 3 đơn')).toBeInTheDocument();
  expect(modal.getByText('DEMO-HN-001')).toBeInTheDocument();
  expect(modal.getByText('DEMO-HN-002')).toBeInTheDocument();
  expect(modal.getByText('DEMO-HN-003')).toBeInTheDocument();

  // Hiển thị rõ mức trễ của đơn giao trễ và đơn quá hạn chưa xếp
  expect(modal.getAllByText('Trễ 8 giờ 1 phút').length).toBeGreaterThan(0);
  expect(modal.getAllByText('Quá hạn 1 ngày').length).toBeGreaterThan(0);
  expect(modal.getByText('Chờ đợt sau')).toBeInTheDocument();
  expect(modal.getByText('Chưa xếp lịch')).toBeInTheDocument();

  // Bấm vào nút Xem lịch & Bản đồ -> hiển thị bản đồ thực tế cắt đúng đoạn đường bộ của đơn
  fireEvent.click(modal.getByRole('button', { name: 'Xem lịch DEMO-HN-001' }));
  const detail = within(modal.getByRole('region', { name: 'Các chặng của đơn DEMO-HN-001' }));
  const mapOutput = detail.getByLabelText('Hình tuyến đơn hàng');
  expect(mapOutput).toHaveAttribute('data-feature-count', '1');
  expect(mapOutput).toHaveAttribute('data-coords', JSON.stringify([roadSlice]));
  expect(detail.getByText('Mốc bắt đầu trễ (+2 ngày ân hạn)')).toBeInTheDocument();
  expect(detail.getAllByText('Trễ 8 giờ 1 phút').length).toBeGreaterThan(0);
}, 30_000);

it('hover vào đoạn màu mở popover không chặn chuột (không chớp nháy) và bấm để ghim kèm bản đồ', async () => {
  setupDomMocks();
  vi.useFakeTimers();
  try {
    const planRoute = route('29H-999.01', [
      stop('ord-hover', 'ord-hover', 'Kho A', 'PICKUP', 3600, 1, [105.8, 21.0]),
      stop('ord-hover', 'ord-hover', 'Khách B', 'DELIVERY', 14400, 2, [106.1, 20.9]),
    ]);
    const result: FleetOptimizationResultUI = {
      job_id: 'hover-test',
      status: 'SUCCESS',
      unassigned_orders: [],
      diagnostics: [],
      total_cost_vnd: 200_000,
      total_distance_km: 50,
      total_duration_minutes: 180,
      routes: [planRoute],
    };

    render(
      <DispatchScheduleControls
        result={result}
        orders={[{ id: 'ord-hover', orderNumber: 'ORD-HOVER-01' }]}
        planLabel="Phương án #1"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Lịch giao theo đơn' }));
    const modal = within(screen.getByRole('dialog', { name: /Phương án #1/ }));
    const transitBtn = modal.getByRole('button', { name: /ORD-HOVER-01 · Vận chuyển/ });

    // Hover -> sau 120ms mở popover 2 cột non-blocking (order-schedule-popover-hover) có sẵn bản đồ chặng
    fireEvent.mouseEnter(transitBtn);
    await vi.advanceTimersByTimeAsync(150);
    expect(document.querySelector('.order-schedule-popover-hover')).toBeTruthy();
    expect(document.querySelector('.order-schedule-preview.has-map')).toBeTruthy();
    expect(screen.getByText(/Bấm vào đoạn màu để ghim và thao tác trên bản đồ chặng/)).toBeInTheDocument();
    expect(screen.getByLabelText('Hình tuyến đơn hàng')).toBeInTheDocument();

    // Bấm vào đoạn màu -> ghim popover (order-schedule-popover-pinned), hiện nút đóng và nút mở toàn đơn
    fireEvent.click(transitBtn);
    expect(transitBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.order-schedule-popover-pinned')).toBeTruthy();
    expect(screen.getByLabelText('Hình tuyến đơn hàng')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Đóng chi tiết' }));
    expect(transitBtn).toHaveAttribute('aria-pressed', 'false');
    expect(document.querySelector('.order-schedule-popover-pinned')).toBeFalsy();
  } finally {
    vi.useRealTimers();
  }
}, 30_000);

it('nhận diện trung chuyển Hub trực tiếp từ result.transfer_handoffs và hub_location_id ở luồng chính', () => {
  setupDomMocks();
  const feederStopPick = stop('ord-hub-1', 'ord-hub-1::transfer:in', 'stop-pick-1', 'PICKUP', 36000, 1, [108.11, 16.01]);
  const feederStopHub: OptimizedStopUI = {
    ...stop('ord-hub-1', 'ord-hub-1::transfer:in', 'wh-dad::ord-hub-1::transfer:in', 'DELIVERY', 42000, 2, [108.15, 16.05]),
    location_name: 'Kho Trung Chuyển Đà Nẵng',
    hub_location_id: 'wh-dad',
  };
  const outboundStopHub: OptimizedStopUI = {
    ...stop('ord-hub-1', 'ord-hub-1::transfer:out', 'wh-dad::ord-hub-1::transfer:out', 'PICKUP', 48000, 1, [108.15, 16.05]),
    location_name: 'Kho Trung Chuyển Đà Nẵng',
    hub_location_id: 'wh-dad',
  };
  const outboundStopDeliv = stop('ord-hub-1', 'ord-hub-1::transfer:out', 'stop-deliv-1', 'DELIVERY', 54000, 2, [108.22, 16.09]);

  const branchResult: FleetOptimizationResultUI = {
    job_id: 'branch-xfer-1',
    status: 'SUCCESS',
    unassigned_orders: [],
    diagnostics: [],
    total_cost_vnd: 1_200_000,
    total_distance_km: 80,
    total_duration_minutes: 150,
    routes: [
      route('43C-101', [feederStopPick, feederStopHub]),
      route('43C-202', [outboundStopHub, outboundStopDeliv]),
    ],
    transfer_handoffs: [
      {
        order_id: 'ord-hub-1',
        package_ids: ['pkg-1'],
        package_count: 1,
        warehouse_id: 'wh-dad',
        warehouse_name: 'Kho Trung Chuyển Đà Nẵng',
        inbound_route_id: '43C-101',
        outbound_route_id: '43C-202',
        inbound_vehicle_plate: '43C-101',
        outbound_vehicle_plate: '43C-202',
        inbound_allocation_id: 'ord-hub-1::transfer:in',
        outbound_allocation_id: 'ord-hub-1::transfer:out',
        received_sec: 42060,
        ready_sec: 42960,
        outbound_pickup_sec: 48000,
        delivered_sec: 54060,
        fee_vnd: 120_000,
      },
    ],
  };

  render(
    <>
      <HubTransferSummaryCard
        handoffs={branchResult.transfer_handoffs!}
        routes={branchResult.routes}
        orders={[{ id: 'ord-hub-1', orderNumber: 'DH-HUB-01' }]}
      />
      <DispatchScheduleControls
        result={branchResult}
        orders={[{ id: 'ord-hub-1', orderNumber: 'DH-HUB-01' }]}
        planLabel="Phương án #1"
      />
    </>,
  );

  expect(screen.getByText('Điều phối trung chuyển 2 chặng qua kho Hub')).toBeInTheDocument();
  expect(screen.getByText('DH-HUB-01')).toBeInTheDocument();
  expect(screen.getByText('Kho Trung Chuyển Đà Nẵng')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Lịch giao theo đơn' }));
  const modal = within(screen.getByRole('dialog', { name: /Phương án #1/ }));
  expect(modal.getAllByText('Trung chuyển').length).toBeGreaterThan(0);

  fireEvent.click(modal.getByRole('button', { name: 'Xem lịch DH-HUB-01' }));
  const detail = within(modal.getByRole('region', { name: 'Các chặng của đơn DH-HUB-01' }));
  expect(detail.getByText('Bàn giao vào kho · Kho Trung Chuyển Đà Nẵng')).toBeInTheDocument();
  expect(detail.getByText('Nhận hàng tại kho · Kho Trung Chuyển Đà Nẵng')).toBeInTheDocument();
}, 30_000);

