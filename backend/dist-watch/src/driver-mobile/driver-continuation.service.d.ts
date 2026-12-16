import { Principal } from '../auth/access';
import { AuthService } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { ConfirmTaskDto, EnhancedFailedDeliveryDto, ReturnToHubDto, StartStopDto } from './driver-execution.dto';
export declare class DriverContinuationService {
    private readonly prisma;
    private readonly auth;
    private readonly settingsService?;
    constructor(prisma: PrismaService, auth: AuthService, settingsService?: SettingsService | undefined);
    private get optimizerUrl();
    private assertKey;
    private parseEventTime;
    private commandHash;
    private verifyDriver;
    private lockAssignmentAndTrip;
    private assertBoundaryStop;
    private resolveBranchWarehouse;
    private resolveStackingPolicy;
    private upsertWarehouseReturnStop;
    private maybeCompleteTripIfFinished;
    private syncOrderStatusAfterPackageChange;
    startStop(user: Principal, assignmentId: string, stopId: string, key: string | undefined, dto: StartStopDto): Promise<Record<string, unknown> | {
        stopId: string;
        tripVersion: number;
    }>;
    private assertActiveStop;
    confirmPickupTask(user: Principal, assignmentId: string, taskId: string, key: string | undefined, dto: ConfirmTaskDto): Promise<Record<string, unknown> | {
        taskId: string;
        packageId: string;
        packageStatus: "LOADED";
        tripId: string;
        tripStatus: import(".prisma/client").$Enums.TripStatus;
        tripVersion: number;
        assignmentVersion: number;
    }>;
    confirmDeliveryTask(user: Principal, assignmentId: string, taskId: string, key: string | undefined, dto: ConfirmTaskDto): Promise<Record<string, unknown> | {
        taskId: string;
        packageId: string;
        packageStatus: "ALLOCATED" | "DELIVERED";
        tripId: string;
        tripStatus: import(".prisma/client").$Enums.TripStatus;
        tripVersion: number;
        tripCompleted: boolean;
        assignmentVersion: number;
    }>;
    reportDeliveryFailure(user: Principal, assignmentId: string, taskId: string, key: string | undefined, dto: EnhancedFailedDeliveryDto): Promise<Record<string, unknown> | {
        continuation?: {
            returnWarehouseId: string | null;
            returnWarehouseName: string | null;
            keptDeliveryStopIds: string[];
            returnToHubStopIds: string[];
            detachedOrderIds: string[];
            usedExactPlacements: boolean;
        } | undefined;
        attemptId: string;
        tripVersion: number;
        failureCategory: "CUSTOMER_BUSY" | "UNREACHABLE" | "REFUSED" | "OTHER";
        requestedRedeliveryAt: string | null;
    }>;
    private evaluateAndApplyContinuation;
    confirmReturnToHub(user: Principal, assignmentId: string, stopId: string, key: string | undefined, dto: ReturnToHubDto): Promise<Record<string, unknown> | {
        stopId: string;
        warehouse: {
            id: string;
            code: string;
            name: string;
            address: string;
        };
        returnedPackageIds: string[];
        returnedPackageCount: number;
        tripId: string;
        tripStatus: import(".prisma/client").$Enums.TripStatus;
        tripVersion: number;
        tripCompleted: boolean;
    }>;
}
