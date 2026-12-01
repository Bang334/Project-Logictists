import { expect, it } from 'vitest';
import { summarizeDriverActivity } from '../utils/dispatchDriverActivity';

it('counts distinct drivers working concurrently on each day, with half-open shifts', () => {
  expect(summarizeDriverActivity([
    { driver_id: 'A', start_time_sec: 80_000, end_time_sec: 87_000 },
    { driver_id: 'B', start_time_sec: 83_000, end_time_sec: 86_400 },
    { driver_id: 'B', start_time_sec: 86_400, end_time_sec: 88_000 },
    { driver_id: 'A', start_time_sec: 86_500, end_time_sec: 87_100 },
    { driver_id: 'C', start_time_sec: 87_100, end_time_sec: 88_000 },
    { start_time_sec: 1, end_time_sec: 200_000 },
  ])).toEqual([{ day: 1, peak: 2 }, { day: 2, peak: 2 }]);
});
