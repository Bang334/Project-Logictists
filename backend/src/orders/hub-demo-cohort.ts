import type { Prisma } from '@prisma/client';
import { hubDispatchRouteFilters } from '../hub/hub-service-routes';

export function configuredAutomaticDemoOrders(): Prisma.OrderWhereInput | undefined {
  const ids = process.env.TMS_HUB_AUTO_DEMO_ORDER_IDS?.split(',').map(id => id.trim()).filter(Boolean);
  const customerIds = process.env.TMS_HUB_AUTO_DEMO_CUSTOMER_IDS?.split(',').map(id => id.trim()).filter(Boolean);
  const since = process.env.TMS_HUB_AUTO_INCLUDE_CREATED_FROM?.trim();
  const cohort: Prisma.OrderWhereInput[] = [];
  if (ids?.length) cohort.push({ id: { in: ids } });
  if (customerIds?.length) cohort.push({ customerId: { in: customerIds } });
  if (since) {
    const createdFrom = new Date(since);
    if (!Number.isFinite(createdFrom.getTime()) || createdFrom.toISOString() !== since) {
      throw new Error('TMS_HUB_AUTO_INCLUDE_CREATED_FROM must be a UTC ISO timestamp with milliseconds');
    }
    cohort.push({ createdAt: { gte: createdFrom } });
  }
  return cohort.length > 1 ? { OR: cohort } : cohort[0];
}

export async function hubDemoCohort(
  db: Prisma.TransactionClient,
  directRoutes?: Prisma.OrderWhereInput,
): Promise<Prisma.OrderWhereInput | undefined> {
  const branchCode = process.env.TMS_HUB_DEMO_COHORT_BRANCH?.trim();
  if (!branchCode) return undefined;
  const configured = configuredAutomaticDemoOrders();
  if (configured) return configured;
  const route = directRoutes ?? (await hubDispatchRouteFilters(db, new Date())).direct;
  const orders: Prisma.OrderWhereInput = {
    branch: { code: branchCode, active: true },
    OR: [{ orderNumber: { startsWith: 'DEMO-400-' } }, { orderNumber: { startsWith: 'DEMO-500-' } }],
  };
  const sample = (where: Prisma.OrderWhereInput, take: number) => db.scheduleDemoOrder.findMany({
    where: { order: { AND: [orders, where] } }, orderBy: { position: 'asc' }, take, select: { orderId: true },
  });
  const selected = await sample(route, 10);
  if (selected.length < 10) selected.push(...await sample({ NOT: route }, 10 - selected.length));
  return { id: { in: selected.map(row => row.orderId) } };
}

export function withOperationalOrders(cohort: Prisma.OrderWhereInput | undefined): Prisma.OrderWhereInput {
  return cohort ? { OR: [{ scheduleDemoOrder: { is: null } }, cohort] } : {};
}
