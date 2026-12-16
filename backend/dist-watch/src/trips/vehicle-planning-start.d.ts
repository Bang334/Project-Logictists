import { Prisma } from '@prisma/client';
import { InterprovincialLocationPayload } from './interprovincial-policy';
export declare const VEHICLE_HOME_DEPOT_SELECT: {
    id: true;
    code: true;
    name: true;
    type: true;
    managingBranchId: true;
    latitude: true;
    longitude: true;
    active: true;
    provinceCode: true;
    provinceName: true;
    warehouseRole: true;
    dockingTimeSec: true;
    maxVehiclePayloadKg: true;
    maxVehicleLengthCm: true;
    hasForklift: true;
    operatingWindows: true;
    handlingSecPerTon: true;
    handlingSecPerPackage: true;
    capabilities: true;
};
type FullHomeDepotLocation = Prisma.LocationGetPayload<{
    select: typeof VEHICLE_HOME_DEPOT_SELECT;
}>;
type HomeDepotLocation = Pick<FullHomeDepotLocation, 'id' | 'code' | 'name' | 'type' | 'managingBranchId' | 'latitude' | 'longitude' | 'active'> & Partial<Omit<FullHomeDepotLocation, 'id' | 'code' | 'name' | 'type' | 'managingBranchId' | 'latitude' | 'longitude' | 'active'>>;
export type VehicleWithHomeDepot = {
    plateNumber: string;
    homeBranchId: string;
    homeDepotLocation: HomeDepotLocation | null;
};
export type VehiclePlanningStart = {
    source: 'HOME_DEPOT';
    locationId: string;
    locationCode: string;
    name: string;
    latitude: number;
    longitude: number;
    locationConstraints: InterprovincialLocationPayload;
};
export declare function resolveVehiclePlanningStart(vehicle: VehicleWithHomeDepot): VehiclePlanningStart;
export {};
