import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/services/storage.service';
import { MonitoringService } from './monitoring.service';
import { hubDeliveredPackages } from './hub-monitoring';
import * as tracking from '../hub/shop-live-tracking';
import * as departure from '../hub/warehouse-departure';
import axios from 'axios';

const actor: Principal = { id: 'u', username: 'u', fullName: 'U', sessionId: 's', grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.read'] }] };
function setup() {
  const task = { id: 'task', action: 'UNLOAD', plannedQuantity: 1, actualQuantity: 1,
    package: { id: 'p', packageCode: 'P' }, order: { id: 'o', orderNumber: 'O' }, allocation: { tripId: 'trip', packageId: 'p', orderItem: { orderId: 'o' } }, orderStop: null };
  const stop = { id: 'stop', locationId: 'warehouse', sequence: 1, tasks: [task] };
  const receipt = { id: 'receipt', tripStopId: 'stop', locationId: 'warehouse', status: 'CONFIRMED', items: [{ id: 'line', packageId: 'p', result: 'RECEIVED', condition: 'GOOD' }] };
  const db = {
    gpsAlertEvent: { findMany: jest.fn().mockResolvedValue([{id:'a',action:'CLOSE',reason:'RECOVERED'}]) },
    trip: { findFirst: jest.fn().mockResolvedValue({ id: 'trip', version: 2, assignments: [] }), findUniqueOrThrow: jest.fn().mockResolvedValue({ routeGeometry: null }) },
    stopTask: { count: jest.fn().mockResolvedValue(1) }, tripStop: { findMany: jest.fn().mockResolvedValue([stop]) },
    warehouseReceipt: { findMany: jest.fn().mockResolvedValue([receipt]) }, loadPlan: { findFirst: jest.fn().mockResolvedValue(null) },
    tripExecutionSnapshot: { findUnique: jest.fn(() => { throw new Error('Legacy snapshot queried'); }) },
    $transaction: async <T>(callback: (tx: Prisma.TransactionClient) => Promise<T>) => callback(db as unknown as Prisma.TransactionClient),
  };
  return { db, task, stop, receipt, service: new MonitoringService(db as unknown as PrismaService, {} as StorageService) };
}

describe('warehouse evidence on trip monitoring', () => {
  it.each([8, 100])('checks GPS quality again after routing for Web (%s m)', async accuracy => {
    const old = process.env.VALHALLA_URL;
    const now = new Date('2026-12-15T01:00:00Z');
    jest.useFakeTimers().setSystemTime(now);
    try {
      process.env.VALHALLA_URL = 'http://localhost:18032';
      const { db, stop, service } = setup();
      Object.assign(stop, { plannedArrivalTime: new Date(+now + 60000), actualArrivalTime: null });
      db.trip.findFirst.mockResolvedValue({ id: 'trip', status: 'IN_PROGRESS', assignments: [] });
      jest.spyOn(departure, 'gpsWarehouseDepartureEnabled').mockReturnValue(true);
      const trip: tracking.ShopLiveTrip = { tripId: 'trip', version: 'a', packageIds: ['p'], etaAccuracyM: 8,
        position: { latitude: 10, longitude: 106, measuredAt: now },
        arrivals: [{ stopId: 'stop', sequence: 1, packageIds: ['p'], actualAt: null, plannedAt: null,
          legs: [{ point: [106, 11], windowStart: null, serviceMinutes: 0 }] }] };
      jest.spyOn(tracking, 'readShopLiveTrips').mockResolvedValueOnce([trip])
        .mockResolvedValueOnce([{ ...trip, etaAccuracyM: accuracy }]);
      jest.spyOn(axios, 'post').mockResolvedValue({ data: { trip: { legs: [{ summary: { time: 30 } }] } } });
      const detail = await service.detail(actor, 'trip');
      expect(db.trip.findFirst).toHaveBeenCalledTimes(2);
      expect(detail).not.toHaveProperty('liveEta');
      expect(detail.stops[0]).toMatchObject({ actualArrivalTime: null,
        timing: { eta: accuracy === 8 ? new Date(+now + 30000) : null } });
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
      if (old === undefined) delete process.env.VALHALLA_URL;
      else process.env.VALHALLA_URL = old;
    }
  });
  it('returns real receipt evidence without querying absent legacy mobile tables', async () => {
    const { db, service } = setup();
    const result = await service.detail(actor, 'trip');
    expect(db.gpsAlertEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{alert:{tripId:'trip'}},take:20}));
    expect(result).toMatchObject({ gpsHistory:[{id:'a',reason:'RECOVERED'}], executionSource: 'HUB_WAREHOUSE', snapshot: null, warehouseReceipts: [{ id: 'receipt' }] });
    expect(result.stops[0].tasks[0]).toMatchObject({ pickupResult: null, deliveryState: null, deliveryResults: [] });
    expect(db.tripExecutionSnapshot.findUnique).not.toHaveBeenCalled();
    const select = JSON.stringify(db.tripStop.findMany.mock.calls[0]);
    expect(select).not.toContain('pickupResult'); expect(select).not.toContain('deliveryState');
  });
  it('exposes the phone only for an assignment that can still belong to the trip crew', async () => {
    const { db, service } = setup();
    db.trip.findFirst.mockResolvedValue({ id: 'trip', assignments: [
      { role: 'PRIMARY', status: 'ACCEPTED', driver: { id: 'current', fullName: 'Current', phone: '0900000001' } },
      { role: 'FORMER_PRIMARY', status: 'ACCEPTED', driver: { id: 'former', fullName: 'Former', phone: '0900000002' } },
      { role: 'SECONDARY', status: 'ASSIGNED', driver: { id: 'support', fullName: 'Support', phone: ' ' } },
    ] });
    const detail = await service.detail(actor, 'trip');
    expect(detail.assignments.map(assignment => assignment.driver)).toEqual([
      { id: 'current', fullName: 'Current', phone: '0900000001' },
      { id: 'former', fullName: 'Former' },
      { id: 'support', fullName: 'Support', phone: null },
    ]);
  });
  it('denies access before reading warehouse evidence for a trip outside scope', async () => {
    const { db, service } = setup(); db.trip.findFirst.mockResolvedValue(null);
    await expect(service.detail(actor, 'outside')).rejects.toMatchObject({ status: 404 });
    expect(db.warehouseReceipt.findMany).not.toHaveBeenCalled();
  });
  it('rejects mismatched allocation and receipt links rather than presenting a successful delivery', async () => {
    const { service, task, receipt } = setup(); task.allocation.tripId = 'other';
    await expect(service.detail(actor, 'trip')).rejects.toMatchObject({ status: 409 });
    task.allocation.tripId = 'trip'; receipt.locationId = 'other';
    await expect(service.detail(actor, 'trip')).rejects.toMatchObject({ status: 409 });
  });
  it('does not mix legacy tasks into a hub trip', async () => {
    const { db, service } = setup(); db.stopTask.count.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    await expect(service.detail(actor, 'trip')).rejects.toMatchObject({ status: 409 });
  });
  it('counts only good, confirmed FROM_TRIP receipt items on matching unload tasks', async () => {
    const findMany = jest.fn().mockResolvedValue([{ packageId: 'p', receipt: { locationId: 'w', tripStop: { tripId: 'trip', locationId: 'w', tasks: [{ action: 'UNLOAD', packageId: 'p', allocation: null }] } } }]);
    const db = { warehouseReceiptItem: { findMany } } as unknown as Prisma.TransactionClient;
    expect(await hubDeliveredPackages(db, ['trip'])).toEqual([{ tripId: 'trip', packageId: 'p' }]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ result: 'RECEIVED', condition: 'GOOD', receipt: expect.objectContaining({ status: 'CONFIRMED', receiptType: 'FROM_TRIP' }) }) }));
    findMany.mockResolvedValue([{ packageId: 'p', receipt: { locationId: 'w', tripStop: { tripId: 'trip', locationId: 'other', tasks: [] } } }]);
    await expect(hubDeliveredPackages(db, ['trip'])).rejects.toMatchObject({ status: 409 });
  });
});
