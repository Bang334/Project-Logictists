import type { OptimizedRouteUI } from '../types';

const SECONDS_PER_DAY = 86_400;

export function summarizeDriverActivity(
  routes: Pick<OptimizedRouteUI, 'driver_id' | 'start_time_sec' | 'end_time_sec'>[],
) {
  const eventsByDay = new Map<number, { time: number; driverId: string; change: number }[]>();
  for (const { driver_id: driverId, start_time_sec: start, end_time_sec: end } of routes) {
    if (!driverId || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    for (let day = Math.floor(start / SECONDS_PER_DAY); day * SECONDS_PER_DAY < end; day += 1) {
      const events = eventsByDay.get(day) ?? [];
      events.push(
        { time: Math.max(start, day * SECONDS_PER_DAY), driverId, change: 1 },
        { time: Math.min(end, (day + 1) * SECONDS_PER_DAY), driverId, change: -1 },
      );
      eventsByDay.set(day, events);
    }
  }

  return [...eventsByDay.entries()].sort(([a], [b]) => a - b).map(([day, events]) => {
    events.sort((a, b) => a.time - b.time || a.change - b.change);
    const active = new Map<string, number>();
    let peak = 0;
    for (const { driverId, change } of events) {
      const count = (active.get(driverId) ?? 0) + change;
      if (count === 0) active.delete(driverId);
      else active.set(driverId, count);
      peak = Math.max(peak, active.size);
    }
    return { day: day + 1, peak };
  });
}
