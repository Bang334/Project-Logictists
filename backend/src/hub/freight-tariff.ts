import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Cargo = { lengthMm: number; widthMm: number; heightMm: number; weightG: bigint };
export type FreightTariff = { routeId: string; referenceTripNumber: string; referenceRevision: string;
  operatingCostVnd: number; referenceLoadKg: number; minimumVnd: number; volumetricKgPerM3: number };
type NetworkFreightRate = {
  routeId: string; policyVersion: number;
  rateVndPerKg: number; minimumVnd: number; volumetricKgPerM3: number;
};
type NetworkFreightLeg = NetworkFreightRate & (
  { kind: 'NETWORK_DISTANCE'; distanceMeters: number } |
  { kind: 'NETWORK_DEFAULT'; referenceRouteId: string }
);
type FreightLeg = FreightTariff | NetworkFreightLeg;

export const networkFreightPolicyId = 'network';

export function networkFreightLeg(policy: { version: number; rule: Prisma.JsonValue }, routeId: string): NetworkFreightLeg | null {
  const rule = policy.rule;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
      !whole(rule.operatingCostVnd, 1) || !whole(rule.referenceLoadKg, 1) || !whole(rule.referenceDistanceMeters, 1) ||
      !whole(rule.volumetricKgPerM3, 1) || !whole(rule.minimumVnd, 0) || !whole(rule.marginPercent, 0) || rule.marginPercent >= 100 ||
      !rule.distanceByRoute || typeof rule.distanceByRoute !== 'object' || Array.isArray(rule.distanceByRoute)) {
    throw new ConflictException('Biểu cước chung không hợp lệ.');
  }
  if (!Object.prototype.hasOwnProperty.call(rule.distanceByRoute, routeId)) {
    const fallback = rule.defaultRate;
    if (fallback === undefined) return null;
    if (!fallback || typeof fallback !== 'object' || Array.isArray(fallback) ||
        !whole(fallback.rateVndPerKg, 1) || fallback.rateVndPerKg > 999_999_999 ||
        typeof fallback.referenceRouteId !== 'string' || !fallback.referenceRouteId.trim()) {
      throw new ConflictException('Biểu cước mặc định không hợp lệ.');
    }
    return { kind: 'NETWORK_DEFAULT', routeId, policyVersion: policy.version, referenceRouteId: fallback.referenceRouteId,
      rateVndPerKg: fallback.rateVndPerKg, minimumVnd: rule.minimumVnd, volumetricKgPerM3: rule.volumetricKgPerM3 };
  }
  const distanceMeters = rule.distanceByRoute[routeId];
  if (!whole(distanceMeters, 1)) throw new ConflictException('Quãng đường tính cước không hợp lệ.');
  // Charge the first 100 km at full weight, the next 200 at 80%, then the remainder at 60%.
  const weightedMeters = (meters: number) => BigInt(Math.min(meters, 100_000)) * 100n +
    BigInt(Math.max(0, Math.min(meters - 100_000, 200_000))) * 80n + BigInt(Math.max(0, meters - 300_000)) * 60n;
  const numerator = BigInt(rule.operatingCostVnd) * weightedMeters(distanceMeters) * 100n;
  const denominator = BigInt(rule.referenceLoadKg) * weightedMeters(rule.referenceDistanceMeters) * BigInt(100 - rule.marginPercent);
  const rate = (numerator + denominator - 1n) / denominator;
  if (rate > 999_999_999n) throw new ConflictException('Đơn giá vượt giới hạn lưu trữ.');
  return { kind: 'NETWORK_DISTANCE', routeId, policyVersion: policy.version, distanceMeters,
    rateVndPerKg: Number(rate), minimumVnd: rule.minimumVnd, volumetricKgPerM3: rule.volumetricKgPerM3 };
}

export function readFreightTariff(value: Prisma.JsonValue): FreightTariff | null {
  if (value == null) return null;
  if (typeof value === 'object' && !Array.isArray(value) && typeof value.routeId === 'string' &&
    typeof value.referenceTripNumber === 'string' && typeof value.referenceRevision === 'string' &&
    whole(value.operatingCostVnd, 1) && whole(value.referenceLoadKg, 1) &&
    whole(value.minimumVnd, 0) && whole(value.volumetricKgPerM3, 1)) {
    return { routeId: value.routeId, referenceTripNumber: value.referenceTripNumber, referenceRevision: value.referenceRevision,
      operatingCostVnd: value.operatingCostVnd, referenceLoadKg: value.referenceLoadKg,
      minimumVnd: value.minimumVnd, volumetricKgPerM3: value.volumetricKgPerM3 };
  }
  throw new ConflictException('Biểu cước tuyến không hợp lệ.');
}

