import { buildTripScheduleTimeline } from './trip-timeline';

describe('buildTripScheduleTimeline', () => {
  it('builds chronological DRIVE, WAIT, SERVICE and REST segments with revision', () => {
    const epoch = new Date('2026-12-12T00:00:00.000Z');
    const result = buildTripScheduleTimeline(
      {
        stops: [
          {
            sequence: 1,
            location_id: 'loc-1',
            location_name: 'Kho A',
            stop_type: 'PICKUP',
            order_id: 'ord-1',
            allocation_id: 'alloc-1',
            order_stop_id: 'os-1',
            latitude: 16.0,
            longitude: 108.2,
            arrival_time_sec: 30000,
            departure_time_sec: 30900,
            travel_time_sec: 1200,
            waiting_time_sec: 0,
            service_time_sec: 900,
            items_loaded: ['p1'],
            items_unloaded: [],
            current_weight_kg: 100,
          },
        ],
        rest_breaks: [
          {
            leg_after_sequence: 1,
            reason: 'CONTINUOUS_DRIVING',
            start_time_sec: 32000,
            end_time_sec: 33800,
            duration_sec: 1800,
          },
        ],
      },
      epoch,
      2,
    );

    expect(result.timelineRevision).toBe(2);
    expect(result.restBreaks).toHaveLength(1);
    expect(result.timeline.map((s) => s.type)).toEqual([
      'DRIVE',
      'SERVICE',
      'REST_CONTINUOUS',
    ]);
    expect(result.timeline.map((s) => s.sequence)).toEqual([1, 2, 3]);
    expect(result.timeline[2].durationSec).toBe(1800);
  });
});
