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
exports.ResourceAccess = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const prisma_service_1 = require("../prisma/prisma.service");
const access_1 = require("./access");
let ResourceAccess = class ResourceAccess {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async branch(user, permission, id, db = this.prisma) {
        (0, access_1.assertPermission)(user, permission, id);
        if (!await db.branch.findFirst({ where: { id, active: true } }))
            throw new common_1.NotFoundException('Chi nhánh không tồn tại hoặc ngừng hoạt động');
    }
    async customer(user, id, branchId, db = this.prisma) {
        (0, access_1.assertPermission)(user, 'customers.read', branchId);
        const company = user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY' && g.permissions.includes('customers.read'));
        const customer = await db.customer.findFirst({ where: { id, ...(company ? {} : { orders: { some: { branchId } } }) } });
        if (!customer)
            throw new common_1.ForbiddenException('Khách hàng không nằm trong quan hệ chi nhánh được phép');
    }
    async trip(user, id, permission, db = this.prisma) {
        const trip = await db.trip.findFirst({ where: { id, ...(0, access_1.tripFilter)(user, permission) } });
        if (!trip)
            throw new common_1.NotFoundException('Chuyến không tồn tại hoặc ngoài phạm vi được cấp');
        return trip;
    }
    async tripInputs(user, branchId, input, db = this.prisma, companyWide = false) {
        await db.$queryRaw(client_1.Prisma.sql `SELECT id FROM vehicles WHERE id = ${input.vehicleId} FOR SHARE`);
        if (input.driverId)
            await db.$queryRaw(client_1.Prisma.sql `SELECT id FROM drivers WHERE id = ${input.driverId} FOR SHARE`);
        if (input.orderIds.length)
            await db.$queryRaw(client_1.Prisma.sql `SELECT id FROM orders WHERE id IN (${client_1.Prisma.join(input.orderIds)}) ORDER BY id FOR SHARE`);
        if (companyWide)
            (0, access_1.assertCompanyPermission)(user, 'trips.plan');
        else
            await this.branch(user, 'trips.plan', branchId, db);
        const homeScope = companyWide ? { homeBranch: { active: true } } : { homeBranchId: branchId };
        const orderScope = companyWide ? { branch: { active: true } } : { branchId };
        const uniqueHubIds = input.hubLocationIds ? [...new Set(input.hubLocationIds.filter(Boolean))] : [];
        const [vehicle, driver, orders, hubs] = await Promise.all([
            db.vehicle.findFirst({ where: { id: input.vehicleId, ...homeScope } }),
            input.driverId ? db.driver.findFirst({ where: { id: input.driverId, ...homeScope } }) : Promise.resolve(true),
            db.order.findMany({ where: { id: { in: input.orderIds }, ...orderScope }, select: { id: true, stops: { select: { id: true } } } }),
            uniqueHubIds.length && db.location?.findMany
                ? db.location.findMany({ where: { id: { in: uniqueHubIds }, active: true, type: 'CENTRAL_WAREHOUSE' }, select: { id: true } })
                : Promise.resolve(uniqueHubIds.map(id => ({ id }))),
        ]);
        if (!vehicle || !driver || (companyWide && driver !== true && driver.homeBranchId !== vehicle.homeBranchId)
            || orders.length !== new Set(input.orderIds).size)
            throw new common_1.ForbiddenException('Xe, tài xế hoặc đơn hàng ngoài phạm vi được cấp');
        if (hubs.length !== uniqueHubIds.length)
            throw new common_1.ForbiddenException('Kho trung chuyển không hợp lệ hoặc ngừng hoạt động');
        const stopIds = new Set(orders.flatMap(o => o.stops.map(s => s.id)));
        if (input.orderedStopIds?.some(id => !stopIds.has(id)))
            throw new common_1.ForbiddenException('Điểm dừng không thuộc các đơn được chọn');
    }
};
exports.ResourceAccess = ResourceAccess;
exports.ResourceAccess = ResourceAccess = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], ResourceAccess);
//# sourceMappingURL=resource-access.service.js.map