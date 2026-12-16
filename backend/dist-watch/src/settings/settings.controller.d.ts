import { AuthRequest } from '../auth/access';
import { ResetBranchOverridesDto, SettingAuditLogsQueryDto, UpdateBranchSettingsDto, UpdateCompanySettingsDto } from './dto/settings.dto';
import { SettingsService } from './settings.service';
export declare class SettingsController {
    private readonly settingsService;
    constructor(settingsService: SettingsService);
    getCompanySettings(req: AuthRequest): Promise<import("./settings.types").ScopedSettingsResponse>;
    updateCompanySettings(dto: UpdateCompanySettingsDto, req: AuthRequest): Promise<import("./settings.types").ScopedSettingsResponse>;
    getEffectiveSettings(req: AuthRequest, branchId?: string): Promise<import("./settings.types").EffectiveSettings>;
    getAuditLogs(query: SettingAuditLogsQueryDto, req: AuthRequest): Promise<{
        items: {
            id: string;
            entityId: string;
            action: string;
            performedBy: string;
            actorFullName: string | null;
            timestamp: string;
            details: Record<string, unknown> | null;
            changeSummary: string | number | boolean | import("@prisma/client/runtime/library").JsonObject | import("@prisma/client/runtime/library").JsonArray | null;
        }[];
        total: number;
        page: number;
        pageSize: number;
    }>;
    getBranchSettings(branchId: string, req: AuthRequest): Promise<import("./settings.types").ScopedSettingsResponse>;
    updateBranchSettings(branchId: string, dto: UpdateBranchSettingsDto, req: AuthRequest): Promise<import("./settings.types").ScopedSettingsResponse>;
    resetBranchOverrides(branchId: string, dto: ResetBranchOverridesDto, req: AuthRequest): Promise<import("./settings.types").ScopedSettingsResponse>;
}
