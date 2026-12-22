import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MapboxService } from '../mapbox/mapbox.service';
import { manualPlanningDistanceKm } from '../trips/manual-planning-radius';

const replacementLimitMeters = 20_000;
export const receivingWarehouse = {
  active: true, type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true },
} satisfies Prisma.LocationWhereInput;
export const optionSelection = {
  id: true, code: true, name: true, address: true, latitude: true, longitude: true, updatedAt: true,
  receivingFull: true,
} satisfies Prisma.LocationSelect;
type WarehouseOption = Prisma.LocationGetPayload<{ select: typeof optionSelection }>;

export function requestedPoint(addresses: Prisma.JsonValue, end: 'sender' | 'recipient') {
  const point = addresses && typeof addresses === 'object' && !Array.isArray(addresses) ? addresses[end] : null;
  if (!point || typeof point !== 'object' || Array.isArray(point) ||
    typeof point.latitude !== 'number' || typeof point.longitude !== 'number' ||
    !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) ||
    Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180) {
    throw new ConflictException('Thiếu tọa độ địa chỉ gửi hoặc nhận. Cần khách cập nhật địa chỉ trước khi đề xuất kho khác.');
  }
  return { latitude: point.latitude, longitude: point.longitude };
}

export async function nearbyWarehouseOptions(routing: MapboxService, point: ReturnType<typeof requestedPoint>,
  candidates: WarehouseOption[], end: 'sender' | 'recipient', limitMeters = replacementLimitMeters, signal?: AbortSignal) {
  const near = Number.isFinite(limitMeters)
    ? candidates.filter(candidate => manualPlanningDistanceKm(point, candidate) * 1000 <= limitMeters)
    : candidates;
  const results: Array<WarehouseOption & { distanceMeters: number }> = [];
  for (let start = 0; start < near.length; start += 9) {
    const batch = near.slice(start, start + 9);
    const matrix = await routing.getRoadMatrix([[point.longitude, point.latitude],
      ...batch.map((candidate): [number, number] => [candidate.longitude, candidate.latitude])], signal ? { signal } : undefined);
    batch.forEach((candidate, index) => {
      const meters = end === 'sender' ? matrix.distancesMeters[0]?.[index + 1] : matrix.distancesMeters[index + 1]?.[0];
      const samePoint = candidate.latitude === point.latitude && candidate.longitude === point.longitude;
      if (Number.isFinite(meters) && (meters > 0 || (meters === 0 && samePoint)) && meters <= limitMeters) {
        results.push({ ...candidate, distanceMeters: meters });
      }
    });
  }
  return results.sort((a, b) => a.distanceMeters - b.distanceMeters || a.code.localeCompare(b.code));
}
