"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppModule = void 0;
const common_1 = require("@nestjs/common");
const driver_mobile_module_1 = require("./driver-mobile/driver-mobile.module");
const config_1 = require("@nestjs/config");
const prisma_module_1 = require("./prisma/prisma.module");
const auth_module_1 = require("./auth/auth.module");
const branches_module_1 = require("./branches/branches.module");
const vehicles_module_1 = require("./vehicles/vehicles.module");
const drivers_module_1 = require("./drivers/drivers.module");
const customers_module_1 = require("./customers/customers.module");
const orders_module_1 = require("./orders/orders.module");
const trips_module_1 = require("./trips/trips.module");
const mapbox_module_1 = require("./mapbox/mapbox.module");
const events_module_1 = require("./events/events.module");
const users_module_1 = require("./users/users.module");
const common_module_1 = require("./common/common.module");
const locations_module_1 = require("./locations/locations.module");
const settings_module_1 = require("./settings/settings.module");
const zones_module_1 = require("./zones/zones.module");
let AppModule = class AppModule {
};
exports.AppModule = AppModule;
exports.AppModule = AppModule = __decorate([
    (0, common_1.Module)({
        imports: [
            config_1.ConfigModule.forRoot({
                isGlobal: true,
                validate: (config) => {
                    config.CORS_ORIGIN = config.CORS_ORIGIN || config.WEB_ORIGIN;
                    const required = [
                        'DATABASE_URL',
                        'JWT_SECRET',
                        'CORS_ORIGIN',
                    ];
                    const missing = required.filter((key) => typeof config[key] !== 'string' || !config[key].trim());
                    if (missing.length > 0) {
                        throw new Error(`Thiếu biến môi trường bắt buộc: ${missing.join(', ')}`);
                    }
                    if (config.NODE_ENV === 'production' &&
                        (typeof config.REDIS_URL !== 'string' || !config.REDIS_URL.trim())) {
                        throw new Error('Thiếu biến môi trường bắt buộc: REDIS_URL');
                    }
                    if (typeof config.REDIS_URL === 'string') {
                        const redisUrl = new URL(config.REDIS_URL);
                        if (!['redis:', 'rediss:'].includes(redisUrl.protocol)) {
                            throw new Error('REDIS_URL phải dùng redis:// hoặc rediss://');
                        }
                    }
                    if (config.JWT_SECRET.length < 32) {
                        throw new Error('JWT_SECRET phải có ít nhất 32 ký tự');
                    }
                    if (typeof config.STORAGE_SIGNING_SECRET === 'string' &&
                        config.STORAGE_SIGNING_SECRET.length < 32) {
                        throw new Error('STORAGE_SIGNING_SECRET phải có ít nhất 32 ký tự');
                    }
                    if (config.CORS_ORIGIN.trim() === '*') {
                        throw new Error('CORS_ORIGIN không được là * khi API cho phép credentials');
                    }
                    for (const key of [
                        'OUTBOX_POLL_INTERVAL_MS',
                        'OUTBOX_BATCH_SIZE',
                        'OUTBOX_LEASE_MS',
                        'OUTBOX_MAX_ATTEMPTS',
                        'OUTBOX_RETRY_BASE_MS',
                        'STORAGE_MAX_FILE_BYTES',
                    ]) {
                        if (config[key] !== undefined && (!Number.isInteger(Number(config[key])) || Number(config[key]) <= 0)) {
                            throw new Error(`${key} phải là số nguyên dương`);
                        }
                    }
                    return config;
                },
            }),
            prisma_module_1.PrismaModule,
            driver_mobile_module_1.DriverMobileModule,
            common_module_1.CommonModule,
            locations_module_1.LocationsModule,
            mapbox_module_1.MapboxModule,
            events_module_1.EventsModule,
            auth_module_1.AuthModule,
            users_module_1.UsersModule,
            branches_module_1.BranchesModule,
            settings_module_1.SettingsModule,
            zones_module_1.ZonesModule,
            vehicles_module_1.VehiclesModule,
            drivers_module_1.DriversModule,
            customers_module_1.CustomersModule,
            orders_module_1.OrdersModule,
            trips_module_1.TripsModule,
        ],
    })
], AppModule);
//# sourceMappingURL=app.module.js.map