import {
  availableBeforeBooking,
  buildServiceDayWindows,
  currentDispatchEarliest,
  getFullServiceDayPlanningEpoch,
  getNextDayPlanningEpoch,
  getPlanningEpoch,
  resolveCurrentDispatchStart,
} from '../../src/trips/service-day';

import { estimateAssignmentDrivingSeconds, expectedWarehouseStopServiceSec } from '../../src/trips/interprovincial-policy';

describe('warehouse service duration', () => {
  it.each([
    [225, 370],
    [225.001, 371],
    [375, 398],
  ])('matches optimizer rounding for %s kg at a continuing warehouse stop', (weightKg, expectedSec) => {
    const location = { id: 'warehouse', handlingSecPerTon: 180, handlingSecPerPackage: 15, dockingTimeSec: 720 };
    expect(expectedWarehouseStopServiceSec({
      baseServiceSec: 300, location, previousLocationKey: location.id, totalWeightKg: weightKg, packageCount: 2,
    })).toEqual({ expectedSec, locationKey: location.id });
  });
});

describe('service day planning', () => {
  it('excludes only confirmed stop dwell inside the counted assignment window', () => {
    const hour = (value: number) => new Date(Date.UTC(2026, 10, 29, value));
    const assignment = {
      startTime: hour(1),
      endTime: hour(9),
      trip: { stops: [
        { actualArrivalTime: hour(2), actualDepartureTime: hour(4) },
        { actualArrivalTime: hour(3), actualDepartureTime: hour(5) },
        { actualArrivalTime: hour(7), actualDepartureTime: null },
      ] },
    };
    expect(estimateAssignmentDrivingSeconds(assignment, +hour(1), +hour(9))).toBe(5 * 3600);
    expect(estimateAssignmentDrivingSeconds(assignment, +hour(3), +hour(7))).toBe(2 * 3600);
    expect(estimateAssignmentDrivingSeconds({ ...assignment, trip: undefined }, +hour(1), +hour(9))).toBe(8 * 3600);
  });
  it('retains the time before a booking and reserves any required rest', () => {
    const epoch = new Date('2026-11-29T00:00:00.000Z');
    const [day] = buildServiceDayWindows(epoch, 'UTC', '08:00', '17:00', 1);
    const atHour = (hour: number) => new Date(+epoch + hour * 3_600_000);
    const booked = [{ startsAt: atHour(15), endsAt: atHour(16) }];
    expect(availableBeforeBooking(day, booked)).toBe(15 * 3600);
    expect(availableBeforeBooking(day, booked, 2 * 3_600_000)).toBe(13 * 3600);
    expect(availableBeforeBooking(day, [{ startsAt: atHour(7), endsAt: atHour(8) }])).toBe(day.endSec);
    expect(availableBeforeBooking(day, [{ startsAt: atHour(7), endsAt: atHour(9) }])).toBeLessThan(day.startSec);
  });

  it('builds consecutive branch-local work windows relative to local midnight', () => {
    const planningEpoch = getPlanningEpoch(
      [new Date('2026-09-11T04:00:00.000Z')],
      'Asia/Ho_Chi_Minh',
      new Date('2026-09-10T00:00:00.000Z'),
    );
    const windows = buildServiceDayWindows(
      planningEpoch,
      'Asia/Ho_Chi_Minh',
      '08:00',
      '17:00',
      2,
    );

    expect(planningEpoch.toISOString()).toBe('2026-09-10T17:00:00.000Z');
    expect(windows.map((window) => [window.startSec, window.endSec])).toEqual([
      [8 * 3600, 17 * 3600],
      [32 * 3600, 41 * 3600],
    ]);
    expect(windows[1].startsAt.toISOString()).toBe('2026-09-12T01:00:00.000Z');
  });

  it('starts overdue backlog planning from today instead of a past window date', () => {
    const planningEpoch = getPlanningEpoch(
      [new Date('2026-09-10T08:00:00.000Z')],
      'Asia/Ho_Chi_Minh',
      new Date('2026-10-02T08:00:00.000Z'),
    );

    expect(planningEpoch.toISOString()).toBe('2026-10-01T17:00:00.000Z');
  });

  it('starts from the next full service day after today\'s shift has begun', () => {
    const planningEpoch = getFullServiceDayPlanningEpoch(
      [new Date('2026-09-10T08:00:00.000Z')],
      'Asia/Ho_Chi_Minh',
      '08:00',
      new Date('2026-10-02T08:00:00.000Z'),
    );

    expect(planningEpoch.toISOString()).toBe('2026-10-02T17:00:00.000Z');
  });

  it('always starts from next calendar day with getNextDayPlanningEpoch', () => {
    // 09:00 sáng hôm nay (02/10/2026 02:00 UTC)
    const nextDayEpoch = getNextDayPlanningEpoch(
      [new Date('2026-10-02T02:00:00.000Z')],
      'Asia/Ho_Chi_Minh',
      new Date('2026-10-02T02:00:00.000Z'),
    );

    // Mốc 00:00 ngày mai 03/10 giờ VN = 2026-10-02T17:00:00.000Z
    expect(nextDayEpoch.toISOString()).toBe('2026-10-02T17:00:00.000Z');
  });

  it('adjusts day 0 start to 12:00 when system recovers at noon under CURRENT_TIME mode', () => {
    // 12:00 trưa giờ VN ngày 02/10/2026 = 05:00 UTC
    const noonTodayUtc = new Date('2026-10-02T05:00:00.000Z');
    const planningEpoch = getPlanningEpoch(
      [noonTodayUtc],
      'Asia/Ho_Chi_Minh',
      noonTodayUtc,
    );

    // planningEpoch hôm nay: 2026-10-01T17:00:00.000Z (00:00 ngày 02/10 VN)
    expect(planningEpoch.toISOString()).toBe('2026-10-01T17:00:00.000Z');

    const windows = buildServiceDayWindows(
      planningEpoch,
      'Asia/Ho_Chi_Minh',
      '08:00',
      '17:00',
      2,
      {
        scheduleMode: 'CURRENT_TIME',
        effectiveStartTime: noonTodayUtc,
      },
    );

    // Ngày 0: Bắt đầu từ 12:00 (12 * 3600 = 43200s) đến 17:00 (17 * 3600 = 61200s)
    expect(windows[0].startSec).toBe(12 * 3600);
    expect(windows[0].endSec).toBe(17 * 3600);
    expect(windows[0].startsAt.toISOString()).toBe(noonTodayUtc.toISOString());

    // Ngày 1: Vẫn bắt đầu trọn vẹn từ 08:00 ngày mai
    expect(windows[1].startSec).toBe(24 * 3600 + 8 * 3600);
    expect(windows[1].endSec).toBe(24 * 3600 + 17 * 3600);
  });

  it('throws helpful error if CURRENT_TIME is attempted after workEndTime', () => {
    // 17:30 chiều giờ VN = 10:30 UTC
    const afterShiftUtc = new Date('2026-10-02T10:30:00.000Z');
    const planningEpoch = getPlanningEpoch([], 'Asia/Ho_Chi_Minh', afterShiftUtc);

    expect(() =>
      buildServiceDayWindows(
        planningEpoch,
        'Asia/Ho_Chi_Minh',
        '08:00',
        '17:00',
        1,
        {
          scheduleMode: 'CURRENT_TIME',
          effectiveStartTime: afterShiftUtc,
        },
      ),
    ).toThrow('Ca làm việc hôm nay đã kết thúc lúc 17:00');
  });

  it('throws helpful error if remaining time in current shift is less than minimum', () => {
    // 16:50 chiều giờ VN (còn 10 phút, dưới 15 phút tối thiểu) = 09:50 UTC
    const lateShiftUtc = new Date('2026-10-02T09:50:00.000Z');
    const planningEpoch = getPlanningEpoch([], 'Asia/Ho_Chi_Minh', lateShiftUtc);

    expect(() =>
      buildServiceDayWindows(
        planningEpoch,
        'Asia/Ho_Chi_Minh',
        '08:00',
        '17:00',
        1,
        {
          scheduleMode: 'CURRENT_TIME',
          effectiveStartTime: lateShiftUtc,
          minRemainingMinutes: 15,
        },
      ),
    ).toThrow('không đủ tối thiểu 15 phút');
  });
});

