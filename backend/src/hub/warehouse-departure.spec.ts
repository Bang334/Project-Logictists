import type { Prisma } from '@prisma/client';
import { readyWarehouseVisit, warehouseDepartureEvidence } from './warehouse-departure';

describe('warehouse GPS departure', () => {
  it('allows GPS readiness before the planned start only after handoff', async () => {
    const task = { actualQuantity: 0, plannedQuantity: 1 };
    const tx = {
      trip: {
        findUniqueOrThrow: async () => ({ status: 'DISPATCHED', plannedStartTime: new Date(Date.now() + 86400000) }),
        count: async () => 0,
      },
      tripStop: { findMany: async () => [{ id: 'pickup', locationId: 'A', stopType: 'PICKUP',
        status: 'COMPLETED', actualArrivalTime: new Date(), actualDepartureTime: null, tasks: [task] }] },
      driverAssignment: { findFirst: async () => ({ id: 'accepted', driverId: 'driver' }) },
      stopTask: { count: async () => 0 },
    } as unknown as Prisma.TransactionClient;
    await expect(readyWarehouseVisit(tx, 'trip')).resolves.toBeNull();
    task.actualQuantity = 1;
    await expect(readyWarehouseVisit(tx, 'trip')).resolves.toMatchObject({ first: { id: 'pickup' } });
  });

  const depot = { latitude: 10, longitude: 106 };
  const point = (sec: number, offset: number, accuracyM = 10) => ({
    measuredAt: new Date(sec * 1000), latitude: depot.latitude + offset, longitude: depot.longitude, accuracyM,
  });
  const ready = new Date(10_000);
  it('uses the first outside fix after a second fix confirms departure', () => {
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003), point(18, 0.004)], ready))
      .toEqual(new Date(12_000));
  });
  it('requires inside evidence, two accurate outside fixes and readiness', () => {
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(12, 0.003), point(18, 0.004)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(2, 0), point(3, 0.003), point(9, 0.004)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003, 90), point(18, 0.004)], ready)).toBeUndefined();
    expect(warehouseDepartureEvidence(depot, [point(9, 0), point(12, 0.003), point(15, 0), point(18, 0.004)], ready)).toBeUndefined();
  });
});
