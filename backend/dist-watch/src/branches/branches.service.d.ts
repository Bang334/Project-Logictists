import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { MapboxService } from '../mapbox/mapbox.service';
import { SettingsService } from '../settings/settings.service';
import { UpdateBranchDto } from './dto/update-branch.dto';
export declare class BranchesService {
    private prisma;
    private mapboxService;
    private settingsService?;
    constructor(prisma: PrismaService, mapboxService: MapboxService, settingsService?: SettingsService | undefined);
    findAll(user: Principal): Promise<({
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
    findOne(id: string, user: Principal): Promise<{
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
    update(id: string, dto: UpdateBranchDto, user: Principal): Promise<{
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