function whole(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

export function readFreightSnapshot(value: Prisma.JsonValue): FreightLeg[] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || !value.length || value.some(entry => entry == null)) throw new ConflictException('Thiếu bản chụp biểu cước của đơn.');
  return value.map(entry => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) &&
      (entry.kind === 'NETWORK_DISTANCE' || entry.kind === 'NETWORK_DEFAULT')) {
      const { kind, routeId, policyVersion, rateVndPerKg, minimumVnd, volumetricKgPerM3 } = entry;
      if (typeof routeId !== 'string' || !whole(policyVersion, 1) ||
          !whole(rateVndPerKg, 1) || !whole(minimumVnd, 0) || !whole(volumetricKgPerM3, 1)) {
        throw new ConflictException('Bản chụp biểu cước chung không hợp lệ.');
      }
      const rate = { routeId, policyVersion, rateVndPerKg, minimumVnd, volumetricKgPerM3 };
      if (kind === 'NETWORK_DISTANCE' && whole(entry.distanceMeters, 1)) return { kind, ...rate, distanceMeters: entry.distanceMeters };
      if (kind === 'NETWORK_DEFAULT' && typeof entry.referenceRouteId === 'string' && entry.referenceRouteId.trim()) {
        return { kind, ...rate, referenceRouteId: entry.referenceRouteId };
      }
      throw new ConflictException('Bản chụp biểu cước chung không hợp lệ.');
    }
    const tariff = readFreightTariff(entry);
    if (!tariff) throw new ConflictException('Thiếu biểu cước chặng.');
    return tariff;
  });
}

export function calculateFreight(tariffs: FreightLeg[], packages: Cargo[], surchargeVnd: number) {
  if (!packages.length || !whole(surchargeVnd, 0) || packages.some(pkg =>
    ![pkg.lengthMm, pkg.widthMm, pkg.heightMm].every(value => whole(value, 1)) || pkg.weightG <= 0n)) {
    throw new ConflictException('Thiếu số đo hoặc phụ phí hợp lệ để tính cước.');
  }
  const legs = tariffs.map(tariff => {
    // Each term below stores kg × 1e9. Round once after summing chargeable weight.
    const scaledKg = packages.reduce((sum, pkg) => {
      const actual = pkg.weightG * 1_000_000n;
      const volumetric = BigInt(pkg.lengthMm) * BigInt(pkg.widthMm) * BigInt(pkg.heightMm) * BigInt(tariff.volumetricKgPerM3);
      return sum + (actual > volumetric ? actual : volumetric);
    }, 0n);
    const kg = (scaledKg + 999_999_999n) / 1_000_000_000n;
    if ('kind' in tariff) return kg * BigInt(tariff.rateVndPerKg);
    const load = BigInt(tariff.referenceLoadKg);
    const rate = (BigInt(tariff.operatingCostVnd) + load - 1n) / load;
    return kg * rate;
  });
  const subtotal = legs.reduce((sum, amount) => sum + amount, 0n);
  const minimum = tariffs.reduce((sum, tariff) => sum + BigInt(tariff.minimumVnd), 0n);
  const total = (subtotal > minimum ? subtotal : minimum) + BigInt(surchargeVnd);
  if (total > 999_999_999n) throw new ConflictException('Cước vượt giới hạn của đơn. Cần kiểm tra số đo và biểu cước.');
  return Number(total);
}

export function referencedOperatingCost(value: Prisma.JsonValue): number {
  const operating = value && typeof value === 'object' && !Array.isArray(value) ? value.operating : null;
  if (!operating || typeof operating !== 'object' || Array.isArray(operating)) {
    throw new ConflictException('Chuyến tham chiếu chưa có chi tiết dự toán của bộ tối ưu.');
  }
  const amounts = ['FUEL', 'VEHICLE', 'DRIVER', 'TOLL', 'OVERNIGHT'].map(key => operating[key]);
  if (!amounts.every(amount => whole(amount, 0))) throw new ConflictException('Dự toán chuyến thiếu khoản chi phí vận hành.');
  const total = amounts.reduce<number>((sum, amount) => sum + Number(amount), 0);
  if (!whole(total, 1) || total > 999_999_999) throw new ConflictException('Tổng dự toán vận hành chuyến không hợp lệ.');
  return total;
}
