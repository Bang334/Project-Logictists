import { buildTripScheduleTimeline, readPublishedSchedule } from './trip-timeline';
import type { OptimizedRouteResult } from './optimizer-contract';
import { replaceSuffixDrive } from './active-trip-suffix';

it('converts unused driving time into planned wait and protects scheduled rest', () => {
  const from = new Date('2026-12-12T02:00:00Z');
  const to = new Date(+from + 120_000);
  const segment = { sequence: 1, legAfterSequence: 2, startAt: from.toISOString(), endAt: to.toISOString(),
    durationSec: 120, type: 'DRIVE' as const };
  const schedule = { timelineRevision: 2, restBreaks: [], timeline: [segment] };
  const change = { from, to, durationSec: 80 };
  expect(replaceSuffixDrive(schedule, [change])?.timeline.map(item => [item.sequence, item.type, item.durationSec]))
    .toEqual([[1, 'DRIVE', 80], [2, 'WAIT', 40]]);
  expect(replaceSuffixDrive({ ...schedule, timeline: [{ ...segment, type: 'REST_DAILY' }] }, [change])).toBeNull();
});

describe('buildTripScheduleTimeline', () => {
  it('keeps waiting before a daily rest separate from driving and rejects a rest past arrival', () => {
    const route = {
      start_time_sec: 0, end_time_sec: 500, return_travel_time_sec: 0,
      stops: [{ sequence: 1, arrival_time_sec: 450, departure_time_sec: 500, travel_time_sec: 100 }],
      rest_breaks: [{ leg_after_sequence: 0, reason: 'DAILY_LIMIT', start_time_sec: 250, end_time_sec: 350, duration_sec: 100 }],
    } as Pick<OptimizedRouteResult, 'start_time_sec' | 'end_time_sec' | 'return_travel_time_sec' | 'stops' | 'rest_breaks'>;
    const epoch = new Date(0);
    const result = buildTripScheduleTimeline(route, epoch);
    expect(result.timeline.map(s => [s.type, s.durationSec])).toEqual([
      ['DRIVE', 100], ['WAIT', 150], ['REST_DAILY', 100], ['WAIT', 100], ['SERVICE', 50],
    ]);
    expect(readPublishedSchedule(result)).toEqual(result);
    expect(() => buildTripScheduleTimeline({ ...route, rest_breaks: [
      { ...route.rest_breaks![0], start_time_sec: 400, end_time_sec: 500 },
    ] }, epoch)).toThrow();
  });

  it('separates en-route rest from drive and stop wait and validates the optimizer projection', () => {
    const route = {
      start_time_sec: 0, end_time_sec: 500, return_travel_time_sec: 0,
      stops: [{ sequence: 1, arrival_time_sec: 450, departure_time_sec: 500, travel_time_sec: 300,
        waiting_time_sec: 150, service_time_sec: 50 }],
      rest_breaks: [{ leg_after_sequence: 0, reason: 'CONTINUOUS_DRIVING', start_time_sec: 100, end_time_sec: 200, duration_sec: 100 }],
    } as Pick<OptimizedRouteResult, 'start_time_sec' | 'end_time_sec' | 'return_travel_time_sec' | 'stops' | 'rest_breaks'>;
    const epoch = new Date('2026-12-12T00:00:00Z');
    const published = buildTripScheduleTimeline(route, epoch, 2, 1);
    expect(published.timeline.map(({ type, durationSec }) => [type, durationSec])).toEqual([
      ['DRIVE', 100], ['REST_CONTINUOUS', 100], ['DRIVE', 200], ['WAIT', 50], ['SERVICE', 50],
    ]);
    expect(published.restBreaks[0].legAfterSequence).toBe(1);
    expect(published.timeline[0].stopSequence).toBe(2);
    expect(readPublishedSchedule(published)).toEqual(published);
    expect(() => buildTripScheduleTimeline({ ...route, timeline: [] }, epoch)).toThrow();
  });

  it('builds chronological DRIVE, WAIT, SERVICE and REST segments with revision', () => {
    const epoch = new Date('2026-12-12T00:00:00.000Z');
    const result = buildTripScheduleTimeline(
      {
        start_time_sec: 28800,
        end_time_sec: 34500,
        return_travel_time_sec: 1800,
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
      'DRIVE',
      'REST_CONTINUOUS',
      'DRIVE',
    ]);
    expect(result.timeline.map((s) => s.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(result.timeline[3].durationSec).toBe(1800);
    expect(result.timeline.map((s) => s.durationSec)).toEqual([1200, 900, 1100, 1800, 700]);
  });
});
