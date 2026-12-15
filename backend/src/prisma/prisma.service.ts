import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

const RETRYABLE_READ_ACTIONS = new Set<Prisma.PrismaAction>([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);
// P2024 already waited for a pool slot. Rejoining the same queue increases contention.
const TRANSIENT_DB_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017']);
const TRANSIENT_DB_PATTERN =
  /Server has closed the connection|ConnectionReset|ECONNRESET|ETIMEDOUT|Can't reach database server/i;
const RETRY_DELAYS_MS = [200, 500];

export const READ_REPEATABLE_TX_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  maxWait: 10_000,
  timeout: 20_000,
} as const;

export function isTransientDbError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && TRANSIENT_DB_CODES.has(code)) return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && TRANSIENT_DB_PATTERN.test(message);
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super();
    this.$use(async (params, next) => {
      // Chỉ retry các thao tác đọc ngoài transaction mở để tránh lặp lại side effect ghi dữ liệu.
      const canRetry =
        !params.runInTransaction && RETRYABLE_READ_ACTIONS.has(params.action);
      if (!canRetry) {
        return next(params);
      }

      for (let attempt = 0; ; attempt++) {
        try {
          return await next(params);
        } catch (error) {
          if (attempt >= RETRY_DELAYS_MS.length || !isTransientDbError(error)) {
            throw error;
          }
          const delayMs = RETRY_DELAYS_MS[attempt];
          this.logger.warn(
            `Mất kết nối DB tạm thời ở ${params.model ?? 'query'}.${params.action}, thử lại sau ${delayMs}ms (lần ${attempt + 1}/${RETRY_DELAYS_MS.length})`,
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
