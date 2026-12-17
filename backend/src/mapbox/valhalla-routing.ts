import { BadGatewayException } from '@nestjs/common';
import axios from 'axios';
import type { DirectionsResult, RoadMatrixResult } from './mapbox.service';
import { repairParetoDominatedMatrixPairs } from './road-matrix-repair';

export const VALHALLA_AUTO_TOP_SPEED_KPH = 100;
export const VALHALLA_AUTO_COSTING_OPTIONS = {
  auto: {
    top_speed: VALHALLA_AUTO_TOP_SPEED_KPH,
  },
} as const;

type Coordinate = [number, number];
type Location = { lat: number; lon: number };
const MATRIX_BLOCK_SIZE = 100;
const MATRIX_CONCURRENCY = 4;
const toLocation = ([lon, lat]: Coordinate): Location => ({ lat, lon });

const ROUTE_GEOMETRY_SIMPLIFY_TOLERANCE_DEG = 0.00025;

function perpendicularDistanceDeg(
  point: Coordinate,
  start: Coordinate,
  end: Coordinate,
): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  if (dx === 0 && dy === 0) {
    return Math.hypot(point[0] - start[0], point[1] - start[1]);
  }
  const t = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy);
  const clampedT = Math.max(0, Math.min(1, t));
  return Math.hypot(point[0] - (start[0] + clampedT * dx), point[1] - (start[1] + clampedT * dy));
}

/**
 * Ramer-Douglas-Peucker simplification per route leg (~25m tolerance) so
 * long-haul Vietnam routes stay smooth on the map without bloating JSONB snapshots.
 */
export function simplifyLegCoordinates(
  points: Coordinate[],
  toleranceDeg = ROUTE_GEOMETRY_SIMPLIFY_TOLERANCE_DEG,
): Coordinate[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDist = 0;
    let maxIdx = -1;
    for (let i = first + 1; i < last; i++) {
      const dist = perpendicularDistanceDeg(points[i], points[first], points[last]);
      if (dist > maxDist) {
        maxDist = dist;
        maxIdx = i;
      }
    }
    if (maxDist > toleranceDeg && maxIdx > first && maxIdx < last) {
      keep[maxIdx] = 1;
      stack.push([first, maxIdx], [maxIdx, last]);
    }
  }
  const simplified: Coordinate[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) simplified.push(points[i]);
  }
  return simplified;
}

function decodeShape(shape: string): Coordinate[] {
  let index = 0;
  const readDelta = () => {
    let value = 0;
    for (let shift = 0; shift <= 30; shift += 5) {
      const chunk = shape.charCodeAt(index++) - 63;
      if (!Number.isInteger(chunk) || chunk < 0 || chunk > 63) break;
      value |= (chunk & 31) << shift;
      if (chunk < 32) return value & 1 ? ~(value >>> 1) : value >>> 1;
    }
    throw new BadGatewayException('Valhalla trả hình tuyến không hợp lệ.');
  };
  const coordinates: Coordinate[] = [];
  let latitude = 0;
  let longitude = 0;
  while (index < shape.length) {
    latitude += readDelta();
    longitude += readDelta();
    coordinates.push([longitude / 1e6, latitude / 1e6]);
  }
  return coordinates;
}

export type EtaRoutingFailure = 'NO_SUITABLE_EDGE' | 'INVALID_ROUTING_LOCATION' | 'ROUTE_NOT_FOUND'
  | 'ROUTING_REQUEST_REJECTED' | 'ROUTING_UNAVAILABLE';

export class EtaRoutingError extends BadGatewayException {
  constructor(readonly reason: EtaRoutingFailure, readonly cacheable = false) {
    super(reason);
  }
}

export class ValhallaRouting {
  readonly profile = 'auto';
  constructor(private readonly baseUrl: string) {}

  private async post<T>(path: string, body: object, signal?: AbortSignal, forEta = false): Promise<T> {
    try {
      const { data } = await axios.post<T>(new URL(path, this.baseUrl).toString(), {
        ...body,
        costing: this.profile,
        ...(this.profile === 'auto' ? { costing_options: VALHALLA_AUTO_COSTING_OPTIONS } : {}),
        units: 'kilometers',
      }, { signal, timeout: path === '/sources_to_targets' ? 180_000 : 45_000 });
      return data;
    } catch (error) {
      if (forEta) {
        const response = axios.isAxiosError(error) ? error.response : undefined;
        if (response?.status === 400) {
          const code: unknown = response.data?.error_code;
          if (code === 171) throw new EtaRoutingError('NO_SUITABLE_EDGE', true);
          if (code === 442) throw new EtaRoutingError('ROUTE_NOT_FOUND', true);
          throw new EtaRoutingError('ROUTING_REQUEST_REJECTED', true);
        }
        throw new EtaRoutingError('ROUTING_UNAVAILABLE');
      }
      if (axios.isCancel(error) || signal?.aborted) throw error;
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      throw new BadGatewayException(status
        ? `Valhalla không tính được đường cho các điểm yêu cầu (HTTP ${status}).`
        : 'Không kết nối được Valhalla. Kiểm tra dịch vụ tính đường và dữ liệu Việt Nam.');
    }
  }

