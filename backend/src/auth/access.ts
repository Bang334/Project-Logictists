import { hubOrderWhere } from '../orders/hub-order-mode';
import { BadRequestException, ForbiddenException, SetMetadata } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';

export const PERMISSIONS = [
  'branches.read', 'branches.manage', 'vehicles.read', 'vehicles.manage',
  'drivers.read', 'drivers.manage', 'customers.read', 'customers.write', 'customers.manage', 'orders.read',
  'orders.write', 'trips.read', 'trips.plan', 'trips.approve', 'trips.publish',
  'users.read', 'users.create', 'users.lock',
  'settings.read', 'settings.manage',
  'warehouses.read', 'warehouses.receive', 'warehouses.release', 'warehouses.manage',
] as const;
export const DRIVER_PERMISSIONS = ['driver.profile.read', 'driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute'] as const;
export const BRANCH_WEB_ROLES = ['BRANCH_DISPATCH_LEAD', 'TRANSPORT_DISPATCHER'] as const;
export const ASSIGNABLE_WEB_ROLES = [...BRANCH_WEB_ROLES, 'WAREHOUSE_OPERATOR'] as const;
export function isBranchWebRole(role: string): role is typeof BRANCH_WEB_ROLES[number] {
  return BRANCH_WEB_ROLES.some(code => code === role);
}
export function isAssignableWebRole(role: string): role is typeof ASSIGNABLE_WEB_ROLES[number] {
  return ASSIGNABLE_WEB_ROLES.some(code => code === role);
}
export const TRIP_SCHEDULE_PUBLISH = 'trips.publishSchedule';
export type PermissionCode = typeof PERMISSIONS[number] | typeof DRIVER_PERMISSIONS[number] | typeof TRIP_SCHEDULE_PUBLISH;
export const RequirePermission = (permission: PermissionCode | 'authenticated') => SetMetadata('permission', permission);
export const Public = () => SetMetadata('public', true);
export interface AccessGrant {
  role: string;
  scopeType: 'COMPANY' | 'BRANCH' | 'LOCATION';
  branchId: string | null;
  locationId?: string | null;
  permissions: string[];
}
export interface Principal {
  id: string;
  username: string;
  fullName: string;
  sessionId: string;
  role?: Role;
  branchId?: string | null;
  locationId?: string | null;
  phone?: string | null;
  email?: string | null;
  grants: AccessGrant[];
  selectedBranchId?: string;
}
export interface AuthRequest {
  user: Principal;
  headers: Record<string, string | string[] | undefined>;
}
// Database grants can remove capabilities. They cannot exceed the approved role policy.
export const BRANCH_ROLE_PERMISSIONS: Record<typeof BRANCH_WEB_ROLES[number], readonly PermissionCode[]> = {
  BRANCH_DISPATCH_LEAD: ['branches.read', 'vehicles.read', 'drivers.read', 'customers.read', 'orders.read', 'trips.read', 'trips.approve', 'settings.read', 'warehouses.read'],
  TRANSPORT_DISPATCHER: ['branches.read', 'vehicles.read', 'drivers.read', 'customers.read', 'orders.read', 'orders.write', 'trips.read', 'trips.plan', 'trips.publish', 'settings.read', 'warehouses.read'],
};
export const WAREHOUSE_PERMISSIONS = ['warehouses.read', 'warehouses.receive', 'warehouses.release'] as const;
export function isWarehouseGrant(grant: AccessGrant): boolean {
  return grant.role === 'WAREHOUSE_OPERATOR' && grant.scopeType === 'LOCATION' && !!grant.branchId && !!grant.locationId;
}
export const activeLoginScope: Prisma.UserRoleScopeWhereInput = {
  active: true,
  NOT: { user: { role: 'CUSTOMER' } },
  OR: [
    { scopeType: 'COMPANY', branchId: null, role: { code: 'ADMIN', active: true }, user: { role: { not: 'DRIVER' } } },
    { scopeType: 'BRANCH', role: { code: { in: [...BRANCH_WEB_ROLES] }, active: true }, branch: { active: true }, user: { role: { not: 'DRIVER' } } },
    { scopeType: 'BRANCH', role: { code: 'DRIVER', active: true }, branch: { active: true }, user: { role: 'DRIVER', driver: { isNot: null } } },
    { scopeType: 'LOCATION', role: { code: 'WAREHOUSE_OPERATOR', active: true }, branch: { active: true },
      location: { active: true, type: 'CENTRAL_WAREHOUSE' }, user: { role: { not: 'DRIVER' } } },
  ],
};

