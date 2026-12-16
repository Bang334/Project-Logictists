import { LateDeliveryPenaltyMode, Prisma, SystemSetting } from '@prisma/client';
import { CostPenaltySettings, EffectiveSettings, OptimizationSettings, ResolvedStackingPolicy, ScopedSettingsResponse, StackingSettings } from './settings.types';
export declare function parseTimeToMinutes(hhmm: string): number;
export declare function extractFixedLatePenaltyVnd(mode: LateDeliveryPenaltyMode | null | undefined, value: unknown, fallback: number): number;
export declare function extractCompanySettingValues(companyRow: SystemSetting | null): {
    version: number;
    updatedAt: string | null;
    stacking: StackingSettings;
    optimization: OptimizationSettings;
    costPenalty: CostPenaltySettings;
};
export declare function buildCompanyEffective(companyRow: SystemSetting | null): EffectiveSettings;
export declare function buildBranchScopedResponse(companyRow: SystemSetting | null, branchRow: SystemSetting | null, branch: {
    id: string;
    code: string;
    name: string;
}): ScopedSettingsResponse;
export declare function assertSettingsInvariants(params: {
    optimization: OptimizationSettings;
    costPenalty: CostPenaltySettings;
}): void;
export declare function toResolvedStackingPolicy(stacking: StackingSettings): ResolvedStackingPolicy | undefined;
export declare function computeSettingsDiff(before: Record<string, unknown>, after: Record<string, unknown>, prefix?: string): Record<string, {
    from: unknown;
    to: unknown;
}>;
export declare function isPrismaUniqueViolation(error: unknown): boolean;
export declare function buildCompanySeedCreateData(actorUserId?: string | null): Prisma.SystemSettingUncheckedCreateInput;
