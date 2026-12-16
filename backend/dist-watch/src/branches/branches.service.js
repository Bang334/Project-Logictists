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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BranchesService = void 0;
const access_1 = require("../auth/access");
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
const mapbox_service_1 = require("../mapbox/mapbox.service");
const settings_service_1 = require("../settings/settings.service");
const settings_types_1 = require("../settings/settings.types");
let BranchesService = class BranchesService {
    constructor(prisma, mapboxService, settingsService) {
        this.prisma = prisma;
        this.mapboxService = mapboxService;
        this.settingsService = settingsService;
    }
    async findAll(user) {
        return this.prisma.branch.findMany({
            where: { active: true, id: (0, access_1.branchFilter)({ ...user, selectedBranchId: undefined }, 'branches.read') },
            include: {
                _count: {
                    select: { vehicles: true, drivers: true },
                },
            },
            orderBy: { code: 'asc' },
        });
    }
    async findOne(id, user) {
        const branch = await this.prisma.branch.findFirst({
            where: { id, AND: { id: (0, access_1.branchFilter)(user, 'branches.read') } },
            include: {
                vehicles: (0, access_1.hasPermission)(user, 'vehicles.read', id),
                drivers: (0, access_1.hasPermission)(user, 'drivers.read', id),
            },
        });
        if (!branch) {
            throw new common_1.NotFoundException(`Không tìm thấy chi nhánh với ID ${id}`);
        }
        return branch;
    }
    async update(id, dto, user) {
        (0, access_1.assertPermission)(user, 'branches.manage');
        const branch = await this.prisma.branch.findUnique({
            where: { id },
        });
        if (!branch) {
            throw new common_1.NotFoundException(`Không tìm thấy chi nhánh với ID ${id}`);
        }
        let latitude = dto.latitude;
        let longitude = dto.longitude;
        if (dto.address && (latitude === undefined || longitude === undefined || latitude === 0 || longitude === 0)) {
            const geoResults = await this.mapboxService.geocode(dto.address);
            if (geoResults.length > 0) {
                latitude = geoResults[0].latitude;
                longitude = geoResults[0].longitude;
            }
            else {
                throw new common_1.BadRequestException(`Không thể định vị tọa độ Mapbox cho địa chỉ chi nhánh: "${dto.address}"`);
            }
        }
        const updateData = {
            ...(dto.name ? { name: dto.name } : {}),
            ...(dto.address ? { address: dto.address } : {}),
            ...(latitude !== undefined ? { latitude } : {}),
            ...(longitude !== undefined ? { longitude } : {}),
            ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
            ...(dto.timezone ? { timezone: dto.timezone } : {}),
            ...(dto.deliveryGraceDays !== undefined
                ? { deliveryGraceDays: dto.deliveryGraceDays }
                : {}),
            ...(dto.lateDeliveryPenaltyValue !== undefined
                ? {
                    lateDeliveryPenaltyMode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(dto.lateDeliveryPenaltyValue),
                    lateDeliveryPenaltyValue: dto.lateDeliveryPenaltyValue,
                }
                : {}),
        };
        const updateInclude = {
            _count: {
                select: { vehicles: true, drivers: true },
            },
        };
        const touchesCostPenalty = dto.deliveryGraceDays !== undefined ||
            dto.lateDeliveryPenaltyValue !== undefined;
        if (!touchesCostPenalty || !this.settingsService) {
            return this.prisma.branch.update({
                where: { id },
                data: updateData,
                include: updateInclude,
            });
        }
        const settingsService = this.settingsService;
        return this.prisma.$transaction(async (tx) => {
            const updated = await tx.branch.update({
                where: { id },
                data: updateData,
                include: updateInclude,
            });
            await settingsService.syncBranchCostOverrideFromBranchUpdate(tx, id, updated, user);
            return updated;
        });
    }
};
exports.BranchesService = BranchesService;
exports.BranchesService = BranchesService = __decorate([
    (0, common_1.Injectable)(),
    __param(2, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        mapbox_service_1.MapboxService,
        settings_service_1.SettingsService])
], BranchesService);
//# sourceMappingURL=branches.service.js.map