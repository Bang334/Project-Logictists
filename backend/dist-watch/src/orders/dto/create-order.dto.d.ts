import { CargoKind, CargoTemperature } from '@prisma/client';
export declare class PackageInputDto {
    id?: string;
    lengthMm: number;
    widthMm: number;
    heightMm: number;
    weightG: string;
    cargoKind?: CargoKind;
    allowUpperTier?: boolean;
    noTopLoadRequested?: boolean;
    maxTopLoadG?: number | null;
    allowedOrientations?: string[] | null;
    requiredTemperature?: CargoTemperature | null;
    cargoGroup?: string | null;
    incompatibleCargoGroups?: string[] | null;
    requiresLiftEquipment?: boolean;
}
export declare class CreateOrderItemDto {
    id?: string;
    sku?: string;
    description: string;
    packageType: string;
    packages: PackageInputDto[];
}
export declare class CreateOrderStopDto {
    id?: string;
    locationId?: string | null;
    type: 'PICKUP' | 'DELIVERY';
    address: string;
    latitude: number;
    longitude: number;
    contactName: string;
    contactPhone: string;
    windowStart?: string | null;
    windowEnd?: string | null;
    serviceDurationMinutes: number;
}
export declare class CreateOrderDto {
    customerId: string;
    branchId: string;
    notes?: string;
    items: CreateOrderItemDto[];
    stops: CreateOrderStopDto[];
}
