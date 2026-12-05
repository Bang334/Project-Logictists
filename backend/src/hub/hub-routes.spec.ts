import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService } from './hub-command.service';
import { WarehousesService } from './warehouses.service';

const actor: Principal = { id: 'u', username: 'u', fullName: 'U', sessionId: 's', grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['warehouses.manage', 'warehouses.read'] }] };
const stamp = '2026-12-01T00:00:00.000Z';
function setup() {
  const route = { id: 'route', sourceLocationId: 'source', destinationLocationId: 'dest', active: true, effectiveFrom: new Date(stamp), effectiveTo: null, updatedAt: new Date(stamp) };
  const tx = { $queryRaw: jest.fn(), location: { findFirst: jest.fn().mockResolvedValue({ id: 'warehouse' }) },
    warehouseServiceRoute: { findUnique: jest.fn().mockResolvedValue(route), findUniqueOrThrow: jest.fn().mockResolvedValue(route), update: jest.fn().mockImplementation(async ({ data }) => ({ ...route, ...data })) },
    trip: { count: jest.fn().mockResolvedValue(0) }, auditLog: { create: jest.fn() } };
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => { await args[4](tx as unknown as Prisma.TransactionClient, args[0]); return args[5](tx as unknown as Prisma.TransactionClient, 'cmd', args[0]); } };
  return { route, tx, service: new WarehousesService(tx as unknown as PrismaService, commands as HubCommandService, {} as OutboxService) };
}
describe('service route effectivity', () => {
  it('deactivates without deleting history and records before/after/reason', async () => {
    const { tx, service } = setup();
    await service.updateRoute(actor, 'route', { active: false, reason: 'Dừng tuyến', expectedUpdatedAt: stamp }, 'fixture-command-key');
    expect(tx.warehouseServiceRoute.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ active: false, updatedAt: expect.any(Date) }) }));
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'ROUTE_EFFECTIVITY_UPDATED', changeSummary: expect.objectContaining({ reason: 'Dừng tuyến', before: expect.objectContaining({ active: true }), after: expect.objectContaining({ active: false }) }) }) }));
  });
  it('rejects stale edits, retrospective interval edits and active plans', async () => {
    const { tx, service } = setup();
    await expect(service.updateRoute(actor, 'route', { active: false, reason: 'Dừng', expectedUpdatedAt: '2026-11-01T00:00:00Z' })).rejects.toMatchObject({ status: 409 });
    await expect(service.updateRoute(actor, 'route', { effectiveFrom: '2020-01-01T00:00:00Z', reason: 'Đổi', expectedUpdatedAt: stamp })).rejects.toMatchObject({ status: 400 });
    tx.trip.count.mockResolvedValue(1);
    await expect(service.updateRoute(actor, 'route', { active: false, reason: 'Dừng', expectedUpdatedAt: stamp })).rejects.toMatchObject({ status: 409 });
    expect(tx.warehouseServiceRoute.update).not.toHaveBeenCalled();
  });
  it('checks both warehouse scopes and denies non-managers', async () => {
    const { tx, service } = setup();
    await expect(service.updateRoute({ ...actor, grants: [{ ...actor.grants[0], permissions: ['warehouses.read'] }] }, 'route', { active: false, reason: 'Dừng', expectedUpdatedAt: stamp })).rejects.toMatchObject({ status: 403 });
    expect(tx.warehouseServiceRoute.update).not.toHaveBeenCalled();
    tx.location.findFirst.mockResolvedValue(null);
    await expect(service.updateRoute(actor, 'route', { active: false, reason: 'Dừng', expectedUpdatedAt: stamp })).rejects.toMatchObject({ status: 404 });
  });
});
