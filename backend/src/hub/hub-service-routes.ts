import { Prisma } from '@prisma/client';

export function currentHubRouteWhere(at: Date): Prisma.WarehouseServiceRouteWhereInput {
  const activeEndpoint = { active: true, managingBranch: { active: true } };
  return {
    active: true, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
    sourceLocation: activeEndpoint, destinationLocation: activeEndpoint,
  };
}

export async function hubDispatchRouteFilters(tx: Prisma.TransactionClient, at: Date) {
  const routes = await tx.warehouseServiceRoute.findMany({
    where: currentHubRouteWhere(at), select: { sourceLocationId: true, destinationLocationId: true },
  });
  if (routes.length === 0) {
    const none: Prisma.OrderWhereInput = { id: { in: [] } };
    return { direct: none, fromOrigin: none, fromRelay: none };
  }
  const bySource = new Map<string, Set<string>>();
  for (const { sourceLocationId, destinationLocationId } of routes) {
    const destinations = bySource.get(sourceLocationId) ?? new Set<string>();
    destinations.add(destinationLocationId);
    bySource.set(sourceLocationId, destinations);
  }
  const groups = [...bySource].map(([source, destinations]) => {
    const pickup = { stops: { some: { type: 'PICKUP' as const, locationId: source } } };
    const delivery = { stops: { some: { type: 'DELIVERY' as const, locationId: { in: [...destinations] } } } };
    return {
      direct: { hubRelayLocationId: null, AND: [pickup, delivery] },
      inbound: { ...pickup, hubRelayLocationId: { in: [...destinations] } },
      outbound: { ...delivery, hubRelayLocationId: source },
    };
  });
  const direct = groups.map(route => route.direct);
  return {
    direct: { OR: direct },
    fromOrigin: { OR: [...direct, ...groups.map(route => route.inbound)] },
    fromRelay: { OR: groups.map(route => route.outbound) },
  } satisfies Record<string, Prisma.OrderWhereInput>;
}
