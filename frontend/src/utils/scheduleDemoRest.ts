import type {
  ScheduleDemoRestReason,
  ScheduleDemoShift,
} from '../types/scheduleDemo';
import { describeRestSegment, type RestBreakKind } from './driverSchedule';
import { DEMO_DAY_SECONDS, dayNumber, endDayNumber } from './scheduleDemoFormat';

export interface DemoRestInterval {
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  reason: ScheduleDemoRestReason;
  kind: RestBreakKind;
  title: string;
  shortLabel: string;
  notes: string;
}

export interface DemoWaitInterval {
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  title: string;
  stopSequence?: number | null;
}

export interface DemoShiftRestSummary {
  breaks: DemoRestInterval[];
  waits: DemoWaitInterval[];
  totalRestSec: number;
  totalWaitSec: number;
  nightRestCount: number;
  dailyRestCount: number;
  continuousRestCount: number;
}

export interface DemoInterTripRestInterval {
  id: string;
  driverId: string;
  fromShiftId: string;
  toShiftId: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  crossesMidnight: boolean;
}

export interface DemoDaySlicedInterval {
  day: number;
  startSec: number;
  endSec: number;
  isContinuationStart: boolean;
  isContinuationEnd: boolean;
}

/** Extracts normalized mandatory rest intervals from a shift's rest_breaks or timeline. */
export function extractShiftRestIntervals(shift: ScheduleDemoShift): DemoRestInterval[] {
  const raw = shift.rest_breaks?.length
    ? shift.rest_breaks.map((br, index) => ({
        id: `${shift.id}-rest-${index}-${br.start_time_sec}`,
        startSec: br.start_time_sec,
        endSec: br.end_time_sec,
        durationSec: br.duration_sec,
        reason: br.reason,
      }))
    : (shift.timeline ?? [])
        .filter(
          (seg): seg is NonNullable<ScheduleDemoShift['timeline']>[number] & {
            type: 'REST_CONTINUOUS' | 'REST_DAILY';
          } =>
            (seg.type === 'REST_CONTINUOUS' || seg.type === 'REST_DAILY') &&
            seg.end_time_sec > seg.start_time_sec,
        )
        .map((seg, index) => ({
          id: `${shift.id}-tlrest-${index}-${seg.start_time_sec}`,
          startSec: seg.start_time_sec,
          endSec: seg.end_time_sec,
          durationSec: seg.end_time_sec - seg.start_time_sec,
          reason: (seg.type === 'REST_DAILY'
            ? 'DAILY_LIMIT'
            : 'CONTINUOUS_DRIVING') as ScheduleDemoRestReason,
        }));

  return raw
    .filter((item) => item.endSec > item.startSec && item.durationSec > 0)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
    .map((item) => {
      const desc = describeRestSegment(item.startSec, item.endSec, item.reason);
      return {
        ...item,
        kind: desc.kind,
        title: desc.title,
        shortLabel: desc.shortLabel,
        notes: desc.notes,
      };
    });
}

