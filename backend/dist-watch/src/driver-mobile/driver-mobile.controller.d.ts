import { AuthRequest } from "../auth/access";
import { AssignmentQuery, AssignmentResponseDto, RejectAssignmentDto } from "./driver-mobile.dto";
import { DriverContinuationService } from "./driver-continuation.service";
import { ConfirmTaskDto, EnhancedFailedDeliveryDto, ReturnToHubDto, StartStopDto } from "./driver-execution.dto";
import { DriverMobileService } from "./driver-mobile.service";
export declare class DriverMobileController {
    private readonly service;
    private readonly continuation;
    constructor(service: DriverMobileService, continuation: DriverContinuationService);
    startStop(req: AuthRequest, id: string, stopId: string, key: string | undefined, dto: StartStopDto): Promise<Record<string, unknown> | {
        stopId: string;
        tripVersion: number;
    }>;
    confirmPickup(req: AuthRequest, id: string, taskId: string, key: string | undefined, dto: ConfirmTaskDto): Promise<Record<string, unknown> | {
        taskId: string;
        packageId: string;
        packageStatus: "LOADED";
        tripId: string;
        tripStatus: import(".prisma/client").$Enums.TripStatus;
        tripVersion: number;
        assignmentVersion: number;
    }>;
    confirmDelivery(req: AuthRequest, id: string, taskId: string, key: string | undefined, dto: ConfirmTaskDto): Promise<Record<string, unknown> | {
        taskId: string;
        packageId: string;
        packageStatus: "ALLOCATED" | "DELIVERED";
        tripId: string;
        tripStatus: import(".prisma/client").$Enums.TripStatus;
        tripVersion: number;
        tripCompleted: boolean;
        assignmentVersion: number;
    }>;
    reportDeliveryFailure(req: AuthRequest, id: string, taskId: string, key: string | undefined, dto: EnhancedFailedDeliveryDto): Promise<Record<string, unknown> | {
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
    returnToHub(req: AuthRequest, id: string, stopId: string, key: string | undefined, dto: ReturnToHubDto): Promise<Record<string, unknown> | {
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
    me(req: AuthRequest): Promise<{
        id: string;
        homeBranch: {
            id: string;
            code: string;
            name: string;
        };
        homeBranchId: string;
        phone: string;
        fullName: string;
    }>;
    list(req: AuthRequest, query: AssignmentQuery): Promise<{
        data: {
            trip: {
                start: {
                    id: string;
                    sequence: number;
                    address: string;
                };
                end: {
                    id: string;
                    sequence: number;
                    address: string;
                };
                id: string;
                tripNumber: string;
                status: import(".prisma/client").$Enums.TripStatus;
                plannedStartTime: Date;
                plannedEndTime: Date;
                version: number;
                vehicle: {
                    id: string;
                    plateNumber: string;
                    model: string;
                };
            };
            id: string;
            status: string;
            version: number;
            startTime: Date;
            endTime: Date;
            role: string;
            offeredAt: Date;
            respondedAt: Date | null;
            rejectionReason: string | null;
        }[];
        total: number;
        page: number;
        limit: number;
    }>;
    detail(req: AuthRequest, id: string): Promise<{
        trip: {
            activeStopId: string | null;
            stops: {
                tasks: {
                    id: string;
                    action: import(".prisma/client").$Enums.TaskAction;
                    plannedQuantity: number;
                    actualQuantity: number | null;
                    retainedOnVehicle: boolean;
                    allocationId: string | null;
                    description: string | null;
                    order: {
                        id: string;
                        orderNumber: string;
                    } | null;
                    package: {
                        weightG: string;
                        id: string;
                        status: import(".prisma/client").$Enums.PackageStatus;
                        packageCode: string;
                        lengthMm: number;
                        widthMm: number;
                        heightMm: number;
                        custodyLocationId: string | null;
                        deliveryAttemptCount: number;
                    } | null;
                    windowStart: Date | null;
                    windowEnd: Date | null;
                    windowBasis: string | null;
                }[];
                id: string;
                status: string;
                sequence: number;
                address: string;
                latitude: number;
                longitude: number;
                stopType: import(".prisma/client").$Enums.StopType;
                contactName: string | null;
                contactPhone: string | null;
                plannedArrivalTime: Date | null;
                plannedDepartureTime: Date | null;
                hubLocationId: string | null;
                skipReason: string | null;
                hubLocation: {
                    id: string;
                    code: string;
                    name: string;
                    address: string;
                } | null;
            }[];
            id: string;
            tripNumber: string;
            status: import(".prisma/client").$Enums.TripStatus;
            plannedStartTime: Date;
            plannedEndTime: Date;
            version: number;
            vehicle: {
                id: string;
                plateNumber: string;
                model: string;
            };
        };
        id: string;
        status: string;
        version: number;
        startTime: Date;
        endTime: Date;
        role: string;
        offeredAt: Date;
        respondedAt: Date | null;
        rejectionReason: string | null;
    }>;
    accept(req: AuthRequest, id: string, key: string | undefined, dto: AssignmentResponseDto): Promise<import("@prisma/client/runtime/library").JsonValue | {
        respondedAt: string | null;
        tripId: string;
        tripVersion: number;
        id: string;
        status: string;
        version: number;
    }>;
    reject(req: AuthRequest, id: string, key: string | undefined, dto: RejectAssignmentDto): Promise<import("@prisma/client/runtime/library").JsonValue | {
        respondedAt: string | null;
        tripId: string;
        tripVersion: number;
        id: string;
        status: string;
        version: number;
    }>;
}
