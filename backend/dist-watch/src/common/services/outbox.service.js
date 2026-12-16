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
var OutboxService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.OutboxService = void 0;
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../../prisma/prisma.service");
const crypto_1 = require("crypto");
let OutboxService = OutboxService_1 = class OutboxService {
    constructor(prisma) {
        this.prisma = prisma;
        this.logger = new common_1.Logger(OutboxService_1.name);
    }
    async enqueue(params, tx) {
        const client = tx || this.prisma;
        const eventId = (0, crypto_1.randomUUID)();
        await client.outboxEvent.create({
            data: {
                eventId,
                aggregateType: params.aggregateType,
                aggregateId: params.aggregateId,
                aggregateVersion: params.aggregateVersion || 1,
                eventType: params.eventType,
                payload: params.payload,
            },
        });
        this.logger.debug(`Đã xếp hàng outbox event ${params.eventType} cho ${params.aggregateType}:${params.aggregateId}`);
    }
    async listFailures(page, limit) {
        const where = {
            publishedAt: null,
            OR: [{ deadLetteredAt: { not: null } }, { lastError: { not: null } }],
        };
        const [data, total] = await this.prisma.$transaction([
            this.prisma.outboxEvent.findMany({
                where,
                select: {
                    id: true,
                    eventId: true,
                    aggregateType: true,
                    aggregateId: true,
                    aggregateVersion: true,
                    eventType: true,
                    attempts: true,
                    lastError: true,
                    nextAttemptAt: true,
                    deadLetteredAt: true,
                    createdAt: true,
                },
                orderBy: { createdAt: 'asc' },
                skip: (page - 1) * limit,
                take: limit,
            }),
            this.prisma.outboxEvent.count({ where }),
        ]);
        return { data, page, limit, total };
    }
    async retryDeadLetter(id, actorUserId) {
        const event = await this.prisma.outboxEvent.findUnique({
            where: { id },
            select: { id: true, eventId: true, eventType: true, publishedAt: true, deadLetteredAt: true },
        });
        if (!event)
            throw new common_1.NotFoundException('Không tìm thấy outbox event');
        if (event.publishedAt)
            throw new common_1.ConflictException('Event đã được publish');
        if (!event.deadLetteredAt)
            throw new common_1.ConflictException('Event chưa ở dead-letter');
        await this.prisma.$transaction(async (tx) => {
            const updated = await tx.outboxEvent.updateMany({
                where: { id, publishedAt: null, deadLetteredAt: { not: null } },
                data: {
                    attempts: 0,
                    lastError: null,
                    lockedAt: null,
                    lockedBy: null,
                    nextAttemptAt: new Date(),
                    deadLetteredAt: null,
                },
            });
            if (updated.count !== 1)
                throw new common_1.ConflictException('Event đã thay đổi, hãy tải lại');
            await tx.auditLog.create({
                data: {
                    entityType: 'OutboxEvent',
                    entityId: id,
                    action: 'RETRY_DEAD_LETTER',
                    performedBy: actorUserId,
                    actorUserId,
                    changeSummary: { eventId: event.eventId, eventType: event.eventType },
                },
            });
        });
        return { id, eventId: event.eventId, status: 'RETRY_SCHEDULED' };
    }
};
exports.OutboxService = OutboxService;
exports.OutboxService = OutboxService = OutboxService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], OutboxService);
//# sourceMappingURL=outbox.service.js.map