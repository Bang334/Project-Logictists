import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapboxApi } from '../api/client';
import DriverScheduleCompareModal from '../components/DriverScheduleCompareModal';
import DriverScheduleDemoTimeline from '../components/DriverScheduleDemoTimeline';
import { parseScheduleDemo, type ScheduleDemoResult } from '../types/scheduleDemo';
import { buildShiftMarkers } from '../utils/scheduleDemoMap';
import { formatDayClock } from '../utils/scheduleDemoFormat';
import {
  collectInterTripRestIntervals,
  extractShiftRestIntervals,
  sliceIntervalByDay,
  summarizeShiftRest,
} from '../utils/scheduleDemoRest';

vi.mock('../components/MapboxMap', () => ({
  default: ({ enableSimulation, onSimulationProgress }: {
    enableSimulation?: boolean;
    onSimulationProgress?: (progress: number, coord: [number, number], speed: number, km: number, source: 'animation') => void;
  }) => <div data-testid="mock-mapbox">
    {enableSimulation && <button onClick={() => onSimulationProgress?.(1, [105, 21], 0, 1_000, 'animation')}>
      Kết thúc chạy thử
    </button>}
  </div>,
}));

vi.mock('../components/FloorPackingVisualizer', () => ({
  default: ({ selectedStepIndex }: { selectedStepIndex: number }) => <output>Xếp dỡ bước {selectedStepIndex}</output>,
}));

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    mapboxApi: {
      ...actual.mapboxApi,
      getDrivingRouteThrough: vi.fn().mockResolvedValue(null),
    },
  };
});

afterEach(cleanup);

const DAY = 86_400;

