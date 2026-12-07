import { OrderStatus, Prisma } from '@prisma/client';

type Period = { gte: Date; lt: Date };
type MoneyKind = 'budget' | 'expenses' | 'receipts' | 'variance';
type MoneyRow = {
  branchId: string | null;
  kind: MoneyKind;
  currency: string;
  amount: Prisma.Decimal;
  records: number;
};

const orderStatuses = Object.values(OrderStatus);
const moneyKinds = ['budget', 'expenses', 'receipts', 'variance'] as const;

export async function readBranchPerformance(tx: Prisma.TransactionClient, branchIds: string[], period: Period) {
  if (!branchIds.length) return { totals: report([], [], null), branches: [] };
  const scoped = Prisma.join(branchIds);
  const [orders, money] = await Promise.all([
    tx.order.groupBy({
      by: ['branchId', 'status'],
      where: { branchId: { in: branchIds }, orderType: 'B2B_TRANSPORT', orderedAt: period },
      _count: { _all: true },
    }),
    tx.$queryRaw<MoneyRow[]>`
      WITH budget AS (
        SELECT t.id AS "tripId", t."managingBranchId" AS "branchId", e."amountVnd" AS amount
        FROM trip_cost_estimates e
        JOIN trips t ON t.id = e."tripId" AND t."approvedPlanVersion" = e."planVersion"
        WHERE t."managingBranchId" IN (${scoped}) AND t.status <> 'CANCELLED'
          AND e.source = 'OPTIMIZER' AND e."approvedAt" >= ${period.gte} AND e."approvedAt" < ${period.lt}
      ), expenses AS (
        SELECT c."tripId", t."managingBranchId" AS "branchId", c.currency, c.amount
        FROM cost_entries c JOIN trips t ON t.id = c."tripId"
        WHERE t."managingBranchId" IN (${scoped}) AND c.basis = 'ACTUAL' AND c."approvalStatus" = 'APPROVED'
          AND c."occurredAt" >= ${period.gte} AND c."occurredAt" < ${period.lt}
      ), expense_vnd_by_trip AS (
        SELECT "tripId", SUM(amount) AS amount FROM expenses WHERE currency = 'VND' GROUP BY "tripId"
      ), figures AS (
        SELECT "branchId", 'budget' AS kind, 'VND' AS currency, amount FROM budget
        UNION ALL
        SELECT "branchId", 'expenses', currency, amount FROM expenses
        UNION ALL
        SELECT i."branchId", 'receipts', p.currency, a.amount
        FROM payment_allocations a
        JOIN invoices i ON i.id = a."invoiceId"
        JOIN payments p ON p.id = a."paymentId"
        WHERE i."branchId" IN (${scoped}) AND i.status NOT IN ('DRAFT', 'VOID')
          AND p.direction = 'INBOUND' AND p.status = 'COMPLETED' AND p.currency = i.currency AND a.amount > 0
          AND p."paidAt" >= ${period.gte} AND p."paidAt" < ${period.lt}
        UNION ALL
        SELECT b."branchId", 'variance', 'VND', a.amount - b.amount
        FROM budget b JOIN expense_vnd_by_trip a ON a."tripId" = b."tripId"
      )
      SELECT "branchId", kind, currency, SUM(amount) AS amount, COUNT(*)::int AS records
      FROM figures
      GROUP BY GROUPING SETS (("branchId", kind, currency), (kind, currency))
      ORDER BY currency
    `,
  ]);
  return {
    totals: report(orders, money, null),
    branches: branchIds.map(id => report(orders.filter(row => row.branchId === id), money, id)),
  };
}

function report(orders: { status: OrderStatus; _count: { _all: number } }[], money: MoneyRow[], branchId: string | null) {
  const byStatus = orderStatuses.map(status => ({
    status, count: orders.reduce((total, row) => row.status === status ? total + row._count._all : total, 0),
  }));
  return {
    orders: { total: byStatus.reduce((total, row) => total + row.count, 0), byStatus },
    finance: Object.fromEntries(moneyKinds.map(kind => [kind, money
      .filter(row => row.branchId === branchId && row.kind === kind)
      .map(row => ({ currency: row.currency, amount: row.amount.toFixed(4), records: row.records }))])),
  };
}
