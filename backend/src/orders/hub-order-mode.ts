import type { Prisma } from '@prisma/client';

export const TransportMode = { HUB_TO_HUB: 'HUB_TO_HUB' } as const;
export type TransportMode = typeof TransportMode.HUB_TO_HUB;

export const HUB_ORDER_NUMBER_PREFIX = 'HUB-';

export const hubOrderWhere = {
  OR: [{ reviewStatus: { not: null } }, { orderNumber: { startsWith: HUB_ORDER_NUMBER_PREFIX } }],
} satisfies Prisma.OrderWhereInput;

export function automaticHubOrderScope(branchId?: string | Prisma.StringFilter): Prisma.OrderWhereInput {
  return {
    AND: [hubOrderWhere],
    hubRelayLocationId: null,
    stops: {
      some: {
        type: 'PICKUP',
        location: {
          type: 'CENTRAL_WAREHOUSE',
          active: true,
          managingBranchId: branchId,
          managingBranch: { active: true },
        },
      },
    },
  };
}

export const hubOrderModeSelect = { reviewStatus: true, orderNumber: true } as const;

// The hub API generates its own number before a draft can have review metadata.
// Imported and submitted hub orders retain their review status even with other number formats.
export function isHubOrder(order: { reviewStatus?: string | null; orderNumber?: string } | null | undefined): boolean {
  return Boolean(order && (order.reviewStatus != null || order.orderNumber?.startsWith(HUB_ORDER_NUMBER_PREFIX)));
}
