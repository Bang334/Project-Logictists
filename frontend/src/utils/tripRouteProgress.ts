import { calculateDistanceKm, type RouteProfile } from './geoSimulation';

type Point = { latitude: number; longitude: number };
type Stop = { latitude?: number; longitude?: number; sequence: number; status: string;
  actualArrivalTime: string | null; actualDepartureTime: string | null };

// Visual matching only. Never move the marker or infer an arrival from the projection.
function projections(route: RouteProfile, point: Point, start: number, end: number) {
  const { coordinates, cumulativeDistances } = route;
  const cos = Math.cos(point.latitude * Math.PI / 180);
  const matches: { km: number; offset: number }[] = [];
  for (let i = 1; i < coordinates.length; i++) {
    const base = cumulativeDistances[i - 1];
    if (base > end) break;
    if (cumulativeDistances[i] < start) continue;
    const [x, y] = coordinates[i - 1];
    const dx = coordinates[i][0] - x, dy = coordinates[i][1] - y;
    const span = cumulativeDistances[i] - base;
    if (span <= 0) continue;
    const u = ((point.longitude - x) * dx * cos * cos + (point.latitude - y) * dy) /
      (dx * dx * cos * cos + dy * dy);
    const km = Math.max(base, start, Math.min(base + span, end, base + u * span));
    const ratio = (km - base) / span;
    const offset = calculateDistanceKm(point.latitude, point.longitude, y + ratio * dy, x + ratio * dx);
    if (offset <= 0.15) matches.push({ km, offset });
  }
  return matches;
}

export function tripRouteProgress(route: RouteProfile, point: Point & { measuredAt: string; accuracyM?: number | null }, stops: Stop[]) {
  const total = route.totalDistanceKm;
  if (!(total > 0)) return { message: 'Chưa có tuyến để tính tiến độ.' };
  if (point.accuracyM != null && point.accuracyM > 35) return { message: 'Độ chính xác GPS thấp, chưa thể ước tính tiến độ.' };
  const measured = Date.parse(point.measuredAt);
  let start = 0, end = total;
  // Bound the search by the recorded visits at the time of the fix, including return trips.
  for (const stop of stops.filter(s => s.status !== 'SKIPPED').sort((a,b) => a.sequence-b.sequence)) {
    if (stop.latitude == null || stop.longitude == null) continue;
    const candidates = projections(route, {latitude:stop.latitude,longitude:stop.longitude}, start, total);
    if (!candidates.length) continue;
    const best = candidates.reduce((a,b) => b.offset < a.offset ? b : a);
    const milestone = candidates.find(p => p.offset <= best.offset + 0.005) ?? best;
    if (stop.actualDepartureTime && Date.parse(stop.actualDepartureTime) <= measured) {
      start = milestone.km;
      continue;
    }
    if (stop.actualArrivalTime && Date.parse(stop.actualArrivalTime) <= measured) start = milestone.km;
    end = milestone.km;
    break;
  }
  const matches = projections(route, point, start, end);
  if (!matches.length) return { message: 'Vị trí cách xa chặng kế hoạch, chưa thể ước tính tiến độ.' };
  const best = matches.reduce((a,b) => b.offset < a.offset ? b : a);
  if (matches.some(m => Math.abs(m.km-best.km)>0.15 && m.offset <= best.offset + 0.01)) {
    return { message: 'Tuyến đi qua vị trí này nhiều lần, chưa xác định được tiến độ.' };
  }
  return { km: best.km, total, percent: Math.floor(100 * best.km / total + 1e-8) };
}