/** Extracts explicit waiting-for-time-window intervals from a shift timeline. */
export function extractShiftWaitIntervals(shift: ScheduleDemoShift): DemoWaitInterval[] {
  return (shift.timeline ?? [])
    .filter((seg) => seg.type === 'WAIT' && seg.end_time_sec > seg.start_time_sec)
    .map((seg, index) => ({
      id: `${shift.id}-wait-${index}-${seg.start_time_sec}`,
      startSec: seg.start_time_sec,
      endSec: seg.end_time_sec,
      durationSec: seg.end_time_sec - seg.start_time_sec,
      title: dayNumber(seg.start_time_sec) < endDayNumber(seg.start_time_sec, seg.end_time_sec)
        ? 'Chờ qua đêm'
        : 'Chờ mở khung giờ',
      stopSequence: seg.stop_sequence,
    }))
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

/** Summarizes mandatory rest & waiting totals and break counts for a shift. */
export function summarizeShiftRest(shift: ScheduleDemoShift): DemoShiftRestSummary {
  const breaks = extractShiftRestIntervals(shift);
  const waits = extractShiftWaitIntervals(shift);
  const sumBreaksSec = breaks.reduce((acc, item) => acc + item.durationSec, 0);
  const totalRestSec =
    typeof shift.mandatory_rest_sec === 'number' && shift.mandatory_rest_sec > 0
      ? shift.mandatory_rest_sec
      : sumBreaksSec;
  const totalWaitSec = waits.reduce((acc, item) => acc + item.durationSec, 0);
  let nightRestCount = 0;
  let dailyRestCount = 0;
  let continuousRestCount = 0;
  for (const item of breaks) {
    if (item.kind === 'NIGHT_REST') nightRestCount += 1;
    else if (item.kind === 'DAILY_REST') dailyRestCount += 1;
    else continuousRestCount += 1;
  }
  return {
    breaks,
    waits,
    totalRestSec,
    totalWaitSec,
    nightRestCount,
    dailyRestCount,
    continuousRestCount,
  };
}

/** Computes mandatory turnaround rest gaps between consecutive shifts of the same driver. */
export function collectInterTripRestIntervals(
  shifts: readonly ScheduleDemoShift[],
  minInterTripRestSec = 0,
): DemoInterTripRestInterval[] {
  if (minInterTripRestSec <= 0 || shifts.length < 2) return [];
  const byDriver = new Map<string, ScheduleDemoShift[]>();
  for (const shift of shifts) {
    const list = byDriver.get(shift.driver_id);
    if (list) list.push(shift);
    else byDriver.set(shift.driver_id, [shift]);
  }
  const intervals: DemoInterTripRestInterval[] = [];
  for (const [driverId, list] of byDriver.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(
      (a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec,
    );
    for (let index = 0; index < sorted.length - 1; index += 1) {
      const prev = sorted[index];
      const next = sorted[index + 1];
      const gapSec = next.start_sec - prev.end_sec;
      if (gapSec >= minInterTripRestSec) {
        intervals.push({
          id: `${prev.id}__to__${next.id}`,
          driverId,
          fromShiftId: prev.id,
          toShiftId: next.id,
          startSec: prev.end_sec,
          endSec: next.start_sec,
          durationSec: gapSec,
          crossesMidnight: dayNumber(prev.end_sec) !== dayNumber(next.start_sec - 1),
        });
      }
    }
  }
  return intervals;
}

/** Splits an interval across calendar demo day boundaries so multi-day rests show per day. */
export function sliceIntervalByDay(
  startSec: number,
  endSec: number,
): DemoDaySlicedInterval[] {
  if (endSec <= startSec) return [];
  const firstDay = dayNumber(startSec);
  const lastDay = endDayNumber(startSec, endSec);
  const slices: DemoDaySlicedInterval[] = [];
  for (let day = firstDay; day <= lastDay; day += 1) {
    const dayStart = (day - 1) * DEMO_DAY_SECONDS;
    const dayEnd = day * DEMO_DAY_SECONDS;
    const sliceStart = Math.max(startSec, dayStart);
    const sliceEnd = Math.min(endSec, dayEnd);
    if (sliceEnd > sliceStart) {
      slices.push({
        day,
        startSec: sliceStart,
        endSec: sliceEnd,
        isContinuationStart: sliceEnd < endSec,
        isContinuationEnd: sliceStart > startSec,
      });
    }
  }
  return slices;
}

/** Summarizes fleet-wide rest break counts for KPI/summary chips. */
export function summarizePlanRest(
  shifts: readonly ScheduleDemoShift[],
): {
  totalRestSec: number;
  shiftsWithRestCount: number;
  nightRestCount: number;
  dailyRestCount: number;
  continuousRestCount: number;
} {
  let totalRestSec = 0;
  let shiftsWithRestCount = 0;
  let nightRestCount = 0;
  let dailyRestCount = 0;
  let continuousRestCount = 0;
  for (const shift of shifts) {
    const summary = summarizeShiftRest(shift);
    totalRestSec += summary.totalRestSec;
    if (summary.breaks.length > 0 || summary.totalRestSec > 0) {
      shiftsWithRestCount += 1;
    }
    nightRestCount += summary.nightRestCount;
    dailyRestCount += summary.dailyRestCount;
    continuousRestCount += summary.continuousRestCount;
  }
  return {
    totalRestSec,
    shiftsWithRestCount,
    nightRestCount,
    dailyRestCount,
    continuousRestCount,
  };
}
