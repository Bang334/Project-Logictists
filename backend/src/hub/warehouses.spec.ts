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
  const order = { id: 'order', hubIntakeReview: null, hubEstimatedAmountVnd: null, totalAmount: new Prisma.Decimal(100000), totalPackages: 1, hubTariffSnapshot: null,
    branchId: 'branch', customerId: 'customer', version: 1, status: source ? 'CONFIRMED' : 'IN_TRANSIT', reviewStatus: 'APPROVED', serviceConfirmedAt: new Date(), stops: [] };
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
      location: { findFirst: jest.fn().mockResolvedValue({ id: 'warehouse', managingBranchId: 'branch', latitude: 10, longitude: 106, timezone: 'Asia/Ho_Chi_Minh' }) },
      order: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([{ id: 'order', packages: [{ declaredWeightG: 1000n }] }]) },
      vehicle: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      tripStop: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn() },
      warehouseReceipt: { findFirst: jest.fn(), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
    };
    return { tx, service: new WarehousesService(tx as unknown as PrismaService, {} as HubCommandService, {} as OutboxService) };
  }
  const reader: Principal = { ...actor, grants: [{ ...actor.grants[0], permissions: ['warehouses.read'] }] };
  it('filters receipt numbers before pagination within the authorized warehouse', async () => {
    const { tx, service } = reads();
    await service.receipts(reader, 'warehouse', { page: 2, pageSize: 25, receiptNumber: '  wrc-ab_%  ' });
    const where = { locationId: 'warehouse', receiptNumber: { contains: 'wrc-ab\\_\\%', mode: 'insensitive' } };
    expect(tx.warehouseReceipt.count).toHaveBeenCalledWith({ where });
    expect(tx.warehouseReceipt.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 25, take: 25 }));
  });
  it('returns current approved recovery packages when reopening a draft receipt', async () => {
    const { tx, service } = reads();
    tx.warehouseReceipt.findFirst.mockResolvedValue({ id: 'receipt', status: 'DRAFT', items: [], tripStop: {
      trip: { approvedPlanVersion: 4 }, hubIncidents: [{ packageId: 'current', returnApprovedPlanVersion: 4 }, { packageId: 'old', returnApprovedPlanVersion: 3 }],
    } });
    expect(await service.receipt(reader, 'warehouse', 'receipt')).toEqual({
      id: 'receipt', status: 'DRAFT', items: [], recoveryPackageIds: ['current'],
    });
    expect(tx.warehouseReceipt.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'receipt', locationId: 'warehouse' } }));
  });
  it('matches draft confirmations to handoff rows and flags pending or shared receipts', async () => {
    const { tx, service } = reads();
    tx.order.findMany.mockResolvedValue([{ id: 'order', hubIntakeReview: null, packages: [], stops: [] }]);
    const line = { package: { orderId: 'order' }, result: 'RECEIVED' };
    const draft = { id: 'r', receiptNumber: 'WRC-1', version: 2 };
    tx.warehouseReceipt.findMany.mockResolvedValue([
      { ...draft, items: [line, line, line] },
      { ...draft, id: 'r2', items: [{ ...line, result: 'PENDING' }] },
      { ...draft, id: 'r3', items: [line, { ...line, package: { orderId: 'other' } }] },
    ]);
    const result = await service.inbound(actor, 'warehouse', { page: 1, pageSize: 25, view: 'handoff' });
    expect(tx.warehouseReceipt.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ locationId: 'warehouse', status: 'DRAFT', receiptType: 'FROM_SHIPPER' }),
    }));
    expect(result.items).toMatchObject([{ draftReceipts: [
      { ...draft, count: 3, pending: false, shared: false },
      { id: 'r2', pending: true }, { id: 'r3', shared: true },
    ] }]);
  });
  it('lists only confirmed source orders with uncounted packages and serializes declared weights', async () => {
    const { tx, service } = reads();
    tx.order.findMany.mockResolvedValue([{
      id: 'order', hubIntakeReview: null,
      packages: [{ declaredWeightG: 1000n }],
      stops: [
        { type: 'PICKUP', contactName: 'Người gửi mẫu', location: { name: 'Kho nguồn' } },
        { type: 'DELIVERY', contactName: 'Người nhận mẫu', location: { name: 'Kho đích' } },
      ],
    }]);
    const result = await service.inbound(reader, 'warehouse', { page: 2, pageSize: 25 });
    const uncountedPackages = {
      status: 'DRAFT', currentTripId: null, currentLocationId: null,
      warehouseReceiptItems: { none: { receipt: { locationId: 'warehouse', receiptType: 'FROM_SHIPPER', status: 'DRAFT' } } },
    };
    const awaiting = { OR: [{ hubIntakeReview: { equals: Prisma.DbNull } }, { hubIntakeReview: { path: ['state'], equals: 'AWAITING_SUPPLEMENT' } }],
      packages: { some: uncountedPackages } };
    expect(tx.order.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 25, take: 25,
      where: expect.objectContaining({ status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null },
        stops: { some: { type: 'PICKUP', locationId: 'warehouse' } }, OR: [awaiting] }),
      select: expect.objectContaining({ packages: expect.objectContaining({ where: uncountedPackages }) }) }));
    expect(tx.order.count).toHaveBeenCalledWith({ where: expect.objectContaining({ OR: [awaiting] }) });
    expect(tx.warehouseReceipt.findMany).not.toHaveBeenCalled();
    expect(result.items).toEqual([{
      id: 'order', declaredSenderName: 'Người gửi mẫu', destinationWarehouseName: 'Kho đích', intakeSupplement: false,
      packages: [{ declaredWeightG: '1000' }],
    }]);
    expect(tx.location.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ id: 'warehouse', managingBranchId: 'branch' }] }) }));
  });
  it('exposes minimal available vehicle data for the assigned warehouse', async () => {
    const { tx, service } = reads();
    await service.vehicles(reader, 'warehouse', { page: 1, pageSize: 25 });
    expect(tx.vehicle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'AVAILABLE', trips: { none: { status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } }, OR: [
        { homeDepotLocationId: 'warehouse', warehousePresenceLocationId: null },
        { warehousePresenceLocationId: 'warehouse', currentLatitude: 10, currentLongitude: 106 },
        { homeDepotLocationId: 'warehouse', warehousePresenceLocationId: 'warehouse' },
      ] },
      select: expect.objectContaining({ id: true, plateNumber: true, updatedAt: true, warehousePresentSince: true }),
    }));
  });
  it('offers only one presence action and excludes vehicles assigned to a released trip', async () => {
    const { tx, service } = reads();
    const base = { plateNumber: '51C-12345', homeDepotLocationId: 'warehouse', homeBranchId: 'branch', status: 'AVAILABLE',
      updatedAt: new Date(), currentLatitude: 10, currentLongitude: 106, warehousePresentSince: null, warehousePresenceLocationId: null, trips: [] };
    const present = { warehousePresenceLocationId: 'warehouse', warehousePresentSince: new Date() };
    tx.vehicle.findMany.mockResolvedValue([
      { ...base, id: 'ready' }, { ...base, ...present, id: 'released', trips: [{ id: 'trip' }] },
      { ...base, id: 'away', warehousePresenceLocationId: 'other' }, { ...base, id: 'maintenance', status: 'MAINTENANCE' },
      { ...base, ...present, id: 'home' }, { ...base, ...present, id: 'guest', homeDepotLocationId: 'other' },
    ]);
    const admin: Principal = {
      ...reader, role: 'ADMIN', selectedBranchId: 'branch', grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['warehouses.read', 'trips.plan'] }],
    };
    const roster = await service.vehicles(admin, 'warehouse', { page: 1, pageSize: 25, view: 'roster' });
    expect(roster.items.map(v => [v.id, v.canCheckIn, v.canCheckOut])).toEqual([
      ['ready', true, false], ['released', false, false], ['away', false, false], ['maintenance', false, false],
      ['home', false, true], ['guest', false, true],
    ]);
    expect(tx.vehicle.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { OR: [
      { homeDepotLocationId: 'warehouse' },
      { warehousePresenceLocationId: 'warehouse', currentLatitude: 10, currentLongitude: 106,
        status: 'AVAILABLE', trips: { none: { status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } } },
    ] } }));
    const staffRoster = await service.vehicles(reader, 'warehouse', { page: 1, pageSize: 25, view: 'roster' });
    expect(staffRoster.items).toHaveLength(roster.items.length);
    for (const vehicle of staffRoster.items) {
      expect(vehicle).toMatchObject({ canCheckIn: false, canCheckOut: false });
    }
  });
  it('uses the warehouse day across UTC midnight and shows the endpoint schedule if the stop has no arrival time', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-07T18:00:00Z'));
    try {
      const { tx, service } = reads();
      const end = new Date('2026-12-08T02:00:00Z');
      tx.tripStop.findMany.mockResolvedValue([{ id: 'stop', stopType: 'DEPOT_END', plannedArrivalTime: null,
        tasks: [], hubIncidents: [], executionEvents: [], warehouseReceipts: [],
        trip: { plannedEndTime: end, assignments: [], vehicle: { plateNumber: '51C-12345', status: 'ON_TRIP' } } }]);
      const visits = await service.stops(reader, 'warehouse', { page: 1, pageSize: 25, view: 'today' });
      const day = { gte: new Date('2026-12-07T17:00:00Z'), lt: new Date('2026-12-08T17:00:00Z') };
      expect(tx.tripStop.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
        locationId: 'warehouse', OR: [{ plannedArrivalTime: day }, { actualArrivalTime: day }, { actualDepartureTime: day },
          { plannedArrivalTime: null, stopType: 'DEPOT_START', trip: { plannedStartTime: day } },
          { plannedArrivalTime: null, stopType: 'DEPOT_END', trip: { plannedEndTime: day } }],
      }) }));
      expect(visits.items).toEqual([expect.objectContaining({ plannedArrivalTime: end.toISOString(),
        trip: { departureDriverStatus: null, vehicle: { plateNumber: '51C-12345', status: 'ON_TRIP' } } })]);
    } finally { jest.useRealTimers(); }
  });
  it('rejects an inaccessible warehouse before reading orders or vehicles', async () => {
    const { tx, service } = reads();
    tx.location.findFirst.mockResolvedValue(null);
    await expect(service.inbound(reader, 'other-warehouse', { page: 1, pageSize: 25 })).rejects.toMatchObject({ status: 404 });
    await expect(service.vehicles(reader, 'other-warehouse', { page: 1, pageSize: 25 })).rejects.toMatchObject({ status: 404 });
    await expect(service.stops(reader, 'other-warehouse', { page: 1, pageSize: 25, view: 'today' })).rejects.toMatchObject({ status: 404 });
    expect(tx.order.findMany).not.toHaveBeenCalled();
    expect(tx.vehicle.findMany).not.toHaveBeenCalled();
    expect(tx.tripStop.findMany).not.toHaveBeenCalled();
  });
});
