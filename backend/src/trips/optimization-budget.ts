import {
  DERIVED_SEARCH_BUDGET_RATIO,
  deriveSearchBudgetSeconds,
  MAX_OPTIMIZATION_CEILING_SECONDS,
} from '../settings/settings.types';

export const MAX_SEARCH_BUDGET_SECONDS = MAX_OPTIMIZATION_CEILING_SECONDS;
export { DERIVED_SEARCH_BUDGET_RATIO, deriveSearchBudgetSeconds };

export interface OptimizationBudgetInput {
  orderCount: number;
  itemCount: number;
  physicalVehicleCount: number;
  virtualVehicleCount: number;
  maxTimeSeconds: number;
  requestedSearchBudgetSeconds?: number | null;
  earlyStopPatience?: number;
}

export interface ResolvedOptimizationBudget {
  /** Complexity-scaled search budget matching optimizer/app/search_policy.py. */
  adaptiveBudgetSeconds: number;
  /** Explicit `search_time_seconds` payload field, or `undefined` to let Optimizer choose dynamically. */
  searchTimeSeconds: number | undefined;
  /** Estimated solver runtime used for CURRENT_TIME dispatch preparation and HTTP timeout. */
  estimatedSolverSeconds: number;
  /** True when the primary search has remaining ceiling up to `maxTimeSeconds` for a longer retry. */
  canRetryOnRemainingBudget: boolean;
}

/**
 * Mirrors `calculate_search_policy` in `optimizer/app/search_policy.py` so Backend
 * preparation estimates and Optimizer adaptive scaling share one complexity curve.
 */
export function estimateAdaptiveSearchBudgetSeconds(
  params: Omit<OptimizationBudgetInput, 'requestedSearchBudgetSeconds' | 'earlyStopPatience'>,
): number {
  const callerCap = Math.max(1, Math.min(Math.trunc(params.maxTimeSeconds), MAX_SEARCH_BUDGET_SECONDS));
  const safeOrderCount = Math.max(0, Math.trunc(params.orderCount));
  const safeItemCount = Math.max(0, Math.trunc(params.itemCount));
  const safePhysicalVehicleCount = Math.max(1, Math.trunc(params.physicalVehicleCount));
  const safeVirtualVehicleCount = Math.max(
    safePhysicalVehicleCount,
    Math.trunc(params.virtualVehicleCount),
  );

  const isTiny =
    safeOrderCount <= 2 &&
    safeItemCount <= 4 &&
    safePhysicalVehicleCount <= 2;
  const isSmallFast =
    !isTiny &&
    safeOrderCount >= 3 &&
    safeOrderCount <= 8 &&
    safeItemCount <= 40;

  const complexityScore =
    safeOrderCount * 1.1 +
    safeItemCount * 0.15 +
    safePhysicalVehicleCount * 0.75 +
    safeVirtualVehicleCount * 0.1;

  if (isTiny) {
    return Math.min(callerCap, 3);
  }
  if (isSmallFast) {
    const desiredSmall = Math.min(
      7,
      Math.max(4, Math.ceil(2.5 + safeOrderCount * 0.45 + safeItemCount * 0.06)),
    );
    const smallCap = callerCap < 12 ? callerCap : deriveSearchBudgetSeconds(callerCap);
    return Math.min(smallCap, desiredSmall);
  }

  const desiredBudget = Math.ceil(5 + complexityScore * 1.3);
  const adaptiveCap = deriveSearchBudgetSeconds(callerCap);
  return Math.min(adaptiveCap, Math.max(1, desiredBudget));
}

/**
 * Resolves the solver budget contract across Adaptive mode (`<= 0` or unset)
 * and explicit/seeded budgets while protecting large batches from timeouts.
 */
export function resolveAutomaticOptimizationBudget(
  input: OptimizationBudgetInput,
): ResolvedOptimizationBudget {
  const callerCap = Math.max(1, Math.min(Math.trunc(input.maxTimeSeconds), MAX_SEARCH_BUDGET_SECONDS));
  const earlyStopPatience = Math.max(0, Math.trunc(input.earlyStopPatience ?? 0));
  const adaptiveBudgetSeconds = estimateAdaptiveSearchBudgetSeconds(input);
  const requested = input.requestedSearchBudgetSeconds;

  // Auto mode (0 or undefined): omit `search_time_seconds` so Optimizer derives budget
  // directly from `calculate_search_policy` across tiny, medium, and large batches.
  if (requested === undefined || requested === null || requested <= 0) {
    return {
      adaptiveBudgetSeconds,
      searchTimeSeconds: undefined,
      estimatedSolverSeconds:
        earlyStopPatience > 0 ? callerCap : adaptiveBudgetSeconds,
      canRetryOnRemainingBudget: adaptiveBudgetSeconds < callerCap,
    };
  }

  const safeOrderCount = Math.max(0, Math.trunc(input.orderCount));
  const largeBatchFloorSeconds =
    safeOrderCount >= 200 && callerCap >= 180
      ? Math.min(callerCap, Math.max(95, Math.floor(callerCap * 0.55)))
      : safeOrderCount >= 150
        ? 65
        : safeOrderCount >= 50
          ? 48
          : 0;

  const searchTimeSeconds = Math.min(
    callerCap,
    Math.max(Math.trunc(requested), largeBatchFloorSeconds),
  );

  return {
    adaptiveBudgetSeconds,
    searchTimeSeconds,
    estimatedSolverSeconds:
      earlyStopPatience > 0 ? callerCap : searchTimeSeconds,
    canRetryOnRemainingBudget: searchTimeSeconds < callerCap,
  };
}
