import { ConflictException } from '@nestjs/common';
import { Prisma, TripStatus } from '@prisma/client';
import { maximumCalendarDrivingSeconds, resolveVietnamDrivingRestPolicy, calendarWeekMs, startOfWeekInTimeZone } from './interprovincial-policy';
import { readPublishedSchedule } from './trip-timeline';

export const formerPrimaryRole = 'FORMER_PRIMARY';
export const occupyingAssignment = {
  status: { notIn: ['REJECTED', 'CANCELLED'] },
} satisfies Prisma.DriverAssignmentWhereInput;

type FixedTrip = {
  id: string;
  plannedStartTime: Date;
  plannedEndTime: Date;
  planningSnapshot: Prisma.JsonValue;
};

const dayMs = 86_400_000;
type Interval = { start: number; end: number };

function drivingIntervals(snapshot: Prisma.JsonValue, start: number, end: number): Interval[] {
  const plan = readPublishedSchedule(snapshot);
  if (plan?.timeline.length && Date.parse(plan.timeline[0].startAt) === start &&
      Date.parse(plan.timeline[plan.timeline.length - 1].endAt) === end) {
    return plan.timeline.filter(segment => segment.type === 'DRIVE')
      .map(segment => ({ start: Date.parse(segment.startAt), end: Date.parse(segment.endAt) }));
  }
  // Older plans have no proof of the driving/rest breakdown. Count the whole
  // interval for eligibility so an assumed stop or break never gives credit.
  return [{ start, end }];
}

export async function assertReplacementDriverSchedule(
  db: Prisma.TransactionClient, trip: FixedTrip, driverId: string, timezone: string,
  readyAt: number, travelSeconds: number,
) {
  const start = trip.plannedStartTime.getTime();
  const end = trip.plannedEndTime.getTime();
  const policies = await db.workPolicy.findMany({
    where: { jurisdiction: 'VN' }, orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
  });
  const policy = resolveVietnamDrivingRestPolicy(policies, trip.plannedStartTime);
  const restMs = policy?.enabled ? policy.min_inter_trip_rest_sec * 1000 : 0;
  const weekStart = startOfWeekInTimeZone(trip.plannedStartTime, timezone).getTime();
  const drivingHistoryStart = policy?.enabled ? weekStart : start;
  const drivingHistoryEnd = policy?.enabled
    ? startOfWeekInTimeZone(new Date(end - 1), timezone).getTime() + calendarWeekMs : end;
  const rows = await db.driverAssignment.findMany({
    where: {
      driverId, tripId: { not: trip.id }, ...occupyingAssignment,
      trip: { status: { in: [TripStatus.PLANNED, TripStatus.DISPATCHED, TripStatus.IN_PROGRESS, TripStatus.COMPLETED] } },
      startTime: { lt: new Date(Math.max(drivingHistoryEnd, end + restMs)) },
      OR: [{ actualEndTime: { gt: new Date(Math.min(drivingHistoryStart, start - restMs, readyAt)) } },
        { actualEndTime: null, endTime: { gt: new Date(Math.min(drivingHistoryStart, start - restMs, readyAt)) } }],
    },
    select: { startTime: true, endTime: true, actualEndTime: true,
      trip: { select: { actualStartTime: true, status: true, planningSnapshot: true } } },
  });
  const invalid = () => new ConflictException('Tài xế trùng lịch, thiếu thời gian đến kho hoặc không đáp ứng lịch lái và nghỉ của chuyến.');
  if (rows.some(row => {
    const otherStart = (row.trip.actualStartTime ?? row.startTime).getTime();
    const otherEnd = (row.actualEndTime ?? row.endTime).getTime();
    return row.trip.status === TripStatus.IN_PROGRESS ||
      (otherStart < end + restMs && otherEnd > start - restMs) ||
      (otherStart < start && otherEnd > readyAt && travelSeconds > 0);
  })) throw invalid();
  if (!policy?.enabled) return;
  const scheduled = readPublishedSchedule(trip.planningSnapshot);
  const drives = drivingIntervals(trip.planningSnapshot, start, end);
  let continuous = 0;
  let drivenToday = 0;
  if (scheduled?.timeline.length && Date.parse(scheduled.timeline[0].startAt) === start &&
      Date.parse(scheduled.timeline[scheduled.timeline.length - 1].endAt) === end) {
    for (const step of scheduled.timeline) {
      if (step.type === 'DRIVE') {
        continuous += step.durationSec;
        drivenToday += step.durationSec;
        if (continuous > policy.max_continuous_driving_sec || drivenToday > policy.max_daily_driving_sec) throw invalid();
      }
      if (step.type === 'REST_DAILY' && step.durationSec >= policy.daily_rest_duration_sec) {
        continuous = 0;
        drivenToday = 0;
      }
      if (step.type === 'REST_CONTINUOUS' && step.durationSec >= policy.short_rest_duration_sec) continuous = 0;
    }
  } else if ((end - start) > Math.min(policy.max_continuous_driving_sec, policy.max_daily_driving_sec) * 1000) {
    throw invalid();
  }
  const allDrive = drives.concat(rows.flatMap(row => drivingIntervals(row.trip.planningSnapshot,
    (row.trip.actualStartTime ?? row.startTime).getTime(), (row.actualEndTime ?? row.endTime).getTime())));
  const sum = (from: number, to: number) => allDrive.reduce((total, time) =>
    total + Math.max(0, Math.min(time.end, to) - Math.max(time.start, from)), 0) / 1000;
  // All branches in scope use Vietnam time, with no daylight saving transition.
  for (let day = weekStart + Math.floor((start - weekStart) / dayMs) * dayMs; day < end; day += dayMs) {
    if (sum(day, day + dayMs) > policy.max_daily_driving_sec) throw invalid();
  }
  if (policy.max_weekly_driving_sec !== undefined &&
      maximumCalendarDrivingSeconds(allDrive, weekStart) > policy.max_weekly_driving_sec) throw invalid();
}
