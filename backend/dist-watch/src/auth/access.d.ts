import { Prisma, Role } from '@prisma/client';
export declare const PERMISSIONS: readonly ["branches.read", "branches.manage", "vehicles.read", "vehicles.manage", "drivers.read", "drivers.manage", "customers.read", "orders.read", "orders.write", "trips.read", "trips.plan", "trips.publish", "users.read", "users.create", "users.lock", "settings.read", "settings.manage"];
export declare const DRIVER_PERMISSIONS: readonly ["driver.profile.read", "driver.assignments.read", "driver.assignments.respond"];
export type PermissionCode = typeof PERMISSIONS[number] | typeof DRIVER_PERMISSIONS[number];
export declare const DISPATCHER_PERMISSIONS: ("branches.read" | "branches.manage" | "vehicles.read" | "vehicles.manage" | "drivers.read" | "drivers.manage" | "customers.read" | "orders.read" | "orders.write" | "trips.read" | "trips.plan" | "trips.publish" | "users.read" | "users.create" | "users.lock" | "settings.read" | "settings.manage")[];
export declare const RequirePermission: (permission: PermissionCode | "authenticated") => import("@nestjs/common").CustomDecorator<string>;
export declare const Public: () => import("@nestjs/common").CustomDecorator<string>;
export interface AccessGrant {
    role: string;
    scopeType: 'COMPANY' | 'BRANCH' | 'LOCATION';
    branchId: string | null;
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
export declare function hasPermission(user: Principal, permission: PermissionCode, branchId?: string | null): boolean;
export declare function hasCompanyPermission(user: Principal, permission: PermissionCode): boolean;
export declare function assertCompanyPermission(user: Principal, permission: PermissionCode): void;
export declare function assertPermission(user: Principal, permission: PermissionCode, branchId?: string | null): void;
export declare function branchFilter(user: Principal, permission: PermissionCode, requested?: string): Prisma.StringFilter;
export declare function requireBranch(user: Principal, permission: PermissionCode, requested?: string): string;
export declare function tripFilter(user: Principal, permission?: PermissionCode, requested?: string): Prisma.TripWhereInput;
