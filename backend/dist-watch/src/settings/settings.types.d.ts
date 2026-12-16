import { LateDeliveryPenaltyMode, StackingOwnerMode } from '@prisma/client';
export type SettingSource = 'COMPANY' | 'BRANCH';
export interface StackingSettings {
    enabled: boolean;
    ownerMode: StackingOwnerMode;
    maxTiers: number;
    liftClearanceMm: number;
    maxTopLoadPercent: number;
}
export interface OptimizationSettings {
    defaultSearchBudgetSeconds: number;
    maxTimeSeconds: number;
    hybridSeedCount: number;
    dispatchPreparationMinutes: number;
    enforceWeightBalance: boolean;
    maxLateralImbalancePercent: number | null;
    maxLongitudinalImbalancePercent: number | null;
}
export interface CostPenaltySettings {
    fuelPricePerLiter: number;
    monthlyWorkingMinutes: number;
    workStartTime: string;
    workEndTime: string;
    deliveryGraceDays: number;
    lateDeliveryPenaltyValue: number;
}
export interface EffectiveSettings {
    scopeType: SettingSource;
    branchId: string | null;
    branchCode: string | null;
    branchName: string | null;
    companyVersion: number;
    branchVersion: number;
    policyVersion: string;
    updatedAt: string;
    overrides: {
        stacking: boolean;
        optimization: boolean;
        costPenalty: boolean;
    };
    sources: {
        stacking: SettingSource;
        optimization: SettingSource;
        costPenalty: SettingSource;
    };
    stacking: StackingSettings;
    optimization: OptimizationSettings;
    costPenalty: CostPenaltySettings;
}
export interface ScopedSettingsResponse {
    company: {
        version: number;
        updatedAt: string | null;
        stacking: StackingSettings;
        optimization: OptimizationSettings;
        costPenalty: CostPenaltySettings;
    };
    branch: {
        branchId: string;
        branchCode: string;
        branchName: string;
        version: number;
        updatedAt: string | null;
        overrides: {
            stacking: boolean;
            optimization: boolean;
            costPenalty: boolean;
        };
        stacking: Partial<StackingSettings>;
        optimization: Partial<OptimizationSettings>;
        costPenalty: Partial<CostPenaltySettings>;
    } | null;
    effective: EffectiveSettings;
}
export interface ResolvedStackingPolicy {
    max_tiers: number;
    lift_clearance_cm: number;
    owner_mode: 'SAME_CUSTOMER' | 'ANY_CUSTOMER';
    max_top_load_percent: number;
}
export declare const MAX_OPTIMIZATION_CEILING_SECONDS = 3600;
export declare const DERIVED_SEARCH_BUDGET_RATIO = 0.63;
export declare const DEFAULT_UNASSIGNED_ORDER_PENALTY_VND = 1000000000;
export declare const DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM = 500;
export declare const DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM = 0.00001;
export declare function resolveLatePenaltyModeFromVnd(value: number): LateDeliveryPenaltyMode;
export declare function deriveSearchBudgetSeconds(maxTimeSeconds: number): number;
export declare const COMPANY_SETTING_DEFAULTS: {
    stacking: StackingSettings;
    optimization: OptimizationSettings;
    costPenalty: CostPenaltySettings;
};
