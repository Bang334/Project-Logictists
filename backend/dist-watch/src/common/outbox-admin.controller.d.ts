import { AuthenticatedUser } from '../auth/branch-scope';
import { QueryOutboxFailuresDto } from './dto/query-outbox.dto';
import { OutboxService } from './services/outbox.service';
export declare class OutboxAdminController {
    private readonly outboxService;
    constructor(outboxService: OutboxService);
    listFailures(query: QueryOutboxFailuresDto): Promise<{
        data: {
            id: string;
            createdAt: Date;
            eventType: string;
            eventId: string;
            aggregateType: string;
            aggregateId: string;
            aggregateVersion: number;
            attempts: number;
            lastError: string | null;
            nextAttemptAt: Date | null;
            deadLetteredAt: Date | null;
        }[];
        page: number;
        limit: number;
        total: number;
    }>;
    retry(id: string, req: {
        user: AuthenticatedUser;
    }): Promise<{
        id: string;
        eventId: string;
        status: string;
    }>;
}