describe('current dispatch start', () => {
  const zone = 'Asia/Ho_Chi_Minh';
  const start = (earliest: Date) => resolveCurrentDispatchStart(earliest, zone, '08:00', '17:00');

  it('reserves compute and preparation time while keeping the rest of today', () => {
    const window = start(currentDispatchEarliest(new Date('2026-11-21T09:33:00+07:00'), 20, 7 * 60));
    expect(window.effectiveStartTime.toISOString()).toBe('2026-11-21T03:00:00.000Z');
    expect(window.planningEpoch.toISOString()).toBe('2026-11-20T17:00:00.000Z');
    expect(currentDispatchEarliest(new Date('2026-11-21T09:50:00+07:00'), 20).toISOString())
      .toBe('2026-11-21T03:10:00.000Z');
  });

  it('starts at opening before the shift and moves to the next day if less than 15 minutes remain', () => {
    expect(start(new Date('2026-11-21T07:45:00+07:00')).effectiveStartTime.toISOString())
      .toBe('2026-11-21T01:00:00.000Z');
    expect(start(new Date('2026-11-21T16:45:00+07:00')).effectiveStartTime.toISOString())
      .toBe('2026-11-21T09:45:00.000Z');
    const next = start(new Date('2026-11-21T16:46:00+07:00'));
    expect(next.effectiveStartTime.toISOString()).toBe('2026-11-22T01:00:00.000Z');
    expect(next.planningEpoch.toISOString()).toBe('2026-11-21T17:00:00.000Z');
  });

  it('extends overnight availability across days until the next booking when windowEndOverride is set', () => {
    const epoch = new Date('2026-11-29T00:00:00.000Z');
    const windows = buildServiceDayWindows(epoch, 'UTC', '08:00', '17:00', 3);
    const horizonEnd = windows[2].endsAt; // Day 2 17:00 -> 65 * 3600s
    expect(availableBeforeBooking(windows[0], [], 0, horizonEnd)).toBe((48 + 17) * 3600);
    // Day 1 booking at 10:00 with 2h mandatory inter-trip rest caps Day 0 overnight slot at Day 1 08:00 (32h).
    const day1Booking = [{
      startsAt: new Date('2026-11-30T10:00:00.000Z'),
      endsAt: new Date('2026-11-30T14:00:00.000Z'),
    }];
    expect(availableBeforeBooking(windows[0], day1Booking, 2 * 3_600_000, horizonEnd)).toBe(32 * 3600);
  });

  it('allows evening departure on day 0 when allowStartAfterWorkEnd is enabled', () => {
    const evening = new Date('2026-11-29T14:30:00.000Z'); // 21:30 UTC+7
    const resolved = resolveCurrentDispatchStart(evening, zone, '08:00', '17:00', true);
    expect(resolved.planningEpoch.toISOString()).toBe('2026-11-28T17:00:00.000Z'); // 00:00 ngày 29/11 UTC+7
    expect(resolved.effectiveStartTime.toISOString()).toBe(evening.toISOString());

    const windows = buildServiceDayWindows(
      resolved.planningEpoch,
      zone,
      '08:00',
      '17:00',
      2,
      {
        scheduleMode: 'CURRENT_TIME',
        effectiveStartTime: resolved.effectiveStartTime,
        allowStartAfterWorkEnd: true,
      },
    );
    expect(windows[0].startSec).toBe(21 * 3600 + 30 * 60);
    expect(windows[0].endSec).toBe(17 * 3600);
  });
});
