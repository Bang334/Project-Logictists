import { FleetOptimizationResult } from './optimizer-contract';
import type { RemainingTripVersion } from './remaining-trip-plans';
import type { ActiveTripSuffix } from './active-trip-suffix';
export type OptimizationResourceVersions = {
    orders: Array<{
        id: string;
        version: number;
    }>;
    vehicles: Array<{
        id: string;
        updatedAt: string;
        vehicleTypeUpdatedAt: string;
    }>;
    drivers: Array<{
        id: string;
        updatedAt: string;
    }>;
};
export type OptimizationProposal = {
    branchId: string;
    companyWide?: boolean;
    planningEpochIso: string;
    scheduleMode?: string;
    expiresAt: string;
    resources: OptimizationResourceVersions;
    replacementTrips?: RemainingTripVersion[];
    activeTripSuffixes?: ActiveTripSuffix[];
    result: FleetOptimizationResult;
};
export declare function assertOptimizationProposal(value: unknown): asserts value is OptimizationProposal;
export declare function signOptimizationProposal(proposal: OptimizationProposal, secret: string): string;
export declare function verifyOptimizationProposalSignature(proposal: OptimizationProposal, signature: string, secret: string): boolean;
