import { validationException } from './orders/validation-errors';
import { NestFactory } from '@nestjs/core';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { ValidationPipe, Logger } from '@nestjs/common';
import { CorrelationIdInterceptor } from './common/interceptors/correlation-id.interceptor';
import { BigIntSerializationInterceptor } from './common/interceptors/bigint-serialization.interceptor';
import { ConfiguredIoAdapter } from './events/configured-io.adapter';

async function bootstrap() {
  const logger = new Logger('TMS_Bootstrap');
  const app = await NestFactory.create(AppModule);
  app.use(json({ limit: '15mb' }));
  app.use(urlencoded({ extended: true, limit: '15mb' }));

  if (!process.env.VALHALLA_URL?.trim() && !process.env.MAPBOX_ACCESS_TOKEN) {
    logger.warn('Chưa cấu hình VALHALLA_URL hoặc MAPBOX_ACCESS_TOKEN; tính năng tính tuyến/ma trận đường bộ sẽ không khả dụng.');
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
