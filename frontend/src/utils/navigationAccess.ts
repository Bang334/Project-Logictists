import { User } from '../types';
import { canReadAudit } from '../types/audit';
import { canManageAccounts } from '../types/accounts';

const adminPages = new Set([
  'dashboard', 'orders', 'hub-orders', 'trips', 'branches', 'branch-detail', 'warehouses',
  'fleet', 'customers', 'accounts', 'settings', 'audit-logs', 'driver-payroll', 'actual-costs',
  'dispatch-auto', 'dispatch-publish', 'tracking-demo',
]);

export function isCompanyAdmin(user: User | null | undefined): boolean {
  return Boolean(user?.companyScope && user.grants.some(grant =>
    grant.role === 'ADMIN' && grant.scopeType === 'COMPANY' && grant.branchId === null));
}

export function canOpenTab(user: User | null, tab: string, can: (permission: string) => boolean, branchId?: string): boolean {
  if (!user) return false;
  if (!isCompanyAdmin(user)) return tab === 'warehouses' && can('warehouses.read') && user.grants.some(grant =>
    grant.role === 'WAREHOUSE_OPERATOR' && grant.scopeType === 'LOCATION' && !!grant.locationId &&
    (!branchId || grant.branchId === branchId));
  if (!adminPages.has(tab)) return false;
  if (tab === 'audit-logs') return canReadAudit(user);
  if (tab === 'branches') return can('branches.manage');
  if (tab === 'branch-detail') return can('branches.read');
  if (tab === 'accounts') return canManageAccounts(user);
  if (tab === 'customers') return can('customers.read');
  if (tab === 'hub-orders') return can('orders.read');
  if (tab === 'warehouses') return can('warehouses.read');
  if (tab === 'trips') return can('trips.read');
  if (tab === 'actual-costs') return can('trips.approve');
  if (tab === 'driver-payroll') return can('settings.manage');
  if (tab === 'dashboard') return ['orders.read', 'trips.read', 'vehicles.read', 'drivers.read'].some(can);
  if (tab === 'fleet') return can('vehicles.read') || can('drivers.read');
  if (tab === 'dispatch-publish') return can('trips.read') && (can('trips.publish') || can('trips.approve'));
  const tms: Record<string, string> = { orders: 'orders.read', 'dispatch-auto': 'trips.plan', 'tracking-demo': 'trips.plan', settings: 'settings.read' };
  if (tms[tab]) return can(tms[tab]);
  return false;
}
export function defaultTab(user: User, can: (permission: string) => boolean, branchId?: string): string {
  return ['dashboard', 'warehouses', 'hub-orders', 'dispatch-auto', 'dispatch-publish', 'fleet', 'orders', 'trips', 'actual-costs', 'driver-payroll', 'accounts', 'customers', 'settings', 'audit-logs', 'branches']
    .find(tab => canOpenTab(user, tab, can, branchId)) ?? '';
}
