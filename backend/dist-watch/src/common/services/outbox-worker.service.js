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
var OutboxWorkerService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.OutboxWorkerService = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const client_1 = require("@prisma/client");
const crypto_1 = require("crypto");
const prisma_service_1 = require("../../prisma/prisma.service");
const outbox_event_publisher_1 = require("./outbox-event.publisher");
let OutboxWorkerService = OutboxWorkerService_1 = class OutboxWorkerService {
    constructor(prisma, config, publisher) {
        this.prisma = prisma;
        this.config = config;
        this.publisher = publisher;
        this.logger = new common_1.Logger(OutboxWorkerService_1.name);
        this.workerId = `outbox-${process.pid}-${(0, crypto_1.randomUUID)()}`;
        this.processing = false;
    }
    onModuleInit() {
        if (this.config.get('OUTBOX_WORKER_ENABLED') === 'false')
            return;
        const pollMs = this.numberConfig('OUTBOX_POLL_INTERVAL_MS', 2000, 250);
        this.timer = setInterval(() => this.scheduleBatch(), pollMs);
        this.timer.unref();
        this.scheduleBatch();
    }
    onModuleDestroy() {
        if (this.timer)
            clearInterval(this.timer);
    }
    async processBatch() {
        if (this.processing)
            return 0;
        this.processing = true;
        try {
            const events = await this.claimBatch();
            for (const event of events)
                await this.processEvent(event);
            return events.length;
        }
        finally {
            this.processing = false;
        }
    }
    scheduleBatch() {
        void this.processBatch().catch((error) => {
            const code = error instanceof client_1.Prisma.PrismaClientKnownRequestError
                ? ` (${error.code})`
                : '';
            this.logger.error(`Outbox worker không thể claim/process batch${code}. Sẽ thử lại ở chu kỳ sau.`);
        });
    }
    async claimBatch() {
        const batchSize = this.numberConfig('OUTBOX_BATCH_SIZE', 25, 1);
        const leaseMs = this.numberConfig('OUTBOX_LEASE_MS', 60_000, 5000);
        const staleBefore = new Date(Date.now() - leaseMs);
        return this.prisma.$queryRaw `
      UPDATE "outbox_events"
      SET "lockedAt" = NOW(), "lockedBy" = ${this.workerId}
      WHERE "id" IN (
        SELECT "id"
        FROM "outbox_events"
        WHERE "publishedAt" IS NULL
          AND "deadLetteredAt" IS NULL
          AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())
          AND ("lockedAt" IS NULL OR "lockedAt" < ${staleBefore})
        ORDER BY "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${batchSize}
      )
      RETURNING *
    `;
    }
    async processEvent(event) {
        try {
            await this.publisher.publish(event);
            await this.prisma.outboxEvent.updateMany({
                where: { id: event.id, lockedBy: this.workerId, publishedAt: null },
                data: {
                    publishedAt: new Date(),
                    lockedAt: null,
                    lockedBy: null,
                    nextAttemptAt: null,
                    lastError: null,
                },
            });
        }
        catch (error) {
            const attempts = event.attempts + 1;
            const maxAttempts = this.numberConfig('OUTBOX_MAX_ATTEMPTS', 10, 1);
            const retryBaseMs = this.numberConfig('OUTBOX_RETRY_BASE_MS', 1000, 100);
            const retryDelayMs = Math.min(retryBaseMs * 2 ** Math.min(attempts - 1, 8), 300_000);
            const message = error instanceof Error ? error.message.slice(0, 1000) : 'Unknown publish error';
            await this.prisma.outboxEvent.updateMany({
                where: { id: event.id, lockedBy: this.workerId, publishedAt: null },
                data: {
                    attempts,
                    lastError: message,
                    lockedAt: null,
                    lockedBy: null,
                    nextAttemptAt: attempts >= maxAttempts ? null : new Date(Date.now() + retryDelayMs),
                    deadLetteredAt: attempts >= maxAttempts ? new Date() : null,
                },
            });
            this.logger.warn(`Outbox event ${event.eventId} publish failed (attempt ${attempts})`);
        }
    }
    numberConfig(key, fallback, minimum) {
        const raw = this.config.get(key);
        const value = raw === undefined ? fallback : Number(raw);
        if (!Number.isInteger(value) || value < minimum) {
            throw new Error(`${key} phải là số nguyên >= ${minimum}`);
        }
        return value;
    }
};
exports.OutboxWorkerService = OutboxWorkerService;
exports.OutboxWorkerService = OutboxWorkerService = OutboxWorkerService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        config_1.ConfigService,
        outbox_event_publisher_1.OutboxEventPublisher])
], OutboxWorkerService);
//# sourceMappingURL=outbox-worker.service.js.map