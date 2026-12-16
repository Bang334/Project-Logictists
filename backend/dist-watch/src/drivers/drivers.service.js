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
exports.DriversService = void 0;
const access_1 = require("../auth/access");
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
const client_1 = require("@prisma/client");
const DRIVER_HOME_LOCATION_SELECT = {
    id: true,
    code: true,
    name: true,
    provinceCode: true,
    provinceName: true,
    warehouseRole: true,
};
let DriversService = class DriversService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async findAll(user, branchId, status) {
        return this.prisma.driver.findMany({
            where: {
                homeBranchId: (0, access_1.branchFilter)(user, 'drivers.read', branchId),
                ...(status ? { status } : {}),
            },
            include: {
                homeBranch: {
                    select: { id: true, code: true, name: true },
                },
                homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
            },
            orderBy: { fullName: 'asc' },
        });
    }
    async findOne(id, user) {
        const result = await this.prisma.driver.findFirst({
            where: { id, homeBranchId: (0, access_1.branchFilter)(user, 'drivers.read') },
            include: {
                homeBranch: true,
                homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
                assignments: {
                    where: { trip: (0, access_1.tripFilter)(user) },
                    take: 5,
                    orderBy: { createdAt: 'desc' },
                    include: { trip: true },
                },
            },
        });
        if (!result)
            throw new common_1.NotFoundException('Tài nguyên không tồn tại hoặc ngoài phạm vi được cấp');
        return result;
    }
    async getAvailable(user, branchId) {
        return this.prisma.driver.findMany({
            where: {
                status: client_1.DriverStatus.AVAILABLE,
                licenseExpiry: { gt: new Date() },
                homeBranchId: (0, access_1.branchFilter)(user, 'drivers.read', branchId),
            },
            include: {
                homeBranch: true,
                homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
            },
        });
    }
    async update(id, dto, user) {
        const driver = await this.prisma.driver.findUnique({
            where: { id },
        });
        if (!driver) {
            throw new common_1.NotFoundException(`Không tìm thấy tài xế với ID ${id}`);
        }
        (0, access_1.assertPermission)(user, 'drivers.manage');
        let resolvedHomeProvince = dto.homeProvinceCode !== undefined
            ? dto.homeProvinceCode?.trim().toUpperCase() || null
            : undefined;
        if (dto.homeLocationId !== undefined && dto.homeLocationId !== null) {
            const homeLoc = await this.prisma.location.findUnique({
                where: { id: dto.homeLocationId },
                select: { id: true, type: true, active: true, provinceCode: true },
            });
            if (!homeLoc || !homeLoc.active || homeLoc.type !== client_1.LocationType.CENTRAL_WAREHOUSE) {
                throw new common_1.BadRequestException('Kho đỗ gốc của tài xế phải là kho trung tâm đang hoạt động');
            }
            if (resolvedHomeProvince === undefined && homeLoc.provinceCode) {
                resolvedHomeProvince = homeLoc.provinceCode.trim().toUpperCase();
            }
        }
        return this.prisma.driver.update({
            where: { id },
            data: {
                ...(dto.fullName ? { fullName: dto.fullName.trim() } : {}),
                ...(dto.phone ? { phone: dto.phone.trim() } : {}),
                ...(dto.citizenId ? { citizenId: dto.citizenId.trim() } : {}),
                ...(dto.licenseNumber ? { licenseNumber: dto.licenseNumber.trim() } : {}),
                ...(dto.licenseClass ? { licenseClass: dto.licenseClass.trim() } : {}),
                ...(dto.licenseExpiry ? { licenseExpiry: new Date(dto.licenseExpiry) } : {}),
                ...(dto.homeBranchId ? { homeBranchId: dto.homeBranchId } : {}),
                ...(dto.homeLocationId !== undefined ? { homeLocationId: dto.homeLocationId } : {}),
                ...(resolvedHomeProvince !== undefined ? { homeProvinceCode: resolvedHomeProvince } : {}),
                ...(dto.strictHomeLocation !== undefined
                    ? { strictHomeLocation: dto.strictHomeLocation }
                    : {}),
                ...(dto.allowsOvernight !== undefined
                    ? { allowsOvernight: dto.allowsOvernight }
                    : {}),
                ...(dto.fixedSalaryMonthly !== undefined
                    ? { fixedSalaryMonthly: dto.fixedSalaryMonthly }
                    : {}),
                ...(dto.tripBasePay !== undefined
                    ? { tripBasePay: dto.tripBasePay }
                    : {}),
                ...(dto.perKmPay !== undefined
                    ? { perKmPay: dto.perKmPay }
                    : {}),
                ...(dto.status ? { status: dto.status } : {}),
            },
            include: {
                homeBranch: {
                    select: { id: true, code: true, name: true },
                },
                homeLocation: { select: DRIVER_HOME_LOCATION_SELECT },
            },
        });
    }
};
exports.DriversService = DriversService;
exports.DriversService = DriversService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], DriversService);
//# sourceMappingURL=drivers.service.js.map