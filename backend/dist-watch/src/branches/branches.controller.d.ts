import { BranchesService } from './branches.service';
import { UpdateBranchDto } from './dto/update-branch.dto';
import { AuthRequest } from '../auth/access';
export declare class BranchesController {
    private readonly service;
    constructor(service: BranchesService);
    findAll(req: AuthRequest): Promise<({
        _count: {
            vehicles: number;
            drivers: number;
        };
    } & {
        id: string;
        createdAt: Date;
        updatedAt: Date;
        code: string;
        name: string;
        address: string;
        latitude: number;
        longitude: number;
        timezone: string;
        workStartTime: string;
        workEndTime: string;
        active: boolean;
        phone: string | null;
        fuelPricePerLiter: import("@prisma/client/runtime/library").Decimal;
        monthlyWorkingMinutes: number;
        cargoHoldingCostVndPerTonHour: import("@prisma/client/runtime/library").Decimal;
        deliveryGraceDays: number;
        lateDeliveryPenaltyMode: import(".prisma/client").$Enums.LateDeliveryPenaltyMode;
        lateDeliveryPenaltyValue: import("@prisma/client/runtime/library").Decimal;
    })[]>;
    findOne(req: AuthRequest, id: string): Promise<{
        vehicles: {
            id: string;
            status: import(".prisma/client").$Enums.VehicleStatus;
            createdAt: Date;
            updatedAt: Date;
            plateNumber: string;
            model: string;
            homeBranchId: string;
            vehicleTypeId: string;
            currentLatitude: number | null;
            currentLongitude: number | null;
            lastLocationAt: Date | null;
            returnToDepot: boolean;
            endDepotLocationId: string | null;
            homeDepotLocationId: string | null;
        }[];
        drivers: {
            id: string;
            status: import(".prisma/client").$Enums.DriverStatus;
            createdAt: Date;
            updatedAt: Date;
            homeBranchId: string;
            phone: string;
            userId: string | null;
            fullName: string;
            citizenId: string;
            licenseNumber: string;
            licenseClass: string;
            licenseExpiry: Date;
            homeLocationId: string | null;
            homeProvinceCode: string | null;
            strictHomeLocation: boolean;
            allowsOvernight: boolean;
            fixedSalaryMonthly: import("@prisma/client/runtime/library").Decimal;
            tripBasePay: import("@prisma/client/runtime/library").Decimal;
            perKmPay: import("@prisma/client/runtime/library").Decimal;
            employeeId: string | null;
        }[];
    } & {
        id: string;
        createdAt: Date;
        updatedAt: Date;
        code: string;
        name: string;
        address: string;
        latitude: number;
        longitude: number;
        timezone: string;
        workStartTime: string;
        workEndTime: string;
        active: boolean;
        phone: string | null;
        fuelPricePerLiter: import("@prisma/client/runtime/library").Decimal;
        monthlyWorkingMinutes: number;
        cargoHoldingCostVndPerTonHour: import("@prisma/client/runtime/library").Decimal;
        deliveryGraceDays: number;
        lateDeliveryPenaltyMode: import(".prisma/client").$Enums.LateDeliveryPenaltyMode;
        lateDeliveryPenaltyValue: import("@prisma/client/runtime/library").Decimal;
    }>;
    update(req: AuthRequest, id: string, dto: UpdateBranchDto): Promise<{
        _count: {
            vehicles: number;
            drivers: number;
        };
    } & {
        id: string;
        createdAt: Date;
        updatedAt: Date;
        code: string;
        name: string;
        address: string;
        latitude: number;
        longitude: number;
        timezone: string;
        workStartTime: string;
        workEndTime: string;
        active: boolean;
        phone: string | null;
        fuelPricePerLiter: import("@prisma/client/runtime/library").Decimal;
        monthlyWorkingMinutes: number;
        cargoHoldingCostVndPerTonHour: import("@prisma/client/runtime/library").Decimal;
        deliveryGraceDays: number;
        lateDeliveryPenaltyMode: import(".prisma/client").$Enums.LateDeliveryPenaltyMode;
        lateDeliveryPenaltyValue: import("@prisma/client/runtime/library").Decimal;
    }>;
}
