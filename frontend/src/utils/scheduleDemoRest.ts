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
  kind: 'FREE';
  shortLabel: string;
  notes: string;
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
function readRestIntervals(shift: ScheduleDemoShift) {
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

  return raw.filter(item => item.endSec > item.startSec);
}

// Older plans can store the same idle hours as WAIT or as part of a daily break.
function splitShiftIdleTime(shift: ScheduleDemoShift) {
  const breaks: DemoRestInterval[] = [];
  const waits: DemoWaitInterval[] = [];
  const idle: { startSec: number; endSec: number }[] = [];
  for (const item of readRestIntervals(shift)) {
    if (item.reason === 'DAILY_LIMIT') idle.push(item);
    else breaks.push({ ...item, ...describeRestSegment(item.startSec, item.endSec, item.reason) });
  }
  for (const segment of shift.timeline ?? []) {
    if (segment.type === 'WAIT' && segment.end_time_sec > segment.start_time_sec) {
      idle.push({ startSec: segment.start_time_sec, endSec: segment.end_time_sec });
    }
  }

  const merged: typeof idle = [];
  for (const item of idle.sort((a, b) => a.startSec - b.startSec)) {
    const last = merged[merged.length - 1];
    if (last && last.endSec >= item.startSec) last.endSec = Math.max(last.endSec, item.endSec);
    else merged.push({ ...item });
  }
  for (const span of merged) {
    let startSec = span.startSec;
    while (startSec < span.endSec) {
      const midnight = Math.floor(startSec / DEMO_DAY_SECONDS) * DEMO_DAY_SECONDS;
      const morning = midnight + 6 * 3600;
      const evening = midnight + 22 * 3600;
      const free = startSec >= morning && startSec < evening;
      const boundary = free ? evening : startSec < morning ? morning : morning + DEMO_DAY_SECONDS;
      const endSec = Math.min(boundary, span.endSec);
      const interval = { id: `${shift.id}-idle-${startSec}`, startSec, endSec, durationSec: endSec - startSec };
      if (free) {
        waits.push({
          ...interval, kind: 'FREE', shortLabel: 'Rảnh', title: 'Giờ rảnh',
          notes: 'Tài xế tự sử dụng thời gian này hoặc dự phòng cho tình huống phát sinh.',
        });
      } else {
        breaks.push({
          ...interval, reason: 'DAILY_LIMIT', kind: 'NIGHT_REST', title: 'Nghỉ qua đêm bắt buộc',
          shortLabel: 'Nghỉ đêm', notes: 'Giờ ngủ cố định từ 22:00 đến 06:00 hôm sau.',
        });
      }
      startSec = endSec;
    }
  }
  breaks.sort((a, b) => a.startSec - b.startSec);
  return { breaks, waits };
}

export function extractShiftRestIntervals(shift: ScheduleDemoShift): DemoRestInterval[] {
  return splitShiftIdleTime(shift).breaks;
}

export function summarizeShiftRest(shift: ScheduleDemoShift): DemoShiftRestSummary {
  const { breaks, waits } = splitShiftIdleTime(shift);
  const totalRestSec = breaks.length || waits.length
    ? breaks.reduce((acc, item) => acc + item.durationSec, 0)
    : shift.mandatory_rest_sec ?? 0;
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
