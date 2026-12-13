import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DriverScheduleCompareModal from '../components/DriverScheduleCompareModal';
import DriverScheduleDemoTimeline from '../components/DriverScheduleDemoTimeline';
import { parseScheduleDemo, type ScheduleDemoResult } from '../types/scheduleDemo';
import {
  collectInterTripRestIntervals,
  extractShiftRestIntervals,
  sliceIntervalByDay,
  summarizeShiftRest,
} from '../utils/scheduleDemoRest';

vi.mock('../components/MapboxMap', () => ({
  default: () => <div data-testid="mock-mapbox" />,
}));

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    mapboxApi: {
      ...actual.mapboxApi,
      directions: vi.fn().mockRejectedValue(new Error('skip network in unit test')),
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
            weight_balance_penalty_vnd: 0,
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
    expect(screen.getByText('Nghỉ ngày / qua đêm')).toBeInTheDocument();
    expect(screen.getByText('Nghỉ giữa 2 chuyến')).toBeInTheDocument();
    expect(screen.getByText('Nghỉ đêm (1)')).toBeInTheDocument();
    expect(screen.getByLabelText('Nghỉ giữa 2 chuyến 2 giờ')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Nguyễn Văn Nghỉ/ }));

    expect(screen.getByText(/Nghỉ giữa 2 chuyến:/)).toBeInTheDocument();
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

  it('shows an overnight wait on the driver timeline and in the selected trip', () => {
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

    const wait = screen.getByTitle('Chờ qua đêm · Ngày 1 · 17:59 → Ngày 2 · 07:00');
    const trip = wait.closest('button');
    if (!trip) throw new Error('Khoảng chờ phải nằm trên thanh chuyến.');
    expect(container.querySelector('.demo-tl-rest-marker.is-daily-rest')).toBeNull();
    fireEvent.click(trip);
    expect(screen.getByText('Chờ qua đêm')).toBeInTheDocument();
    expect(screen.getByText('Ngày 1 · 17:59 → Ngày 2 · 07:00')).toBeInTheDocument();
    expect(screen.getByText(/1 lần nghỉ \(15p\)/)).toBeInTheDocument();
  });
});
