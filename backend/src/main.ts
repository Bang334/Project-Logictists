import { validationException } from './orders/validation-errors';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe, Logger } from '@nestjs/common';
import { CorrelationIdInterceptor } from './common/interceptors/correlation-id.interceptor';
import { BigIntSerializationInterceptor } from './common/interceptors/bigint-serialization.interceptor';
import { ConfiguredIoAdapter } from './events/configured-io.adapter';

async function bootstrap() {
  const logger = new Logger('TMS_Bootstrap');
  const app = await NestFactory.create(AppModule);

  if (process.env.TMS_ROUTING_PROVIDER?.trim().toUpperCase() !== 'VALHALLA' && !process.env.MAPBOX_ACCESS_TOKEN) {
    logger.warn('Chưa cấu hình MAPBOX_ACCESS_TOKEN; các tính năng Mapbox sẽ không khả dụng.');
  }

  // Bật CORS cho Web và Mobile
  const rawOrigins = process.env.CORS_ORIGIN ?? process.env.WEB_ORIGIN ?? '';
  const allowedOrigins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (allowedOrigins.length === 0) {
    throw new Error('Thiếu cấu hình CORS_ORIGIN (hoặc WEB_ORIGIN) hợp lệ khi khởi động.');
  }
  app.useWebSocketAdapter(new ConfiguredIoAdapter(app, allowedOrigins));
  app.enableCors({
    origin: allowedOrigins,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: false,
    exposedHeaders: [
      'X-Total-Count',
      'X-Total-Packages',
      'X-Total-Weight-Kg',
      'X-Total-Volume-M3',
    ],
  });

  // Gắn Correlation ID Interceptor tự động cho mọi request
  app.useGlobalInterceptors(
    new CorrelationIdInterceptor(),
    new BigIntSerializationInterceptor(),
  );

  // Global Exception Filter chuẩn hóa mã lỗi và chống lộ stack trace
  // AuthModule registers the structured API error filter, including field errors.

  // Global Validation Pipe cho Runtime Input
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      exceptionFactory: validationException,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const port = process.env.PORT || 4000;
  await app.listen(port);
  logger.log(`Logistics TMS Backend API đang chạy tại: http://localhost:${port}`);
}

bootstrap();
