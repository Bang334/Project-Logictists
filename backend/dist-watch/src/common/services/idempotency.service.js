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
var IdempotencyService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.IdempotencyService = void 0;
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../../prisma/prisma.service");
const crypto_1 = require("crypto");
const client_1 = require("@prisma/client");
const PROCESSING_LEASE_MS = 5 * 60 * 1000;
function canonicalizeJson(value) {
    if (value === null || typeof value !== 'object') {
        return typeof value === 'bigint' ? value.toString() : value;
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (Array.isArray(value)) {
        return value.map(canonicalizeJson);
    }
    const entries = Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, canonicalizeJson(v)]));
}
let IdempotencyService = IdempotencyService_1 = class IdempotencyService {
    constructor(prisma) {
        this.prisma = prisma;
        this.logger = new common_1.Logger(IdempotencyService_1.name);
    }
    hashPayload(payload) {
        const serialized = typeof payload === 'string'
            ? payload
            : JSON.stringify(canonicalizeJson(payload ?? {}));
        return (0, crypto_1.createHash)('sha256').update(serialized).digest('hex');
    }
    async checkOrStartCommand(actorUserId, commandType, idempotencyKey, payload) {
        const requestHash = this.hashPayload(payload);
        const existing = await this.prisma.processedCommand.findUnique({
            where: {
                actorUserId_commandType_idempotencyKey: {
                    actorUserId,
                    commandType,
                    idempotencyKey,
                },
            },
        });
        if (existing) {
            return this.resolveExistingCommand(existing, requestHash, commandType, idempotencyKey);
        }
        const inserted = await this.prisma.processedCommand.createMany({
            data: [{
                    actorUserId,
                    commandType,
                    idempotencyKey,
                    requestHash,
                    status: 'PROCESSING',
                }],
            skipDuplicates: true,
        });
        const claimed = await this.prisma.processedCommand.findUnique({
            where: {
                actorUserId_commandType_idempotencyKey: {
                    actorUserId,
                    commandType,
                    idempotencyKey,
                },
            },
        });
        if (!claimed) {
            throw new common_1.ConflictException('Không thể xác nhận trạng thái lệnh idempotent');
        }
        if (inserted.count === 1) {
            return { isProcessed: false, commandRecordId: claimed.id };
        }
        return this.resolveExistingCommand(claimed, requestHash, commandType, idempotencyKey);
    }
    async resolveExistingCommand(existing, requestHash, commandType, idempotencyKey) {
        if (existing.requestHash !== requestHash) {
            throw new common_1.ConflictException('Lệnh bị từ chối: Cùng idempotency key nhưng nội dung payload khác với lần gửi trước (CONFLICT_PAYLOAD_MISMATCH)');
        }
        if (existing.status === 'COMPLETED' && existing.result) {
            this.logger.log(`Idempotency hit: Command ${commandType} (${idempotencyKey}) trả về kết quả đã xử lý.`);
            return { isProcessed: true, result: existing.result };
        }
        const leaseExpired = existing.status === 'PROCESSING' &&
            existing.updatedAt instanceof Date &&
            existing.updatedAt.getTime() < Date.now() - PROCESSING_LEASE_MS;
        if (existing.status === 'FAILED' || leaseExpired) {
            const claimed = await this.prisma.processedCommand.updateMany({
                where: {
                    id: existing.id,
                    status: existing.status,
                    ...(existing.updatedAt ? { updatedAt: existing.updatedAt } : {}),
                },
                data: {
                    status: 'PROCESSING',
                    requestHash,
                    result: client_1.Prisma.JsonNull,
                },
            });
            if (claimed.count === 1) {
                return { isProcessed: false, commandRecordId: existing.id };
            }
        }
        throw new common_1.ConflictException('Lệnh đang trong quá trình xử lý, vui lòng không gửi lặp lại.');
    }
    async completeCommand(commandRecordId, result, tx) {
        const client = tx || this.prisma;
        await client.processedCommand.update({
            where: { id: commandRecordId },
            data: {
                status: 'COMPLETED',
                result: result ?? {},
            },
        });
    }
    async failCommand(commandRecordId, errorReason) {
        await this.prisma.processedCommand.update({
            where: { id: commandRecordId },
            data: {
                status: 'FAILED',
                result: { error: errorReason },
            },
        });
    }
};
exports.IdempotencyService = IdempotencyService;
exports.IdempotencyService = IdempotencyService = IdempotencyService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], IdempotencyService);
//# sourceMappingURL=idempotency.service.js.map