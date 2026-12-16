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
exports.TransportSettingsController = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const access_1 = require("../auth/access");
const prisma_service_1 = require("../prisma/prisma.service");
const interprovincial_policy_1 = require("../trips/interprovincial-policy");
const transport_settings_dto_1 = require("./dto/transport-settings.dto");
let TransportSettingsController = class TransportSettingsController {
    constructor(prisma) {
        this.prisma = prisma;
    }
    listWorkPolicies(req) {
        (0, access_1.assertPermission)(req.user, 'settings.read');
        return this.prisma.workPolicy.findMany({
            where: { jurisdiction: 'VN' },
            orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
        });
    }
    async createWorkPolicy(req, dto) {
        (0, access_1.assertPermission)(req.user, 'settings.manage');
        const data = this.workPolicyData(dto);
        const created = await this.write(() => this.prisma.workPolicy.create({ data }));
        await this.recordAudit(req, 'CREATE_WORK_POLICY', created.id ?? `${data.code}:${data.revision}`, data);
        return created;
    }
    async updateWorkPolicy(req, id, dto) {
        (0, access_1.assertPermission)(req.user, 'settings.manage');
        const data = this.workPolicyData(dto);
        const updated = await this.write(() => this.prisma.workPolicy.update({ where: { id, jurisdiction: 'VN' }, data }));
        await this.recordAudit(req, 'UPDATE_WORK_POLICY', id, data);
        return updated;
    }
    async deleteWorkPolicy(req, id) {
        (0, access_1.assertPermission)(req.user, 'settings.manage');
        const deleted = await this.write(() => this.prisma.workPolicy.delete({ where: { id, jurisdiction: 'VN' } }));
        await this.recordAudit(req, 'DELETE_WORK_POLICY', id, { id });
        return deleted;
    }
    listTollCorridors(req) {
        (0, access_1.assertPermission)(req.user, 'settings.read');
        return this.prisma.tollCorridor.findMany({ orderBy: [{ fromProvinceCode: 'asc' }, { toProvinceCode: 'asc' }] });
    }
    async createTollCorridor(req, dto) {
        (0, access_1.assertPermission)(req.user, 'settings.manage');
        const data = this.tollCorridorData(dto);
        const created = await this.write(() => this.prisma.tollCorridor.create({ data }));
        await this.recordAudit(req, 'CREATE_TOLL_CORRIDOR', created.id ?? `${data.fromProvinceCode}->${data.toProvinceCode}`, data);
        return created;
    }
    async updateTollCorridor(req, id, dto) {
        (0, access_1.assertPermission)(req.user, 'settings.manage');
        const data = this.tollCorridorData(dto);
        const updated = await this.write(() => this.prisma.tollCorridor.update({ where: { id }, data }));
        await this.recordAudit(req, 'UPDATE_TOLL_CORRIDOR', id, data);
        return updated;
    }
    async deleteTollCorridor(req, id) {
        (0, access_1.assertPermission)(req.user, 'settings.manage');
        const deleted = await this.write(() => this.prisma.tollCorridor.delete({ where: { id } }));
        await this.recordAudit(req, 'DELETE_TOLL_CORRIDOR', id, { id });
        return deleted;
    }
    workPolicyData(dto) {
        const data = {
            code: dto.code.toUpperCase(), revision: dto.revision, jurisdiction: 'VN',
            effectiveFrom: new Date(dto.effectiveFrom),
            effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
            approvalReference: dto.approvalReference?.trim() || null,
            limits: { ...dto.limits },
        };
        if (data.effectiveTo && data.effectiveTo < data.effectiveFrom) {
            throw new common_1.BadRequestException('Ngày hết hiệu lực phải từ ngày bắt đầu trở đi');
        }
        (0, interprovincial_policy_1.parseWorkPolicyToDrivingRest)(data);
        return data;
    }
    tollCorridorData(dto) {
        const fromProvinceCode = dto.fromProvinceCode.toUpperCase();
        const toProvinceCode = dto.toProvinceCode.toUpperCase();
        if (fromProvinceCode === toProvinceCode) {
            throw new common_1.BadRequestException('Tỉnh đi và tỉnh đến phải khác nhau');
        }
        return {
            fromProvinceCode, toProvinceCode, baseTollVnd: dto.baseTollVnd, active: dto.active,
            highwayName: dto.highwayName?.trim() || null, distanceHintKm: dto.distanceHintKm ?? null,
        };
    }
    async write(run) {
        try {
            return await run();
        }
        catch (error) {
            if (error instanceof client_1.Prisma.PrismaClientKnownRequestError) {
                if (error.code === 'P2002')
                    throw new common_1.ConflictException('Mã và phiên bản hoặc cặp tỉnh đã tồn tại');
                if (error.code === 'P2025')
                    throw new common_1.NotFoundException('Không tìm thấy cấu hình vận tải');
            }
            throw error;
        }
    }
    async recordAudit(req, action, entityId, changeSummary) {
        if (typeof this.prisma.auditLog?.create !== 'function')
            return;
        await this.prisma.auditLog.create({
            data: {
                entityType: 'TRANSPORT_SETTINGS',
                entityId,
                action,
                performedBy: req.user?.username ?? 'system',
                ...(req.user?.id ? { actorUserId: req.user.id } : {}),
                changeSummary: changeSummary,
            },
        });
    }
};
exports.TransportSettingsController = TransportSettingsController;
__decorate([
    (0, common_1.Get)('work-policies'),
    (0, access_1.RequirePermission)('settings.read'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], TransportSettingsController.prototype, "listWorkPolicies", null);
__decorate([
    (0, common_1.Post)('work-policies'),
    (0, access_1.RequirePermission)('settings.manage'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, transport_settings_dto_1.WorkPolicyInputDto]),
    __metadata("design:returntype", Promise)
], TransportSettingsController.prototype, "createWorkPolicy", null);
__decorate([
    (0, common_1.Put)('work-policies/:id'),
    (0, access_1.RequirePermission)('settings.manage'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, transport_settings_dto_1.WorkPolicyInputDto]),
    __metadata("design:returntype", Promise)
], TransportSettingsController.prototype, "updateWorkPolicy", null);
__decorate([
    (0, common_1.Delete)('work-policies/:id'),
    (0, access_1.RequirePermission)('settings.manage'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TransportSettingsController.prototype, "deleteWorkPolicy", null);
__decorate([
    (0, common_1.Get)('toll-corridors'),
    (0, access_1.RequirePermission)('settings.read'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], TransportSettingsController.prototype, "listTollCorridors", null);
__decorate([
    (0, common_1.Post)('toll-corridors'),
    (0, access_1.RequirePermission)('settings.manage'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, transport_settings_dto_1.TollCorridorInputDto]),
    __metadata("design:returntype", Promise)
], TransportSettingsController.prototype, "createTollCorridor", null);
__decorate([
    (0, common_1.Put)('toll-corridors/:id'),
    (0, access_1.RequirePermission)('settings.manage'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, transport_settings_dto_1.TollCorridorInputDto]),
    __metadata("design:returntype", Promise)
], TransportSettingsController.prototype, "updateTollCorridor", null);
__decorate([
    (0, common_1.Delete)('toll-corridors/:id'),
    (0, access_1.RequirePermission)('settings.manage'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TransportSettingsController.prototype, "deleteTollCorridor", null);
exports.TransportSettingsController = TransportSettingsController = __decorate([
    (0, common_1.Controller)('settings/transport'),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], TransportSettingsController);
//# sourceMappingURL=transport-settings.controller.js.map