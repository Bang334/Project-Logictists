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
exports.ZonesService = void 0;
const common_1 = require("@nestjs/common");
const access_1 = require("../auth/access");
const prisma_service_1 = require("../prisma/prisma.service");
const geo_utils_1 = require("./geo.utils");
let ZonesService = class ZonesService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    validatePolygon(polygon) {
        if (!Array.isArray(polygon) || polygon.length === 0) {
            throw new common_1.BadRequestException('Polygon vùng cấm tải phải có ít nhất 1 vòng tọa độ.');
        }
        const outer = polygon[0];
        if (!Array.isArray(outer) || outer.length < 3) {
            throw new common_1.BadRequestException('Vòng ngoài polygon phải có ít nhất 3 đỉnh.');
        }
        return polygon.map((ring, idx) => {
            if (!Array.isArray(ring) || ring.length < 3) {
                throw new common_1.BadRequestException(`Vòng tọa độ #${idx + 1} không hợp lệ.`);
            }
            const normalized = ring.map((pt) => {
                if (!Array.isArray(pt) || pt.length < 2) {
                    throw new common_1.BadRequestException('Mỗi đỉnh polygon phải là cặp [longitude, latitude].');
                }
                const lng = Number(pt[0]);
                const lat = Number(pt[1]);
                if (!Number.isFinite(lng) ||
                    !Number.isFinite(lat) ||
                    lng < -180 ||
                    lng > 180 ||
                    lat < -90 ||
                    lat > 90) {
                    throw new common_1.BadRequestException(`Tọa độ [${lng}, ${lat}] nằm ngoài phạm vi WGS84.`);
                }
                return [lng, lat];
            });
            const first = normalized[0];
            const last = normalized[normalized.length - 1];
            if (first[0] !== last[0] || first[1] !== last[1]) {
                normalized.push([first[0], first[1]]);
            }
            return normalized;
        });
    }
    validateCurfewWindows(windows) {
        if (!Array.isArray(windows) || windows.length === 0) {
            throw new common_1.BadRequestException('Vùng cấm tải phải có ít nhất 1 khung giờ cấm.');
        }
        return windows.map((win) => {
            const startMin = (0, geo_utils_1.parseTimeToMinutes)(win.startTime);
            const endMin = (0, geo_utils_1.parseTimeToMinutes)(win.endTime);
            if (endMin <= startMin) {
                throw new common_1.BadRequestException(`Khung giờ cấm ${win.startTime}–${win.endTime} không hợp lệ (giờ kết thúc phải sau giờ bắt đầu).`);
            }
            return { startTime: win.startTime.trim(), endTime: win.endTime.trim() };
        });
    }
    async list(user, branchId) {
        const scope = (0, access_1.branchFilter)(user, 'settings.read', branchId);
        return this.prisma.loadRestrictionZone.findMany({
            where: { branchId: scope },
            orderBy: [{ active: 'desc' }, { createdAt: 'asc' }],
        });
    }
    async findActiveByBranch(branchId) {
        const rows = await this.prisma.loadRestrictionZone.findMany({
            where: { branchId, active: true },
            orderBy: { createdAt: 'asc' },
        });
        return rows.map((row) => ({
            id: row.id,
            name: row.name,
            active: row.active,
            maxPayloadKg: row.maxPayloadKg,
            polygon: row.polygon,
            curfewWindows: row.curfewWindows,
        }));
    }
    async create(dto, user) {
        (0, access_1.assertPermission)(user, 'settings.manage', dto.branchId);
        const branch = await this.prisma.branch.findUnique({
            where: { id: dto.branchId },
            select: { id: true },
        });
        if (!branch) {
            throw new common_1.NotFoundException('Không tìm thấy chi nhánh.');
        }
        const polygon = this.validatePolygon(dto.polygon);
        const curfewWindows = this.validateCurfewWindows(dto.curfewWindows);
        return this.prisma.loadRestrictionZone.create({
            data: {
                branchId: dto.branchId,
                name: dto.name.trim(),
                description: dto.description?.trim() || null,
                active: dto.active ?? true,
                maxPayloadKg: dto.maxPayloadKg,
                polygon: polygon,
                curfewWindows: curfewWindows,
            },
        });
    }
    async update(id, dto, user) {
        const existing = await this.prisma.loadRestrictionZone.findUnique({
            where: { id },
        });
        if (!existing) {
            throw new common_1.NotFoundException('Không tìm thấy vùng cấm tải.');
        }
        (0, access_1.assertPermission)(user, 'settings.manage', existing.branchId);
        const data = {};
        if (dto.name !== undefined)
            data.name = dto.name.trim();
        if (dto.description !== undefined)
            data.description = dto.description.trim() || null;
        if (dto.active !== undefined)
            data.active = dto.active;
        if (dto.maxPayloadKg !== undefined)
            data.maxPayloadKg = dto.maxPayloadKg;
        if (dto.polygon !== undefined) {
            data.polygon = this.validatePolygon(dto.polygon);
        }
        if (dto.curfewWindows !== undefined) {
            data.curfewWindows = this.validateCurfewWindows(dto.curfewWindows);
        }
        return this.prisma.loadRestrictionZone.update({
            where: { id },
            data,
        });
    }
    async remove(id, user) {
        const existing = await this.prisma.loadRestrictionZone.findUnique({
            where: { id },
        });
        if (!existing) {
            throw new common_1.NotFoundException('Không tìm thấy vùng cấm tải.');
        }
        (0, access_1.assertPermission)(user, 'settings.manage', existing.branchId);
        await this.prisma.loadRestrictionZone.delete({ where: { id } });
        return { deleted: true, id };
    }
};
exports.ZonesService = ZonesService;
exports.ZonesService = ZonesService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], ZonesService);
//# sourceMappingURL=zones.service.js.map