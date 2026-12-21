import { Prisma } from '@prisma/client';
import { readIntake } from './source-intake';
import { excludedSourcePackages } from './source-intake-damage';

export const destinationCollectionEvent = 'HUB_DESTINATION_COLLECTED';
export const activeDestinationPackage = { status: { not: 'CANCELLED' }, NOT: excludedSourcePackages } satisfies Prisma.PackageWhereInput;
export const destinationCollectionRules = {
  status: true, serviceConfirmedAt: true, hubCancelReason: true, hubIntakeReview: true,
  _count: { select: { packages: { where: activeDestinationPackage } } },
} satisfies Prisma.OrderSelect;
export const finalDeliveryStop = {
  where: { type: 'DELIVERY' }, orderBy: [{ sequence: 'desc' }, { id: 'desc' }], take: 1,
} satisfies Prisma.Order$stopsArgs;

export function isDestinationCollectionOrder(
  order: Prisma.OrderGetPayload<{ select: typeof destinationCollectionRules }> & { stops: { locationId: string | null }[] },
  locationId: string,
) {
  return order.stops[0]?.locationId === locationId && order.status !== 'CANCELLED' && !!order.serviceConfirmedAt &&
    !order.hubCancelReason && (order.hubIntakeReview === null || readIntake(order.hubIntakeReview)?.state === 'ACCEPTED') &&
    order._count.packages > 0;
}

export async function collectableDestinationPackages(tx: Prisma.TransactionClient, locationId: string, orderIds: string[]) {
  if (!orderIds.length) return [];
  const packages = await tx.package.findMany({ where: {
    ...activeDestinationPackage, orderId: { in: orderIds }, status: { in: ['DELIVERED', 'DAMAGED'] },
    currentLocationId: locationId, currentTripId: null, releasedAt: null,
  }, select: {
    id: true, orderId: true,
    warehouseReceiptItems: {
      where: { receipt: { locationId, receiptType: 'FROM_TRIP', status: 'CONFIRMED' } },
      orderBy: [{ receipt: { receivedAt: { sort: 'desc', nulls: 'last' } } }, { createdAt: 'desc' }, { id: 'desc' }], take: 1,
      select: { id: true, result: true, receipt: { select: { receivedAt: true } } },
    },
  } });
  return packages.flatMap(pkg => {
    const item = pkg.warehouseReceiptItems[0];
    return item?.result === 'RECEIVED' ? [{ id: pkg.id, orderId: pkg.orderId, receiptItemId: item.id, receivedAt: item.receipt.receivedAt }] : [];
  });
}
