import { Prisma } from '@prisma/client';
export declare const STOP_EN_ROUTE = "STOP_EN_ROUTE";
export declare function findActiveTripStop(tx: Prisma.TransactionClient, tripId: string): Promise<{
    id: string;
    status: string;
    sequence: number;
} | null>;
