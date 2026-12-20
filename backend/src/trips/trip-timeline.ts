import { ConflictException } from '@nestjs/common';
import type { OptimizedRouteResult, OptimizerTimelineSegment } from './optimizer-contract';

export const driverRestEventTypes = ['DRIVER_REST_STARTED', 'DRIVER_REST_ENDED'] as const;

export type TripTimelineSegment = {
  type: OptimizerTimelineSegment['type'];
  sequence: number;
  legAfterSequence: number;
  stopSequence?: number;
  startAt: string;
  endAt: string;
  durationSec: number;
};

export type PublishedRestBreak = {
  legAfterSequence: number;
  reason: 'CONTINUOUS_DRIVING' | 'DAILY_LIMIT';
  startAt: string;
  endAt: string;
  durationSec: number;
};

export type PublishedTripScheduleTimeline = {
  timelineRevision: number;
  restBreaks: PublishedRestBreak[];
  timeline: TripTimelineSegment[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function readScheduledRests(snapshot: unknown): PublishedRestBreak[] | null {
  const raw = asRecord(snapshot)?.restBreaks;
  if (!Array.isArray(raw)) return null;
  const result: PublishedRestBreak[] = [];
  for (const entry of raw) {
    const rest = asRecord(entry);
    if (!rest) return null;
    const { legAfterSequence, reason, startAt, endAt, durationSec } = rest;
    if (typeof legAfterSequence !== 'number' || !Number.isInteger(legAfterSequence) || legAfterSequence < 0 ||
        (reason !== 'CONTINUOUS_DRIVING' && reason !== 'DAILY_LIMIT') ||
        typeof startAt !== 'string' || typeof endAt !== 'string' ||
        typeof durationSec !== 'number' || !Number.isInteger(durationSec) || durationSec <= 0 ||
        Date.parse(endAt) - Date.parse(startAt) !== durationSec * 1000) return null;
    result.push({ legAfterSequence, reason, startAt, endAt, durationSec });
  }
  result.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  return result.some((rest, index) => index > 0 && Date.parse(rest.startAt) < Date.parse(result[index - 1].endAt))
    ? null : result;
}

export function readPublishedSchedule(snapshot: unknown): PublishedTripScheduleTimeline | null {
  const data = asRecord(snapshot);
  const restBreaks = readScheduledRests(snapshot);
  if (!data || data.timelineRevision !== 2 || !Array.isArray(data.timeline) || !restBreaks) return null;
  const timeline: TripTimelineSegment[] = [];
  for (const entry of data.timeline) {
    const segment = asRecord(entry);
    if (!segment) return null;
    const { type, sequence, legAfterSequence, stopSequence, startAt, endAt, durationSec } = segment;
    if ((type !== 'DRIVE' && type !== 'WAIT' && type !== 'SERVICE' && type !== 'REST_CONTINUOUS' && type !== 'REST_DAILY') ||
        sequence !== timeline.length + 1 || typeof legAfterSequence !== 'number' ||
        (stopSequence !== undefined && typeof stopSequence !== 'number') ||
        typeof startAt !== 'string' || typeof endAt !== 'string' || typeof durationSec !== 'number' ||
        durationSec <= 0 || Date.parse(endAt) - Date.parse(startAt) !== durationSec * 1000 ||
        (timeline.length > 0 && timeline[timeline.length - 1].endAt !== startAt)) return null;
    timeline.push({ type, sequence, legAfterSequence, stopSequence, startAt, endAt, durationSec });
  }
  return { timelineRevision: 2, timeline, restBreaks };
}

export function buildTripScheduleTimeline(
  route: Pick<OptimizedRouteResult, 'start_time_sec' | 'end_time_sec' | 'stops' | 'rest_breaks' | 'timeline' | 'return_travel_time_sec'>,
  planningEpoch: Date,
  revision = 2,
  stopOffset = 0,
): PublishedTripScheduleTimeline {
  const toIso = (sec: number) => new Date(planningEpoch.getTime() + sec * 1000).toISOString();
  const breaks = [...(route.rest_breaks ?? [])].sort((a, b) => a.start_time_sec - b.start_time_sec);
  const expected: OptimizerTimelineSegment[] = [];
  const invalid = () => new ConflictException('Timeline của phương án không khớp lịch lái, nghỉ và điểm dừng.');
  let legStart = route.start_time_sec;
  let legAfterSequence = 0;
  let usedBreaks = 0;
  for (const stop of [...route.stops, null]) {
    const arrival = stop?.arrival_time_sec ?? route.end_time_sec;
    const travel = (stop ? stop.travel_time_sec : route.return_travel_time_sec) ?? 0;
    const legBreaks = breaks.filter(rest => rest.leg_after_sequence === legAfterSequence);
    const minimumArrival = legStart + travel + legBreaks.reduce((sum, rest) => sum + rest.duration_sec, 0);
    if (travel < 0 || minimumArrival > arrival || (stop && stop.departure_time_sec < arrival)) throw invalid();
    const append = (type: OptimizerTimelineSegment['type'], start: number, end: number) => {
      if (end > start) expected.push({
        type, leg_after_sequence: legAfterSequence, stop_sequence: stop?.sequence ?? null,
        start_time_sec: start, end_time_sec: end,
      });
    };
    let cursor = legStart;
    let remainingDrive = travel;
    for (const rest of legBreaks) {
      if (rest.start_time_sec < cursor || rest.end_time_sec > arrival ||
          rest.duration_sec <= 0 || rest.end_time_sec - rest.start_time_sec !== rest.duration_sec) throw invalid();
      // Match schedule_segments in the optimizer. A warehouse wait may start before a rest.
      const drive = Math.min(remainingDrive, rest.start_time_sec - cursor);
      append('DRIVE', cursor, cursor + drive);
      append('WAIT', cursor + drive, rest.start_time_sec);
      remainingDrive -= drive;
      append(rest.reason === 'DAILY_LIMIT' ? 'REST_DAILY' : 'REST_CONTINUOUS', rest.start_time_sec, rest.end_time_sec);
      cursor = rest.end_time_sec;
      usedBreaks++;
    }
    if (cursor + remainingDrive > arrival) throw invalid();
    append('DRIVE', cursor, cursor + remainingDrive);
    append('WAIT', cursor + remainingDrive, arrival);
    if (stop) {
      append('SERVICE', arrival, stop.departure_time_sec);
      legStart = stop.departure_time_sec;
      legAfterSequence = stop.sequence;
    }
  }
  if (usedBreaks !== breaks.length) throw invalid();
  const source = route.timeline ?? expected;
  if (!Array.isArray(source) || source.length !== expected.length ||
      expected.some((segment, i) => !source[i] ||
        segment.type !== source[i].type || segment.leg_after_sequence !== source[i].leg_after_sequence ||
        segment.stop_sequence !== source[i].stop_sequence || segment.start_time_sec !== source[i].start_time_sec ||
        segment.end_time_sec !== source[i].end_time_sec)) throw invalid();

  return {
    timelineRevision: revision,
    restBreaks: breaks.map(rest => ({
      legAfterSequence: rest.leg_after_sequence + stopOffset, reason: rest.reason,
      startAt: toIso(rest.start_time_sec), endAt: toIso(rest.end_time_sec), durationSec: rest.duration_sec,
    })),
    timeline: source.map((segment, index) => ({
      type: segment.type, sequence: index + 1, legAfterSequence: segment.leg_after_sequence + stopOffset,
      ...(segment.stop_sequence === null ? {} : { stopSequence: segment.stop_sequence + stopOffset }),
      startAt: toIso(segment.start_time_sec), endAt: toIso(segment.end_time_sec),
      durationSec: segment.end_time_sec - segment.start_time_sec,
    })),
  };
}