export function driverWithHubAccount(branchId: string): Prisma.DriverWhereInput {
  return {
    homeBranchId: branchId,
    user: {
      active: true,
      role: 'DRIVER',
      roleScopes: { some: {
        active: true, scopeType: 'BRANCH', branchId, locationId: null, branch: { active: true },
        role: { code: 'DRIVER', active: true, AND: [
          { permissions: { some: { permission: { code: 'driver.assignments.read' } } } },
          { permissions: { some: { permission: { code: 'driver.assignments.respond' } } } },
          { permissions: { some: { permission: { code: 'driver.trips.execute' } } } },
        ] },
      } },
    },
  };
}
export function grantAllows(grant: AccessGrant, permission: string): boolean {
  if (permission === TRIP_SCHEDULE_PUBLISH) {
    if (grant.role !== 'ADMIN') return grantAllows(grant, 'trips.publish');
    return grant.scopeType === 'COMPANY' && grant.branchId === null &&
      (grant.permissions.includes('trips.publish') || grant.permissions.includes(TRIP_SCHEDULE_PUBLISH));
  }
  if (!grant.permissions.includes(permission)) return false;
  if (grant.role === 'ADMIN') return grant.scopeType === 'COMPANY' && grant.branchId === null && !permission.startsWith('driver.') && permission !== 'trips.approve' && permission !== 'trips.publish';
  if (grant.role === 'DRIVER') return grant.scopeType === 'BRANCH' && !!grant.branchId && !grant.locationId &&
    DRIVER_PERMISSIONS.some(code => code === permission);
  if (isWarehouseGrant(grant)) return WAREHOUSE_PERMISSIONS.some(code => code === permission);
  return isBranchWebRole(grant.role) && grant.scopeType === 'BRANCH' && !!grant.branchId &&
    BRANCH_ROLE_PERMISSIONS[grant.role].some(code => code === permission);
}
export function driverPayrollBranch(user: Principal): string | undefined {
  const branches = new Set(user.grants.flatMap(grant => grant.role === 'BRANCH_DISPATCH_LEAD' &&
    grant.branchId && grantAllows(grant, 'drivers.read') ? [grant.branchId] : []));
  if (user.selectedBranchId) return branches.has(user.selectedBranchId) ? user.selectedBranchId : undefined;
  if (user.branchId && branches.has(user.branchId)) return user.branchId;
  return branches.size === 1 ? branches.values().next().value : undefined;
}
export function hasPermission(user: Principal, permission: PermissionCode, branchId?: string | null): boolean {
  if (branchId && user.selectedBranchId && branchId !== user.selectedBranchId) return false;
  return user.grants.some(g => grantAllows(g, permission) &&
    (g.scopeType === 'COMPANY' || (!branchId || g.branchId === branchId)));
}
export function assertPermission(user: Principal, permission: PermissionCode, branchId?: string | null) {
  if (!hasPermission(user, permission, branchId)) {
    throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền thực hiện thao tác trong phạm vi này' });
  }
}
export function branchFilter(user: Principal, permission: PermissionCode, requested?: string): Prisma.StringFilter {
  assertPermission(user, permission);
  const selected = requested && requested !== 'ALL' ? requested : user.selectedBranchId;
  if (selected) {
    assertPermission(user, permission, selected);
    return { equals: selected };
  }
  if (user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY' && g.permissions.includes(permission))) return {};
  return { in: [...new Set(user.grants.filter(g => isBranchWebRole(g.role) && g.branchId && hasPermission({ ...user, grants: [g] }, permission, g.branchId)).flatMap(g => g.branchId ? [g.branchId] : []))] };
}
export function requireBranch(user: Principal, permission: PermissionCode, requested?: string): string {
  const filter = branchFilter(user, permission, requested);
  if (typeof filter.equals === 'string') return filter.equals;
  if (Array.isArray(filter.in) && filter.in.length === 1) return filter.in[0];
  throw new BadRequestException({ code: 'BRANCH_REQUIRED', message: 'Hãy chọn chi nhánh để tiếp tục' });
}
// All included relations are constrained too: an old mixed-branch Trip must not leak its manifest.
export function tripFilter(user: Principal, permission: PermissionCode = 'trips.read', requested?: string): Prisma.TripWhereInput {
  const scope = branchFilter(user, permission, requested);
  if (Object.keys(scope).length === 0) return {};
  const resources = branchFilter({ ...user, selectedBranchId: undefined }, permission);
  return {
    managingBranchId: scope,
    OR: [{ vehicle: { homeBranchId: resources } }, { hubVehicleUseApproval: { recipientBranchId: scope } }],
    assignments: { every: { driver: { homeBranchId: resources } } },
    allocations: { every: { orderItem: { order: { OR: [{ branchId: resources }, hubOrderWhere] } } } },
    stops: { every: { tasks: { every: { OR: [{ allocation: { orderItem: { order: { OR: [{ branchId: resources }, hubOrderWhere] } } } }, { allocationId: null, order: { OR: [{ branchId: resources }, hubOrderWhere] } }] } } } },
  };
}

export function hasCompanyPermission(user: Principal, permission: PermissionCode): boolean {
  return user.grants.some(grant => grant.role === 'ADMIN' && grant.scopeType === 'COMPANY'
    && grant.branchId === null && (permission === TRIP_SCHEDULE_PUBLISH ? grantAllows(grant, permission) : grant.permissions.includes(permission)));
}

export function assertCompanyPermission(user: Principal, permission: PermissionCode) {
  if (!hasCompanyPermission(user, permission)) {
    throw new ForbiddenException({ code: 'COMPANY_PERMISSION_REQUIRED', message: 'Thao tác này cần quyền toàn công ty' });
  }
}

/** Planning can use ready hub consignments across the company; editing orders still uses branchFilter. */
export function planningOrderScope(branchId: string): Prisma.OrderWhereInput {
  return { OR: [{ branchId }, hubOrderWhere] };
}
