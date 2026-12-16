import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
export type IdempotencyCheckResult<T = any> = {
    isProcessed: true;
    result: T;
} | {
    isProcessed: false;
    commandRecordId: string;
};
export declare class IdempotencyService {
    private readonly prisma;
    private readonly logger;
    constructor(prisma: PrismaService);
    hashPayload(payload: any): string;
    checkOrStartCommand<T = any>(actorUserId: string, commandType: string, idempotencyKey: string, payload: any): Promise<IdempotencyCheckResult<T>>;
    private resolveExistingCommand;
    completeCommand(commandRecordId: string, result: any, tx?: Prisma.TransactionClient): Promise<void>;
    failCommand(commandRecordId: string, errorReason: string): Promise<void>;
}
