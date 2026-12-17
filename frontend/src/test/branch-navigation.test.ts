import { describe, expect, it } from 'vitest';
import type { User } from '../types';
import { canOpenTab, defaultTab } from '../utils/navigationAccess';
import { branchRoleLabels } from '../types/accounts';

function user(role: string, permissions: string[]): User {
  return { id: 'u', username: 'u', fullName: 'User', role: 'DISPATCHER', companyScope: false, branches: [{ id: 'a', code: 'A', name: 'A' }], permissions,
    grants: [{ role, scopeType: 'BRANCH', branchId: 'a', permissions }] };
}
describe('role-based navigation', () => {
  it.each([
    ['BRANCH_DISPATCH_LEAD', ['trips.approve', 'trips.read', 'orders.read', 'vehicles.read', 'warehouses.read', 'customers.read', 'drivers.read'], 'dispatch-manual', ['dispatch-manual', 'actual-costs', 'driver-payroll', 'warehouses', 'orders', 'fleet', 'customers'], ['hub-orders', 'trips', 'dispatch-auto', 'demo-lich-tai-xe', 'dispatch-publish', 'accounts', 'audit-logs', 'driver-incidents']],
    ['TRANSPORT_DISPATCHER', ['orders.read', 'orders.write', 'customers.read', 'trips.read', 'trips.plan', 'trips.publishSchedule', 'warehouses.read', 'drivers.read', 'settings.read'], 'hub-orders', ['hub-orders', 'customers', 'trips', 'dispatch-manual', 'dispatch-auto', 'dispatch-publish'], ['accounts', 'audit-logs', 'demo-lich-tai-xe', 'dashboard', 'settings', 'warehouses', 'fleet', 'orders', 'driver-incidents', 'driver-payroll']],
  ] as const)('%s opens its working page and rejects direct URLs outside its duties', (role, permissions, home, allowed, denied) => {
    const profile = user(role, [...permissions]); const can = (p: string) => profile.permissions.includes(p);
    expect(defaultTab(profile, can, 'a')).toBe(home);
    for (const page of allowed) expect(canOpenTab(profile, page, can, 'a')).toBe(true);
    for (const page of denied) expect(canOpenTab(profile, page, can, 'a')).toBe(false);
    expect(canOpenTab(profile, home, can, 'b')).toBe(false);
    expect(canOpenTab(profile, 'demo-lich-tai-xe', can, 'b')).toBe(false);
    expect(canOpenTab(profile, 'demo-lich-tai-xe', permission => permission !== 'trips.plan', 'a')).toBe(false);
    expect(defaultTab(profile, () => false, 'a')).toBe('');
  });
  it('keeps three assignable roles and rejects retired roles in navigation', () => {
    expect(Object.keys(branchRoleLabels)).toEqual(['BRANCH_DISPATCH_LEAD', 'TRANSPORT_DISPATCHER', 'WAREHOUSE_OPERATOR']);
    for (const role of ['ORDER_SCHEDULER', 'RESOURCE_MANAGER', 'DISPATCHER', 'DRIVER']) {
      expect(defaultTab(user(role, ['orders.read', 'drivers.manage']), () => true)).toBe('');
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
      'trips.publishSchedule', 'branches.read', 'branches.manage', 'warehouses.read', 'warehouses.receive',
      'vehicles.read', 'customers.read', 'settings.read'];
    const admin: User = { ...user('ADMIN', permissions), role: 'ADMIN', companyScope: true, grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions }] };
    const can = (permission: string) => permissions.includes(permission);
    for (const tab of ['accounts', 'dashboard', 'orders', 'trips', 'branches', 'branch-detail', 'warehouses', 'fleet', 'customers', 'settings']) {
      expect(canOpenTab(admin, tab, can, 'a')).toBe(true);
    }
    for (const tab of ['dispatch-auto', 'tracking-demo']) {
      expect(canOpenTab(admin, tab, can)).toBe(true);
      expect(canOpenTab(admin, tab, can, 'a')).toBe(true);
      expect(canOpenTab(admin, tab, permission => permission !== 'trips.plan' && can(permission), 'a')).toBe(false);
    }
    expect(canOpenTab(admin, 'dispatch-publish', can)).toBe(true);
    expect(canOpenTab(admin, 'dispatch-publish', can, 'a')).toBe(true);
    expect(canOpenTab(admin, 'dispatch-publish', permission => permission !== 'trips.publishSchedule' && can(permission), 'a')).toBe(false);
    for (const tab of ['hub-orders', 'dispatch', 'dispatch-manual', 'demo-lich-tai-xe']) {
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
