import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService } from './hub-command.service';
import { HubOrdersService } from './hub-orders.service';
import { MapboxService } from '../mapbox/mapbox.service';

const user: Principal = { id: 'u', username: 'u', fullName: 'U', sessionId: 's', role: 'DISPATCHER', grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch', permissions: ['orders.read', 'orders.write'] }] };
function setup() {
  const order = { id: 'o', branchId: 'branch', customerId: 'customer', status: 'DRAFT', version: 1, reviewStatus: 'APPROVED', packageDataStatus: 'COMPLETE', charges: [], events: [],
    orderedAt: new Date(), _count: { packages: 0 },
    stops: [{ id: 'pickup', type: 'PICKUP', locationId: 'source' }, { id: 'delivery', type: 'DELIVERY', locationId: 'dest' }],
    items: [{ quantity: 1, packages: [{ id: 'p', status: 'DRAFT', currentLocationId: null, currentTripId: null, lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 1000n }] }] };
  const tx = { $queryRaw: jest.fn(), order: { findFirst: jest.fn().mockImplementation(async () => order), update: jest.fn().mockImplementation(async ({ data }) => { Object.assign(order, data, { version: order.version + 1 }); return order; }) },
    warehouseServiceRoute: { findFirst: jest.fn().mockResolvedValue({ id: 'route' }) }, orderCharge: { update: jest.fn() }, orderEvent: { create: jest.fn() }, package: { updateMany: jest.fn() } };
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => { await args[4](tx as unknown as Prisma.TransactionClient, args[0]); return args[5](tx as unknown as Prisma.TransactionClient, 'cmd', args[0]); } };
  const outbox = { enqueue: jest.fn() };
  const service = new HubOrdersService(tx as unknown as PrismaService, commands as HubCommandService, {} as OrdersService, outbox as unknown as OutboxService, {} as MapboxService);
  return { service, tx, order, outbox };
}
describe('hub approval and physical readiness are separate', () => {
  it('confirms the service without declaring the physical packages READY', async () => {
    const { service, tx, order, outbox } = setup();
    const confirmed = await service.confirm(user, 'o', { version: 1, acceptedProtectionFeeVnd: 0 }, 'abcdefghijklmnop');
    expect(confirmed).toMatchObject({ hubCustomerCanCancel: true, hubWarehouseReturn: null });
    expect(order.status).toBe('CONFIRMED');
    expect(tx.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ serviceConfirmedAt: expect.any(Date) }) }));
    expect(tx.package.updateMany).not.toHaveBeenCalled();
    expect(order.items[0].packages[0].status).toBe('DRAFT');
    expect(outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'HUB_ORDER_UPDATED' }), expect.anything());
  });
  it('rejects unapproved requests, outdated versions and changed fees before acceptance', async () => {
    const { service, order, tx } = setup();
    order.reviewStatus = 'SUBMITTED';
    await expect(service.confirm(user, 'o', { version: 1, acceptedProtectionFeeVnd: 0 })).rejects.toBeInstanceOf(ConflictException);
    order.reviewStatus = 'APPROVED';
    await expect(service.confirm(user, 'o', { version: 2, acceptedProtectionFeeVnd: 0 })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.confirm(user, 'o', { version: 1, acceptedProtectionFeeVnd: 1 })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});
