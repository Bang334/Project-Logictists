import { branchFilter, BRANCH_ROLE_PERMISSIONS, hasCompanyPermission, hasPermission, PERMISSIONS, Principal, TRIP_SCHEDULE_PUBLISH } from './access';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateUserDto } from '../users/users.dto';

function principal(role: string): Principal {
  return { id: 'user', username: 'user', fullName: 'User', sessionId: 'session',
    grants: [{ role, scopeType: 'BRANCH', branchId: 'branch-a', permissions: [...PERMISSIONS] }] };
}
describe('four login roles', () => {
  it('lets company admins and transport dispatchers publish, while approval stays with the branch lead', () => {
    const lead = principal('BRANCH_DISPATCH_LEAD'), transport = principal('TRANSPORT_DISPATCHER');
    const admin = { ...principal('ADMIN'), grants: [{ role: 'ADMIN', scopeType: 'COMPANY' as const, branchId: null, permissions: [...PERMISSIONS] }] };
    expect(hasPermission(lead, 'trips.approve', 'branch-a')).toBe(true);
    expect(hasPermission(lead, 'trips.plan', 'branch-a')).toBe(false);
    expect(hasPermission(transport, 'trips.approve', 'branch-a')).toBe(false);
    expect(hasPermission(transport, 'trips.plan', 'branch-a')).toBe(true);
    expect(hasPermission(transport, 'orders.write', 'branch-a')).toBe(true);
    expect(hasPermission(transport, 'trips.publish', 'branch-a')).toBe(true);
    expect(hasPermission(transport, TRIP_SCHEDULE_PUBLISH, 'branch-a')).toBe(true);
    expect(hasPermission(lead, TRIP_SCHEDULE_PUBLISH, 'branch-a')).toBe(false);
    expect(hasPermission(admin, TRIP_SCHEDULE_PUBLISH, 'branch-a')).toBe(true);
    expect(hasCompanyPermission(admin, TRIP_SCHEDULE_PUBLISH)).toBe(true);
    expect(hasPermission({ ...admin, selectedBranchId: 'branch-a' }, TRIP_SCHEDULE_PUBLISH, 'branch-b')).toBe(false);
    expect(hasPermission(admin, 'trips.publish', 'branch-a')).toBe(false);
    expect(hasPermission(admin, 'trips.approve', 'branch-a')).toBe(false);
    expect(hasPermission(lead, 'orders.write', 'branch-a')).toBe(false);
    expect(hasPermission(lead, 'trips.publish', 'branch-a')).toBe(false);
    for (const permission of ['drivers.manage', 'vehicles.manage'] as const) {
      expect(hasPermission(admin, permission, 'branch-a')).toBe(true);
      expect(hasPermission(lead, permission, 'branch-a')).toBe(false);
      expect(hasPermission(transport, permission, 'branch-a')).toBe(false);
    }
  });
  it.each(Object.keys(BRANCH_ROLE_PERMISSIONS))('rejects injected admin capabilities and branch escapes for %s', role => {
    const user = principal(role);
    for (const permission of ['users.create', 'branches.manage', 'settings.manage'] as const) expect(hasPermission(user, permission)).toBe(false);
    expect(hasPermission(user, 'branches.read', 'branch-b')).toBe(false);
    expect(() => branchFilter(user, 'branches.read', 'branch-b')).toThrow();
    expect(branchFilter(user, 'branches.read')).toEqual({ in: ['branch-a'] });
    expect(hasPermission({ ...user, selectedBranchId: 'branch-b' }, 'branches.read', 'branch-a')).toBe(false);
    expect(hasPermission({ ...user, grants: user.grants.map(g => ({ ...g, permissions: [] })) }, 'branches.read')).toBe(false);
  });
  it.each(['ORDER_SCHEDULER', 'RESOURCE_MANAGER', 'DISPATCHER', 'CUSTOMER'])('rejects retired %s grants even if they contain every permission', role => {
    for (const permission of PERMISSIONS) expect(hasPermission(principal(role), permission)).toBe(false);
  });
  it('allows only explicit Driver capabilities in the Driver grant', () => {
    const driver = { ...principal('DRIVER'), grants: [{ role: 'DRIVER', scopeType: 'BRANCH' as const, branchId: 'branch-a', permissions: ['driver.profile.read', 'driver.trips.execute', ...PERMISSIONS] }] };
    expect(hasPermission(driver, 'driver.profile.read', 'branch-a')).toBe(true);
    expect(hasPermission(driver, 'driver.trips.execute', 'branch-a')).toBe(true);
    expect(hasPermission(driver, 'driver.profile.read', 'branch-b')).toBe(false);
    expect(hasPermission(driver, 'orders.write')).toBe(false);
    expect(hasPermission(driver, 'trips.publish')).toBe(false);
    expect(hasPermission(driver, 'warehouses.release')).toBe(false);
  });
  it('allows creation of the three branch and warehouse roles through account management', async () => {
    const input = { username: 'user', fullName: 'User', password: 'test-password-12345', branchIds: ['00000000-0000-4000-8000-000000000001'] };
    for (const roleCode of [...Object.keys(BRANCH_ROLE_PERMISSIONS), 'WAREHOUSE_OPERATOR']) expect(await validate(plainToInstance(CreateUserDto, { ...input, roleCode }))).toHaveLength(0);
    for (const roleCode of ['ORDER_SCHEDULER', 'DISPATCHER', 'RESOURCE_MANAGER', 'DRIVER', 'CUSTOMER', 'ADMIN']) expect((await validate(plainToInstance(CreateUserDto, { ...input, roleCode }))).some(e => e.property === 'roleCode')).toBe(true);
  });
});
