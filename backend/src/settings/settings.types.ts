import { LateDeliveryPenaltyMode, StackingOwnerMode } from '@prisma/client';

export type SettingSource = 'COMPANY' | 'BRANCH';

export interface StackingSettings {
  enabled: boolean;
  ownerMode: StackingOwnerMode;
  maxTiers: number;
  liftClearanceMm: number;
  maxTopLoadPercent: number;
}

export type OptimizationPlanningMode = 'ECONOMY' | 'BALANCED';
export type OptimizationStopMode = 'CONVERGENCE' | 'FIXED_CEILING';

export interface OptimizationSettings {
  stopMode: OptimizationStopMode;
  earlyStopPatience: number;
  convergencePatienceSeconds?: number | null;
  defaultSearchBudgetSeconds: number;
  maxTimeSeconds: number;
  hybridSeedCount: number;
  planningMode: OptimizationPlanningMode;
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

export const MAX_OPTIMIZATION_CEILING_SECONDS = 3600;
export const DEFAULT_CONVERGENCE_PATIENCE = 3;
export const DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS = MAX_OPTIMIZATION_CEILING_SECONDS;
export const DERIVED_SEARCH_BUDGET_RATIO = 0.63;
export const DEFAULT_UNASSIGNED_ORDER_PENALTY_VND = 1_000_000_000;
export const DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM = 500;
export const DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM = 0.00001;

export function resolveLatePenaltyModeFromVnd(value: number): LateDeliveryPenaltyMode {
  return value > 0 ? LateDeliveryPenaltyMode.FIXED_PER_DAY : LateDeliveryPenaltyMode.NONE;
}

export function deriveSearchBudgetSeconds(maxTimeSeconds: number): number {
  const callerCap = Math.max(
    1,
    Math.min(Math.trunc(maxTimeSeconds), MAX_OPTIMIZATION_CEILING_SECONDS),
  );
  return Math.max(
    1,
    Math.min(callerCap, Math.round(callerCap * DERIVED_SEARCH_BUDGET_RATIO)),
  );
}

export const COMPANY_SETTING_DEFAULTS: {
  stacking: StackingSettings;
  optimization: OptimizationSettings;
  costPenalty: CostPenaltySettings;
} = {
  stacking: {
    enabled: true,
    ownerMode: StackingOwnerMode.ANY_CUSTOMER,
    maxTiers: 3,
    liftClearanceMm: 50,
    maxTopLoadPercent: 30,
  },
  optimization: {
    stopMode: 'CONVERGENCE',
    earlyStopPatience: DEFAULT_CONVERGENCE_PATIENCE,
    convergencePatienceSeconds: null,
    defaultSearchBudgetSeconds: 0,
    maxTimeSeconds: DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS,
    hybridSeedCount: 0,
    planningMode: 'ECONOMY',
    dispatchPreparationMinutes: 20,
    enforceWeightBalance: false,
    maxLateralImbalancePercent: null,
    maxLongitudinalImbalancePercent: null,
  },
  costPenalty: {
    fuelPricePerLiter: 23_500,
    monthlyWorkingMinutes: 10_560,
    workStartTime: '08:00',
    workEndTime: '17:00',
    deliveryGraceDays: 3,
    lateDeliveryPenaltyValue: 200_000,
  },
};
