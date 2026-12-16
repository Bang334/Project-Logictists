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
exports.UsersService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const bcrypt = require("bcryptjs");
const prisma_service_1 = require("../prisma/prisma.service");
const events_gateway_1 = require("../events/events.gateway");
const activeScope = {
    active: true, role: { active: true },
    OR: [
        { scopeType: 'COMPANY', branchId: null, role: { code: 'ADMIN' } },
        { scopeType: 'BRANCH', role: { code: 'DISPATCHER' }, branch: { active: true } },
    ],
};
const userSelect = {
    id: true, username: true, fullName: true, active: true, createdAt: true,
    roleScopes: {
        where: activeScope,
        select: { scopeType: true, role: { select: { code: true, name: true } }, branch: { select: { id: true, code: true, name: true } } },
        orderBy: { createdAt: 'asc' },
    },
};
let UsersService = class UsersService {
    constructor(prisma, events) {
        this.prisma = prisma;
        this.events = events;
    }
    async list(query) {
        const where = {
            ...(query.search ? { OR: [{ username: { contains: query.search, mode: 'insensitive' } }, { fullName: { contains: query.search, mode: 'insensitive' } }] } : {}),
            ...(query.status ? { active: query.status === 'active' } : {}),
            ...(query.branchId ? { roleScopes: { some: { ...activeScope, branchId: query.branchId } } } : {}),
        };
        const [items, total] = await this.prisma.$transaction([
            this.prisma.user.findMany({ where, select: userSelect, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
            this.prisma.user.count({ where }),
        ], { isolationLevel: client_1.Prisma.TransactionIsolationLevel.RepeatableRead });
        return { items, total, page: query.page, pageSize: query.pageSize };
    }
    async create(dto) {
        const password = await bcrypt.hash(dto.password, 12);
        try {
            return await this.prisma.$transaction(async (tx) => {
                const roles = await tx.$queryRaw `SELECT id FROM roles WHERE code = ${dto.roleCode} AND active = true FOR SHARE`;
                if (!roles.length)
                    throw new common_1.BadRequestException({ code: 'ROLE_UNAVAILABLE', field: 'roleCode', message: 'Vai trò DISPATCHER không tồn tại hoặc đã ngừng hoạt động' });
                const branches = await tx.$queryRaw `SELECT id FROM branches WHERE id IN (${client_1.Prisma.join(dto.branchIds)}) AND active = true ORDER BY id FOR SHARE`;
                if (branches.length !== dto.branchIds.length)
                    throw new common_1.BadRequestException({ code: 'BRANCH_UNAVAILABLE', field: 'branchIds', message: 'Một hoặc nhiều chi nhánh không tồn tại hoặc đã ngừng hoạt động' });
                return tx.user.create({
                    data: { role: 'DISPATCHER', username: dto.username, fullName: dto.fullName, password, roleScopes: { create: dto.branchIds.map(branchId => ({ roleId: roles[0].id, scopeType: 'BRANCH', branchId })) } },
                    select: userSelect,
                });
            });
        }
        catch (error) {
            if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
                throw new common_1.ConflictException({ code: 'USERNAME_EXISTS', field: 'username', message: 'Tên đăng nhập đã tồn tại' });
            }
            throw error;
        }
    }
    async lock(id, actorId) {
        if (id === actorId)
            throw new common_1.BadRequestException({ code: 'SELF_LOCK_DENIED', message: 'Không thể tự khóa tài khoản của bạn' });
        const result = await this.prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw `SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
            if (!rows.length)
                throw new common_1.NotFoundException({ code: 'USER_NOT_FOUND', message: 'Tài khoản không tồn tại' });
            const user = await tx.user.update({ where: { id }, data: { active: false }, select: userSelect });
            await tx.authSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
            return user;
        });
        this.events.disconnectUser(id);
        return result;
    }
};
exports.UsersService = UsersService;
exports.UsersService = UsersService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService, events_gateway_1.EventsGateway])
], UsersService);
//# sourceMappingURL=users.service.js.map