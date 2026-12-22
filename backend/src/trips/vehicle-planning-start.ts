import { BadRequestException } from '@nestjs/common';
import { LocationType, Prisma } from '@prisma/client';
import {
  extractLocationConstraintFields,
  InterprovincialLocationPayload,
} from './interprovincial-policy';

// The non-hub planner uses the assigned depot. Hub planning supplies its confirmed warehouse.
export const VEHICLE_HOME_DEPOT_SELECT = {
  id: true,
  code: true,
  name: true,
  type: true,
  managingBranchId: true,
  latitude: true,
  longitude: true,
  active: true,
  provinceCode: true,
  provinceName: true,
  warehouseRole: true,
  dockingTimeSec: true,
  maxVehiclePayloadKg: true,
  maxVehicleLengthCm: true,
  hasForklift: true,
  operatingWindows: true,
  handlingSecPerTon: true,
  handlingSecPerPackage: true,
  capabilities: true,
} satisfies Prisma.LocationSelect;

type FullHomeDepotLocation = Prisma.LocationGetPayload<{
  select: typeof VEHICLE_HOME_DEPOT_SELECT;
}>;

type HomeDepotLocation = Pick<
  FullHomeDepotLocation,
  'id' | 'code' | 'name' | 'type' | 'managingBranchId' | 'latitude' | 'longitude' | 'active'
> &
  Partial<
    Omit<
      FullHomeDepotLocation,
      'id' | 'code' | 'name' | 'type' | 'managingBranchId' | 'latitude' | 'longitude' | 'active'
    >
  >;

export type VehicleWithHomeDepot = {
  plateNumber: string;
  homeBranchId: string;
  homeDepotLocation: HomeDepotLocation | null;
};

export type VehiclePlanningStart = {
  source: 'HOME_DEPOT' | 'CONFIRMED_WAREHOUSE' | 'PLANNED_RETURN';
  locationId: string;
  locationCode: string;
  name: string;
  latitude: number;
  longitude: number;
  locationConstraints: InterprovincialLocationPayload;
};

export function warehousePlanningStart(depot: HomeDepotLocation, source: VehiclePlanningStart['source']): VehiclePlanningStart {
  return {
    source,
    locationId: depot.id,
    locationCode: depot.code,
    name: depot.name,
    latitude: depot.latitude,
    longitude: depot.longitude,
    locationConstraints: extractLocationConstraintFields(depot),
  };
}

export function resolveVehiclePlanningStart(
  vehicle: VehicleWithHomeDepot,
): VehiclePlanningStart {
  const depot = vehicle.homeDepotLocation;
  if (!depot) {
    throw new BadRequestException(
      `Xe ${vehicle.plateNumber} chưa được gán kho đỗ; không thể xác định điểm xuất phát`,
    );
  }
  if (!depot.active || depot.type !== LocationType.CENTRAL_WAREHOUSE) {
    throw new BadRequestException(
      `Kho đỗ ${depot.code} của xe ${vehicle.plateNumber} không còn là kho trung tâm đang hoạt động`,
    );
  }
  if (depot.managingBranchId !== vehicle.homeBranchId) {
    throw new BadRequestException(
      `Kho đỗ ${depot.code} không thuộc chi nhánh gốc của xe ${vehicle.plateNumber}`,
    );
  }
  return warehousePlanningStart(depot, 'HOME_DEPOT');
}
