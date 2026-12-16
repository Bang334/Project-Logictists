import { StackingOwnerMode } from '@prisma/client';
export declare class StackingSettingsInputDto {
    enabled?: boolean;
    ownerMode?: StackingOwnerMode;
    maxTiers?: number;
    liftClearanceMm?: number;
    maxTopLoadPercent?: number;
}
export declare class OptimizationSettingsInputDto {
    defaultSearchBudgetSeconds?: number;
    maxTimeSeconds?: number;
    hybridSeedCount?: number;
    dispatchPreparationMinutes?: number;
    enforceWeightBalance?: boolean;
    maxLateralImbalancePercent?: number | null;
    maxLongitudinalImbalancePercent?: number | null;
}
export declare class CostPenaltySettingsInputDto {
    fuelPricePerLiter?: number;
    monthlyWorkingMinutes?: number;
    workStartTime?: string;
    workEndTime?: string;
    deliveryGraceDays?: number;
    lateDeliveryPenaltyValue?: number;
}
export declare class UpdateCompanySettingsDto {
    expectedVersion: number;
    stacking?: StackingSettingsInputDto;
    optimization?: OptimizationSettingsInputDto;
    costPenalty?: CostPenaltySettingsInputDto;
}
export declare class UpdateBranchSettingsDto {
    expectedVersion: number;
    overrideStacking?: boolean;
    stacking?: StackingSettingsInputDto;
    overrideOptimization?: boolean;
    optimization?: OptimizationSettingsInputDto;
    overrideCostPenalty?: boolean;
    costPenalty?: CostPenaltySettingsInputDto;
}
export type SettingsGroupKey = 'stacking' | 'optimization' | 'costPenalty';
export declare class ResetBranchOverridesDto {
    expectedVersion: number;
    groups?: SettingsGroupKey[];
}
export declare class SettingAuditLogsQueryDto {
    branchId?: string;
    page?: number;
    pageSize?: number;
}
