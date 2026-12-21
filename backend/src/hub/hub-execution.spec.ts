import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService } from './hub-command.service';
import { HubExecutionService } from './hub-execution.service';

const actor: Principal = { id: 'admin-user', username: 'admin', fullName: 'Admin', sessionId: 's', role: 'ADMIN', selectedBranchId: 'branch', grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.publish'] }] };
const endStop = {
  id: 'end', sequence: 2, stopType: 'DEPOT_END', status: 'COMPLETED', locationId: 'warehouse',
  latitude: 11, longitude: 107, actualArrivalTime: new Date(), actualDepartureTime: null, tasks: [],
};
function setup() {
  const trip = { id: 'trip', vehicleId: 'vehicle', status: 'IN_PROGRESS', version: 5, actualStartTime: new Date() };
  const end = { ...endStop };
  const tx = { $queryRaw: jest.fn(), $executeRaw: jest.fn(), trip: { findFirst: jest.fn().mockResolvedValue(trip), update: jest.fn().mockResolvedValue({ ...trip, version: 6 }) },
    tripStop: { findMany: jest.fn().mockResolvedValue([end]) },
    package: { count: jest.fn().mockResolvedValue(0) }, vehicle: { update: jest.fn() }, driver: { update: jest.fn().mockResolvedValue({homeBranchId:'b'}) },
    driverAssignment: { findFirst: jest.fn().mockResolvedValue({ id: 'assignment', driverId: 'driver' }), update: jest.fn() },
    driverExecutionSession: { updateMany: jest.fn() },
    resourceReservation: { updateMany: jest.fn() }, allocation: { updateMany: jest.fn() },
    executionEvent: { create: jest.fn().mockResolvedValue({ id: 'completion-event' }) }, order: { updateMany: jest.fn() } };
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => { await args[4](tx as unknown as Prisma.TransactionClient, args[0]); return args[5](tx as unknown as Prisma.TransactionClient, 'cmd', args[0]); } };
  const outbox = { enqueue: jest.fn() };
  const service = new HubExecutionService(tx as unknown as PrismaService, commands as HubCommandService, outbox as unknown as OutboxService);
  return { service, tx, end, outbox };
}
describe('hub trip completion guards', () => {
  it('requires arrival at the planned endpoint even after every delivery is done', async () => {
    const { service, tx, end } = setup();
    tx.tripStop.findMany.mockResolvedValue([{ ...end, status: 'PENDING', actualArrivalTime: null }]);
    await expect(service.finish(actor, 'trip', 5, undefined, 'dispatcher')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.trip.update).not.toHaveBeenCalled();
  });
  it.each(['cargo', 'tasks'])('does not release a trip with remaining %s', async kind => {
    const { service, tx, end } = setup();
    if (kind === 'cargo') tx.package.count.mockResolvedValue(1);
    else tx.tripStop.findMany.mockResolvedValue([
      { id: 'delivery', sequence: 1, locationId: 'destination', stopType: 'DELIVERY', status: 'COMPLETED',
        actualArrivalTime: new Date(), actualDepartureTime: new Date(), tasks: [{ actualQuantity: 0, plannedQuantity: 1 }] },
      end,
    ]);
    await expect(service.finish(actor, 'trip', 5, undefined, 'dispatcher')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.resourceReservation.updateMany).not.toHaveBeenCalled();
  });
  it('releases the empty completed trip without mass completing its orders', async () => {
    const { outbox, service, tx } = setup();
    await service.finish(actor, 'trip', 5, undefined, 'dispatcher');
    expect(outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'DRIVER_PAYROLL_UPDATED', aggregateId:'trip', payload:{branchId:'b'},
    }), tx);
    const completedAt = tx.trip.update.mock.calls[0][0].data.actualEndTime;
    expect(tx.executionEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      eventType: 'TRIP_COMPLETED', actorUserId: actor.id, occurredAt: completedAt, payload: { assignmentId: 'assignment', version: 6 },
    }) });
    expect(tx.driverAssignment.update).toHaveBeenCalledWith({ where: { id: 'assignment' }, data: {
      actualEndTime: completedAt, completionEventId: 'completion-event', version: { increment: 1 },
    } });
    expect(tx.driverExecutionSession.updateMany).toHaveBeenCalledWith({ where: { tripId: 'trip', revokedAt: null }, data: { revokedAt: completedAt } });
    expect(tx.resourceReservation.updateMany).toHaveBeenCalledWith({
      where: { tripId: 'trip', status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] } }, data: { status: 'RELEASED' },
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.vehicle.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: 'AVAILABLE', warehousePresenceLocationId: 'warehouse', warehousePresentSince: expect.any(Date),
      currentLatitude: 11, currentLongitude: 107,
    }) }));
    expect(tx.trip.findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({
      AND: expect.arrayContaining([expect.objectContaining({ managingBranchId: { equals: 'branch' } })]),
    }) });
  });
  it('rejects completing a trip outside the dispatcher scope', async () => {
    const { service, tx } = setup();
    tx.trip.findFirst.mockResolvedValue(null);
    await expect(service.finish(actor, 'foreign-trip', 5, undefined, 'dispatcher')).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.trip.update).not.toHaveBeenCalled();
  });
  it('does not let the dispatcher complete using the driver endpoint', async () => {
    const { service, tx } = setup();
    await expect(service.finish(actor, 'trip', 5)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.trip.update).not.toHaveBeenCalled();
  });
});
