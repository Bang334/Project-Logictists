import { describe, expect, it } from 'vitest';
import { demoCostLabels, parseScheduleDemo, parseScheduleDemoJob, type ScheduleDemoResult } from '../types/scheduleDemo';
import { buildTransferredOrdersSummary } from '../utils/scheduleDemoTransfers';

const DAY = 86_400;

const baseDemoPayload: ScheduleDemoResult = {
  day: 1,
  snapshot_id: 'snap-1',
  dataset_name: 'deploy_500_orders.json',
  package_count: 7,
  replan_candidate_count: 0,
  drivers: [
    { id: 'd1', name: 'Tài xế Gom' },
    { id: 'd2', name: 'Tài xế Chặng Sau' },
    { id: 'd3', name: 'Tài xế Chia Tải' },
  ],
  catalog: [
    { id: 'MOI-05', code: 'MOI-05', destination: 'Kho Đà Nẵng', window_start_sec: 0, window_end_sec: 604800, package_count: 4, total_weight_kg: 16800, is_new: true },
  ],
  orders: [
    { id: 'ord-xfer', code: 'DH-XFER', destination: 'Kho Đích Cuối', window_start_sec: 0, window_end_sec: 2 * DAY, package_count: 2, is_new: false },
    { id: 'ord-split', code: 'DH-SPLIT', destination: 'Kho Đà Nẵng', window_start_sec: 0, window_end_sec: DAY, package_count: 4, total_weight_kg: 16800, is_new: false },
    { id: 'ord-move', code: 'DH-MOVE', destination: 'Kho Vinh', window_start_sec: 0, window_end_sec: 2 * DAY, package_count: 1, is_new: false },
  ],
  plan: {
    shifts: [
      {
        id: 'r1-28800-d1',
        driver_id: 'd1',
        vehicle_plate: '29C-001',
        start_sec: 28800,
        end_sec: 54000,
        locked: false,
        onboard_count: 0,
        stops: [
          { stop_type: 'PICKUP', order_id: 'ord-xfer', location_name: 'Kho Gốc', at_sec: 30000, finished_sec: 31200, package_count: 2 },
          { stop_type: 'DELIVERY', transfer_role: 'HANDOFF_OUT', order_id: 'ord-xfer', location_name: 'Kho Hub H', at_sec: 38000, finished_sec: 38600, package_count: 2 },
          { stop_type: 'PICKUP', order_id: 'ord-split', location_name: 'Kho Liên Chiểu', at_sec: 40000, finished_sec: 41200, package_count: 2 },
          { stop_type: 'DELIVERY', order_id: 'ord-split', location_name: 'Kho Đà Nẵng', at_sec: 47000, finished_sec: 48200, package_count: 2 },
        ],
        deliveries: [
          { order_id: 'ord-split', at_sec: 47000, finished_sec: 48200, package_count: 2 },
        ],
      },
      {
        id: 'r2-43200-d2',
        driver_id: 'd2',
        vehicle_plate: '15C-002',
        start_sec: 43200,
        end_sec: 64800,
        locked: false,
        onboard_count: 0,
        stops: [
          { stop_type: 'PICKUP', transfer_role: 'HANDOFF_IN', order_id: 'ord-xfer', location_name: 'Kho Hub H', at_sec: 45000, finished_sec: 45600, package_count: 2 },
          { stop_type: 'DELIVERY', order_id: 'ord-xfer', location_name: 'Kho Đích Cuối', at_sec: 55000, finished_sec: 56200, package_count: 2 },
        ],
        deliveries: [
          { order_id: 'ord-xfer', at_sec: 55000, finished_sec: 56200, package_count: 2 },
        ],
      },
      {
        id: 'r3-32400-d3',
        driver_id: 'd3',
        vehicle_plate: '43C-003',
        start_sec: 32400,
        end_sec: 54000,
        locked: false,
        onboard_count: 0,
        stops: [
          { stop_type: 'PICKUP', order_id: 'ord-split', location_name: 'Kho Liên Chiểu', at_sec: 34000, finished_sec: 35200, package_count: 2 },
          { stop_type: 'DELIVERY', order_id: 'ord-split', location_name: 'Kho Đà Nẵng', at_sec: 42000, finished_sec: 43200, package_count: 2 },
          { stop_type: 'PICKUP', order_id: 'ord-move', location_name: 'Kho Huế', at_sec: DAY + 30000, finished_sec: DAY + 31200, package_count: 1 },
          { stop_type: 'DELIVERY', order_id: 'ord-move', location_name: 'Kho Vinh', at_sec: DAY + 42000, finished_sec: DAY + 43200, package_count: 1 },
        ],
        deliveries: [
          { order_id: 'ord-split', at_sec: 42000, finished_sec: 43200, package_count: 2 },
          { order_id: 'ord-move', at_sec: DAY + 42000, finished_sec: DAY + 43200, package_count: 1 },
        ],
      },
    ],
    handoffs: [
      {
        order_id: 'ord-xfer',
        package_count: 2,
        package_ids: ['p1', 'p2'],
        warehouse_id: 'hub-h',
        warehouse_name: 'Kho Hub H',
        warehouse_latitude: 20.9,
        warehouse_longitude: 106.3,
        inbound_route_id: 'r1',
        outbound_route_id: 'r2',
        inbound_driver_id: 'd1',
        outbound_driver_id: 'd2',
        inbound_vehicle_plate: '29C-001',
        outbound_vehicle_plate: '15C-002',
        received_sec: 38600,
        ready_sec: 40400,
        outbound_pickup_sec: 45000,
        delivered_sec: 56200,
        fee_vnd: 50000,
      },
    ],
  },
  completed_order_ids: ['ord-xfer', 'ord-split'],
};

