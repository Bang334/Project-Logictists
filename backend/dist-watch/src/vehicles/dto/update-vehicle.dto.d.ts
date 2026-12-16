import { VehicleStatus } from '@prisma/client';
export declare class UpdateVehicleDto {
    plateNumber?: string;
    model?: string;
    vehicleTypeId?: string;
    homeBranchId?: string;
    homeDepotLocationId?: string;
    returnToDepot?: boolean;
    endDepotLocationId?: string | null;
    status?: VehicleStatus;
}
