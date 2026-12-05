import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { assertDispatchableOrder } from './order-contract';
import { serializePackageTotals } from './package-measurements';

export const hubReadyOrderSelect = {
  id: true, orderNumber: true, branchId: true, createdAt: true,
  status: true, packageDataStatus: true, transportMode: true, reviewStatus: true, serviceConfirmedAt: true,
  stops: {
    orderBy: { sequence: 'asc' },
    select: {
      id: true, type: true, sequence: true, locationId: true, latitude: true, longitude: true,
      windowBasis: true, windowStart: true, windowEnd: true, serviceDurationMinutes: true,
      location: { select: { code: true, name: true, address: true } },
    },
  },
  items: {
    orderBy: { id: 'asc' },
    select: {
      quantity: true,
      packages: {
        orderBy: { packageCode: 'asc' },
        select: {
          id: true, packageCode: true, lengthMm: true, widthMm: true, heightMm: true, weightG: true,
          status: true, currentLocationId: true, currentTripId: true, cargoKind: true,
        },
      },
    },
  },
} satisfies Prisma.OrderSelect;

type HubReadyOrderRecord = Prisma.OrderGetPayload<{ select: typeof hubReadyOrderSelect }>;

export function serializeHubReadyOrder(order: HubReadyOrderRecord) {
  assertDispatchableOrder(order);
  const packages = order.items.flatMap(item => item.packages);
  const totals = serializePackageTotals(packages);
  return {
    id: order.id, orderNumber: order.orderNumber, branchId: order.branchId,
    totalPackages: totals.totalPackages,
    totalWeightKg: Number(totals.totalWeightG) / 1000,
    totalVolumeM3: Number(totals.totalVolumeMm3) / 1e9,
    stops: order.stops.map(stop => {
      if (!stop.locationId || !stop.location) {
        throw new ConflictException({ code: 'HUB_READY_WAREHOUSE_MISSING', message: 'Điểm lấy/giao của đơn READY thiếu thông tin kho.' });
      }
      return {
        id: stop.id, type: stop.type, sequence: stop.sequence, locationId: stop.locationId,
        warehouseCode: stop.location.code, warehouseName: stop.location.name, address: stop.location.address,
        latitude: stop.latitude, longitude: stop.longitude, windowStart: stop.windowStart, windowEnd: stop.windowEnd,
        serviceDurationMinutes: stop.serviceDurationMinutes,
      };
    }),
    packages: packages.map(pkg => ({
      id: pkg.id, packageCode: pkg.packageCode,
      lengthMm: pkg.lengthMm, widthMm: pkg.widthMm, heightMm: pkg.heightMm, weightG: pkg.weightG.toString(),
    })),
  };
}
