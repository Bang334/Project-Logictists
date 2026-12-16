import { PrismaService } from '../../prisma/prisma.service';
export interface CreateAuditLogParams {
    entityType: string;
    entityId: string;
    action: string;
    performedBy: string;
    actorUserId?: string | null;
    correlationId?: string | null;
    details?: Record<string, any>;
    changeSummary?: Record<string, any>;
}
export declare class AuditLogService {
    private readonly prisma;
    private readonly logger;
    constructor(prisma: PrismaService);
    log(params: CreateAuditLogParams): Promise<void>;
}
