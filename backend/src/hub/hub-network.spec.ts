import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { HubCommandService } from './hub-command.service';
import { HubBranchRegionDto } from './hub.dto';
import { HubNetworkService } from './hub-network.service';

const stamp = '2026-12-01T00:00:00.000Z';
const admin: Principal = { id: 'admin', username: 'admin', fullName: 'Admin', sessionId: 'session', selectedBranchId: 'another-branch',
  grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['warehouses.manage', 'branches.manage'] }] };
function setup() {
  const branch = { id: 'branch', code: 'BRANCH-SGN', regionId: null, region: { code: 'SOUTH', active: true }, active: true, updatedAt: new Date(stamp) };
  const warehouse = { id: 'warehouse', managingBranchId: 'branch', provinceCode: 'SG', active: true, updatedAt: new Date(stamp) };
  const tx = { $queryRaw: jest.fn(),
    branch: { findUnique: jest.fn().mockResolvedValue(branch), findFirst: jest.fn().mockResolvedValue(null), update: jest.fn().mockImplementation(async ({ data }) => ({ ...branch, ...data })) },
    location: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(warehouse), update: jest.fn().mockImplementation(async ({ data }) => ({ ...warehouse, ...data })) },
    region: { findFirst: jest.fn().mockResolvedValue({ id: 'hub-region-north', code: 'NORTH', active: true }), findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn() },
  };
  const commands = { run: async (...args: Parameters<HubCommandService['run']>) => {
    await args[4](tx as unknown as Prisma.TransactionClient, args[0]);
    return args[5](tx as unknown as Prisma.TransactionClient, 'command', args[0]);
  } };
  return { tx, branch, warehouse, service: new HubNetworkService(tx as unknown as PrismaService, commands as HubCommandService) };
}
describe('hub network configuration (repository mocks)', () => {
  it('accepts the stable region ids seeded by the deployed foundation', async () => {
    expect(await validate(plainToInstance(HubBranchRegionDto, { regionId: 'hub-region-north', expectedUpdatedAt: stamp }))).toHaveLength(0);
    expect(await validate(plainToInstance(HubBranchRegionDto, { regionId: ' ', expectedUpdatedAt: stamp }))).not.toHaveLength(0);
  });
  it('updates branch metadata with a strictly increasing version and an audit record', async () => {
    const { tx, branch, service } = setup();
    await service.setRegion(admin, branch.id, { regionId: 'hub-region-north', expectedUpdatedAt: stamp }, 'fixture-command-key');
    const data = tx.branch.update.mock.calls[0][0].data;
    expect(data.regionId).toBe('hub-region-north');
    expect(data.updatedAt.getTime()).toBeGreaterThan(branch.updatedAt.getTime());
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorUserId: admin.id, action: 'HUB_BRANCH_REGION_UPDATED', changeSummary: { commandId: 'command', previousRegionId: null, regionId: 'hub-region-north' } }) }));
  });
  it('rejects stale branch versions without overwriting metadata', async () => {
    const { tx, service } = setup();
    await expect(service.setRegion(admin, 'branch', { regionId: 'hub-region-north', expectedUpdatedAt: '2026-11-01T00:00:00Z' }, 'fixture-command-key')).rejects.toMatchObject({ status: 409 });
    expect(tx.branch.update).not.toHaveBeenCalled();
  });
  it('refuses inactive or unknown regions', async () => {
    const { tx, service } = setup();
    tx.region.findFirst.mockResolvedValue(null);
    await expect(service.setRegion(admin, 'branch', { regionId: 'missing', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 400 });
    expect(tx.branch.update).not.toHaveBeenCalled();
  });
  it('refuses assigning a second active branch to a region', async () => {
    const { tx, service } = setup();
    tx.branch.findFirst.mockResolvedValue({ id: 'other-branch' });
    await expect(service.setRegion(admin, 'branch', { regionId: 'hub-region-north', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 409 });
    expect(tx.branch.update).not.toHaveBeenCalled();
  });
  it('updates only the province metadata, leaving ownership and physical location unchanged', async () => {
    const { tx, service } = setup();
    await service.setProvince(admin, 'warehouse', { provinceCode: ' SG ', expectedUpdatedAt: stamp }, 'fixture-command-key');
    expect(tx.location.update.mock.calls[0][0].data).toEqual({ provinceCode: 'SG', updatedAt: expect.any(Date) });
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'HUB_WAREHOUSE_PROVINCE_UPDATED' }) }));
  });
  it('rejects a stale province edit and a non-warehouse location', async () => {
    const { tx, service } = setup();
    await expect(service.setProvince(admin, 'warehouse', { provinceCode: 'LD', expectedUpdatedAt: '2026-11-01T00:00:00Z' }, 'fixture-command-key')).rejects.toMatchObject({ status: 409 });
    tx.location.findFirst.mockResolvedValue(null);
    await expect(service.setProvince(admin, 'warehouse', { provinceCode: 'LD', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 404 });
    expect(tx.location.update).not.toHaveBeenCalled();
  });
  it('denies warehouse operators and dispatchers before accessing network configuration', async () => {
    const { tx, service } = setup();
    for (const user of [ { ...admin, grants: [{ role: 'WAREHOUSE_OPERATOR', scopeType: 'LOCATION' as const, branchId: 'branch', locationId: 'warehouse', permissions: ['warehouses.read'] }] },
      { ...admin, grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH' as const, branchId: 'branch', permissions: ['warehouses.read'] }] } ]) {
      await expect(service.regions(user)).rejects.toMatchObject({ status: 403 });
      await expect(service.setProvince(user, 'warehouse', { provinceCode: 'LD', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 403 });
    }
    expect(tx.region.findMany).not.toHaveBeenCalled();
    expect(tx.location.findFirst).not.toHaveBeenCalled();
  });
  it('rejects province edits that would silently move a warehouse into another region', async () => {
    const { tx, service } = setup();
    await expect(service.setProvince(admin, 'warehouse', { provinceCode: 'LD', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 409 });
    await expect(service.setProvince(admin, 'warehouse', { provinceCode: 'UNKNOWN', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 400 });
    expect(tx.location.update).not.toHaveBeenCalled();
  });
  it('rejects region reassignment that conflicts with an existing warehouse', async () => {
    const { tx, service } = setup();
    tx.location.findMany.mockResolvedValue([{ provinceCode: 'SG' }]);
    await expect(service.setRegion(admin, 'branch', { regionId: 'hub-region-north', expectedUpdatedAt: stamp }, 'fixture-command-key')).rejects.toMatchObject({ status: 409 });
    expect(tx.branch.update).not.toHaveBeenCalled();
  });
});
