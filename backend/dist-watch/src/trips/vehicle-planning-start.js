"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VEHICLE_HOME_DEPOT_SELECT = void 0;
exports.resolveVehiclePlanningStart = resolveVehiclePlanningStart;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const interprovincial_policy_1 = require("./interprovincial-policy");
exports.VEHICLE_HOME_DEPOT_SELECT = {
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
};
function resolveVehiclePlanningStart(vehicle) {
    const depot = vehicle.homeDepotLocation;
    if (!depot) {
        throw new common_1.BadRequestException(`Xe ${vehicle.plateNumber} chưa được gán kho đỗ; không thể xác định điểm xuất phát`);
    }
    if (!depot.active || depot.type !== client_1.LocationType.CENTRAL_WAREHOUSE) {
        throw new common_1.BadRequestException(`Kho đỗ ${depot.code} của xe ${vehicle.plateNumber} không còn là kho trung tâm đang hoạt động`);
    }
    if (depot.managingBranchId !== vehicle.homeBranchId) {
        throw new common_1.BadRequestException(`Kho đỗ ${depot.code} không thuộc chi nhánh gốc của xe ${vehicle.plateNumber}`);
    }
    return {
        source: 'HOME_DEPOT',
        locationId: depot.id,
        locationCode: depot.code,
        name: depot.name,
        latitude: depot.latitude,
        longitude: depot.longitude,
        locationConstraints: (0, interprovincial_policy_1.extractLocationConstraintFields)(depot),
    };
}
//# sourceMappingURL=vehicle-planning-start.js.map