import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { AuthService } from '../auth/auth.service';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + stableJson(v)).join(',') + '}';
  return JSON.stringify(value);
}
export function hubJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item));
}

@Injectable()
export class HubCommandService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService) {}

  async run(user: Principal, kind: string, key: string | undefined, payload: unknown,
    authorize: (tx: Prisma.TransactionClient, current: Principal) => Promise<void>,
    write: (tx: Prisma.TransactionClient, commandId: string, current: Principal) => Promise<Prisma.InputJsonValue>) {
    if (!key || !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Cần Idempotency-Key từ 16 đến 100 ký tự.' });
    const hash = createHash('sha256').update(stableJson(payload)).digest('hex');
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM users WHERE id=${user.id} FOR SHARE`;
        const current = { ...await this.auth.authenticatePayload({ sub: user.id, sid: user.sessionId }, tx), selectedBranchId: user.selectedBranchId };
        await authorize(tx, current);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(4270,hashtext(${user.id + ':' + kind + ':' + key}))`;
        const identity = { actorUserId: user.id, commandType: kind, idempotencyKey: key };
        const prior = await tx.processedCommand.findUnique({ where: { actorUserId_commandType_idempotencyKey: identity } });
        if (prior) {
          if (prior.requestHash !== hash) throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT', message: 'Khóa đã dùng với nội dung khác.' });
          if (prior.status !== 'COMPLETED' || prior.result === null) throw new ConflictException({ code: 'COMMAND_IN_PROGRESS', message: 'Lệnh chưa hoàn tất.' });
          return prior.result;
        }
        const commandId = randomUUID();
        await tx.processedCommand.create({ data: { id: commandId, ...identity, requestHash: hash, status: 'PROCESSING' } });
        const result = await write(tx, commandId, current);
        await tx.processedCommand.update({ where: { id: commandId }, data: { status: 'COMPLETED', result } });
        return result;
      }, { timeout: 20000, maxWait: 10000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientUnknownRequestError && /\bHUB_[A-Z_]+\b/.test(error.message)) {
        throw new ConflictException({ code: 'HUB_DATA_CONFLICT', message: 'Dữ liệu vi phạm ràng buộc liên kho. Tải lại đơn, kiện hoặc phiếu để đối chiếu.' });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && (['P2002', 'P2034', 'P2003', 'P2004'].includes(error.code)
        || (error.code === 'P2010' && /^(23|40)/.test(String(error.meta?.code ?? ''))))) {
        throw new ConflictException({ code: 'HUB_CONCURRENT_CHANGE', message: 'Dữ liệu đã thay đổi đồng thời. Tải lại và thử lại với cùng khóa yêu cầu.' });
      }
      throw error;
    }
  }
}
