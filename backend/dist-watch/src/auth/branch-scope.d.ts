import { Role } from '@prisma/client';
import { AccessGrant, Principal } from './access';
export declare function resolveBranchScope(user: Principal, requestedBranchId?: string): string;
export type LocationScopedUser = {
    id?: string;
    locationId?: string | null;
    branchId?: string | null;
    role?: Role;
};
export type AuthenticatedUser = {
    grants?: AccessGrant[];
    id: string;
    username?: string;
    fullName?: string;
    phone?: string | null;
    email?: string | null;
    locationId?: string | null;
    branchId?: string | null;
    role?: Role;
};
export declare function resolveLocationScope(user: LocationScopedUser, requestedLocationId?: string): string;
export declare function assertLocationAccess(user: LocationScopedUser, resourceLocationId: string): void;
