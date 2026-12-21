import { LocationsService } from '../../src/locations/locations.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Principal } from '../../src/auth/access';

describe('LocationsService live branch grants', () => {
  const db = { location: { findMany: jest.fn().mockResolvedValue([]) } };
  const service = new LocationsService(db as unknown as PrismaService);
  const principal = (grants: Principal['grants'], overrides: Partial<Principal> = {}): Principal => ({ id: 'user', username: 'user', fullName: 'User', sessionId: 'session', grants, ...overrides });
  beforeEach(() => jest.clearAllMocks());
  it('uses COMPANY ADMIN grant rather than account type or username', async () => {
    await service.findMapLocations(principal([{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['branches.read'] }]));
    expect(db.location.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { active: true } }));
    await expect(service.findMapLocations(principal([], { role: 'ADMIN' }))).rejects.toThrow();
  });
  it('limits map locations to the branch selected by Admin', async () => {
    const user = principal([{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['branches.read'] }], { role: 'ADMIN', selectedBranchId: 'branch-a' });
    await service.findMapLocations(user);
    expect(db.location.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { active: true, managingBranchId: { equals: 'branch-a' } } }));
    expect(db.location.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ latitude: true, longitude: true }) }));
    db.location.findMany.mockClear();
    await service.findMapLocations({ ...user, selectedBranchId: 'branch-b' });
    expect(db.location.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { active: true, managingBranchId: { equals: 'branch-b' } } }));
  });
  it('does not allow DRIVER or a retired role to obtain map locations using a legacy branch column', async () => {
    for (const role of ['DRIVER', 'ORDER_SCHEDULER', 'TRANSPORT_DISPATCHER', 'BRANCH_DISPATCH_LEAD']) {
      await expect(service.findMapLocations(principal([{ role, scopeType: 'BRANCH', branchId: 'branch-a', permissions: ['branches.read'] }], { branchId: 'branch-a' }))).rejects.toThrow();
    }
    expect(db.location.findMany).not.toHaveBeenCalled();
  });
});
