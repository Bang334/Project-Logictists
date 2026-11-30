import { describe, expect, it } from 'vitest';
import { buildDriverSchedule } from '../utils/driverSchedule';
import type { OptimizedRouteUI } from '../types';

const makeRoute = (): OptimizedRouteUI => ({
  route_id: 'route-1',
  vehicle_id: 'vehicle-1',
  service_day_index: 0,
  start_time_sec: 8 * 60 * 60,
  end_time_sec: 17 * 60 * 60,
  plate_number: '43C-189.24',
  vehicle_length_cm: 530,
  vehicle_width_cm: 210,
  total_distance_km: 318.09,
  total_duration_minutes: 540,
  return_travel_time_sec: 98 * 60,
  return_waiting_time_sec: 0,
  depot: {
    id: 'depot-1',
    name: 'Tổng Kho VLXD Miền Trung - Hòa Cầm',
    latitude: 16.0125,
    longitude: 108.1874,
  },
  stops: [
    {
      sequence: 1,
      location_id: 'pickup-1',
      location_name: 'Nhà máy Scavi Huế',
      order_id: 'EF417F',
      stop_type: 'PICKUP',
      latitude: 16.5872,
      longitude: 107.3054,
      arrival_time_sec: 11 * 60 * 60 + 7 * 60,
      departure_time_sec: 11 * 60 * 60 + 22 * 60,
      travel_time_sec: 172 * 60,
      waiting_time_sec: 15 * 60,
      service_time_sec: 15 * 60,
      items_loaded: ['package-1'],
      items_unloaded: [],
      current_weight_kg: 180,
    },
    {
      sequence: 2,
      location_id: 'delivery-1',
      location_name: 'Cảng Tiên Sa Đà Nẵng',
      order_id: 'EF417F',
      stop_type: 'DELIVERY',
      latitude: 16.1264,
      longitude: 108.2198,
      arrival_time_sec: 15 * 60 * 60 + 7 * 60,
      departure_time_sec: 15 * 60 * 60 + 22 * 60,
      travel_time_sec: 180 * 60,
      waiting_time_sec: 45 * 60,
      service_time_sec: 15 * 60,
      items_loaded: [],
      items_unloaded: ['package-1'],
      current_weight_kg: 0,
    },
  ],
  spatial_validation: {
    is_valid: true,
    max_weight_kg: 180,
    max_area_cm2: 12_600,
    step_states: [],
  },
});

describe('buildDriverSchedule', () => {
  it('renders travel, waiting and service as one continuous solver-backed timeline', () => {
    const schedule = buildDriverSchedule(makeRoute());

    expect(schedule.items.map((item) => item.type)).toEqual([
      'DEPOT_START',
      'TRAVEL',
      'WAIT',
      'STOP',
      'TRAVEL',
      'WAIT',
      'STOP',
      'TRAVEL',
      'DEPOT_END',
    ]);
    expect(schedule.items.slice(1, -1).map((item) => [item.startTimeStr, item.endTimeStr])).toEqual([
      ['08:00', '10:52'],
      ['10:52', '11:07'],
      ['11:07', '11:22'],
      ['11:22', '14:22'],
      ['14:22', '15:07'],
      ['15:07', '15:22'],
      ['15:22', '17:00'],
    ]);

    for (let index = 1; index < schedule.items.length; index += 1) {
      expect(schedule.items[index].startTimeSec).toBe(
        schedule.items[index - 1].endTimeSec,
      );
    }
    expect(schedule.restDurationMinutes).toBe(0);
    expect(schedule.waitingDurationMinutes).toBe(60);
  });

  it('shows a neutral transit block for historical results without travel/wait fields', () => {
    const route = makeRoute();
    route.stops = route.stops.map((stop) => {
      const legacyStop = { ...stop };
      delete legacyStop.travel_time_sec;
      delete legacyStop.waiting_time_sec;
      delete legacyStop.service_time_sec;
      return legacyStop;
    });
    delete route.return_travel_time_sec;
    delete route.return_waiting_time_sec;

    const schedule = buildDriverSchedule(route);

    expect(schedule.items.some((item) => item.type === 'TRANSIT')).toBe(true);
    for (let index = 1; index < schedule.items.length; index += 1) {
      expect(schedule.items[index].startTimeSec).toBe(
        schedule.items[index - 1].endTimeSec,
      );
    }
  });

  it('splits overnight and continuous driving rest breaks across multi-day legs cleanly', () => {
    const route = makeRoute();
    route.start_time_sec = 8 * 3600;
    route.end_time_sec = (24 + 8) * 3600;
    route.total_duration_minutes = 24 * 60;
    route.stops = [
      {
        sequence: 1,
        location_id: 'pickup-1',
        location_name: 'Kho Hà Nội',
        order_id: 'ORD-OV-1',
        stop_type: 'PICKUP',
        latitude: 21.03,
        longitude: 105.85,
        arrival_time_sec: 8 * 3600 + 1800,
        departure_time_sec: 8 * 3600 + 2700,
        travel_time_sec: 1800,
        waiting_time_sec: 0,
        service_time_sec: 900,
        items_loaded: ['pkg-1'],
        items_unloaded: [],
        current_weight_kg: 500,
      },
      {
        sequence: 2,
        location_id: 'delivery-1',
        location_name: 'Kho Đà Nẵng',
        order_id: 'ORD-OV-1',
        stop_type: 'DELIVERY',
        latitude: 16.05,
        longitude: 108.2,
        arrival_time_sec: 29 * 3600 + 900,
        departure_time_sec: 29 * 3600 + 1800,
        travel_time_sec: 12 * 3600,
        waiting_time_sec: 8 * 3600 + 900 + 900,
        service_time_sec: 900,
        items_loaded: [],
        items_unloaded: ['pkg-1'],
        current_weight_kg: 0,
      },
    ];
    route.return_travel_time_sec = 2 * 3600 + 1800;
    route.return_waiting_time_sec = 0;
    route.rest_breaks = [
      {
        leg_after_sequence: 1,
        reason: 'CONTINUOUS_DRIVING',
        start_time_sec: 12 * 3600 + 2700,
        end_time_sec: 12 * 3600 + 3600,
        duration_sec: 900,
      },
      {
        leg_after_sequence: 1,
        reason: 'DAILY_LIMIT',
        start_time_sec: 18 * 3600 + 3600,
        end_time_sec: 26 * 3600 + 3600,
        duration_sec: 8 * 3600,
      },
    ];

    const schedule = buildDriverSchedule(route);

    const restItems = schedule.items.filter((item) => item.type === 'REST');
    expect(restItems).toHaveLength(2);
    expect(restItems[0].title).toContain('Nghỉ giữa chặng');
    expect(restItems[1].title).toContain('Nghỉ qua đêm');
    expect(restItems[1].endTimeStr).toBe('03:00 (+1d)');
    expect(schedule.endTime).toBe('08:00 (+1d)');
    expect(schedule.restDurationMinutes).toBe(495);
    expect(schedule.waitingDurationMinutes).toBe(15);
    for (let index = 1; index < schedule.items.length; index += 1) {
      expect(schedule.items[index].startTimeSec).toBe(
        schedule.items[index - 1].endTimeSec,
      );
    }
  });
});
