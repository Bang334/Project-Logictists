import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService } from './hub-command.service';
import { WarehousesService } from './warehouses.service';
import { hubStopPlan } from './hub-packing';

jest.mock('./hub-packing', () => ({ ...jest.requireActual('./hub-packing'), hubStopPlan: jest.fn() }));
const actor: Principal = { id: 'operator', username: 'operator', fullName: 'Operator', sessionId: 's', grants: [{ role: 'WAREHOUSE_OPERATOR', scopeType: 'LOCATION', branchId: 'branch', locationId: 'warehouse', permissions: ['warehouses.receive'] }] };

function setup(source: boolean, outcome: 'GOOD' | 'DAMAGED' | 'MISSING' = 'GOOD') {
  const order = { id: 'order', branchId: 'branch', customerId: 'customer', version: 1, transportMode: 'HUB_TO_HUB', status: source ? 'CONFIRMED' : 'IN_TRANSIT', reviewStatus: 'APPROVED', serviceConfirmedAt: new Date(), stops: [] };
  const pkg = { id: 'p', orderId: 'order', order, lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 1000n,
    declaredLengthMm: 100, declaredWidthMm: 100, declaredHeightMm: 100, declaredWeightG: 1000n,
    status: source ? 'DRAFT' : 'LOADED', currentLocationId: null, currentTripId: source ? null : 'trip' };
  const item = { id: 'receipt-line', packageId: 'p', result: outcome === 'MISSING' ? 'MISSING' : 'RECEIVED', condition: outcome === 'MISSING' ? null : outcome,
    measuredLengthMm: source ? 120 : null, measuredWidthMm: source ? 100 : null, measuredHeightMm: source ? 100 : null, measuredWeightG: source ? 1100n : null, discrepancyReason: 'Measured or counted discrepancy' };
  const receipt = { id: 'receipt', version: 1, status: 'DRAFT', receiptType: source ? 'FROM_SHIPPER' : 'FROM_TRIP', tripStopId: source ? null : 'stop', items: [item] };
  const stop = { id: 'stop', locationId: 'warehouse', tripId: 'trip', sequence: 2, actualArrivalTime: new Date(), actualDepartureTime: null };
  const task = { id: 'task', packageId: 'p', action: 'UNLOAD', plannedQuantity: 1, actualQuantity: null as number | null };
  const tx = {
    $queryRaw: jest.fn(), location: { findFirst: jest.fn().mockResolvedValue({ id: 'warehouse', managingBranchId: 'branch' }) },
    warehouseReceipt: { findFirst: jest.fn().mockResolvedValue(receipt), findUniqueOrThrow: jest.fn().mockImplementation(async () => receipt), update: jest.fn().mockImplementation(async ({ data }) => { Object.assign(receipt, data); return receipt; }) },
    package: { findMany: jest.fn().mockImplementation(async ({ where }) => where.currentTripId ? (pkg.currentTripId === where.currentTripId ? [pkg] : []) : [pkg]), update: jest.fn().mockImplementation(async ({ data }) => { Object.assign(pkg, data); return pkg; }) },
    packageEvent: { create: jest.fn() }, order: { update: jest.fn().mockImplementation(async ({ data }) => { Object.assign(order, data); return order; }) }, orderEvent: { create: jest.fn() },
    hubIncident: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'incident', version: 1 }) },
    hubIncidentEvent: { create: jest.fn() },
    tripStop: { findUnique: jest.fn().mockResolvedValue(stop), findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
    trip: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'trip', status: 'IN_PROGRESS', approvedPlanVersion: 1 }), update: jest.fn().mockResolvedValue({ id: 'trip', version: 2 }) },
    stopTask: { updateMany: jest.fn().mockImplementation(async ({ data }) => { task.actualQuantity = data.actualQuantity; return { count: 1 }; }), findMany: jest.fn().mockResolvedValue([task]) },
  };
  jest.mocked(hubStopPlan).mockResolvedValue({ step: { placements: [], validationResult: {} }, tasks: [task], cargo: [pkg] } as unknown as Awaited<ReturnType<typeof hubStopPlan>>);
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => { await args[4](tx as unknown as Prisma.TransactionClient, args[0]); return args[5](tx as unknown as Prisma.TransactionClient, 'cmd', args[0]); } };
  const outbox = { enqueue: jest.fn() };
  const service = new WarehousesService(tx as unknown as PrismaService, commands as HubCommandService, outbox as unknown as OutboxService);
  return { service, tx, order, pkg, receipt, outbox, task };
}
describe('warehouse confirmation behavior (repository mocks)', () => {
  beforeEach(() => jest.clearAllMocks());
  it('records origin actual measurements separately and only then makes the package READY', async () => {
    const { service, pkg, tx } = setup(true);
    await service.confirmReceipt(actor, 'warehouse', 'receipt', 1, 'abcdefghijklmnop');
    expect(pkg).toMatchObject({ status: 'READY', currentLocationId: 'warehouse', currentTripId: null, lengthMm: 120, weightG: 1100n, declaredLengthMm: 100, declaredWeightG: 1000n });
    expect(tx.order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ totalWeightKg: 1.1, totalVolumeM3: 0.0012 }) }));
    expect(tx.warehouseReceipt.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'CONFIRMED', receivedByUserId: actor.id }) }));
  });
  it('keeps missing packages on the vehicle and prevents completion of the stop/order', async () => {
    const { service, pkg, order, tx, task } = setup(false, 'MISSING');
    await service.confirmReceipt(actor, 'warehouse', 'receipt', 1, 'abcdefghijklmnop');
    expect(pkg).toMatchObject({ status: 'LOADED', currentLocationId: null, currentTripId: 'trip' });
    expect(task.actualQuantity).toBe(0);
    expect(order.status).toBe('IN_TRANSIT');
    expect(tx.tripStop.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'ARRIVED' }) }));
  });
  it('completes an order after every package is independently received in good condition', async () => {
    const { service, pkg, order, tx } = setup(false);
    await service.confirmReceipt(actor, 'warehouse', 'receipt', 1, 'abcdefghijklmnop');
    expect(pkg).toMatchObject({ status: 'DELIVERED', currentLocationId: 'warehouse', currentTripId: null });
    expect(order.status).toBe('COMPLETED');
    expect(tx.tripStop.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }));
  });
  it('does not treat physically received damaged goods as a successfully completed order', async () => {
    const { service, pkg, order } = setup(false, 'DAMAGED');
    await service.confirmReceipt(actor, 'warehouse', 'receipt', 1, 'abcdefghijklmnop');
    expect(pkg).toMatchObject({ status: 'DAMAGED', currentLocationId: 'warehouse', currentTripId: null });
    expect(order.status).toBe('IN_TRANSIT');
  });
});

