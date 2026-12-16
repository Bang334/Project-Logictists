"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CommonModule = void 0;
const common_1 = require("@nestjs/common");
const idempotency_service_1 = require("./services/idempotency.service");
const audit_log_service_1 = require("./services/audit-log.service");
const outbox_service_1 = require("./services/outbox.service");
const storage_service_1 = require("./services/storage.service");
const health_controller_1 = require("./health/health.controller");
const prisma_module_1 = require("../prisma/prisma.module");
const events_module_1 = require("../events/events.module");
const outbox_event_publisher_1 = require("./services/outbox-event.publisher");
const outbox_worker_service_1 = require("./services/outbox-worker.service");
const outbox_admin_controller_1 = require("./outbox-admin.controller");
const files_controller_1 = require("./files.controller");
const cloudinary_service_1 = require("./services/cloudinary.service");
const bullmq_1 = require("@nestjs/bullmq");
const config_1 = require("@nestjs/config");
function redisConnection(urlValue) {
    const url = new URL(urlValue || 'redis://127.0.0.1:6379');
    return {
        host: url.hostname,
        port: Number(url.port || 6379),
        username: url.username || undefined,
        password: url.password || undefined,
        db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
        ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    };
}
let CommonModule = class CommonModule {
};
exports.CommonModule = CommonModule;
exports.CommonModule = CommonModule = __decorate([
    (0, common_1.Global)(),
    (0, common_1.Module)({
        imports: [
            prisma_module_1.PrismaModule,
            events_module_1.EventsModule,
            bullmq_1.BullModule.registerQueueAsync({
                name: 'optimization',
                imports: [config_1.ConfigModule],
                inject: [config_1.ConfigService],
                useFactory: (config) => ({
                    connection: redisConnection(config.get('REDIS_URL')),
                }),
            }),
        ],
        controllers: [health_controller_1.HealthController, outbox_admin_controller_1.OutboxAdminController, files_controller_1.FilesController],
        providers: [
            idempotency_service_1.IdempotencyService,
            audit_log_service_1.AuditLogService,
            outbox_service_1.OutboxService,
            storage_service_1.StorageService,
            cloudinary_service_1.CloudinaryService,
            outbox_event_publisher_1.OutboxEventPublisher,
            outbox_worker_service_1.OutboxWorkerService,
        ],
        exports: [
            bullmq_1.BullModule,
            idempotency_service_1.IdempotencyService,
            audit_log_service_1.AuditLogService,
            outbox_service_1.OutboxService,
            storage_service_1.StorageService,
            cloudinary_service_1.CloudinaryService,
        ],
    })
], CommonModule);
//# sourceMappingURL=common.module.js.map