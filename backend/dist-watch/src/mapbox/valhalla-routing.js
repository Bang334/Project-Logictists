"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ValhallaRouting = exports.VALHALLA_AUTO_COSTING_OPTIONS = exports.VALHALLA_AUTO_TOP_SPEED_KPH = void 0;
exports.simplifyLegCoordinates = simplifyLegCoordinates;
const common_1 = require("@nestjs/common");
const axios_1 = require("axios");
const road_matrix_repair_1 = require("./road-matrix-repair");
exports.VALHALLA_AUTO_TOP_SPEED_KPH = 100;
exports.VALHALLA_AUTO_COSTING_OPTIONS = {
    auto: {
        top_speed: exports.VALHALLA_AUTO_TOP_SPEED_KPH,
    },
};
const MATRIX_BLOCK_SIZE = 100;
const MATRIX_CONCURRENCY = 4;
const toLocation = ([lon, lat]) => ({ lat, lon });
const ROUTE_GEOMETRY_SIMPLIFY_TOLERANCE_DEG = 0.00025;
function perpendicularDistanceDeg(point, start, end) {
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    if (dx === 0 && dy === 0) {
        return Math.hypot(point[0] - start[0], point[1] - start[1]);
    }
    const t = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy);
    const clampedT = Math.max(0, Math.min(1, t));
    return Math.hypot(point[0] - (start[0] + clampedT * dx), point[1] - (start[1] + clampedT * dy));
}
function simplifyLegCoordinates(points, toleranceDeg = ROUTE_GEOMETRY_SIMPLIFY_TOLERANCE_DEG) {
    if (points.length <= 2)
        return points;
    const keep = new Uint8Array(points.length);
    keep[0] = 1;
    keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    while (stack.length > 0) {
        const [first, last] = stack.pop();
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
    const simplified = [];
    for (let i = 0; i < points.length; i++) {
        if (keep[i])
            simplified.push(points[i]);
    }
    return simplified;
}
function decodeShape(shape) {
    let index = 0;
    const readDelta = () => {
        let value = 0;
        for (let shift = 0; shift <= 30; shift += 5) {
            const chunk = shape.charCodeAt(index++) - 63;
            if (!Number.isInteger(chunk) || chunk < 0 || chunk > 63)
                break;
            value |= (chunk & 31) << shift;
            if (chunk < 32)
                return value & 1 ? ~(value >>> 1) : value >>> 1;
        }
        throw new common_1.BadGatewayException('Valhalla trả hình tuyến không hợp lệ.');
    };
    const coordinates = [];
    let latitude = 0;
    let longitude = 0;
    while (index < shape.length) {
        latitude += readDelta();
        longitude += readDelta();
        coordinates.push([longitude / 1e6, latitude / 1e6]);
    }
    return coordinates;
}
class ValhallaRouting {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
        this.profile = 'auto';
    }
    async post(path, body, signal) {
        try {
            const { data } = await axios_1.default.post(new URL(path, this.baseUrl).toString(), {
                ...body,
                costing: this.profile,
                ...(this.profile === 'auto' ? { costing_options: exports.VALHALLA_AUTO_COSTING_OPTIONS } : {}),
                units: 'kilometers',
            }, { signal, timeout: path === '/sources_to_targets' ? 180_000 : 45_000 });
            return data;
        }
        catch (error) {
            if (axios_1.default.isCancel(error) || signal?.aborted)
                throw error;
            const status = axios_1.default.isAxiosError(error) ? error.response?.status : undefined;
            throw new common_1.BadGatewayException(status
                ? `Valhalla không tính được đường cho các điểm yêu cầu (HTTP ${status}).`
                : 'Không kết nối được Valhalla. Kiểm tra dịch vụ tính đường và dữ liệu Việt Nam.');
        }
    }
    async route(points, signal) {
        const { trip } = await this.post('/route', { locations: points.map(toLocation), shape_format: 'polyline6' }, signal);
        if (trip?.legs?.length !== points.length - 1 || !trip.summary ||
            !Number.isFinite(trip.summary.length) || !Number.isFinite(trip.summary.time)) {
            throw new common_1.BadGatewayException('Valhalla trả kết quả tuyến thiếu chặng hoặc số liệu.');
        }
        const coordinates = [];
        const waypointIndices = [0];
        for (const leg of trip.legs) {
            const rawPath = typeof leg.shape === 'string' ? decodeShape(leg.shape) : [];
            if (!rawPath.length || rawPath.some(([lon, lat]) => Math.abs(lon) > 180 || Math.abs(lat) > 90)) {
                throw new common_1.BadGatewayException('Valhalla trả hình tuyến không hợp lệ.');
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
    async matrix(points, signal, base) {
        const locations = points.map(toLocation);
        const baseSize = base?.distancesMeters.length ?? 0;
        const distancesMeters = locations.map((_, index) => base?.distancesMeters[index]?.slice() ?? []);
        const durationsSeconds = locations.map((_, index) => base?.durationsSeconds[index]?.slice() ?? []);
        const ranges = [];
        for (const [start, end] of [[0, baseSize], [baseSize, locations.length]]) {
            for (let offset = start; offset < end; offset += MATRIX_BLOCK_SIZE) {
                ranges.push([offset, Math.min(offset + MATRIX_BLOCK_SIZE, end)]);
            }
        }
        const blocks = [];
        for (const [row, rowEnd] of ranges) {
            for (const [column, columnEnd] of ranges) {
                if (row >= baseSize || column >= baseSize) {
                    blocks.push([row, rowEnd, column, columnEnd]);
                }
            }
        }
        const abort = new AbortController();
        const blockSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
        const fillBlock = async ([row, rowEnd, column, columnEnd]) => {
            const sources = locations.slice(row, rowEnd);
            const targets = locations.slice(column, columnEnd);
            const result = await this.post('/sources_to_targets', { sources, targets, verbose: false }, blockSignal);
            const { distances, durations } = result.sources_to_targets ?? {};
            if (result.units !== 'kilometers') {
                throw new common_1.BadGatewayException('Valhalla trả ma trận sai đơn vị khoảng cách.');
            }
            if (!Array.isArray(distances) || !Array.isArray(durations) ||
                distances.length !== sources.length || durations.length !== sources.length ||
                distances.some(values => !Array.isArray(values) || values.length !== targets.length) ||
                durations.some(values => !Array.isArray(values) || values.length !== targets.length)) {
                throw new common_1.BadGatewayException('Valhalla trả ma trận sai kích thước.');
            }
            for (let i = 0; i < sources.length; i++) {
                for (let j = 0; j < targets.length; j++) {
                    let distance = distances[i][j];
                    let duration = durations[i][j];
                    if (distance === null || duration === null) {
                        try {
                            const route = await this.route([points[row + i], points[column + j]], blockSignal);
                            distance = route.distanceKm;
                            duration = route.durationMinutes * 60;
                        }
                        catch (error) {
                            if (axios_1.default.isCancel(error) || blockSignal.aborted)
                                throw error;
                            throw new common_1.BadGatewayException(`Valhalla không xác minh được tuyến đường cho cặp tọa độ ${row + i} → ${column + j}.`);
                        }
                    }
                    if (typeof distance !== 'number' || typeof duration !== 'number' ||
                        !Number.isFinite(distance) || !Number.isFinite(duration) || distance < 0 || duration < 0) {
                        throw new common_1.BadGatewayException(`Valhalla không có đường hợp lệ cho cặp tọa độ ${row + i} → ${column + j}.`);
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
        }
        finally {
            abort.abort();
        }
        (0, road_matrix_repair_1.repairParetoDominatedMatrixPairs)(distancesMeters, durationsSeconds);
        return { distancesMeters, durationsSeconds };
    }
}
exports.ValhallaRouting = ValhallaRouting;
//# sourceMappingURL=valhalla-routing.js.map