import { OrdersService } from './orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { ResourceAccess } from '../auth/resource-access.service';
import { Principal } from '../auth/access';

const dispatcher: Principal = {
  id: 'user-1', username: 'dispatcher', fullName: 'Dispatcher', sessionId: 'session-1',
  grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch-1', permissions: ['orders.read', 'orders.write'] }],
};

function cancellationFixture() {
  const order = {
    id: 'order-1', branchId: 'branch-1', status: 'CONFIRMED', version: 1,
    transportMode: null, packageDataStatus: 'COMPLETE', stops: [], events: [], charges: [],
    items: [{ quantity: 1, packages: [{ status: 'READY', lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 500n }] }],
  };
  const cancelled = {
    ...order, status: 'CANCELLED', version: 2,
    items: order.items.map(item => ({ ...item, packages: item.packages.map(pkg => ({ ...pkg, status: 'CANCELLED' })) })),
  };
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    processedCommand: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(), update: jest.fn() },
    order: { findFirst: jest.fn().mockResolvedValue(order), findUniqueOrThrow: jest.fn().mockResolvedValue(cancelled), update: jest.fn() },
    package: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() },
    allocation: { findFirst: jest.fn().mockResolvedValue(null) },
    stopTask: { findFirst: jest.fn().mockResolvedValue(null) },
    orderEvent: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
    packageItem: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const prisma = { ...tx, $transaction: jest.fn(async run => run(tx)) };
  return { service: new OrdersService(prisma as unknown as PrismaService, {} as ResourceAccess), tx };
}

describe('Legacy orders after removal of delivery appointments', () => {
  it('opens an unassigned order and reports it can be cancelled', async () => {
    const { service } = cancellationFixture();
    await expect(service.findOne('order-1', dispatcher)).resolves.toMatchObject({
      id: 'order-1', cancellationAllowed: true,
    });
  });

  it('cancels an unassigned order and records the cancellation for its packages', async () => {
    const { service, tx } = cancellationFixture();
    await expect(service.cancel('order-1', { version: 1, reason: 'Customer request' }, dispatcher, 'cancel-command-0001'))
      .resolves.toMatchObject({ id: 'order-1', status: 'CANCELLED', version: 2 });
    expect(tx.package.updateMany).toHaveBeenCalledWith({
      where: { orderItem: { orderId: 'order-1' } }, data: { status: 'CANCELLED', version: { increment: 1 } },
    });
    expect(tx.orderEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      orderId: 'order-1', eventType: 'CANCELLED', actorUserId: dispatcher.id,
    }) });
  });

  it('still blocks cancellation when the order has an allocation', async () => {
    const { service, tx } = cancellationFixture();
    tx.allocation.findFirst.mockResolvedValue({ id: 'allocation-1' });
    await expect(service.findOne('order-1', dispatcher)).resolves.toMatchObject({ cancellationAllowed: false });
    await expect(service.cancel('order-1', { version: 1, reason: 'Customer request' }, dispatcher, 'cancel-command-0001'))
      .rejects.toMatchObject({ response: { code: 'ORDER_ASSIGNMENT_EXISTS' } });
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(tx.package.updateMany).not.toHaveBeenCalled();
  });
});
