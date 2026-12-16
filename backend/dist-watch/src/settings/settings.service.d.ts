import { LateDeliveryPenaltyMode, Prisma, StackingOwnerMode } from '@prisma/client';
import { Principal } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { ResetBranchOverridesDto, SettingAuditLogsQueryDto, UpdateBranchSettingsDto, UpdateCompanySettingsDto } from './dto/settings.dto';
import { EffectiveSettings, ResolvedStackingPolicy, ScopedSettingsResponse } from './settings.types';
type PrismaDbClient = PrismaService | Prisma.TransactionClient;
export interface BranchCostSyncInput {
    fuelPricePerLiter: unknown;
    monthlyWorkingMinutes: number;
    workStartTime: string;
    workEndTime: string;
    deliveryGraceDays: number;
    lateDeliveryPenaltyMode: LateDeliveryPenaltyMode;
    lateDeliveryPenaltyValue: unknown;
}
export declare class SettingsService {
    private readonly prisma;
    constructor(prisma: PrismaService);
    getCompanyScoped(user: Principal): Promise<ScopedSettingsResponse>;
    getBranchScoped(branchId: string, user: Principal): Promise<ScopedSettingsResponse>;
    getEffectiveForUser(user: Principal, branchId?: string): Promise<EffectiveSettings>;
    resolveEffectiveSettings(branchId?: string | null, db?: PrismaDbClient): Promise<EffectiveSettings>;
    resolveStackingPolicy(branchId?: string | null, db?: PrismaDbClient): Promise<{
        enabled: boolean;
        policy: ResolvedStackingPolicy | undefined;
        ownerMode: StackingOwnerMode;
        maxTiers: number;
        liftClearanceMm: number;
        maxTopLoadPercent: number;
        policyVersion: string;
    }>;
    updateCompanySettings(dto: UpdateCompanySettingsDto, user: Principal): Promise<ScopedSettingsResponse>;
    updateBranchSettings(branchId: string, dto: UpdateBranchSettingsDto, user: Principal): Promise<ScopedSettingsResponse>;
    resetBranchOverrides(branchId: string, dto: ResetBranchOverridesDto, user: Principal): Promise<ScopedSettingsResponse>;
    syncBranchCostOverrideFromBranchUpdate(tx: Prisma.TransactionClient, branchId: string, branchData: BranchCostSyncInput, actor: Pick<Principal, 'id' | 'username'>): Promise<void>;
    getAuditLogs(user: Principal, query: SettingAuditLogsQueryDto): Promise<{
        items: {
            id: string;
            entityId: string;
            action: string;
            performedBy: string;
            actorFullName: string | null;
            timestamp: string;
            details: Record<string, unknown> | null;
            changeSummary: string | number | boolean | Prisma.JsonObject | Prisma.JsonArray | null;
        }[];
        total: number;
        page: number;
        pageSize: number;
    }>;
    private syncNonOverriddenBranchesCost;
}
export {};