describe('warehouse operational reads (repository mocks)', () => {
  function reads() {
    const tx = {
      $queryRaw: jest.fn(),
      location: { findFirst: jest.fn().mockResolvedValue({ id: 'warehouse', managingBranchId: 'branch' }) },
      order: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([{ id: 'order', packages: [{ declaredWeightG: 1000n }] }]) },
      vehicle: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
    };
    return { tx, service: new WarehousesService(tx as unknown as PrismaService, {} as HubCommandService, {} as OutboxService) };
  }
  const reader: Principal = { ...actor, grants: [{ ...actor.grants[0], permissions: ['warehouses.read'] }] };
  it('lists only confirmed source orders with unreceived packages and serializes declared weights', async () => {
    const { tx, service } = reads();
    const result = await service.inbound(reader, 'warehouse', { page: 2, pageSize: 25 });
    expect(tx.order.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 25, take: 25,
      where: expect.objectContaining({ transportMode: 'HUB_TO_HUB', status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null },
        stops: { some: { type: 'PICKUP', locationId: 'warehouse' } }, packages: { some: { status: 'DRAFT', currentTripId: null, currentLocationId: null } } }) }));
    expect(result.items).toEqual([{ id: 'order', packages: [{ declaredWeightG: '1000' }] }]);
    expect(tx.location.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ id: 'warehouse', managingBranchId: 'branch' }] }) }));
  });
  it('exposes only minimal available home-depot vehicles without requiring fleet permissions', async () => {
    const { tx, service } = reads();
    await service.vehicles(reader, 'warehouse', { page: 1, pageSize: 25 });
    expect(tx.vehicle.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { homeDepotLocationId: 'warehouse', status: 'AVAILABLE' },
      select: { id: true, plateNumber: true, updatedAt: true, status: true } }));
  });
  it('rejects an inaccessible warehouse before reading orders or vehicles', async () => {
    const { tx, service } = reads();
    tx.location.findFirst.mockResolvedValue(null);
    await expect(service.inbound(reader, 'other-warehouse', { page: 1, pageSize: 25 })).rejects.toMatchObject({ status: 404 });
    await expect(service.vehicles(reader, 'other-warehouse', { page: 1, pageSize: 25 })).rejects.toMatchObject({ status: 404 });
    expect(tx.order.findMany).not.toHaveBeenCalled();
    expect(tx.vehicle.findMany).not.toHaveBeenCalled();
  });
});
