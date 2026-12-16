import { Prisma } from '@prisma/client';
export type RemainingTripVersion = {
    id: string;
    version: number;
};
type BranchScope = string | {
    in: string[];
};
export declare function findReplaceableTripPlans(db: Prisma.TransactionClient, scope: BranchScope, start: Date, tripIds?: string[]): Promise<{
    id: string;
    assignments: {
        driverId: string;
    }[];
    allocations: {
        id: string;
        packageId: string | null;
        orderItem: {
            orderId: string;
        };
    }[];
    version: number;
    managingBranchId: string | null;
    vehicleId: string;
    plannedStartTime: Date;
    totalDistanceKm: number;
}[]>;
type ReplaceableTrip = Awaited<ReturnType<typeof findReplaceableTripPlans>>[number];
export declare function retainCompleteTripReplacements(trips: ReplaceableTrip[], keep: (trip: ReplaceableTrip) => boolean): ReplaceableTrip[];
export {};
