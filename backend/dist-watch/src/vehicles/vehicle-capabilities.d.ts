import { VehicleType } from '@prisma/client';
export type VehicleCapabilities = Pick<VehicleType, 'payloadCapacityKg' | 'volumeCapacityM3' | 'lengthCm' | 'widthCm' | 'heightCm' | 'fuelConsumptionLitersPer100Km' | 'loadFuelSurchargePercentAtFullPayload' | 'fixedOperatingCostPerTrip' | 'requiredLicenseCategory' | 'handlingCapabilities' | 'temperatureMode' | 'hasTailLift' | 'tollFactor'>;
export type VehicleWithType = {
    vehicleTypeId: string;
    vehicleTypeRecord: VehicleType;
};
export declare function vehicleCapabilities(vehicle: VehicleWithType): VehicleCapabilities;
export declare function vehicleTypeAllowsHazmat(type: {
    temperatureMode?: string | null;
    handlingCapabilities?: unknown;
}): boolean;
export declare function flattenVehicleType<T extends VehicleWithType>(vehicle: T): T & {
    vehicleType: string;
    payloadCapacityKg: number;
    volumeCapacityM3: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    fuelConsumptionLitersPer100Km: import("@prisma/client/runtime/library").Decimal;
    loadFuelSurchargePercentAtFullPayload: import("@prisma/client/runtime/library").Decimal;
    fixedOperatingCostPerTrip: import("@prisma/client/runtime/library").Decimal;
    temperatureMode: import(".prisma/client").$Enums.TemperatureMode;
    hasTailLift: boolean;
    tollFactor: number;
};
