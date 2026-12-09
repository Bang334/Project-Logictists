import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { DashboardService } from './dashboard.service';

const actor: Principal = { id: 'u', username: 'u', fullName: 'U', sessionId: 's', grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch', permissions: ['orders.read'] }] };
function setup(transportMode: 'HUB_TO_HUB' | null) {
  const order = { id: 'o', orderNumber: 'O', status: transportMode ? 'DRAFT' : 'CONFIRMED', transportMode, reviewStatus: 'SUBMITTED', packageDataStatus: 'COMPLETE', updatedAt: new Date(), branch: { name: 'Branch' } };
  const tx = { order: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([order]) } };
  const db = { $transaction: async <T>(callback: (value: typeof tx) => Promise<T>) => callback(tx) };
  return { tx, service: new DashboardService(db as unknown as PrismaService) };
}
describe('dashboard hub requests', () => {
  it('includes submitted/needs-information draft hub requests and preserves branch scope and pagination', async () => {
    const { tx, service } = setup('HUB_TO_HUB');
    const result = await service.items(actor, { metric: 'reviewOrders', page: 2, pageSize: 20 });
    expect(result.items[0].evidence).toContain('reviewStatus=SUBMITTED');
    expect(tx.order.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 20, take: 20, where: expect.objectContaining({ branchId: { in: ['branch'] }, OR: expect.arrayContaining([expect.objectContaining({ transportMode: 'HUB_TO_HUB', status: 'DRAFT', reviewStatus: { in: ['SUBMITTED', 'NEEDS_INFORMATION'] } })]) }) }));
    expect(tx.order.count.mock.calls[0][0].where).toEqual(tx.order.findMany.mock.calls[0][0].where);
  });
  it('keeps legacy package-review evidence distinct from hub approval', async () => {
    const { service } = setup(null);
    const result = await service.items(actor, { metric: 'reviewOrders', page: 1, pageSize: 20 });
    expect(result.items[0].evidence).toContain('packageDataStatus=');
    expect(result.items[0].evidence).not.toContain('reviewStatus=');
  });
});
