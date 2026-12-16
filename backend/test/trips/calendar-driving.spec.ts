import { maximumCalendarDrivingSeconds, startOfWeekInTimeZone } from '../../src/trips/interprovincial-policy';

describe('Vietnam driving weeks', () => {
  const hour = 3_600_000;
  const monday = Date.parse('2026-12-21T00:00:00+07:00');
  it('uses local midnight on Monday, including a Sunday timestamp with milliseconds', () => {
    expect(startOfWeekInTimeZone(new Date(monday - 1)).getTime()).toBe(monday - 168 * hour);
    expect(startOfWeekInTimeZone(new Date(monday)).getTime()).toBe(monday);
  });

  it('splits a drive across midnight and rejects a one-second excess within a week', () => {
    const history = [
      { start: monday - 120 * hour, end: monday - 73 * hour },
      { start: monday - hour, end: monday + 2 * hour },
      { start: monday + 3 * hour, end: monday + 49 * hour },
    ];
    expect(maximumCalendarDrivingSeconds(history, monday)).toBe(48 * 3600);
    expect(maximumCalendarDrivingSeconds([...history, { start: monday - 3 * hour, end: monday - 3 * hour + 1000 }], monday))
      .toBe(48 * 3600 + 1);
  });
});
