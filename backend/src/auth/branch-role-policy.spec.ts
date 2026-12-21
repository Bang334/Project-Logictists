import { branchFilter, hasCompanyPermission, hasPermission, PERMISSIONS, Principal, TRIP_SCHEDULE_PUBLISH } from './access';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateUserDto } from '../users/users.dto';

function principal(role: string): Principal {
  return { id: 'user', username: 'user', fullName: 'User', sessionId: 'session',
    grants: [{ role, scopeType: 'BRANCH', branchId: 'branch-a', permissions: [...PERMISSIONS] }] };
}
describe('Admin management access', () => {
  it('lets company Admins manage orders, approve trips and publish within the selected branch', () => {
    const admin = { ...principal('ADMIN'), grants: [{ role: 'ADMIN', scopeType: 'COMPANY' as const, branchId: null, permissions: [...PERMISSIONS] }] };
    const scoped = { ...admin, selectedBranchId: 'branch-a' };
    for (const permission of ['orders.write', 'trips.plan', 'trips.approve', 'trips.publish', TRIP_SCHEDULE_PUBLISH] as const) {
      expect(hasPermission(admin, permission, 'branch-a')).toBe(true);
      expect(hasCompanyPermission(admin, permission)).toBe(true);
      expect(hasPermission(scoped, permission, 'branch-b')).toBe(false);
      expect(() => branchFilter(scoped, permission, 'branch-b')).toThrow();
    }
    expect(hasPermission({ ...admin, grants: [{ ...admin.grants[0], permissions: ['trips.read'] }] }, 'trips.approve')).toBe(false);
  });
  it.each(['BRANCH_DISPATCH_LEAD', 'TRANSPORT_DISPATCHER', 'ORDER_SCHEDULER', 'RESOURCE_MANAGER', 'DISPATCHER', 'CUSTOMER'])('rejects %s management grants even if they contain every permission', role => {
    for (const permission of [...PERMISSIONS, TRIP_SCHEDULE_PUBLISH] as const) expect(hasPermission(principal(role), permission)).toBe(false);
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
  it('only allows the warehouse role through the staff Web account DTO', async () => {
    const input = { username: 'user', fullName: 'User', password: 'test-password-12345', branchIds: ['00000000-0000-4000-8000-000000000001'] };
    expect(await validate(plainToInstance(CreateUserDto, { ...input, roleCode: 'WAREHOUSE_OPERATOR' }))).toHaveLength(0);
    for (const roleCode of ['BRANCH_DISPATCH_LEAD', 'TRANSPORT_DISPATCHER', 'ORDER_SCHEDULER', 'DISPATCHER', 'RESOURCE_MANAGER', 'DRIVER', 'CUSTOMER', 'ADMIN']) expect((await validate(plainToInstance(CreateUserDto, { ...input, roleCode }))).some(e => e.property === 'roleCode')).toBe(true);
  });
});
