"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const validation_errors_1 = require("./orders/validation-errors");
const core_1 = require("@nestjs/core");
const app_module_1 = require("./app.module");
const common_1 = require("@nestjs/common");
const correlation_id_interceptor_1 = require("./common/interceptors/correlation-id.interceptor");
const bigint_serialization_interceptor_1 = require("./common/interceptors/bigint-serialization.interceptor");
const configured_io_adapter_1 = require("./events/configured-io.adapter");
async function bootstrap() {
    const logger = new common_1.Logger('TMS_Bootstrap');
    const app = await core_1.NestFactory.create(app_module_1.AppModule);
    if (!process.env.MAPBOX_ACCESS_TOKEN) {
        logger.warn('Chưa cấu hình MAPBOX_ACCESS_TOKEN; các tính năng Mapbox sẽ không khả dụng.');
    }
    const rawOrigins = process.env.CORS_ORIGIN ?? process.env.WEB_ORIGIN ?? '';
    const allowedOrigins = rawOrigins
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);
    if (allowedOrigins.length === 0) {
        throw new Error('Thiếu cấu hình CORS_ORIGIN (hoặc WEB_ORIGIN) hợp lệ khi khởi động.');
    }
    app.useWebSocketAdapter(new configured_io_adapter_1.ConfiguredIoAdapter(app, allowedOrigins));
    app.enableCors({
        origin: allowedOrigins,
        methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
        credentials: false,
    });
    app.useGlobalInterceptors(new correlation_id_interceptor_1.CorrelationIdInterceptor(), new bigint_serialization_interceptor_1.BigIntSerializationInterceptor());
    app.useGlobalPipes(new common_1.ValidationPipe({
        whitelist: true,
        exceptionFactory: validation_errors_1.validationException,
        transform: true,
        forbidNonWhitelisted: true,
    }));
    const port = process.env.PORT || 4000;
    await app.listen(port);
    logger.log(`Logistics TMS Backend API đang chạy tại: http://localhost:${port}`);
}
bootstrap();
//# sourceMappingURL=main.js.map