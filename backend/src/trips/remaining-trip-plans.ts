import { OrderStatus, PackageStatus, Prisma, ReservationStatus, TripStatus } from '@prisma/client';

export type RemainingTripVersion = {
  id: string;
  version: number;
};

type BranchScope = string | { in: string[] };

export async function findReplaceableTripPlans(
  db: Prisma.TransactionClient,
  scope: BranchScope,
  start: Date,
  tripIds?: string[],
  orderScope: Prisma.OrderWhereInput = { branchId: scope },
) {
  const trips = await db.trip.findMany({
    where: {
      ...(tripIds ? { id: { in: tripIds } } : {}),
      managingBranchId: scope,
      hubRelayLeg: null,
      hubVehicleUseApproval: null,
      status: { in: [TripStatus.DRAFT, TripStatus.PLANNED] },
      plannedStartTime: { gte: start },
      actualStartTime: null,
      actualEndTime: null,
      executionEvents: { none: {} },
      transferAssignments: { none: {} },
      stops: { every: { status: { in: ['PENDING', 'SKIPPED'] }, actualArrivalTime: null, actualDepartureTime: null } },
      assignments: { some: { role: 'PRIMARY' }, every: { status: 'ASSIGNED', respondedAt: null } },
      reservations: { none: { status: { in: [ReservationStatus.ACTIVE, ReservationStatus.COMMITTED] } } },
    },
    select: {
      id: true, version: true, managingBranchId: true,
      vehicleId: true, totalDistanceKm: true, plannedStartTime: true,
      assignments: { select: { id: true, driverId: true, version: true } },
      allocations: {
        where: { releasedAt: null },
        select: {
          id: true, packageId: true,
          orderItem: { select: { orderId: true } },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  if (!trips.length) return [];
  const orderIds = [...new Set(trips.flatMap(trip => trip.allocations.map(allocation => allocation.orderItem.orderId)))];
  const orders = await db.order.findMany({
    where: {
      id: { in: orderIds }, AND: [orderScope], status: OrderStatus.ASSIGNED,
      orderType: 'B2B_TRANSPORT', packageDataStatus: 'COMPLETE', hubCancelReason: null,
    },
    select: {
      id: true,
      items: { select: {
        packages: { select: {
          id: true, status: true,
          allocations: { where: { releasedAt: null }, select: { id: true } },
        } },
      } },
    },
  });
  const ordersById = new Map(orders.map(order => [
    order.id,
    order.items.flatMap(item => item.packages),
  ]));
  let eligible = trips.filter(trip => trip.allocations.length > 0);
  // A split order can only move when every live allocation belongs to the replacement set.
  for (;;) {
    const allocationIds = new Set(eligible.flatMap(trip => trip.allocations.map(allocation => allocation.id)));
    const next = eligible.filter(trip => trip.allocations.every(allocation => {
      const packages = ordersById.get(allocation.orderItem.orderId);
      return packages?.some(pkg => pkg.id === allocation.packageId && pkg.allocations[0]?.id === allocation.id) &&
        packages.every(pkg => pkg.status === PackageStatus.ALLOCATED && pkg.allocations.length === 1 &&
          allocationIds.has(pkg.allocations[0].id));
    }));
    if (next.length === eligible.length) return next;
    eligible = next;
  }
}

type ReplaceableTrip = Awaited<ReturnType<typeof findReplaceableTripPlans>>[number];

export function retainCompleteTripReplacements(
  trips: ReplaceableTrip[],
  keep: (trip: ReplaceableTrip) => boolean,
): ReplaceableTrip[] {
  let selected = trips.filter(keep);
  for (;;) {
    const keptIds = new Set(selected.map(trip => trip.id));
    const lockedOrders = new Set(trips.filter(trip => !keptIds.has(trip.id))
      .flatMap(trip => trip.allocations.map(allocation => allocation.orderItem.orderId)));
    const next = selected.filter(trip =>
      trip.allocations.every(allocation => !lockedOrders.has(allocation.orderItem.orderId)));
    if (next.length === selected.length) return next;
    selected = next;
  }
}
