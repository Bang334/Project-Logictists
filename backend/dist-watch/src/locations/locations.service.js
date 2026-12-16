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
exports.LocationsService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const prisma_service_1 = require("../prisma/prisma.service");
let LocationsService = class LocationsService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async findMapLocations(user) {
        const scope = this.resolveScope(user);
        return this.prisma.location.findMany({
            where: { active: true, ...scope },
            select: {
                id: true,
                code: true,
                name: true,
                type: true,
                managingBranchId: true,
                address: true,
                latitude: true,
                longitude: true,
                workStartTime: true,
                workEndTime: true,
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
                totalHoldingSlots: true,
                availableHoldingSlots: true,
            },
            orderBy: [{ type: 'asc' }, { code: 'asc' }],
        });
    }
    async findWarehouseNetwork() {
        return this.prisma.location.findMany({
            where: { active: true, type: 'CENTRAL_WAREHOUSE' },
            select: {
                id: true,
                code: true,
                name: true,
                type: true,
                managingBranchId: true,
                address: true,
                latitude: true,
                longitude: true,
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
            },
            orderBy: [{ provinceName: 'asc' }, { name: 'asc' }],
        });
    }
    resolveScope(user) {
        if (user.grants && user.role !== client_1.Role.STAFF) {
            const grants = user.grants.filter(grant => grant.permissions.includes('branches.read'));
            if (grants.some(grant => grant.scopeType === 'COMPANY'))
                return {};
            const ids = grants.flatMap(grant => grant.scopeType === 'BRANCH' && grant.branchId ? [grant.branchId] : []);
            if (!ids.length)
                throw new common_1.ForbiddenException('No active location branch scope');
            return { managingBranchId: { in: ids } };
        }
        if (user.role === client_1.Role.ADMIN)
            return {};
        if (user.role === client_1.Role.STAFF && user.locationId)
            return { id: user.locationId };
        if ((user.role === client_1.Role.DISPATCHER || user.role === client_1.Role.DRIVER) && user.branchId) {
            return { managingBranchId: user.branchId };
        }
        throw new common_1.ForbiddenException('Tài khoản chưa được gán phạm vi địa điểm');
    }
};
exports.LocationsService = LocationsService;
exports.LocationsService = LocationsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], LocationsService);
//# sourceMappingURL=locations.service.js.map