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
exports.WarehousesService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const access_1 = require("../auth/access");
const prisma_service_1 = require("../prisma/prisma.service");
function transferReceivingData(profile) {
    if (profile === undefined)
        return undefined;
    if (profile === null)
        return client_1.Prisma.DbNull;
    if (profile.opensAt === profile.closesAt) {
        throw new common_1.BadRequestException({
            code: 'INVALID_TRANSFER_RECEIVING_HOURS',
            message: 'Giờ mở và giờ đóng tiếp nhận trung chuyển phải khác nhau.',
        });
    }
    return {
        opensAt: profile.opensAt,
        closesAt: profile.closesAt,
        handlingMinutes: profile.handlingMinutes,
        feeVndPerHandoff: profile.feeVndPerHandoff,
    };
}
let WarehousesService = class WarehousesService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async listWarehouses(user, branchId) {
        const managingBranchId = (0, access_1.branchFilter)(user, 'branches.read', branchId);
        const locations = await this.prisma.location.findMany({
            where: {
                type: client_1.LocationType.CENTRAL_WAREHOUSE,
                managingBranchId,
            },
            include: {
                managingBranch: { select: { id: true, code: true, name: true } },
                custodyPackages: {
                    where: { status: client_1.PackageStatus.READY },
                    orderBy: [{ returnedToHubAt: 'desc' }, { packageCode: 'asc' }],
                    include: {
                        orderItem: {
                            select: {
                                id: true,
                                description: true,
                                order: {
                                    select: {
                                        id: true,
                                        orderNumber: true,
                                        status: true,
                                        customer: { select: { id: true, name: true, phone: true } },
                                        stops: {
                                            where: { type: client_1.StopType.DELIVERY },
                                            select: {
                                                id: true,
                                                address: true,
                                                latitude: true,
                                                longitude: true,
                                                windowStart: true,
                                                windowEnd: true,
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
            orderBy: [{ active: 'desc' }, { code: 'asc' }],
        });
        return locations.map((loc) => {
            const custodyPackages = loc.custodyPackages.filter((pkg) => pkg.orderItem !== null);
            return {
                id: loc.id,
                code: loc.code,
                name: loc.name,
                address: loc.address,
                latitude: loc.latitude,
                longitude: loc.longitude,
                active: loc.active,
                type: loc.type,
                transferReceivingProfile: loc.transferReceivingProfile,
                managingBranchId: loc.managingBranchId,
                managingBranch: loc.managingBranch,
                custodyPackageCount: custodyPackages.length,
                custodyTotalWeightKg: Number((custodyPackages.reduce((sum, pkg) => sum + Number(pkg.weightG), 0) /
                    1000).toFixed(2)),
                custodyPackages: custodyPackages.map((pkg) => ({
                    id: pkg.id,
                    packageCode: pkg.packageCode,
                    weightKg: Number((Number(pkg.weightG) / 1000).toFixed(2)),
                    lengthMm: pkg.lengthMm,
                    widthMm: pkg.widthMm,
                    heightMm: pkg.heightMm,
                    cargoKind: pkg.cargoKind,
                    returnedToHubAt: pkg.returnedToHubAt,
                    deliveryAttemptCount: pkg.deliveryAttemptCount,
                    description: pkg.orderItem.description,
                    orderId: pkg.orderItem.order.id,
                    orderNumber: pkg.orderItem.order.orderNumber,
                    orderStatus: pkg.orderItem.order.status,
                    customer: pkg.orderItem.order.customer,
                    deliveryStop: pkg.orderItem.order.stops[0] ?? null,
                })),
            };
        });
    }
    async createWarehouse(user, dto) {
        const branchId = (0, access_1.requireBranch)(user, 'branches.manage', dto.managingBranchId);
        const branch = await this.prisma.branch.findUnique({
            where: { id: branchId },
            select: { id: true, code: true, name: true },
        });
        if (!branch) {
            throw new common_1.NotFoundException({
                code: 'BRANCH_NOT_FOUND',
                message: 'Không tìm thấy chi nhánh quản lý kho',
            });
        }
        const code = dto.code.trim().toUpperCase();
        const existing = await this.prisma.location.findUnique({
            where: { code },
            select: { id: true },
        });
        if (existing) {
            throw new common_1.ConflictException({
                code: 'WAREHOUSE_CODE_EXISTS',
                message: `Mã kho ${code} đã tồn tại`,
            });
        }
        const created = await this.prisma.location.create({
            data: {
                code,
                name: dto.name.trim(),
                type: client_1.LocationType.CENTRAL_WAREHOUSE,
                address: dto.address.trim(),
                latitude: dto.latitude,
                longitude: dto.longitude,
                managingBranchId: branch.id,
                active: dto.active ?? true,
                transferReceivingProfile: transferReceivingData(dto.transferReceivingProfile),
            },
            include: {
                managingBranch: { select: { id: true, code: true, name: true } },
            },
        });
        return {
            ...created,
            custodyPackageCount: 0,
            custodyTotalWeightKg: 0,
            custodyPackages: [],
        };
    }
    async updateWarehouse(user, id, dto) {
        const existing = await this.prisma.location.findUnique({
            where: { id },
            include: {
                managingBranch: { select: { id: true, code: true, name: true } },
            },
        });
        if (!existing || existing.type !== client_1.LocationType.CENTRAL_WAREHOUSE) {
            throw new common_1.NotFoundException({
                code: 'WAREHOUSE_NOT_FOUND',
                message: 'Không tìm thấy kho lưu chuyển',
            });
        }
        if (existing.managingBranchId) {
            (0, access_1.requireBranch)(user, 'branches.manage', existing.managingBranchId);
        }
        let nextBranchId = existing.managingBranchId;
        if (dto.managingBranchId && dto.managingBranchId !== existing.managingBranchId) {
            nextBranchId = (0, access_1.requireBranch)(user, 'branches.manage', dto.managingBranchId);
        }
        if (dto.active === false || (dto.managingBranchId && dto.managingBranchId !== existing.managingBranchId)) {
            const heldCount = await this.prisma.package.count({
                where: {
                    custodyLocationId: id,
                    status: { in: [client_1.PackageStatus.READY, client_1.PackageStatus.ALLOCATED, client_1.PackageStatus.LOADED] },
                },
            });
            if (heldCount > 0) {
                throw new common_1.ConflictException({
                    code: 'WAREHOUSE_HAS_CUSTODY_CARGO',
                    message: `Kho ${existing.name} đang giữ ${heldCount} kiện hàng chờ giao lại; chưa thể ngừng hoạt động hoặc chuyển chi nhánh.`,
                });
            }
        }
        const updated = await this.prisma.location.update({
            where: { id },
            data: {
                name: dto.name !== undefined ? dto.name.trim() : undefined,
                address: dto.address !== undefined ? dto.address.trim() : undefined,
                latitude: dto.latitude,
                longitude: dto.longitude,
                active: dto.active,
                managingBranchId: nextBranchId,
                transferReceivingProfile: transferReceivingData(dto.transferReceivingProfile),
            },
            include: {
                managingBranch: { select: { id: true, code: true, name: true } },
            },
        });
        return updated;
    }
};
exports.WarehousesService = WarehousesService;
exports.WarehousesService = WarehousesService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], WarehousesService);
//# sourceMappingURL=warehouses.service.js.map