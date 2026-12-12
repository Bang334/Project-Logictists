import type { OptimizedRouteResult } from './optimizer-contract';

export type TripTimelineSegmentType =
  | 'DRIVE'
  | 'WAIT'
  | 'SERVICE'
  | 'REST_CONTINUOUS'
  | 'REST_DAILY';

export type TripTimelineSegment = {
  type: TripTimelineSegmentType;
  sequence: number;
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

export function buildTripScheduleTimeline(
  route: Pick<OptimizedRouteResult, 'stops' | 'rest_breaks'>,
  planningEpoch: Date,
  revision = 1,
): PublishedTripScheduleTimeline {
  const epochMs = planningEpoch.getTime();
  const toIso = (sec: number) => new Date(epochMs + sec * 1000).toISOString();

  const restBreaks: PublishedRestBreak[] = (route.rest_breaks ?? []).map((br) => ({
    legAfterSequence: br.leg_after_sequence,
    reason: br.reason,
    startAt: toIso(br.start_time_sec),
    endAt: toIso(br.end_time_sec),
    durationSec: br.duration_sec,
  }));

  const rawSegments: Array<Omit<TripTimelineSegment, 'sequence'> & { sortMs: number }> = [];

  for (const stop of route.stops) {
    const travelSec = stop.travel_time_sec ?? 0;
    const waitSec = stop.waiting_time_sec ?? 0;
    const serviceSec = stop.service_time_sec ?? 0;
    const arrivalSec = stop.arrival_time_sec;
    const departureSec = stop.departure_time_sec;

    if (travelSec > 0) {
      const driveEndSec = Math.max(0, arrivalSec - waitSec);
      const driveStartSec = Math.max(0, driveEndSec - travelSec);
      rawSegments.push({
        type: 'DRIVE',
        stopSequence: stop.sequence,
        startAt: toIso(driveStartSec),
        endAt: toIso(driveEndSec),
        durationSec: travelSec,
        sortMs: epochMs + driveStartSec * 1000,
      });
    }
    if (waitSec > 0) {
      const waitStartSec = Math.max(0, arrivalSec - waitSec);
      rawSegments.push({
        type: 'WAIT',
        stopSequence: stop.sequence,
        startAt: toIso(waitStartSec),
        endAt: toIso(arrivalSec),
        durationSec: waitSec,
        sortMs: epochMs + waitStartSec * 1000,
      });
    }
    const resolvedServiceSec = serviceSec > 0 ? serviceSec : Math.max(0, departureSec - arrivalSec);
    if (resolvedServiceSec > 0) {
      rawSegments.push({
        type: 'SERVICE',
        stopSequence: stop.sequence,
        startAt: toIso(arrivalSec),
        endAt: toIso(arrivalSec + resolvedServiceSec),
        durationSec: resolvedServiceSec,
        sortMs: epochMs + arrivalSec * 1000,
      });
    }
  }

  for (const br of restBreaks) {
    rawSegments.push({
      type: br.reason === 'DAILY_LIMIT' ? 'REST_DAILY' : 'REST_CONTINUOUS',
      stopSequence: br.legAfterSequence,
      startAt: br.startAt,
      endAt: br.endAt,
      durationSec: br.durationSec,
      sortMs: Date.parse(br.startAt),
    });
  }

  rawSegments.sort((a, b) => a.sortMs - b.sortMs);
  const timeline: TripTimelineSegment[] = rawSegments.map(({ sortMs: _s, ...seg }, idx) => ({
    ...seg,
    sequence: idx + 1,
  }));

  return { timelineRevision: revision, restBreaks, timeline };
}
