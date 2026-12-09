import { Module } from '@nestjs/common';
import { AuditModule } from './audit-logs/audit.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { MonitoringModule } from './trip-monitoring/monitoring.module';
import { FleetModule } from './fleet/fleet.module';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { BranchesModule } from './branches/branches.module';
import { VehiclesModule } from './vehicles/vehicles.module';
import { DriversModule } from './drivers/drivers.module';
import { CustomersModule } from './customers/customers.module';
import { OrdersModule } from './orders/orders.module';
import { TripsModule } from './trips/trips.module';
import { MapboxModule } from './mapbox/mapbox.module';
import { EventsModule } from './events/events.module';
import { UsersModule } from './users/users.module';

import { CommonModule } from './common/common.module';
import { LocationsModule } from './locations/locations.module';
import { SettingsModule } from './settings/settings.module';
import { ZonesModule } from './zones/zones.module';
import { HubModule } from './hub/hub.module';
import { HubDriverModule } from './hub-driver/driver.module';

@Module({
  imports: [
    AuditModule,
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (config: Record<string, unknown>) => {
        config.CORS_ORIGIN = config.CORS_ORIGIN || config.WEB_ORIGIN;
        const required = [
          'DATABASE_URL',
          'JWT_SECRET',
          'CORS_ORIGIN',
        ];
        const missing = required.filter(
          (key) => typeof config[key] !== 'string' || !(config[key] as string).trim(),
        );
        if (missing.length > 0) {
          throw new Error(`Thiếu biến môi trường bắt buộc: ${missing.join(', ')}`);
        }
        if (
          config.NODE_ENV === 'production' &&
          (typeof config.REDIS_URL !== 'string' || !config.REDIS_URL.trim())
        ) {
          throw new Error('Thiếu biến môi trường bắt buộc: REDIS_URL');
        }
        if (typeof config.REDIS_URL === 'string') {
          const redisUrl = new URL(config.REDIS_URL);
          if (!['redis:', 'rediss:'].includes(redisUrl.protocol)) {
            throw new Error('REDIS_URL phải dùng redis:// hoặc rediss://');
          }
        }
        if ((config.JWT_SECRET as string).length < 32) {
          throw new Error('JWT_SECRET phải có ít nhất 32 ký tự');
        }
        if (
          typeof config.STORAGE_SIGNING_SECRET === 'string' &&
          config.STORAGE_SIGNING_SECRET.length < 32
        ) {
          throw new Error('STORAGE_SIGNING_SECRET phải có ít nhất 32 ký tự');
        }
        if ((config.CORS_ORIGIN as string).trim() === '*') {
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
    PrismaModule,
    CommonModule,
    LocationsModule,
    MapboxModule,
    EventsModule,
    AuthModule,
    UsersModule,
    BranchesModule,
    SettingsModule,
    ZonesModule,
    VehiclesModule,
    FleetModule,
    DriversModule,
    CustomersModule,
    OrdersModule,
    HubModule,
    HubDriverModule,
    TripsModule,
    MonitoringModule,
    DashboardModule,
  ],
})
export class AppModule {}
