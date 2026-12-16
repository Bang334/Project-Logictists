import { AuthenticatedUser } from '../auth/branch-scope';
import { LocationsService } from './locations.service';
export declare class LocationsController {
    private readonly locationsService;
    constructor(locationsService: LocationsService);
    findMapLocations(req: {
        user: AuthenticatedUser;
    }): Promise<{
        id: string;
        workStartTime: string;
        workEndTime: string;
        name: string;
        code: string;
        address: string;
        latitude: number;
        longitude: number;
        provinceCode: string | null;
        provinceName: string | null;
        warehouseRole: import(".prisma/client").$Enums.WarehouseRole | null;
        dockingTimeSec: number;
        maxVehiclePayloadKg: number | null;
        maxVehicleLengthCm: number | null;
        hasForklift: boolean | null;
        capabilities: import("@prisma/client/runtime/library").JsonValue;
        handlingSecPerTon: number;
        handlingSecPerPackage: number;
        type: import(".prisma/client").$Enums.LocationType;
        managingBranchId: string | null;
        operatingWindows: import("@prisma/client/runtime/library").JsonValue;
        totalHoldingSlots: number;
        availableHoldingSlots: number;
    }[]>;
    findWarehouseNetwork(): Promise<{
        id: string;
        name: string;
        code: string;
        address: string;
        latitude: number;
        longitude: number;
        provinceCode: string | null;
        provinceName: string | null;
        warehouseRole: import(".prisma/client").$Enums.WarehouseRole | null;
        dockingTimeSec: number;
        maxVehiclePayloadKg: number | null;
        maxVehicleLengthCm: number | null;
        hasForklift: boolean | null;
        handlingSecPerTon: number;
        handlingSecPerPackage: number;
        type: import(".prisma/client").$Enums.LocationType;
        managingBranchId: string | null;
        operatingWindows: import("@prisma/client/runtime/library").JsonValue;
    }[]>;
}
