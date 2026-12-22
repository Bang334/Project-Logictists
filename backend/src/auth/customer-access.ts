import { Prisma } from '@prisma/client';
import { branchFilter, hasCompanyPermission, hasPermission, Principal } from './access';

export function customerAccountFilter(userId: string): Prisma.CustomerWhereInput {
  return { OR: [{ userId }, { userAccounts: { some: { userId, active: true } } }] };
}

export function bookableCustomerAt(branchId: Prisma.StringFilter | string): Prisma.CustomerWhereInput {
  const shopAccount = { active: true, role: 'CUSTOMER' } satisfies Prisma.UserWhereInput;
  return { OR: [
    { branches: { some: { branchId, branch: { active: true } } } },
    { branches: { none: {} } },
    { user: shopAccount },
    { userAccounts: { some: { active: true, user: shopAccount } } },
  ] };
}

export function customerFilter(user: Principal, branchId?: string): Prisma.CustomerWhereInput {
  const scope = branchFilter(user, 'customers.read', branchId);
  if (!Object.keys(scope).length) return {};
  if (hasCompanyPermission(user, 'customers.read')) return bookableCustomerAt(scope);
  return { branches: { some: { branchId: scope, branch: { active: true } } } };
}

export function canEditCustomer(user: Principal, branchIds: string[]): boolean {
  if (!hasPermission(user, 'customers.write')) return false;
  if (user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY' && g.permissions.includes('customers.write'))) return true;
  return branchIds.length > 0 && branchIds.every(id => hasPermission(user, 'customers.write', id));
}
