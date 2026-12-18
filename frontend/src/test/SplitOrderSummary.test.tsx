import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { DispatchPlanCostTable } from '../components/DispatchPlanCostTable';
import { OrderDeliverySchedule } from '../components/OrderDeliverySchedule';
import { SplitOrderSummaryCard } from '../components/SplitOrderSummaryCard';
import type { MapMarker } from '../components/MapboxMap';
import type { FleetOptimizationResultUI, OptimizedRouteUI, OptimizedStopUI } from '../types';
import { buildSplitOrderSummaries } from '../utils/splitOrderSummary';

vi.mock('../api/client', async (importOriginal) => {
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
  default: ({ markers = [] }: { markers?: MapMarker[] }) => (
    <output aria-label="Hình tuyến đơn hàng">
      {markers.map((marker) => marker.title).join(' | ')}
    </output>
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
});

afterEach(() => {
  cleanup();
});

function makeStop(
  orderId: string,
  allocationId: string,
  locationName: string,
  stopType: 'PICKUP' | 'DELIVERY',
  arrivalSec: number,
  departureSec: number,
  sequence: number,
  packageIds: string[],
  hubLocationId?: string,
): OptimizedStopUI {
  return {
    sequence,
    order_id: orderId,
    allocation_id: allocationId,
    location_id: hubLocationId || locationName,
    location_name: locationName,
    hub_location_id: hubLocationId,
    longitude: 105.8 + sequence * 0.05,
    latitude: 21.0 + sequence * 0.05,
    stop_type: stopType,
    arrival_time_sec: arrivalSec,
    departure_time_sec: departureSec,
    items_loaded: stopType === 'PICKUP' ? packageIds : [],
    items_unloaded: stopType === 'DELIVERY' ? packageIds : [],
    current_weight_kg: stopType === 'PICKUP' ? packageIds.length * 1000 : 0,
  };
}

function makeRoute(
  plateNumber: string,
  driverName: string,
  serviceDayIndex: number,
  stops: OptimizedStopUI[],
): OptimizedRouteUI {
  return {
    route_id: `route-${plateNumber}`,
    vehicle_id: `veh-${plateNumber}`,
    plate_number: plateNumber,
    driver_id: `drv-${plateNumber}`,
    driver_name: driverName,
    start_time_sec: stops[0]?.arrival_time_sec ?? 0,
    end_time_sec: stops[stops.length - 1]?.departure_time_sec ?? 0,
    service_day_index: serviceDayIndex,
    vehicle_length_cm: 600,
    vehicle_width_cm: 220,
    total_distance_km: 120,
    total_duration_minutes: 180,
    stops,
    spatial_validation: { is_valid: true, step_states: [], max_area_cm2: 0, max_weight_kg: 0 },
  };
}

it('trích xuất chính xác các phần đơn tách chuyến, tải trọng, điểm đi/đến và bỏ qua đơn trung chuyển đơn tuyến', () => {
  const part1Pkgs = Array.from({ length: 11 }, (_, idx) => `p-${idx + 1}`);
  const part2Pkgs = Array.from({ length: 9 }, (_, idx) => `p-${idx + 12}`);
  const transferPkgs = ['x-1', 'x-2'];

  const routes: OptimizedRouteUI[] = [
    makeRoute('29C-15T', 'Tài xế Minh', 0, [
      makeStop('ord-big', 'ord-big::split:1', 'Kho Hà Nội', 'PICKUP', 1000, 1200, 1, part1Pkgs),
      makeStop('ord-xfer', 'ord-xfer::transfer:in', 'Kho Hà Nội', 'PICKUP', 1500, 1700, 2, transferPkgs),
      makeStop('ord-xfer', 'ord-xfer::transfer:in', 'Kho Vinh', 'DELIVERY', 8000, 8200, 3, transferPkgs, 'hub-vinh'),
      makeStop('ord-big', 'ord-big::split:1', 'Kho Đà Nẵng', 'DELIVERY', 12000, 12300, 4, part1Pkgs),
    ]),
    makeRoute('29C-10T', 'Tài xế Hùng', 1, [
      makeStop('ord-xfer', 'ord-xfer::transfer:out', 'Kho Vinh', 'PICKUP', 9000, 9200, 1, transferPkgs, 'hub-vinh'),
      makeStop('ord-big', 'ord-big::split:2', 'Kho Hà Nội', 'PICKUP', 90000, 90300, 2, part2Pkgs),
      makeStop('ord-xfer', 'ord-xfer::transfer:out', 'Kho Quy Nhơn', 'DELIVERY', 95000, 95200, 3, transferPkgs),
      makeStop('ord-big', 'ord-big::split:2', 'Kho Đà Nẵng', 'DELIVERY', 102000, 102300, 4, part2Pkgs),
    ]),
  ];

  const summaries = buildSplitOrderSummaries(
    routes,
    [
      {
        id: 'ord-big',
        orderNumber: 'DH-QUA-TAI-20T',
        totalPackages: 20,
        totalWeightKg: 20_000,
        orderedAt: '2026-12-18T00:00:00.000Z',
        packages: [...part1Pkgs, ...part2Pkgs].map((id, idx) => ({
          id,
          packageCode: `KIEN-${idx + 1}`,
          weightG: '1000000',
        })),
        stops: [
          { type: 'PICKUP', warehouseName: 'Kho Hà Nội' },
          { type: 'DELIVERY', warehouseName: 'Kho Đà Nẵng', windowEnd: '2026-12-19T03:00:00.000Z' },
        ],
      },
      {
        id: 'ord-xfer',
        orderNumber: 'DH-HUB-01',
        totalPackages: 2,
        totalWeightKg: 400,
      },
    ],
    [
      {
        order_id: 'ord-xfer',
        package_count: 2,
        package_ids: transferPkgs,
        warehouse_id: 'hub-vinh',
        warehouse_name: 'Kho Vinh',
        inbound_route_id: 'route-29C-15T',
        outbound_route_id: 'route-29C-10T',
        inbound_driver_id: 'drv-29C-15T',
        outbound_driver_id: 'drv-29C-10T',
        inbound_allocation_id: 'ord-xfer::transfer:in',
        outbound_allocation_id: 'ord-xfer::transfer:out',
        received_sec: 8200,
        ready_sec: 8500,
        outbound_pickup_sec: 9000,
        delivered_sec: 95200,
      },
    ],
    {
      planningEpochIso: '2026-12-18T00:00:00.000Z',
      deliveryGraceDays: null,
    },
  );

  // Only ord-big is a split order; ord-xfer is a normal sequential hub handoff.
  expect(summaries).toHaveLength(1);
  const split = summaries[0];
  expect(split.orderNumber).toBe('DH-QUA-TAI-20T');
  expect(split.partCount).toBe(2);
  expect(split.distinctVehicleCount).toBe(2);
  expect(split.totalPackagesPlanned).toBe(20);
  expect(split.totalWeightKg).toBe(20_000);
  expect(split.lateSeconds).toBe(102_300 - 97_200);

  expect(split.parts[0]).toMatchObject({
    partIndex: 1,
    partTotal: 2,
    plateNumber: '29C-15T',
    packageCount: 11,
    packageSharePercent: 55,
    weightKg: 11_000,
    weightEstimated: false,
    pickupLocationName: 'Kho Hà Nội',
    deliveryLocationName: 'Kho Đà Nẵng',
    isFinalDelivery: false,
  });
  expect(split.parts[1]).toMatchObject({
    partIndex: 2,
    partTotal: 2,
    plateNumber: '29C-10T',
    packageCount: 9,
    packageSharePercent: 45,
    weightKg: 9_000,
    weightEstimated: false,
    isFinalDelivery: true,
  });
});

it('hiển thị SplitOrderSummaryCard cho biết tách ra sao, đi đâu và cho phép nhảy tới đúng xe/chặng', () => {
  const part1Pkgs = ['k-1', 'k-2', 'k-3'];
  const part2Pkgs = ['k-4', 'k-5'];
  const routes: OptimizedRouteUI[] = [
    makeRoute('51D-001', 'Tài xế An', 0, [
      makeStop('ord-split', 'ord-split::split:1', 'Kho Thủ Đức', 'PICKUP', 1000, 1100, 1, part1Pkgs),
      makeStop('ord-split', 'ord-split::split:1', 'Bưu cục Cần Thơ', 'DELIVERY', 7000, 7200, 2, part1Pkgs),
    ]),
    makeRoute('51D-002', 'Tài xế Bình', 0, [
      makeStop('ord-split', 'ord-split::split:2', 'Kho Thủ Đức', 'PICKUP', 2000, 2100, 1, part2Pkgs),
      makeStop('ord-split', 'ord-split::split:2', 'Bưu cục Cần Thơ', 'DELIVERY', 11000, 11200, 2, part2Pkgs),
    ]),
  ];
  const summaries = buildSplitOrderSummaries(routes, [
    { id: 'ord-split', orderNumber: 'DH-SPLIT-5K', totalPackages: 5, totalWeightKg: 5000 },
  ]);
  const onSelectRoute = vi.fn();

  render(
    <SplitOrderSummaryCard
      splitOrders={summaries}
      planningEpochIso="2026-12-18T00:00:00.000Z"
      totalSplitFeeVnd={50_000}
      onSelectRoute={onSelectRoute}
    />,
  );

  expect(screen.getByText('Chi tiết đơn hàng tách chuyến (Chia xe / tách phần)')).toBeInTheDocument();
  expect(screen.getByText(/Phí tách đơn: 50\.000/)).toBeInTheDocument();
  expect(screen.getByText('DH-SPLIT-5K')).toBeInTheDocument();
  expect(screen.getByText('Phần 1/2')).toBeInTheDocument();
  expect(screen.getByText('Phần 2/2')).toBeInTheDocument();
  expect(screen.getAllByText('Giao cuối').length).toBeGreaterThan(0);
  expect(screen.getByText('51D-001')).toBeInTheDocument();
  expect(screen.getByText('51D-002')).toBeInTheDocument();

  const viewDeliveryBtns = screen.getAllByRole('button', { name: 'Xem tuyến giao' });
  fireEvent.click(viewDeliveryBtns[1]);
  expect(onSelectRoute).toHaveBeenCalledWith('route-51D-002', 2);
});

it('OrderDeliverySchedule hiển thị chi tiết từng phần xe cho đơn Tách chuyến', () => {
  const routes: OptimizedRouteUI[] = [
    makeRoute('43C-101', 'Tài xế A', 0, [
      makeStop('ord-1', 'ord-1::split:1', 'Kho ĐN', 'PICKUP', 1000, 1100, 1, ['a1', 'a2']),
      makeStop('ord-1', 'ord-1::split:1', 'Kho Huế', 'DELIVERY', 5000, 5200, 2, ['a1', 'a2']),
    ]),
    makeRoute('43C-102', 'Tài xế B', 0, [
      makeStop('ord-1', 'ord-1::split:2', 'Kho ĐN', 'PICKUP', 1500, 1600, 1, ['a3']),
      makeStop('ord-1', 'ord-1::split:2', 'Kho Huế', 'DELIVERY', 8000, 8200, 2, ['a3']),
    ]),
  ];
  const result: FleetOptimizationResultUI = {
    job_id: 'split-schedule-ui',
    status: 'SUCCESS',
    routes,
    unassigned_orders: [],
    total_distance_km: 240,
    total_duration_minutes: 360,
    total_cost_vnd: 2_500_000,
    diagnostics: [],
  };

  render(
    <OrderDeliverySchedule
      result={result}
      orders={[{ id: 'ord-1', orderNumber: 'DH-TACH-01', totalPackages: 3, totalWeightKg: 3000 }]}
      handoffs={[]}
      planLabel="Phương án #1"
    />,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Lịch giao theo đơn' }));
  const modal = within(screen.getByRole('dialog', { name: /Phương án #1/ }));
  fireEvent.click(modal.getByRole('button', { name: 'Xem lịch DH-TACH-01' }));

  const detail = within(modal.getByRole('region', { name: 'Các chặng của đơn DH-TACH-01' }));
  expect(detail.getByText('Đơn được tách thành 2 phần trên 2 xe')).toBeInTheDocument();
  expect(detail.getAllByText('Phần 1/2').length).toBeGreaterThan(0);
  expect(detail.getAllByText('Phần 2/2').length).toBeGreaterThan(0);
  expect(detail.getAllByText('Giao cuối').length).toBeGreaterThan(0);
});

it('DispatchPlanCostTable hiển thị dòng Phí tách đơn khi có tuyến phát sinh split_fee_vnd', () => {
  const r1 = makeRoute('43C-101', 'Tài xế A', 0, []);
  r1.cost = {
    base_fuel_cost_vnd: 100_000, load_fuel_surcharge_vnd: 0, fuel_cost_vnd: 100_000,
    cargo_holding_cost_vnd: 0, late_delivery_penalty_vnd: 0, cargo_distance_ton_km: 10,
    cargo_time_ton_hours: 1, vehicle_fixed_cost_vnd: 200_000, driver_fixed_salary_allocation_vnd: 0,
    driver_trip_pay_vnd: 50_000, split_fee_vnd: 50_000, total_cost_vnd: 400_000,
  };
  const result: FleetOptimizationResultUI = {
    job_id: 'split-fee-cost-table',
    status: 'SUCCESS',
    routes: [r1],
    unassigned_orders: [],
    total_distance_km: 100,
    total_duration_minutes: 60,
    total_cost_vnd: 400_000,
    diagnostics: [],
  };

  render(<DispatchPlanCostTable result={result} objective={null} />);
  const splitRow = screen.getByText('Phí tách đơn').closest('tr');
  expect(splitRow).not.toBeNull();
  expect(within(splitRow as HTMLElement).getByText(/50\.000/)).toBeInTheDocument();
});


it('keeps optional fees when other trips omit them, but does not invent missing cost records', () => {
  const first = makeRoute('43C-101', 'A', 0, []);
  const second = makeRoute('43C-102', 'B', 0, []);
  const common = {
    base_fuel_cost_vnd: 0, load_fuel_surcharge_vnd: 0, fuel_cost_vnd: 0,
    cargo_holding_cost_vnd: 0, late_delivery_penalty_vnd: 0, cargo_distance_ton_km: 0,
    cargo_time_ton_hours: 0, vehicle_fixed_cost_vnd: 0, driver_fixed_salary_allocation_vnd: 0,
    driver_trip_pay_vnd: 0,
  };
  first.cost = { ...common, split_fee_vnd: 50_000, total_cost_vnd: 50_000 };
  second.cost = { ...common, transfer_fee_vnd: 70_000, total_cost_vnd: 70_000 };
  const result: FleetOptimizationResultUI = {
    job_id: 'mixed-fees', status: 'SUCCESS', routes: [first, second], unassigned_orders: [],
    total_distance_km: 0, total_duration_minutes: 0, total_cost_vnd: 120_000, diagnostics: [],
  };
  const { rerender } = render(<DispatchPlanCostTable result={result} objective={null} />);
  expect(screen.getByText('Phí tách đơn').closest('tr')).toHaveTextContent('50.000');
  expect(screen.getByText('Phí trung chuyển').closest('tr')).toHaveTextContent('70.000');
  rerender(<DispatchPlanCostTable result={{ ...result, routes: [first, { ...second, cost: undefined }] }} objective={null} />);
  expect(screen.queryByText('Phí tách đơn')).toBeNull();
});
