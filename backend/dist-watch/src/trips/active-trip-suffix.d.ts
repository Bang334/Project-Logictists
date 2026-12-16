import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { MapboxService } from '../mapbox/mapbox.service';
import { OptimizedRouteResult } from './optimizer-contract';
type Scope = string | {
    in: string[];
};
type FloorState = OptimizedRouteResult['spatial_validation']['step_states'][number];
export type ActiveTripSuffix = {
    tripId: string;
    tripNumber: string;
    anchorId: string;
    anchorAddress: string;
    version: number;
    completionVersion: number;
    loadPlanId: string;
    assignmentId: string;
    assignmentVersion: number;
    vehicleTypeUpdatedAt: string;
    zonesFingerprint: string;
    savedDistanceKm: number;
    routeGeometry: string;
    steps: FloorState[];
};
export declare function prepareActiveTripSuffixes(db: Prisma.TransactionClient, scope: Scope, user: Principal, from: Date, mapbox: MapboxService, optimizerUrl: string, signal?: AbortSignal): Promise<{
    plans: ActiveTripSuffix[];
    unavailableCount: number;
}>;
export declare function approveActiveTripSuffix(tx: Prisma.TransactionClient, plan: ActiveTripSuffix, scope: Scope, user: Principal, sourceJobId: string): Promise<boolean>;
export declare function activateApprovedTripSuffix(tx: Prisma.TransactionClient, tripId: string, anchorId: string, nextVersion: number, occurredAt: Date, actorUserId: string): Promise<void>;
export {};
