import { describe, expect, it } from 'vitest';
import type { User } from '../types';
import { canOpenTab, defaultTab } from '../utils/navigationAccess';
import { branchRoleLabels } from '../types/accounts';

function user(role: string, permissions: string[]): User {
  return { id: 'u', username: 'u', fullName: 'User', role: 'DISPATCHER', companyScope: false, branches: [{ id: 'a', code: 'A', name: 'A' }], permissions,
    grants: [{ role, scopeType: 'BRANCH', branchId: 'a', permissions }] };
}
describe('role-based navigation', () => {
  it('only assigns warehouse staff on Web and rejects retired roles at direct management URLs', () => {
    expect(Object.keys(branchRoleLabels)).toEqual(['WAREHOUSE_OPERATOR']);
    for (const role of ['BRANCH_DISPATCH_LEAD', 'TRANSPORT_DISPATCHER', 'ORDER_SCHEDULER', 'RESOURCE_MANAGER', 'DISPATCHER', 'DRIVER']) {
      const profile = user(role, ['orders.read', 'orders.write', 'trips.plan', 'trips.approve', 'warehouses.read']);
      expect(defaultTab(profile, () => true, 'a')).toBe('');
      for (const tab of ['accounts', 'dispatch-manual', 'dispatch-publish', 'hub-orders', 'fleet', 'actual-costs', 'warehouses']) {
        expect(canOpenTab(profile, tab, () => true, 'a')).toBe(false);
      }
    }
  });
  it('gives the LOCATION warehouse role only its warehouse workspace', () => {
    const profile: User = { ...user('WAREHOUSE_OPERATOR', ['warehouses.read', 'warehouses.receive']), role: 'STAFF', grants: [{ role: 'WAREHOUSE_OPERATOR', scopeType: 'LOCATION', branchId: 'a', locationId: 'warehouse', permissions: ['warehouses.read','warehouses.receive'] }] };
    const can = (p: string) => profile.permissions.includes(p);
    expect(defaultTab(profile, can, 'a')).toBe('warehouses');
    expect(canOpenTab(profile, 'warehouses', can, 'a')).toBe(true);
    for (const tab of ['accounts','dispatch-auto','dispatch-manual','dispatch-publish','demo-lich-tai-xe','hub-orders']) expect(canOpenTab(profile, tab, can, 'a')).toBe(false);
    expect(canOpenTab(profile, 'warehouses', can, 'b')).toBe(false);
  });
  it('lets a company ADMIN open management pages plus automatic optimization when permitted', () => {
    const customer = { ...user('CUSTOMER', []), role: 'CUSTOMER' as const };
    expect(defaultTab(customer, () => false)).toBe('');
    expect(canOpenTab(customer, 'delivery-appointments', () => true)).toBe(false);
    const permissions = ['users.read', 'orders.read', 'orders.write', 'trips.read', 'trips.plan',
      'trips.publish', 'trips.approve', 'branches.read', 'branches.manage', 'warehouses.read', 'warehouses.receive',
      'vehicles.read', 'customers.read', 'settings.read'];
    const admin: User = { ...user('ADMIN', permissions), role: 'ADMIN', companyScope: true, grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions }] };
    const can = (permission: string) => permissions.includes(permission);
    for (const tab of ['accounts', 'dashboard', 'orders', 'hub-orders', 'trips', 'actual-costs', 'branches', 'branch-detail', 'warehouses', 'fleet', 'customers', 'settings']) {
      expect(canOpenTab(admin, tab, can, 'a')).toBe(true);
    }
    for (const tab of ['dispatch-auto', 'tracking-demo']) {
      expect(canOpenTab(admin, tab, can)).toBe(true);
      expect(canOpenTab(admin, tab, can, 'a')).toBe(true);
      expect(canOpenTab(admin, tab, permission => permission !== 'trips.plan' && can(permission), 'a')).toBe(false);
    }
    expect(canOpenTab(admin, 'dispatch-publish', can)).toBe(true);
    expect(canOpenTab(admin, 'dispatch-publish', can, 'a')).toBe(true);
    expect(canOpenTab(admin, 'dispatch-publish', permission => permission !== 'trips.publish' && permission !== 'trips.approve' && can(permission), 'a')).toBe(false);
    expect(canOpenTab(admin, 'actual-costs', permission => permission !== 'trips.approve' && can(permission), 'a')).toBe(false);
    for (const tab of ['dispatch', 'dispatch-manual', 'demo-lich-tai-xe']) {
      expect(canOpenTab(admin, tab, can)).toBe(false);
      expect(canOpenTab(admin, tab, can, 'a')).toBe(false);
    }
    expect(canOpenTab(admin, 'branches', p => p === 'branches.read')).toBe(false);
    expect(canOpenTab(admin, 'driver-payroll', can)).toBe(false);
    permissions.push('settings.manage');
    expect(canOpenTab(admin, 'driver-payroll', can)).toBe(true);
    expect(defaultTab(admin, can, 'a')).toBe('dashboard');
  });
});
