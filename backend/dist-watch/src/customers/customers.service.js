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
exports.CustomersService = void 0;
const access_1 = require("../auth/access");
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
let CustomersService = class CustomersService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async findAll(user, branchId) {
        const scope = (0, access_1.branchFilter)(user, 'customers.read', branchId);
        return this.prisma.customer.findMany({
            where: Object.keys(scope).length ? { orders: { some: { branchId: scope } } } : {},
            include: {
                _count: {
                    select: { orders: { where: { branchId: scope } } },
                },
            },
            orderBy: { name: 'asc' },
        });
    }
    async findOne(id, user) {
        const scope = (0, access_1.branchFilter)(user, 'customers.read');
        const result = await this.prisma.customer.findFirst({
            where: { id, ...(Object.keys(scope).length ? { orders: { some: { branchId: scope } } } : {}) },
            include: {
                orders: {
                    where: { branchId: scope },
                    take: 10,
                    orderBy: { createdAt: 'desc' },
                },
            },
        });
        if (!result)
            throw new common_1.NotFoundException('Tài nguyên không tồn tại hoặc ngoài phạm vi được cấp');
        return result;
    }
};
exports.CustomersService = CustomersService;
exports.CustomersService = CustomersService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], CustomersService);
//# sourceMappingURL=customers.service.js.map