function makeDemoWithRests(): ScheduleDemoResult {
  return {
    day: 1,
    snapshot_id: 'snap-rest-1',
    dataset_name: 'deploy_500_orders.json',
    package_count: 3,
    replan_candidate_count: 0,
    drivers: [{ id: 'd1', name: 'Nguyễn Văn Nghỉ' }],
    catalog: [],
    orders: [
      {
        id: 'ord-1',
        code: 'DH-001',
        destination: 'Kho Đà Nẵng',
        window_start_sec: 28_800,
        window_end_sec: 2 * DAY,
        is_new: false,
        package_count: 2,
      },
      {
        id: 'ord-2',
        code: 'DH-002',
        destination: 'Kho Quảng Nam',
        window_start_sec: DAY + 28_800,
        window_end_sec: 2 * DAY,
        is_new: false,
        package_count: 1,
      },
    ],
    completed_order_ids: [],
    plan: {
      min_inter_trip_rest_sec: 3600,
      shifts: [
        {
          id: 'shift-1',
          driver_id: 'd1',
          vehicle_plate: '43C-100.01',
          depot_name: 'Kho Hà Nội',
          start_sec: 28_800,
          end_sec: DAY + 43_200, // Day 2 12:00
          total_driving_sec: 21_600,
          mandatory_rest_sec: 900 + 28_800,
          total_distance_meters: 240_000,
          cost_vnd: 2_350_000,
          cost_breakdown: {
            base_fuel_cost_vnd: 800_000,
            load_fuel_surcharge_vnd: 100_000,
            cargo_holding_cost_vnd: 0,
            late_delivery_penalty_vnd: 0,
            vehicle_fixed_cost_vnd: 500_000,
            driver_fixed_salary_allocation_vnd: 400_000,
            driver_trip_pay_vnd: 200_000,
            toll_cost_vnd: 0,
            overnight_allowance_vnd: 350_000,
            transfer_fee_vnd: 0,
          },
          rest_breaks: [
            {
              leg_after_sequence: 0,
              reason: 'CONTINUOUS_DRIVING',
              start_time_sec: 43_200, // Day 1 12:00
              end_time_sec: 44_100, // Day 1 12:15
              duration_sec: 900,
            },
            {
              leg_after_sequence: 1,
              reason: 'DAILY_LIMIT',
              start_time_sec: 79_200, // Day 1 22:00
              end_time_sec: DAY + 21_600, // Day 2 06:00
              duration_sec: 28_800,
            },
          ],
          timeline: [
            { type: 'DRIVE', leg_after_sequence: 0, stop_sequence: 1, start_time_sec: 28_800, end_time_sec: 43_200 },
            { type: 'REST_CONTINUOUS', leg_after_sequence: 0, stop_sequence: 1, start_time_sec: 43_200, end_time_sec: 44_100 },
            { type: 'DRIVE', leg_after_sequence: 0, stop_sequence: 1, start_time_sec: 44_100, end_time_sec: 46_800 },
            { type: 'SERVICE', leg_after_sequence: 0, stop_sequence: 1, start_time_sec: 46_800, end_time_sec: 48_600 },
            { type: 'DRIVE', leg_after_sequence: 1, stop_sequence: 2, start_time_sec: 48_600, end_time_sec: 79_200 },
            { type: 'REST_DAILY', leg_after_sequence: 1, stop_sequence: 2, start_time_sec: 79_200, end_time_sec: DAY + 21_600 },
            { type: 'DRIVE', leg_after_sequence: 1, stop_sequence: 2, start_time_sec: DAY + 21_600, end_time_sec: DAY + 36_000 },
            { type: 'SERVICE', leg_after_sequence: 1, stop_sequence: 2, start_time_sec: DAY + 36_000, end_time_sec: DAY + 37_800 },
            { type: 'DRIVE', leg_after_sequence: 2, stop_sequence: null, start_time_sec: DAY + 37_800, end_time_sec: DAY + 43_200 },
          ],
          stops: [
            {
              stop_type: 'PICKUP',
              order_id: 'ord-1',
              location_name: 'Kho Hà Nội',
              at_sec: 46_800,
              finished_sec: 48_600,
              package_count: 2,
            },
            {
              stop_type: 'DELIVERY',
              order_id: 'ord-1',
              location_name: 'Kho Đà Nẵng',
              at_sec: DAY + 36_000,
              finished_sec: DAY + 37_800,
              package_count: 2,
            },
          ],
          deliveries: [{ order_id: 'ord-1', at_sec: DAY + 36_000, finished_sec: DAY + 37_800, package_count: 2 }],
          locked: false,
          onboard_count: 0,
        },
        {
          id: 'shift-2',
          driver_id: 'd1',
          vehicle_plate: '43C-100.01',
          depot_name: 'Kho Hà Nội',
          start_sec: DAY + 50_400, // Day 2 14:00 (2h inter-trip gap after shift-1 ends at 12:00)
          end_sec: DAY + 64_800,
          total_driving_sec: 10_800,
          stops: [
            {
              stop_type: 'PICKUP',
              order_id: 'ord-2',
              location_name: 'Kho Đà Nẵng',
              at_sec: DAY + 52_000,
              finished_sec: DAY + 53_200,
              package_count: 1,
            },
            {
              stop_type: 'DELIVERY',
              order_id: 'ord-2',
              location_name: 'Kho Quảng Nam',
              at_sec: DAY + 59_000,
              finished_sec: DAY + 60_200,
              package_count: 1,
            },
          ],
          deliveries: [{ order_id: 'ord-2', at_sec: DAY + 59_000, finished_sec: DAY + 60_200, package_count: 1 }],
          locked: false,
          onboard_count: 0,
        },
      ],
    },
  };
}

