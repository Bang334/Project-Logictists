import { User } from '../types';
import { canManageAccounts } from '../types/accounts';

export function canOpenTab(user: User | null, tab: string, can: (permission: string) => boolean): boolean {
  if (!user) return false;
  if (tab === 'accounts') return canManageAccounts(user);
  const tms: Record<string, string> = { dashboard: 'orders.read', orders: 'orders.read', fleet: 'vehicles.read', dispatch: 'trips.plan', 'dispatch-manual': 'trips.plan', 'dispatch-auto': 'trips.plan', 'tracking-demo': 'trips.plan', 'demo-lich-tai-xe': 'trips.plan', settings: 'settings.read' };
  if (tms[tab]) return can(tms[tab]);
  return false;
}
export function defaultTab(_user: User): string {
  return 'dashboard';
}
