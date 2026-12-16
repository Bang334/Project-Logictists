import { Vehicle, VehicleType, Order, OrderStop, OrderItem, Package, StopType } from '@prisma/client';
export interface StopWithItems {
    orderStop: Pick<OrderStop, 'id' | 'orderId' | 'type' | 'address'> & Partial<OrderStop>;
    order: Pick<Order, 'id' | 'orderNumber' | 'totalWeightKg' | 'totalVolumeM3'> & Partial<Order> & {
        items: Array<Pick<OrderItem, 'quantity' | 'weightKg' | 'volumeM3'> & Partial<OrderItem> & {
            packages?: Array<Partial<Package> & Pick<Package, 'lengthMm' | 'widthMm' | 'heightMm' | 'weightG'>>;
        }>;
    };
}
export interface LegLoadStatus {
    stopIndex: number;
    stopAddress: string;
    stopType: StopType;
    action: "LOAD" | "UNLOAD";
    deltaWeightKg: number;
    deltaVolumeM3: number;
    currentWeightKg: number;
    currentVolumeM3: number;
    weightUtilizationPercent: number;
    volumeUtilizationPercent: number;
}
export interface ValidationResult {
    isValid: boolean;
    loadProfile: LegLoadStatus[];
    maxWeightKg: number;
    maxVolumeM3: number;
    errors: string[];
}
export declare class TripsValidator {
    static validatePickupBeforeDelivery(orderedStops: StopWithItems[]): void;
    static calculateAndValidateLoad(vehicle: Pick<Vehicle, 'plateNumber'> & Partial<Vehicle> & {
        vehicleTypeRecord: Pick<VehicleType, 'payloadCapacityKg' | 'volumeCapacityM3'>;
    }, orderedStops: StopWithItems[]): ValidationResult;
}
