import { DERIVED_SEARCH_BUDGET_RATIO, deriveSearchBudgetSeconds } from '../settings/settings.types';
export declare const MAX_SEARCH_BUDGET_SECONDS = 3600;
export { DERIVED_SEARCH_BUDGET_RATIO, deriveSearchBudgetSeconds };
export interface OptimizationBudgetInput {
    orderCount: number;
    itemCount: number;
    physicalVehicleCount: number;
    virtualVehicleCount: number;
    maxTimeSeconds: number;
    requestedSearchBudgetSeconds?: number | null;
}
export interface ResolvedOptimizationBudget {
    adaptiveBudgetSeconds: number;
    searchTimeSeconds: number | undefined;
    estimatedSolverSeconds: number;
    canRetryOnRemainingBudget: boolean;
}
export declare function estimateAdaptiveSearchBudgetSeconds(params: Omit<OptimizationBudgetInput, 'requestedSearchBudgetSeconds'>): number;
export declare function resolveAutomaticOptimizationBudget(input: OptimizationBudgetInput): ResolvedOptimizationBudget;
