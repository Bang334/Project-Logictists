import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService } from './hub-command.service';
import { HubExecutionService } from './hub-execution.service';
import { groupWarehouseVisits } from './warehouse-visits';

// Exercise command handlers against mutable stop rows. Packing geometry has its own tests.
jest.mock('./hub-packing', () => ({
  approvedHubPackingSteps: async () => [],
  hubPackingAtStop: () => ({ placements: [], validationResult: {} }),
  assertHubPackingState: jest.fn(),
}));
const actor: Principal = { id: 'u', username: 'w', fullName: 'Warehouse', sessionId: 's', role: 'STAFF',
  grants: [{ role: 'WAREHOUSE_OPERATOR', scopeType: 'LOCATION', branchId: 'b', locationId: 'A', permissions: ['warehouses.release'] }] };
const driver: Principal = { ...actor, id: 'driver-user', role: 'DRIVER',
  grants: [{ role: 'DRIVER', scopeType: 'BRANCH', branchId: 'b', permissions: ['driver.trips.execute'] }] };
const arrived = new Date('2026-12-13T17:43:46.084Z');
function fixture(legacy = false) {
  const trip = { id: 'trip', version: 3, status: 'DISPATCHED', plannedStartTime: new Date(0), vehicleId: 'v' };
  const rows = Array.from({ length: 24 }, (_, i) => ({
    id: String(i + 1), sequence: i + 1, tripId: trip.id, locationId: i < 12 || i === 23 ? 'A' : 'B',
    stopType: !i ? 'DEPOT_START' : i === 23 ? 'DEPOT_END' : i < 12 ? 'PICKUP' : 'DELIVERY',
    status: !i && legacy ? 'COMPLETED' : 'PENDING',
    actualArrivalTime: !i && legacy ? arrived : null, actualDepartureTime: null as Date | null,
    tasks: Array.from({ length: !i || i === 23 ? 0 : [1,4,9,10].includes(i) ? 3 : 2 }, (_, j) => ({
      id: i + '-' + j, packageId: i + '-' + j, action: i < 12 ? 'LOAD' : 'UNLOAD', plannedQuantity: 1, actualQuantity: null as number | null,
    })),
  }));
  const get = (id: string) => rows[Number(id)-1];
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1), $queryRaw: jest.fn(), location: { findFirst: () => ({ id: 'A', managingBranchId: 'b' }) },
    trip: { count: () => 0, findFirst: ({ where }: { where: { id?: string; AND?: {AND?: {id?: string}[]}[] } }) =>
      (where.id === trip.id || where.AND?.some(part => part.AND?.some(filter => filter.id === trip.id))) ? trip : null,
      findUniqueOrThrow: () => trip, update: ({ data }: { data: Partial<typeof trip> }) =>
        data.version ? { ...trip, version: ++trip.version } : Object.assign(trip, data) },
    tripStop: {
      findMany: () => rows, findUniqueOrThrow: ({ where }: { where: { id: string } }) => get(where.id),
      findFirst: ({ where }: { where: { id?: string; sequence?: {lt:number}; OR?:unknown[] } }) => where.id ? get(where.id) :
        rows.find(row => row.sequence < (where.sequence?.lt ?? 0) &&
          (row.status !== 'COMPLETED' || (!!where.OR && !row.actualDepartureTime))) ?? null,
      count: ({ where }: { where: { sequence: { lt: number } } }) => rows.filter(r =>
        r.sequence < where.sequence.lt && (r.status !== 'COMPLETED' || !r.actualDepartureTime)).length,
      update: ({ where, data }: { where: { id: string }; data: object }) => Object.assign(get(where.id), data),
      updateMany: ({ where, data }: { where: { id: { in: string[] } }; data: object }) => where.id.in.forEach(id => Object.assign(get(id), data)),
    },
    stopTask: {
      findMany: ({ where }: { where: { tripStopId: { in: string[] } } }) =>
        rows.filter(row => where.tripStopId.in.includes(row.id))
          .flatMap(row => row.tasks.map(task => ({...task, tripStopId:row.id}))),
      count: () => 0, updateMany: ({ where }: { where: { id: { in: string[] } } }) =>
      rows.flatMap(r => r.tasks).filter(t => where.id.in.includes(t.id)).forEach(t => { t.actualQuantity = 1; }) },
    package: { count: () => 0, findMany: ({ where }: { where: { id?: { in: string[] } } }) => (where.id?.in ?? []).map(id =>
      ({ id, status: 'ALLOCATED', currentLocationId: 'A', order: { orderNumber: 'HUB-test' } })), updateMany: jest.fn() },
    packageEvent: { createMany: jest.fn() }, vehicle: { findUniqueOrThrow: () => ({ id: 'v' }), update: jest.fn() },
    driverAssignment: { findMany: () => [{ driverId: 'd', driver: { userId: driver.id }, status: 'ACCEPTED' }] }, driver: { findUnique: () => ({ id: 'd' }), update: jest.fn() },
    executionEvent: { create: jest.fn(), findFirst: () => null },
  };
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => {
    const db = tx as unknown as Prisma.TransactionClient;
    await args[4](db, args[0]);
    return args[5](db, 'cmd', args[0]);
  }};
  const service = new HubExecutionService(tx as unknown as PrismaService, commands as HubCommandService, { enqueue: jest.fn() } as unknown as OutboxService);
  return { rows, tx, trip, arrive: (id = '1') => service.arrive(driver, trip.id, id, trip.version, 'key'),
    load: () => service.load(actor, 'A', '2', trip.version, 'load', true),
    depart: () => service.depart(driver, trip.id, '1', trip.version, 'depart') };
}
it.each([false, true])('one physical arrival, 26 loads and one departure (legacy=%s)', async legacy => {
  const f = fixture(legacy);
  const tomorrow = new Date(Date.now() + 86400000);
  f.trip.plannedStartTime = tomorrow;
  await f.arrive();
  const visit = f.rows.slice(0,12);
  expect(new Set(visit.map(s => s.actualArrivalTime?.getTime())).size).toBe(1);
  expect(f.rows[1].status).toBe('ARRIVED');
  if (legacy) {
    expect(f.rows[0].actualArrivalTime).toBe(arrived);
    expect(f.tx.vehicle.update).not.toHaveBeenCalled();
  }
  expect(f.tx.executionEvent.create.mock.calls[0][0].data.eventType).toBe(legacy ? 'warehouse.hub.visit.resumed' : 'warehouse.hub.arrived');
  await expect(f.arrive()).rejects.toMatchObject({ status: 409 });
  expect(f.tx.executionEvent.create).toHaveBeenCalledTimes(1);
  await expect(f.depart()).rejects.toMatchObject({ status: 409 });
  expect(visit.every(r => !r.actualDepartureTime)).toBe(true);
  await f.load();
  expect(visit.flatMap(r => r.tasks).filter(t => t.actualQuantity === 1)).toHaveLength(26);
  await f.depart();
  expect(f.trip.plannedStartTime).toEqual(tomorrow);
  expect(f.rows[0].actualDepartureTime?.getTime()).toBeLessThan(tomorrow.getTime());
  expect(visit.every(r => r.actualDepartureTime)).toBe(true);
  expect(f.trip.status).toBe('IN_PROGRESS');
  await expect(f.arrive('24')).rejects.toThrow('Phải hoàn tất và rời điểm dừng trước');
});
it('rejects a return or individual stop, requires the first stop of a visit', async () => {
  const f = fixture(true);
  expect(groupWarehouseVisits(f.rows).map(v => v.length)).toEqual([12,11,1]);
  await expect(f.arrive('24')).rejects.toThrow('Phải hoàn tất và rời điểm dừng trước');
  await expect(f.arrive('2')).rejects.toThrow('Hãy dùng điểm đầu');
  await f.arrive('1');
  expect(f.rows[11].actualArrivalTime).toEqual(arrived);
  expect(f.rows[23].actualArrivalTime).toBeNull();
});