describe('scheduleDemoTransfers & contract parsing', () => {
  it('validates handoffs, transfer_role, transfer_fee_vnd, and backward-compatible legacy cost payloads', () => {
    const legacyCost = Object.fromEntries(
      Object.keys(demoCostLabels)
        .filter(key => key !== 'transfer_fee_vnd')
        .map(key => [key, 1000]),
    );
    const job = parseScheduleDemoJob({
      id: 'job-1',
      status: 'SUCCEEDED',
      candidates: [
        {
          number: 1,
          trip_count: 3,
          driver_count: 3,
          orders_day_one: 2,
          cost_vnd: 60000,
          transfer_order_count: 1,
          cost_breakdown: { ...legacyCost, transfer_fee_vnd: 50000 },
        },
        {
          number: 2,
          trip_count: 3,
          driver_count: 3,
          orders_day_one: 2,
          cost_vnd: 10000,
          cost_breakdown: legacyCost,
        },
      ],
    });
    expect(job.candidates[0].transfer_order_count).toBe(1);
    expect(job.candidates[0].cost_breakdown?.transfer_fee_vnd).toBe(50000);
    expect(job.candidates[1].cost_breakdown?.base_fuel_cost_vnd).toBe(1000);
    expect(job.candidates[1].cost_breakdown?.transfer_fee_vnd).toBeUndefined();

    // Fix r3 end_sec to cover DAY + 43200
    const validPayload = {
      ...baseDemoPayload,
      plan: {
        ...baseDemoPayload.plan,
        shifts: baseDemoPayload.plan.shifts.map(s =>
          s.id === 'r3-32400-d3' ? { ...s, end_sec: DAY + 50000 } : s,
        ),
      },
    };
    const parsed = parseScheduleDemo(validPayload);
    expect(parsed.plan.handoffs).toHaveLength(1);
    expect(parsed.plan.shifts[0].stops?.[1].transfer_role).toBe('HANDOFF_OUT');
    expect(parsed.plan.shifts[1].stops?.[0].transfer_role).toBe('HANDOFF_IN');
    expect(parsed.catalog[0].total_weight_kg).toBe(16800);

    // Rejects invalid handoff timing (received_sec > outbound_pickup_sec)
    expect(() =>
      parseScheduleDemo({
        ...validPayload,
        plan: {
          ...validPayload.plan,
          handoffs: [{ ...validPayload.plan.handoffs![0], received_sec: 50000 }],
        },
      }),
    ).toThrow();
  });

  it('summarizes TRANSFER, SPLIT, and cross-day REASSIGNED orders accurately', () => {
    const day1: ScheduleDemoResult = {
      ...baseDemoPayload,
      plan: {
        ...baseDemoPayload.plan,
        shifts: baseDemoPayload.plan.shifts.map(s =>
          s.id === 'r3-32400-d3' ? { ...s, end_sec: DAY + 50000 } : s,
        ),
      },
    };
    const day2: ScheduleDemoResult = {
      ...day1,
      day: 2,
      snapshot_id: 'snap-2',
      plan: {
        ...day1.plan,
        shifts: [
          ...day1.plan.shifts.map(s =>
            s.id === 'r3-32400-d3'
              ? {
                  ...s,
                  stops: s.stops?.filter(st => st.order_id !== 'ord-move'),
                  deliveries: s.deliveries.filter(d => d.order_id !== 'ord-move'),
                }
              : s,
          ),
          {
            id: 'r4-d2-d1',
            driver_id: 'd1',
            vehicle_plate: '29C-001',
            start_sec: DAY + 28800,
            end_sec: DAY + 46800,
            locked: false,
            onboard_count: 0,
            deliveries: [{ order_id: 'ord-move', at_sec: DAY + 38000, finished_sec: DAY + 39000, package_count: 1 }],
          },
        ],
      },
    };

    const driverNames = new Map(day2.drivers.map(d => [d.id, d.name]));
    const ordersById = new Map(day2.orders.map(o => [o.id, o]));
    const summary = buildTransferredOrdersSummary({
      activeResult: day2,
      versionTimeline: [day1, day2],
      isProposalPreview: false,
      driverNames,
      ordersById,
    });

    expect(summary.counts).toEqual({ all: 3, transfer: 1, split: 1, reassigned: 1 });
    expect(summary.hubSummaries).toHaveLength(1);
    expect(summary.hubSummaries[0].orderCount).toBe(1);
    expect(summary.hubSummaries[0].packageCount).toBe(summary.transferPackageCount);
    expect(summary.transferPackageCount).toBeGreaterThan(0);
    expect(summary.transferDriverIds).toHaveLength(2);
    const transfer = summary.entries.find(e => e.kind === 'TRANSFER');
    const split = summary.entries.find(e => e.kind === 'SPLIT');
    const reassigned = summary.entries.find(e => e.kind === 'REASSIGNED');

    expect(transfer?.kind === 'TRANSFER' && transfer.waitSeconds).toBe(45000 - 38600);
    expect(split?.kind === 'SPLIT' && split.legs).toHaveLength(2);
    expect(reassigned?.kind === 'REASSIGNED' && reassigned.latestTransition.fromDriversLabel).toContain('Tài xế Chia Tải (43C-003)');
    expect(reassigned?.kind === 'REASSIGNED' && reassigned.latestTransition.toDriversLabel).toContain('Tài xế Gom (29C-001)');

    // Rejects duplicate completed_order_ids and mismatched transfer_role / stop_type
    expect(() =>
      parseScheduleDemo({
        ...day1,
        completed_order_ids: ['ord-xfer', 'ord-xfer'],
      }),
    ).toThrow();
    expect(() =>
      parseScheduleDemo({
        ...day1,
        plan: {
          ...day1.plan,
          shifts: day1.plan.shifts.map((s, idx) =>
            idx === 0
              ? {
                  ...s,
                  stops: s.stops?.map((st, sIdx) =>
                    sIdx === 0 ? { ...st, transfer_role: 'HANDOFF_OUT' as const } : st,
                  ),
                }
              : s,
          ),
        },
      }),
    ).toThrow();
  });
});