describe('Demo rest visibility end-to-end', () => {
  it('parses and preserves rest_breaks, timeline, mandatory_rest_sec and min_inter_trip_rest_sec', () => {
    const parsed = parseScheduleDemo(makeDemoWithRests());
    expect(parsed.plan.min_inter_trip_rest_sec).toBe(3600);
    expect(parsed.plan.shifts[0].mandatory_rest_sec).toBe(29_700);
    expect(parsed.plan.shifts[0].rest_breaks).toHaveLength(2);
    expect(parsed.plan.shifts[0].timeline).toHaveLength(9);

    const restIntervals = extractShiftRestIntervals(parsed.plan.shifts[0]);
    expect(restIntervals.map((item) => item.title)).toEqual([
      'Nghỉ giữa chặng (lái liên tục)',
      'Nghỉ qua đêm bắt buộc',
    ]);
    const summary = summarizeShiftRest(parsed.plan.shifts[0]);
    expect(summary.totalRestSec).toBe(29_700);
    expect(summary.nightRestCount).toBe(1);
    expect(summary.continuousRestCount).toBe(1);

    const interTrip = collectInterTripRestIntervals(parsed.plan.shifts, 3600);
    expect(interTrip).toHaveLength(1);
    expect(interTrip[0].durationSec).toBe(7200);

    const slices = sliceIntervalByDay(79_200, DAY + 21_600);
    expect(slices).toHaveLength(2);
    expect(slices[0]).toMatchObject({ day: 1, startSec: 79_200, endSec: DAY, isContinuationStart: true, isContinuationEnd: false });
    expect(slices[1]).toMatchObject({ day: 2, startSec: DAY, endSec: DAY + 21_600, isContinuationStart: false, isContinuationEnd: true });
  });

  it('rejects out-of-bounds rest_breaks in parseScheduleDemo', () => {
    const broken = makeDemoWithRests();
    broken.plan.shifts[0].rest_breaks![0].end_time_sec = DAY + 99_999;
    expect(() => parseScheduleDemo(broken)).toThrow('Phương án demo thiếu lịch giao hợp lệ.');
  });

  it('labels both halves on the timeline and map without counting a hub handoff', () => {
    const input = makeDemoWithRests();
    const second = input.plan.shifts[1];
    input.drivers.push({ id: 'd2', name: 'Tài xế hai' });
    second.driver_id = 'd2';
    second.vehicle_plate = '43C-200.02';
    second.deliveries[0].order_id = 'ord-1';
    second.stops = second.stops?.map(stop => ({ ...stop, order_id: 'ord-1', latitude: 16, longitude: 108 }));
    input.orders[0].package_count = 3;
    const data = parseScheduleDemo(input);
    const orders = new Map(data.orders.map(order => [order.id, order]));
    const markers = buildShiftMarkers(data.plan.shifts[1], orders, 1, 'trip', new Set(), '#abc');
    expect(markers.filter(m => m.stopLabel === 'T2/2')).toHaveLength(2);
    render(<DriverScheduleDemoTimeline drivers={data.drivers} orders={orders} primaryPlan={data.plan}
      primaryDay={1} primaryLabel="Ngày 1" focusDay={1} closedThrough={0} emphasizedOrderIds={new Set()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Đơn tách (2 tài xế)' }));
    expect(screen.getByText('Tách DH-001 · 1/2')).toBeInTheDocument();
    expect(screen.getByText('Tách DH-001 · 2/2')).toBeInTheDocument();
    const firstDelivery = input.plan.shifts[0].stops?.[1];
    if (!firstDelivery) throw new Error('Missing delivery');
    firstDelivery.transfer_role = 'HANDOFF_OUT';
    expect(parseScheduleDemo(input).plan.shifts[1].stops?.[1].splitPart).toBeUndefined();
  });

  it('renders continuous, overnight and inter-trip rest clearly in DriverScheduleDemoTimeline', () => {
    const data = parseScheduleDemo(makeDemoWithRests());
    const ordersMap = new Map(data.orders.map((order) => [order.id, order]));

    render(
      <DriverScheduleDemoTimeline
        drivers={data.drivers}
        orders={ordersMap}
        primaryPlan={data.plan}
        primaryDay={1}
        primaryLabel="Lịch ngày 1"
        focusDay={1}
        closedThrough={0}
        emphasizedOrderIds={new Set()}
      />,
    );

    expect(screen.getByText('Nghỉ giữa chặng')).toBeInTheDocument();
    expect(screen.getByText('Nghỉ đêm (22:00–06:00)')).toBeInTheDocument();
    expect(screen.getByText('Nghỉ tối thiểu giữa chuyến')).toBeInTheDocument();
    expect(screen.getByText('Nghỉ đêm (1)')).toBeInTheDocument();
    const rest = screen.getByLabelText('Nghỉ tối thiểu 1 giờ');
    expect(screen.queryByLabelText(/Chờ điều phối/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Chờ \d/)).not.toBeInTheDocument();
    fireEvent.mouseEnter(rest);
    expect(screen.queryByText(/Chờ điều phối/)).not.toBeInTheDocument();
    expect(screen.getByText('Tổng thời gian')).toBeInTheDocument();
    expect(screen.getByText('2 giờ')).toBeInTheDocument();
    fireEvent.mouseLeave(rest);

    fireEvent.click(screen.getByRole('button', { name: /Nguyễn Văn Nghỉ/ }));

    expect(screen.getByText('Giữa hai chuyến')).toBeInTheDocument();
    expect(screen.queryByText(/Chờ điều phối/)).not.toBeInTheDocument();
    expect(screen.getByText('Nghỉ tối thiểu 1 giờ')).toBeInTheDocument();
    expect(screen.getAllByText('Nghỉ qua đêm bắt buộc').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Nghỉ giữa chặng (lái liên tục)')).toBeInTheDocument();
    expect(screen.getByText(/Tiếp tục qua 00:00 sang Ngày 2/)).toBeInTheDocument();
    expect(screen.getByText(/Hoàn tất nghỉ từ Ngày 1/)).toBeInTheDocument();
  });

  it('shows mandatory rests chronologically and rest summary in DriverScheduleCompareModal', () => {
    const data = parseScheduleDemo(makeDemoWithRests());
    const ordersMap = new Map(data.orders.map((order) => [order.id, order]));
    const shift = data.plan.shifts[0];

    render(
      <DriverScheduleCompareModal
        open
        onClose={() => {}}
        driverName="Nguyễn Văn Nghỉ"
        afterShift={shift}
        beforeLabel="Trước"
        afterLabel="Lịch ngày 1"
        orders={ordersMap}
        checkpointSec={null}
      />,
    );

    expect(screen.getByText(/Nghỉ quy định: 8g 15p \(1 nghỉ đêm\)/)).toBeInTheDocument();
    expect(screen.getByText(/2 lần nghỉ \(8g 15p\)/)).toBeInTheDocument();
    expect(screen.getByText('Nghỉ qua đêm bắt buộc')).toBeInTheDocument();
    expect(screen.getByText('Nghỉ giữa chặng (lái liên tục)')).toBeInTheDocument();
  });

  it('splits a daily break starting at 16:15 without counting free time as sleep', () => {
    const shift = parseScheduleDemo(makeDemoWithRests()).plan.shifts[0];
    const start = 16 * 3600 + 15 * 60;
    const duration = DAY + 6 * 3600 - start;
    shift.rest_breaks = shift.rest_breaks?.map(item => item.reason === 'DAILY_LIMIT'
      ? { ...item, start_time_sec: start, duration_sec: duration } : item);
    shift.mandatory_rest_sec = duration + 900;
    const summary = summarizeShiftRest(shift);
    expect(summary.totalWaitSec).toBe(20700);
    expect(summary.totalRestSec).toBe(28800 + 900);
    expect(summary.breaks[1]).toMatchObject({ startSec: 79200, endSec: DAY + 21600 });
  });

  it('splits overnight WAIT into free time and fixed sleep on the timeline and in trip details', () => {
    const fixture = makeDemoWithRests();
    const shift = fixture.plan.shifts[0];
    const waitStart = 17 * 3600 + 59 * 60 + 12;
    const waitEnd = DAY + 7 * 3600;
    shift.rest_breaks = shift.rest_breaks?.slice(0, 1);
    shift.mandatory_rest_sec = 900;
    shift.timeline = shift.timeline?.map(segment => {
      if (segment.type === 'REST_DAILY') {
        return { ...segment, type: 'WAIT', start_time_sec: waitStart, end_time_sec: waitEnd };
      }
      if (segment.end_time_sec === 79_200) return { ...segment, end_time_sec: waitStart };
      if (segment.start_time_sec === DAY + 21_600) return { ...segment, start_time_sec: waitEnd };
      return segment;
    });
    const data = parseScheduleDemo(fixture);
    const { container } = render(
      <DriverScheduleDemoTimeline
        drivers={data.drivers}
        orders={new Map(data.orders.map(order => [order.id, order]))}
        primaryPlan={data.plan}
        primaryDay={1}
        primaryLabel="Lịch ngày 1"
        focusDay={1}
        closedThrough={0}
        emphasizedOrderIds={new Set()}
      />,
    );

    const wait = screen.getByTitle('Giờ rảnh · Ngày 1 · 17:59 – 22:00');
    const trip = wait.closest('button');
    if (!trip) throw new Error('Khoảng chờ phải nằm trên thanh chuyến.');
    fireEvent.mouseEnter(wait);
    expect(screen.getByText(/Tài xế tự sử dụng/)).toBeInTheDocument();
    fireEvent.mouseLeave(wait);
    const night = container.querySelector('.demo-tl-rest-marker.is-daily-rest');
    if (!night) throw new Error('Thiếu nghỉ đêm');
    fireEvent.mouseEnter(night);
    expect(screen.getByText('Ngày 1 · 22:00 → Ngày 2 · 06:00')).toBeInTheDocument();
    fireEvent.mouseLeave(night);
    fireEvent.click(trip);
    expect(screen.getAllByText('Giờ rảnh').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('Ngày 2 · 06:00 – 07:00')).toBeInTheDocument();
    expect(screen.getByText(/2 lần nghỉ \(8g 15p\)/)).toBeInTheDocument();
  });

  it.each([
    ['Về kho xuất phát', 'Kho Hà Nội', 21, 105],
    ['Kết thúc chuyến', 'Kho Huế', 16.5, 107.5],
  ])('shows %s after the final rest and includes it in the road request', (label, name, latitude, longitude) => {
    const demo = makeDemoWithRests();
    const shift = demo.plan.shifts[0];
    shift.depot_name = 'Kho Hà Nội';
    shift.depot_latitude = 21;
    shift.depot_longitude = 105;
    shift.end_location = { name, latitude, longitude };
    Object.assign(shift.stops![1], { latitude: 16, longitude: 108 });
    shift.timeline = undefined;
    shift.rest_breaks = [...(shift.rest_breaks ?? []), {
      reason: 'CONTINUOUS_DRIVING',
      leg_after_sequence: 2,
      start_time_sec: DAY + 37_800,
      end_time_sec: DAY + 38_700,
      duration_sec: 900,
    }];
    const parsed = parseScheduleDemo(demo);

    render(
      <DriverScheduleCompareModal
        open
        onClose={() => {}}
        driverName="Nguyễn Văn Nghỉ"
        afterShift={parsed.plan.shifts[0]}
        beforeLabel="Trước"
        afterLabel="Lịch ngày 1"
        orders={new Map(parsed.orders.map(order => [order.id, order]))}
        checkpointSec={null}
      />,
    );

    const rows = screen.getAllByRole('listitem');
    expect(rows[rows.length - 2]).toHaveTextContent('Nghỉ giữa chặng (lái liên tục)');
    const lastRow = within(rows[rows.length - 1]);
    expect(lastRow.getByText(label)).toBeInTheDocument();
    expect(lastRow.getByText(name)).toBeInTheDocument();
    expect(lastRow.getByText(formatDayClock(shift.end_sec))).toBeInTheDocument();
    expect(mapboxApi.getDrivingRouteThrough).toHaveBeenCalledWith(
      [[105, 21], [108, 16], [longitude, latitude]],
      expect.any(AbortSignal),
    );
  });

  it('plays a route and switches the audited packing view as the truck reaches stops', async () => {
    const demo = makeDemoWithRests();
    const shift = demo.plan.shifts[0];
    shift.depot_latitude = 21;
    shift.depot_longitude = 105;
    Object.assign(shift.stops![0], { latitude: 20, longitude: 106 });
    Object.assign(shift.stops![1], { latitude: 19, longitude: 107 });
    shift.packing = {
      length_cm: 600, width_cm: 240, height_cm: 220,
      steps: shift.stops!.map((stop, index) => ({
        step_index: index + 1, stop_id: stop.order_id, stop_type: stop.stop_type,
        action_description: stop.location_name, placed_items: [], is_valid: true,
        current_weight_kg: 0, current_occupied_area_cm2: 0, floor_area_cm2: 144_000,
        weight_utilization_percent: 0, area_utilization_percent: 0,
      })),
    };
    vi.mocked(mapboxApi.getDrivingRouteThrough).mockResolvedValueOnce({
      coordinates: [[105, 21], [106, 20], [107, 19]], distanceMeters: 300_000, durationSeconds: 18_000,
    });
    const data = parseScheduleDemo(demo);
    render(<DriverScheduleCompareModal open onClose={() => {}} driverName="Nguyễn Văn Nghỉ"
      afterShift={data.plan.shifts[0]} beforeLabel="Ngày 1" afterLabel="Ngày 2"
      checkpointSec={null} orders={new Map(data.orders.map(order => [order.id, order]))} />);

    fireEvent.click(screen.getByText('Mô phỏng xe và 3D · Ngày 2'));
    expect(screen.getByText('Xếp dỡ bước 0')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('Kết thúc chạy thử'));
    expect(screen.getByText('Xếp dỡ bước 2')).toBeInTheDocument();
  });

  it('highlights pickup and delivery markers for a manually entered order code', () => {
    const data = parseScheduleDemo(makeDemoWithRests());
    const { container } = render(
      <DriverScheduleDemoTimeline drivers={data.drivers}
        orders={new Map(data.orders.map(order => [order.id, order]))}
        primaryPlan={data.plan} primaryDay={1} primaryLabel="Lịch ngày 1"
        focusDay={1} closedThrough={0} emphasizedOrderIds={new Set()} />,
    );

    const search = screen.getByRole('textbox', { name: 'Tìm tài xế' });
    fireEvent.change(search, { target: { value: ' dh-001 ' } });
    expect(screen.getByRole('img', { name: 'DH-001 · Lấy hàng' })).toHaveClass('is-order-match');
    expect(screen.getByRole('img', { name: 'DH-001 · Giao hàng' })).toHaveClass('is-order-match');
    expect(container.querySelectorAll('.demo-tl-stop-marker.is-order-match')).toHaveLength(2);
    expect(container.querySelectorAll('.demo-tl-stop-marker:not(.is-order-match)').length).toBeGreaterThan(0);
    fireEvent.change(search, { target: { value: 'Nguyễn' } });
    expect(container.querySelectorAll('.demo-tl-stop-marker.is-order-match')).toHaveLength(0);
  });

  it('hides day-range and stop-count text inside timeline bars while preserving aria-label', () => {
    const data = parseScheduleDemo(makeDemoWithRests());
    const lockedShift = { ...data.plan.shifts[0], locked: true };
    const { container } = render(
      <DriverScheduleDemoTimeline
        drivers={data.drivers}
        orders={new Map(data.orders.map(order => [order.id, order]))}
        primaryPlan={{ ...data.plan, shifts: [lockedShift] }}
        primaryDay={1}
        primaryLabel="Lịch ngày 1"
        focusDay={1}
        closedThrough={0}
        emphasizedOrderIds={new Set()}
      />,
    );

    const bar = container.querySelector('.demo-tl-bar');
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute('aria-label')).toContain('1 lấy, 1 giao');
    const barLabelEl = container.querySelector('.demo-tl-bar__label');
    expect(barLabelEl?.textContent?.trim()).toBe('');
    expect(barLabelEl?.querySelector('.anticon-lock')).not.toBeNull();
  });
});