  async route(points: Coordinate[], signal?: AbortSignal): Promise<DirectionsResult> {
    const { trip } = await this.post<{
      trip?: { legs?: Array<{ shape: string }>; summary?: { length: number; time: number } };
    }>('/route', { locations: points.map(toLocation), shape_format: 'polyline6' }, signal);
    if (trip?.legs?.length !== points.length - 1 || !trip.summary ||
        !Number.isFinite(trip.summary.length) || !Number.isFinite(trip.summary.time)) {
      throw new BadGatewayException('Valhalla trả kết quả tuyến thiếu chặng hoặc số liệu.');
    }
    const coordinates: Coordinate[] = [];
    const waypointIndices = [0];
    for (const leg of trip.legs) {
      const rawPath = typeof leg.shape === 'string' ? decodeShape(leg.shape) : [];
      if (!rawPath.length || rawPath.some(([lon, lat]) => Math.abs(lon) > 180 || Math.abs(lat) > 90)) {
        throw new BadGatewayException('Valhalla trả hình tuyến không hợp lệ.');
      }
      const path = simplifyLegCoordinates(rawPath);
      coordinates.push(...path.slice(coordinates.length && path.length > 1 ? 1 : 0));
      waypointIndices.push(coordinates.length - 1);
    }
    return {
      distanceKm: trip.summary.length,
      durationMinutes: trip.summary.time / 60,
      geometry: { type: 'LineString', coordinates, waypoint_indices: waypointIndices },
      waypoints: waypointIndices.map(index => ({ location: coordinates[index], name: '' })),
    };
  }

  async travelSeconds(points: Coordinate[], signal: AbortSignal): Promise<number[]> {
    if (points.length < 2 || points.some(([lon, lat]) =>
      !Number.isFinite(lon) || Math.abs(lon) > 180 || !Number.isFinite(lat) || Math.abs(lat) > 90)) {
      throw new EtaRoutingError('INVALID_ROUTING_LOCATION');
    }
    const { trip } = await this.post<{ trip?: { legs?: Array<{ summary?: { time?: number } }> } }>(
      '/route', { locations: points.map(toLocation) }, signal, true,
    );
    if (trip?.legs?.length !== points.length - 1) throw new BadGatewayException('Valhalla returned incomplete legs.');
    return trip.legs.map(leg => {
      const seconds = leg.summary?.time;
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
        throw new BadGatewayException('Valhalla returned an invalid leg duration.');
      }
      return seconds;
    });
  }

  async matrix(
    points: Coordinate[],
    signal?: AbortSignal,
    base?: RoadMatrixResult,
  ): Promise<RoadMatrixResult> {
    const locations = points.map(toLocation);
    const baseSize = base?.distancesMeters.length ?? 0;
    const distancesMeters = locations.map((_, index) => base?.distancesMeters[index]?.slice() ?? []);
    const durationsSeconds = locations.map((_, index) => base?.durationsSeconds[index]?.slice() ?? []);
    const ranges: Array<[start: number, end: number]> = [];
    for (const [start, end] of [[0, baseSize], [baseSize, locations.length]]) {
      for (let offset = start; offset < end; offset += MATRIX_BLOCK_SIZE) {
        ranges.push([offset, Math.min(offset + MATRIX_BLOCK_SIZE, end)]);
      }
    }
    const blocks: Array<[number, number, number, number]> = [];
    for (const [row, rowEnd] of ranges) {
      for (const [column, columnEnd] of ranges) {
        if (row >= baseSize || column >= baseSize) {
          blocks.push([row, rowEnd, column, columnEnd]);
        }
      }
    }
    const abort = new AbortController();
    const blockSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    const fillBlock = async ([row, rowEnd, column, columnEnd]: (typeof blocks)[number]) => {
      const sources = locations.slice(row, rowEnd);
      const targets = locations.slice(column, columnEnd);
      const result = await this.post<{
        units?: string;
        sources_to_targets?: {
          distances?: Array<Array<number | null>>;
          durations?: Array<Array<number | null>>;
        };
      }>('/sources_to_targets', { sources, targets, verbose: false }, blockSignal);
      const { distances, durations } = result.sources_to_targets ?? {};
      if (result.units !== 'kilometers') {
        throw new BadGatewayException('Valhalla trả ma trận sai đơn vị khoảng cách.');
      }
      if (!Array.isArray(distances) || !Array.isArray(durations) ||
          distances.length !== sources.length || durations.length !== sources.length ||
          distances.some(values => !Array.isArray(values) || values.length !== targets.length) ||
          durations.some(values => !Array.isArray(values) || values.length !== targets.length)) {
        throw new BadGatewayException('Valhalla trả ma trận sai kích thước.');
      }
      for (let i = 0; i < sources.length; i++) {
        for (let j = 0; j < targets.length; j++) {
          let distance = distances[i][j];
          let duration = durations[i][j];
          if (distance === null || duration === null) {
            // CostMatrix can miss a connection that the point-to-point router finds.
            try {
              const route = await this.route([points[row + i], points[column + j]], blockSignal);
              distance = route.distanceKm;
              duration = route.durationMinutes * 60;
            } catch (error) {
              if (axios.isCancel(error) || blockSignal.aborted) throw error;
              throw new BadGatewayException(
                `Valhalla không xác minh được tuyến đường cho cặp tọa độ ${row + i} → ${column + j}.`,
              );
            }
          }
          if (typeof distance !== 'number' || typeof duration !== 'number' ||
              !Number.isFinite(distance) || !Number.isFinite(duration) || distance < 0 || duration < 0) {
            throw new BadGatewayException(`Valhalla không có đường hợp lệ cho cặp tọa độ ${row + i} → ${column + j}.`);
          }
          distancesMeters[row + i][column + j] = Math.round(distance * 1000);
          durationsSeconds[row + i][column + j] = Math.round(duration);
        }
      }
    };
    try {
      for (let start = 0; start < blocks.length; start += MATRIX_CONCURRENCY) {
        await Promise.all(blocks.slice(start, start + MATRIX_CONCURRENCY).map(fillBlock));
      }
    } finally {
      abort.abort();
    }
    repairParetoDominatedMatrixPairs(distancesMeters, durationsSeconds);
    return { distancesMeters, durationsSeconds };
  }
}
