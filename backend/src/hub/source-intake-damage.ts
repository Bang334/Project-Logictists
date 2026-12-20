import { Prisma } from '@prisma/client';
import { hasOptionalTopLoadProtection, TOP_LOAD_PROTECTION_CHARGE } from '../orders/top-load-protection';
import { calculateFreight, networkFreightLeg, networkFreightPolicyId, readFreightSnapshot, readFreightTariff } from './freight-tariff';
import { currentHubRouteWhere } from './hub-service-routes';
import { readIntake } from './source-intake';

export const sourceReceiptAt = (locationId: string) => ({
  locationId, receiptType: 'FROM_SHIPPER', status: 'CONFIRMED',
} satisfies Prisma.WarehouseReceiptWhereInput);

export const sourceDamageEvidence = (locationId: string): Prisma.PackageWhereInput => ({
  status: 'DAMAGED', orderItemId: { not: null }, currentTripId: null, currentLocationId: locationId,
  warehouseReceiptItems: { some: { result: 'RECEIVED', condition: 'DAMAGED', receipt: sourceReceiptAt(locationId) } },
});

export const excludedSourcePackages = { orderItemId: null, status: { in: ['CANCELLED', 'RETURN_HELD'] } } satisfies Prisma.PackageWhereInput;

export interface SourceDamageQuote {
  version: number; locationId: string; receiptId: string; receivedCount: number; declaredCount: number;
  damaged: { id: string; packageCode: string }[]; goodIds: string[]; missingIds: string[];
  amountVnd: number | null; protectionVnd: number; tariffs: Prisma.InputJsonValue | undefined;
}

export async function sourceDamageQuotes(tx: Prisma.TransactionClient, orderIds: string[]) {
  const result = new Map<string, SourceDamageQuote>();
  if (!orderIds.length) return result;
  const orders = await tx.order.findMany({ where: { id: { in: orderIds }, status: 'CONFIRMED', hubPaidAt: null, hubCancelReason: null,
    reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null }, packages: { some: { status: 'DAMAGED', orderItemId: { not: null } } } },
    select: { id: true, version: true, totalPackages: true, hubTariffSnapshot: true, hubIntakeReview: true, hubRelayLocationId: true,
      stops: { where: { type: { in: ['PICKUP', 'DELIVERY'] } }, select: { type: true, locationId: true } },
      charges: { where: { chargeType: TOP_LOAD_PROTECTION_CHARGE, status: 'CONFIRMED' }, select: { amount: true }, take: 1 },
      packages: { where: { orderItemId: { not: null } }, select: {
        id: true, packageCode: true, currentLocationId: true, currentTripId: true, status: true, cargoKind: true, measurementSource: true,
        lengthMm: true, widthMm: true, heightMm: true, weightG: true, noTopLoadRequested: true, maxTopLoadG: true,
        warehouseReceiptItems: { where: { result: 'RECEIVED', receipt: { status: 'CONFIRMED', receiptType: 'FROM_SHIPPER' } },
          select: { condition: true, receiptId: true, receipt: { select: { locationId: true } } } },
      } },
    } });
  const withoutSnapshot = orders.filter(order => order.hubTariffSnapshot === null);
  const locations = [...new Set(withoutSnapshot.flatMap(order =>
    [...order.stops.map(stop => stop.locationId), order.hubRelayLocationId].filter((id): id is string => !!id)))];
  const [policy, routes] = locations.length ? await Promise.all([
    tx.hubFreightPolicy.findUnique({ where: { id: networkFreightPolicyId } }),
    tx.warehouseServiceRoute.findMany({ where: { ...currentHubRouteWhere(new Date()),
      sourceLocationId: { in: locations }, destinationLocationId: { in: locations } },
      select: { id: true, sourceLocationId: true, destinationLocationId: true, freightTariff: true } }),
  ]) : [null, []] as const;
  for (const order of orders) {
    const locationId = order.stops.find(stop => stop.type === 'PICKUP')?.locationId;
    const destination = order.stops.find(stop => stop.type === 'DELIVERY')?.locationId;
    if (!locationId || !destination || order.packages.some(pkg => pkg.currentTripId ||
      (pkg.currentLocationId && pkg.currentLocationId !== locationId))) continue;
    const evidence = (pkg: typeof order.packages[number], condition: 'GOOD' | 'DAMAGED') =>
      pkg.warehouseReceiptItems.find(row => row.condition === condition && row.receipt.locationId === locationId);
    const damaged = order.packages.filter(pkg => pkg.currentLocationId === locationId && pkg.status === 'DAMAGED' && evidence(pkg, 'DAMAGED'));
    if (!damaged.length) continue;
    const receipt = damaged.flatMap(pkg => evidence(pkg, 'DAMAGED') ?? [])[0];
    const good = order.packages.filter(pkg => pkg.currentLocationId === locationId && pkg.status === 'READY' &&
      pkg.measurementSource === 'WAREHOUSE_MEASURED' && pkg.cargoKind !== 'FROZEN' && evidence(pkg, 'GOOD'));
    const missingIds = order.packages.filter(pkg => !pkg.currentLocationId).map(pkg => pkg.id);
    const protectionVnd = hasOptionalTopLoadProtection([{ packages: good }]) ? Number(order.charges[0]?.amount ?? 0) : 0;
    const path = order.hubRelayLocationId ? [locationId, order.hubRelayLocationId, destination] : [locationId, destination];
    const currentTariffs = path.slice(1).map((end, i) => {
      const route = routes.find(row => row.sourceLocationId === path[i] && row.destinationLocationId === end);
      return route ? policy ? networkFreightLeg(policy, route.id) : readFreightTariff(route.freightTariff) : null;
    });
    const tariffs = readFreightSnapshot(order.hubTariffSnapshot) ?? (currentTariffs.every(leg => leg !== null) ? currentTariffs : null);
    const canShip = good.length > 0 && good.length + damaged.length === order.packages.length;
    const review = readIntake(order.hubIntakeReview);
    result.set(order.id, { locationId, version: order.version, receiptId: receipt.receiptId,
      declaredCount: review?.declaredCount ?? order.totalPackages, receivedCount: order.packages.length - missingIds.length,
      damaged: damaged.map(({ id, packageCode }) => ({ id, packageCode })), goodIds: good.map(pkg => pkg.id), missingIds,
      protectionVnd, tariffs: tariffs ?? undefined, amountVnd: canShip && tariffs ? calculateFreight(tariffs, good, protectionVnd) || null : null });
  }
  return result;
}

