import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService } from './hub-command.service';
import { HubOrdersService } from './hub-orders.service';
import { assertHubPlanningOrders } from "./hub-planning";
import { MapboxService } from '../mapbox/mapbox.service';

const user: Principal = { id: 'u', username: 'u', fullName: 'U', sessionId: 's', role: 'ADMIN', grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['orders.read', 'orders.write'] }] };
const shop: Principal = { ...user, role: 'CUSTOMER', grants: [] };

describe('counter destination', () => {
  const operator: Principal = { ...user, role: 'STAFF', grants: [{ role: 'WAREHOUSE_OPERATOR', scopeType: 'LOCATION',
    branchId: 'branch', locationId: 'source', permissions: ['warehouses.receive'] }] };
  const point = { address: 'Địa chỉ nhận thử', latitude: 10, longitude: 106 };

  function destinationFixture() {
    const warehouse = (id: string, longitude: number) => ({ id, code: id, name: id, address: id, latitude: 10, longitude });
    const tariff = { routeId: 'lane', referenceTripNumber: 'trip', referenceRevision: '1',
      operatingCostVnd: 100000, referenceLoadKg: 100, minimumVnd: 1000, volumetricKgPerM3: 100 };
    const tx = {
      $queryRaw: jest.fn(),
      location: { findFirst: jest.fn().mockResolvedValue({ id: 'source', managingBranchId: 'branch' }) },
      warehouseServiceRoute: { findMany: jest.fn().mockResolvedValue([
        { id: 'unpriced', freightTariff: null, destinationLocation: warehouse('unpriced', 106.001) },
        { id: 'near', freightTariff: tariff, destinationLocation: warehouse('near', 106.05) },
        { id: 'best', freightTariff: tariff, destinationLocation: warehouse('best', 106.3) },
      ]) },
      hubFreightPolicy: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const db = { $transaction: async (read: (client: typeof tx) => unknown) => read(tx) };
    const routing = { getRoadMatrix: jest.fn().mockResolvedValue({ distancesMeters: [[0, 5500, 75000], [64000, 0, 65000], [40000, 51000, 0]] }) };
    const service = new HubOrdersService(db as unknown as PrismaService, {} as HubCommandService, {} as OrdersService,
      {} as OutboxService, routing as unknown as MapboxService, {} as import('./warehouses.service').WarehousesService);
    return { service, tx, routing };
  }

  it('picks the shortest warehouse-to-recipient road distance among priced active lanes', async () => {
    const { service, tx, routing } = destinationFixture();
    await expect(service.counterDestination(operator, 'source', point)).resolves.toMatchObject({ id: 'best', distanceMeters: 40000 });
    expect(tx.warehouseServiceRoute.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      active: true, sourceLocationId: 'source', effectiveFrom: { lte: expect.any(Date) },
      destinationLocation: expect.objectContaining({ active: true, receivingFull: false, managingBranch: { active: true } }),
    }) }));
    expect(routing.getRoadMatrix).toHaveBeenCalledWith([[106, 10], [106.05, 10], [106.3, 10]], { signal: expect.any(AbortSignal) });
  });

  it('rejects access outside the assigned warehouse and skips routing if no usable lane exists', async () => {
    const { service, tx, routing } = destinationFixture();
    await expect(service.counterDestination(operator, 'another-warehouse', point)).rejects.toBeInstanceOf(ForbiddenException);
    tx.warehouseServiceRoute.findMany.mockResolvedValueOnce([]);
    await expect(service.counterDestination(operator, 'source', point)).rejects.toMatchObject({
      response: { code: 'HUB_COUNTER_NO_DESTINATION' },
    });
    expect(routing.getRoadMatrix).not.toHaveBeenCalled();
  });
});

