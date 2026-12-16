"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.VehiclesService = void 0;
const access_1 = require("../auth/access");
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
const client_1 = require("@prisma/client");
const vehicle_capabilities_1 = require("./vehicle-capabilities");
const HOME_DEPOT_SUMMARY_SELECT = {
    id: true,
    code: true,
    name: true,
    address: true,
    latitude: true,
    longitude: true,
    provinceCode: true,
    provinceName: true,
    warehouseRole: true,
};
let VehiclesService = class VehiclesService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async findAll(user, branchId, status) {
        const vehicles = await this.prisma.vehicle.findMany({
            where: {
                homeBranchId: (0, access_1.branchFilter)(user, 'vehicles.read', branchId),
                ...(status ? { status } : {}),
            },
            include: {
                homeBranch: {
                    select: { id: true, code: true, name: true },
                },
                homeDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
                endDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
                vehicleTypeRecord: true,
            },
            orderBy: { plateNumber: 'asc' },
        });
        return vehicles.map(vehicle_capabilities_1.flattenVehicleType);
    }
    async findOne(id, user) {
        const result = await this.prisma.vehicle.findFirst({
            where: { id, homeBranchId: (0, access_1.branchFilter)(user, 'vehicles.read') },
            include: {
                homeBranch: true,
                homeDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
                endDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
                vehicleTypeRecord: true,
                trips: {
                    where: (0, access_1.tripFilter)(user),
                    take: 5,
                    orderBy: { createdAt: 'desc' },
                },
            },
        });
        if (!result)
            throw new common_1.NotFoundException('Tài nguyên không tồn tại hoặc ngoài phạm vi được cấp');
        return (0, vehicle_capabilities_1.flattenVehicleType)(result);
    }
    async getAvailable(user, branchId) {
        const vehicles = await this.prisma.vehicle.findMany({
            where: {
                status: client_1.VehicleStatus.AVAILABLE,
                homeBranchId: (0, access_1.branchFilter)(user, 'vehicles.read', branchId),
            },
            include: {
                homeBranch: true,
                vehicleTypeRecord: true,
            },
        });
        return vehicles.map(vehicle_capabilities_1.flattenVehicleType);
    }
    async findTypes() {
        return this.prisma.vehicleType.findMany({
            where: { active: true },
            orderBy: [{ payloadCapacityKg: 'asc' }, { name: 'asc' }],
        });
    }
    async update(id, dto, user) {
        const vehicle = await this.prisma.vehicle.findUnique({
            where: { id },
        });
        if (!vehicle) {
            throw new common_1.NotFoundException(`Không tìm thấy xe tải với ID ${id}`);
        }
        (0, access_1.assertPermission)(user, 'vehicles.manage', vehicle.homeBranchId);
        if (dto.vehicleTypeId !== undefined) {
            const type = await this.prisma.vehicleType.findFirst({
                where: { id: dto.vehicleTypeId, active: true },
                select: { id: true },
            });
            if (!type) {
                throw new common_1.BadRequestException('Loại xe không tồn tại hoặc đã ngừng sử dụng');
            }
        }
        const targetDepotId = await this.resolveTargetHomeDepot(vehicle.homeDepotLocationId, vehicle.homeBranchId, dto.homeBranchId ?? vehicle.homeBranchId, dto.homeDepotLocationId);
        let targetEndDepotId = vehicle.endDepotLocationId ?? null;
        if (dto.endDepotLocationId !== undefined) {
            if (dto.endDepotLocationId === null) {
                targetEndDepotId = null;
            }
            else {
                const endDepot = await this.prisma.location.findUnique({
                    where: { id: dto.endDepotLocationId },
                    select: { id: true, type: true, active: true },
                });
                if (!endDepot || !endDepot.active || endDepot.type !== client_1.LocationType.CENTRAL_WAREHOUSE) {
                    throw new common_1.BadRequestException('Kho kết thúc tuyến phải là kho trung tâm đang hoạt động');
                }
                targetEndDepotId = endDepot.id;
            }
        }
        const updated = await this.prisma.vehicle.update({
            where: { id },
            data: {
                ...(dto.plateNumber ? { plateNumber: dto.plateNumber.trim() } : {}),
                ...(dto.model ? { model: dto.model.trim() } : {}),
                ...(dto.vehicleTypeId ? { vehicleTypeId: dto.vehicleTypeId } : {}),
                ...(dto.homeBranchId ? { homeBranchId: dto.homeBranchId } : {}),
                homeDepotLocationId: targetDepotId,
                ...(dto.returnToDepot !== undefined ? { returnToDepot: dto.returnToDepot } : {}),
                ...(dto.endDepotLocationId !== undefined ? { endDepotLocationId: targetEndDepotId } : {}),
                ...(dto.status ? { status: dto.status } : {}),
            },
            include: {
                homeBranch: {
                    select: { id: true, code: true, name: true },
                },
                homeDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
                endDepotLocation: { select: HOME_DEPOT_SUMMARY_SELECT },
                vehicleTypeRecord: true,
            },
        });
        return (0, vehicle_capabilities_1.flattenVehicleType)(updated);
    }
    async resolveTargetHomeDepot(currentDepotId, currentBranchId, targetBranchId, requestedDepotId) {
        if (requestedDepotId === undefined) {
            if (targetBranchId !== currentBranchId && currentDepotId) {
                throw new common_1.BadRequestException('Khi điều chuyển xe sang chi nhánh khác phải chọn kho đỗ thuộc chi nhánh mới');
            }
            return currentDepotId;
        }
        const depot = await this.prisma.location.findUnique({
            where: { id: requestedDepotId },
            select: { id: true, type: true, active: true, managingBranchId: true },
        });
        if (!depot ||
            !depot.active ||
            depot.type !== client_1.LocationType.CENTRAL_WAREHOUSE ||
            depot.managingBranchId !== targetBranchId) {
            throw new common_1.BadRequestException('Kho đỗ phải là kho trung tâm đang hoạt động thuộc chi nhánh gốc của xe');
        }
        return depot.id;
    }
};
exports.VehiclesService = VehiclesService;
exports.VehiclesService = VehiclesService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], VehiclesService);
//# sourceMappingURL=vehicles.service.js.map