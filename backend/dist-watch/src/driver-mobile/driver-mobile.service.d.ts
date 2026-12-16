import { Prisma } from "@prisma/client";
import { AuthService } from "../auth/auth.service";
import { Principal } from "../auth/access";
import { PrismaService } from "../prisma/prisma.service";
import { AssignmentQuery, AssignmentResponseDto } from "./driver-mobile.dto";
export declare class DriverMobileService {
    private readonly prisma;
    private readonly auth;
    constructor(prisma: PrismaService, auth: AuthService);
    private identity;
    me(user: Principal): Promise<{
        id: string;
        fullName: string;
        phone: string;
        homeBranchId: string;
        homeBranch: {
            id: string;
            name: string;
            code: string;
        };
    }>;
    list(user: Principal, query: AssignmentQuery): Promise<{
        data: {
            trip: {
                start: {
                    id: string;
                    address: string;
                    sequence: number;
                };
                end: {
                    id: string;
                    address: string;
                    sequence: number;
                };
                id: string;
                vehicle: {
                    id: string;
                    plateNumber: string;
                    model: string;
                };
                status: import(".prisma/client").$Enums.TripStatus;
                version: number;
                tripNumber: string;
                plannedStartTime: Date;
                plannedEndTime: Date;
            };
            id: string;
            role: string;
            status: string;
            startTime: Date;
            endTime: Date;
            offeredAt: Date;
            respondedAt: Date | null;
            rejectionReason: string | null;
            version: number;
        }[];
        total: number;
        page: number;
        limit: number;
    }>;
    detail(user: Principal, id: string): Promise<{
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
                address: string;
                latitude: number;
                longitude: number;
                status: string;
                sequence: number;
                stopType: import(".prisma/client").$Enums.StopType;
                contactName: string | null;
                contactPhone: string | null;
                plannedArrivalTime: Date | null;
                plannedDepartureTime: Date | null;
                hubLocationId: string | null;
                skipReason: string | null;
                hubLocation: {
                    id: string;
                    name: string;
                    code: string;
                    address: string;
                } | null;
            }[];
            id: string;
            vehicle: {
                id: string;
                plateNumber: string;
                model: string;
            };
            status: import(".prisma/client").$Enums.TripStatus;
            version: number;
            tripNumber: string;
            plannedStartTime: Date;
            plannedEndTime: Date;
        };
        id: string;
        role: string;
        status: string;
        startTime: Date;
        endTime: Date;
        offeredAt: Date;
        respondedAt: Date | null;
        rejectionReason: string | null;
        version: number;
    }>;
    respond(user: Principal, id: string, key: string | undefined, dto: AssignmentResponseDto, status: "ACCEPTED" | "REJECTED", reason?: string): Promise<Prisma.JsonValue | {
        respondedAt: string | null;
        tripId: string;
        tripVersion: number;
        id: string;
        status: string;
        version: number;
    }>;
}