function setup() {
  const order = { id: 'o', branchId: 'branch', customerId: 'customer', status: 'DRAFT', version: 1, reviewStatus: 'APPROVED', packageDataStatus: 'COMPLETE', charges: [], events: [],
    orderedAt: new Date(), _count: { packages: 0 },
    stops: [{ id: 'pickup', type: 'PICKUP', locationId: 'source' }, { id: 'delivery', type: 'DELIVERY', locationId: 'dest' }],
    items: [{ quantity: 1, packages: [{ id: 'p', status: 'DRAFT', currentLocationId: null, currentTripId: null, lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 1000n }] }] };
  const tx = { $queryRaw: jest.fn(), order: { findFirst: jest.fn().mockImplementation(async () => order), update: jest.fn().mockImplementation(async ({ data }) => { Object.assign(order, data, { version: order.version + 1 }); return order; }) },
    warehouseServiceRoute: { findFirst: jest.fn().mockResolvedValue({ id: 'route' }) }, orderCharge: { update: jest.fn() }, orderEvent: { create: jest.fn() }, package: { updateMany: jest.fn() } };
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => { await args[4](tx as unknown as Prisma.TransactionClient, args[0]); return args[5](tx as unknown as Prisma.TransactionClient, 'cmd', args[0]); } };
  const outbox = { enqueue: jest.fn() };
  const service = new HubOrdersService(tx as unknown as PrismaService, commands as HubCommandService, {} as OrdersService,
    outbox as unknown as OutboxService, {} as MapboxService, {} as import('./warehouses.service').WarehousesService);
  return { service, tx, order, outbox };
}
describe('hub approval and physical readiness are separate', () => {
  it('confirms the service without declaring the physical packages READY', async () => {
    const { service, tx, order, outbox } = setup();
    const confirmed = await service.confirm(shop, 'o', { version: 1, acceptedProtectionFeeVnd: 0 }, 'abcdefghijklmnop');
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
    await expect(service.confirm(shop, 'o', { version: 1, acceptedProtectionFeeVnd: 0 })).rejects.toBeInstanceOf(ConflictException);
    order.reviewStatus = 'APPROVED';
    await expect(service.confirm(shop, 'o', { version: 2, acceptedProtectionFeeVnd: 0 })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.confirm(shop, 'o', { version: 1, acceptedProtectionFeeVnd: 1 })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});

describe('Shop freight acceptance guards', () => {
  const customer: Principal = { ...user, role: 'CUSTOMER', grants: [] };
  const acceptance = { version: 1, acceptedProtectionFeeVnd: 0, acceptedEstimatedAmountVnd: 0 };

  it('requires customer consent for the exact estimate including zero', async () => {
    const { service, tx, order } = setup();
    Object.assign(order, { hubEstimatedAmountVnd: 0 });
    Object.assign(tx, { location: { count: async () => 2 } });
    await expect(service.confirm(user, 'o', acceptance)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.confirm(customer, 'o', { version: 1, acceptedProtectionFeeVnd: 0 })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.confirm(customer, 'o', { ...acceptance, acceptedEstimatedAmountVnd: 1 })).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
    await service.confirm(customer, 'o', acceptance);
    expect(order.status).toBe('CONFIRMED');
    expect(order).not.toHaveProperty('hubPaidAt');
  });

  it('checks both warehouses again at confirmation', async () => {
    const { service, tx, order } = setup();
    Object.assign(order, { hubEstimatedAmountVnd: 0 });
    Object.assign(tx, { location: { count: async () => 1 } });
    await expect(service.confirm(customer, 'o', acceptance)).rejects.toMatchObject({
      response: { code: 'HUB_WAREHOUSE_RECEIVING_CHANGED' },
    });
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('checks all orders on the same lane in one batch and requires a receipt per package at its origin', async () => {
    const { order, tx } = setup();
    const rows = ['one', 'two'].map(id => ({ ...order, id, serviceConfirmedAt: new Date(),
      packages: [{ id, status: 'READY', currentLocationId: 'source', currentTripId: null }] }));
    const lane = { id: 'route', sourceLocationId: 'source', destinationLocationId: 'dest' };
    const findMany = jest.fn().mockResolvedValue([lane]);
    const receipts = rows.map(row => ({ packageId: row.id, receipt: { locationId: 'source' } }));
    const read = jest.fn().mockResolvedValue(receipts);
    const db = Object.assign(tx, { order: { findMany: async () => rows },
      warehouseServiceRoute: { findMany }, warehouseReceiptItem: { findMany: read } });
    const check = () => assertHubPlanningOrders(db as unknown as Prisma.TransactionClient, ['one', 'two'], 'READY');
    await check();
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where.AND[0].OR).toContainEqual({ effectiveTo: null });
    read.mockResolvedValueOnce([receipts[0], receipts[0]]);
    await expect(check()).rejects.toThrow('kiểm đếm');
    read.mockResolvedValueOnce([receipts[0], { packageId: 'two', receipt: { locationId: 'dest' } }]);
    await expect(check()).rejects.toThrow('kiểm đếm');
    findMany.mockResolvedValueOnce([lane]).mockResolvedValueOnce([]);
    await expect(check()).rejects.toThrow('Tuyến phục vụ đã thay đổi');
  });

  it.each([0, 120000])('blocks planning until payment for estimate %i', async hubEstimatedAmountVnd => {
    const { order, tx } = setup();
    Object.assign(tx.order, { findMany: async () => [{ ...order, status: 'CONFIRMED', hubEstimatedAmountVnd, hubPaidAt: null }] });
    await expect(assertHubPlanningOrders(tx as unknown as Prisma.TransactionClient, ['o'], 'READY'))
      .rejects.toMatchObject({ response: { code: 'HUB_WAREHOUSE_PAYMENT_REQUIRED' } });
  });
});
