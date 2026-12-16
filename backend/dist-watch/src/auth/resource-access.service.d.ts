import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PermissionCode, Principal } from './access';
export declare class ResourceAccess {
    private readonly prisma;
    constructor(prisma: PrismaService);
    branch(user: Principal, permission: PermissionCode, id: string, db?: Prisma.TransactionClient): Promise<void>;
    customer(user: Principal, id: string, branchId: string, db?: Prisma.TransactionClient): Promise<void>;
    trip(user: Principal, id: string, permission: PermissionCode, db?: Prisma.TransactionClient): Promise<{
        id: string;
        status: import(".prisma/client").$Enums.TripStatus;
        createdAt: Date;
        updatedAt: Date;
        version: number;
        notes: string | null;
        managingBranchId: string | null;
        tripNumber: string;
        vehicleId: string;
        plannedStartTime: Date;
        plannedEndTime: Date;
        actualStartTime: Date | null;
        actualEndTime: Date | null;
        totalDistanceKm: number;
        totalDurationMinutes: number;
        routeGeometry: string | null;
        planningSnapshot: Prisma.JsonValue | null;
    }>;
    tripInputs(user: Principal, branchId: string, input: {
        vehicleId: string;
        driverId?: string;
        orderIds: string[];
        orderedStopIds?: string[];
        hubLocationIds?: string[];
    }, db?: Prisma.TransactionClient, companyWide?: boolean): Promise<void>;
}
