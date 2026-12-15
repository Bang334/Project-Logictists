import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Cargo = { lengthMm: number; widthMm: number; heightMm: number; weightG: bigint };
export type FreightTariff = { routeId: string; referenceTripNumber: string; referenceRevision: string;
  operatingCostVnd: number; referenceLoadKg: number; minimumVnd: number; volumetricKgPerM3: number };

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

export function readFreightSnapshot(value: Prisma.JsonValue): FreightTariff[] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || !value.length || value.some(entry => entry == null)) throw new ConflictException('Thiếu bản chụp biểu cước của đơn.');
  return value.map(entry => {
    const tariff = readFreightTariff(entry);
    if (!tariff) throw new ConflictException('Thiếu biểu cước chặng.');
    return tariff;
  });
}

export function calculateFreight(tariffs: FreightTariff[], packages: Cargo[], surchargeVnd: number) {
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
