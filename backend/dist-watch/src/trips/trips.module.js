"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TripsModule = void 0;
const common_1 = require("@nestjs/common");
const trips_service_1 = require("./trips.service");
const trips_controller_1 = require("./trips.controller");
const mapbox_module_1 = require("../mapbox/mapbox.module");
const settings_module_1 = require("../settings/settings.module");
const zones_module_1 = require("../zones/zones.module");
const bullmq_1 = require("@nestjs/bullmq");
const config_1 = require("@nestjs/config");
const optimization_jobs_service_1 = require("./optimization-jobs.service");
const optimization_job_control_service_1 = require("./optimization-job-control.service");
const optimization_processor_1 = require("./optimization.processor");
const optimization_recovery_service_1 = require("./optimization-recovery.service");
const optimization_job_metrics_service_1 = require("./optimization-job-metrics.service");
const optimization_job_metrics_controller_1 = require("./optimization-job-metrics.controller");
function redisConnection(urlValue) {
    const url = new URL(urlValue || 'redis://127.0.0.1:6379');
    if (!['redis:', 'rediss:'].includes(url.protocol)) {
        throw new Error('REDIS_URL phải dùng giao thức redis:// hoặc rediss://');
    }
    return {
        host: url.hostname,
        port: Number(url.port || 6379),
        username: url.username || undefined,
        password: url.password || undefined,
        db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
        ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    };
}
let TripsModule = class TripsModule {
};
exports.TripsModule = TripsModule;
exports.TripsModule = TripsModule = __decorate([
    (0, common_1.Module)({
        imports: [
            mapbox_module_1.MapboxModule,
            settings_module_1.SettingsModule,
            zones_module_1.ZonesModule,
            bullmq_1.BullModule.registerQueueAsync({
                name: optimization_jobs_service_1.OPTIMIZATION_QUEUE,
                imports: [config_1.ConfigModule],
                inject: [config_1.ConfigService],
                useFactory: (config) => ({
                    connection: redisConnection(config.get('REDIS_URL')),
                }),
            }),
        ],
        providers: [
            trips_service_1.TripsService,
            optimization_job_control_service_1.OptimizationJobControlService,
            optimization_jobs_service_1.OptimizationJobsService,
            optimization_processor_1.OptimizationProcessor,
            optimization_recovery_service_1.OptimizationRecoveryService,
            optimization_job_metrics_service_1.OptimizationJobMetricsService,
        ],
        controllers: [trips_controller_1.TripsController, optimization_job_metrics_controller_1.OptimizationJobMetricsController],
        exports: [trips_service_1.TripsService, optimization_jobs_service_1.OptimizationJobsService],
    })
], TripsModule);
//# sourceMappingURL=trips.module.js.map