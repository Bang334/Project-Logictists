import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const relayIntake = {
  result: 'RECEIVED', condition: 'GOOD',
  receipt: { status: 'CONFIRMED', receiptType: 'FROM_TRIP', tripStop: { trip: { hubRelayLeg: 'INBOUND' } } },
} satisfies Prisma.WarehouseReceiptItemWhereInput;

export const relayPackageReady = {
  status: 'READY', currentTripId: null, allocations: { none: { releasedAt: null } },
  warehouseReceiptItems: { some: relayIntake },
} satisfies Prisma.PackageWhereInput;

export const recoveryPackageReady = {
  status: 'READY', currentTripId: null,
  allocations: { none: { releasedAt: null }, some: { releasedAt: { not: null }, trip: { status: 'CANCELLED' } } },
} satisfies Prisma.PackageWhereInput;

export function relayOrdersReady(branchId: string): Prisma.OrderWhereInput {
  return { orderType: 'B2B_TRANSPORT', transportMode: 'HUB_TO_HUB', status: 'IN_TRANSIT',
    packageDataStatus: 'COMPLETE', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null }, hubCancelReason: null,
    hubRelayLocation: { active: true, managingBranchId: branchId }, packages: { some: relayPackageReady },
  };
}

export function recoveryOrdersReady(branchId: string): Prisma.OrderWhereInput {
  return { orderType: 'B2B_TRANSPORT', transportMode: 'HUB_TO_HUB', status: { in: ['ASSIGNED', 'IN_TRANSIT'] },
    branchId, packageDataStatus: 'COMPLETE', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null },
    hubRelayLocationId: null, hubCancelReason: null, packages: { some: recoveryPackageReady },
  };
}

export function relayEndpoint<T extends { type: string }>(stop: T, relay: {
  id: string; address: string; latitude: number; longitude: number;
}) {
  return { ...stop, locationId: relay.id, address: relay.address, latitude: relay.latitude, longitude: relay.longitude,
    windowStart: null, windowEnd: null, windowBasis: null,
  };
}

export async function requireRelayWarehouse(tx: Prisma.TransactionClient, id: string, sourceId: string, destinationId: string) {
  const relay = await tx.location.findFirst({
    where: { type: 'CENTRAL_WAREHOUSE', active: true, managingBranch: { active: true },
      id: { equals: id, notIn: [sourceId, destinationId] } },
  });
  if (!relay?.managingBranchId) throw new ConflictException('Chọn kho trung chuyển đang hoạt động và khác kho nguồn, kho đích.');
  return relay;
}
