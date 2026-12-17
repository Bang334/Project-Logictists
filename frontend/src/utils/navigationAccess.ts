import { User } from '../types';
import { canReadAudit } from '../types/audit';
import { canManageAccounts } from '../types/accounts';

const branchPages: Record<string, readonly string[]> = {
  BRANCH_DISPATCH_LEAD: ['trips', 'dashboard', 'orders', 'warehouses', 'dispatch-manual', 'actual-costs', 'driver-payroll', 'fleet', 'settings', 'customers'],
  TRANSPORT_DISPATCHER: ['hub-orders', 'customers', 'dispatch-manual', 'dispatch-auto', 'dispatch-publish', 'trips'],
  WAREHOUSE_OPERATOR: ['warehouses'],
};

const adminPages = new Set([
  'dashboard', 'orders', 'trips', 'branches', 'branch-detail', 'warehouses',
  'fleet', 'customers', 'accounts', 'settings', 'audit-logs', 'driver-payroll',
  'dispatch-auto', 'dispatch-publish', 'tracking-demo',
]);

export function isCompanyAdmin(user: User | null | undefined): boolean {
  return Boolean(user?.companyScope && user.grants.some(grant =>
    grant.role === 'ADMIN' && grant.scopeType === 'COMPANY' && grant.branchId === null));
}

export function canOpenTab(user: User | null, tab: string, can: (permission: string) => boolean, branchId?: string): boolean {
  if (!user) return false;
  if (tab === 'dispatch') tab = 'dispatch-manual';
  if (isCompanyAdmin(user) && !adminPages.has(tab)) return false;
  if (!user.companyScope && !user.grants.some(grant =>
    (grant.scopeType === 'BRANCH' || grant.scopeType === 'LOCATION') && (!branchId || grant.branchId === branchId) &&
    branchPages[grant.role]?.includes(tab))) return false;
  if (tab === 'audit-logs') return canReadAudit(user);
  if (tab === 'branches') return can('branches.manage');
  if (tab === 'branch-detail') return can('branches.read');
  if (tab === 'accounts') return canManageAccounts(user);
  if (tab === 'customers') return can('customers.read');
  if (tab === 'hub-orders') return can('orders.read');
  if (tab === 'warehouses') return can('warehouses.read');
  if (tab === 'trips') return can('trips.read');
  if (tab === 'actual-costs') return can('trips.approve') && user.grants.some(grant =>
    grant.role === 'BRANCH_DISPATCH_LEAD' && grant.scopeType === 'BRANCH' && !!grant.branchId &&
    (!branchId || grant.branchId === branchId) && grant.permissions.includes('trips.approve'));
  if (tab === 'driver-payroll') return isCompanyAdmin(user) ? can('settings.manage') : user.grants.some(grant =>
    grant.role === 'BRANCH_DISPATCH_LEAD' && grant.scopeType === 'BRANCH' && !!grant.branchId &&
    (!branchId || grant.branchId === branchId) && grant.permissions.includes('drivers.read'));
  if (tab === 'dashboard') return ['orders.read', 'trips.read', 'vehicles.read', 'drivers.read'].some(can);
  if (tab === 'fleet') return can('vehicles.read') || can('drivers.read');
  if (tab === 'dispatch-manual') return can('trips.plan') || can('trips.approve');
  if (tab === 'dispatch-publish') return can('trips.publishSchedule');
  const tms: Record<string, string> = { orders: 'orders.read', 'dispatch-auto': 'trips.plan', 'tracking-demo': 'trips.plan', 'demo-lich-tai-xe': 'trips.plan', settings: 'settings.read' };
  if (tms[tab]) return can(tms[tab]);
  return false;
}
export function defaultTab(user: User, can: (permission: string) => boolean, branchId?: string): string {
  const roleHome: Record<string, string> = { ADMIN: 'dashboard', BRANCH_DISPATCH_LEAD: 'dispatch-manual', TRANSPORT_DISPATCHER: 'hub-orders', WAREHOUSE_OPERATOR: 'warehouses' };
  const preferred = user.grants.filter(g => g.scopeType === 'COMPANY' || !branchId || g.branchId === branchId).map(g => roleHome[g.role]).find(tab => tab && canOpenTab(user, tab, can, branchId));
  if (preferred) return preferred;
  return ['hub-orders', 'warehouses', 'dashboard', 'dispatch-manual', 'dispatch-publish', 'dispatch-auto', 'fleet', 'orders', 'trips', 'accounts', 'customers', 'settings', 'audit-logs', 'branches']
    .find(tab => canOpenTab(user, tab, can, branchId)) ?? '';
}
