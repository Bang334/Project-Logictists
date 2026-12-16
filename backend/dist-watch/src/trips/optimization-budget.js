"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deriveSearchBudgetSeconds = exports.DERIVED_SEARCH_BUDGET_RATIO = exports.MAX_SEARCH_BUDGET_SECONDS = void 0;
exports.estimateAdaptiveSearchBudgetSeconds = estimateAdaptiveSearchBudgetSeconds;
exports.resolveAutomaticOptimizationBudget = resolveAutomaticOptimizationBudget;
const settings_types_1 = require("../settings/settings.types");
Object.defineProperty(exports, "DERIVED_SEARCH_BUDGET_RATIO", { enumerable: true, get: function () { return settings_types_1.DERIVED_SEARCH_BUDGET_RATIO; } });
Object.defineProperty(exports, "deriveSearchBudgetSeconds", { enumerable: true, get: function () { return settings_types_1.deriveSearchBudgetSeconds; } });
exports.MAX_SEARCH_BUDGET_SECONDS = settings_types_1.MAX_OPTIMIZATION_CEILING_SECONDS;
function estimateAdaptiveSearchBudgetSeconds(params) {
    const callerCap = Math.max(1, Math.min(Math.trunc(params.maxTimeSeconds), exports.MAX_SEARCH_BUDGET_SECONDS));
    const safeOrderCount = Math.max(0, Math.trunc(params.orderCount));
    const safeItemCount = Math.max(0, Math.trunc(params.itemCount));
    const safePhysicalVehicleCount = Math.max(1, Math.trunc(params.physicalVehicleCount));
    const safeVirtualVehicleCount = Math.max(safePhysicalVehicleCount, Math.trunc(params.virtualVehicleCount));
    const isTiny = safeOrderCount <= 2 &&
        safeItemCount <= 4 &&
        safePhysicalVehicleCount <= 2;
    const isSmallFast = !isTiny &&
        safeOrderCount >= 3 &&
        safeOrderCount <= 8 &&
        safeItemCount <= 40;
    const complexityScore = safeOrderCount * 1.1 +
        safeItemCount * 0.15 +
        safePhysicalVehicleCount * 0.75 +
        safeVirtualVehicleCount * 0.1;
    if (isTiny) {
        return Math.min(callerCap, 3);
    }
    if (isSmallFast) {
        const desiredSmall = Math.min(7, Math.max(4, Math.ceil(2.5 + safeOrderCount * 0.45 + safeItemCount * 0.06)));
        const smallCap = callerCap < 12 ? callerCap : (0, settings_types_1.deriveSearchBudgetSeconds)(callerCap);
        return Math.min(smallCap, desiredSmall);
    }
    const desiredBudget = Math.ceil(5 + complexityScore * 1.3);
    const adaptiveCap = (0, settings_types_1.deriveSearchBudgetSeconds)(callerCap);
    return Math.min(adaptiveCap, Math.max(1, desiredBudget));
}
function resolveAutomaticOptimizationBudget(input) {
    const callerCap = Math.max(1, Math.min(Math.trunc(input.maxTimeSeconds), exports.MAX_SEARCH_BUDGET_SECONDS));
    const adaptiveBudgetSeconds = estimateAdaptiveSearchBudgetSeconds(input);
    const requested = input.requestedSearchBudgetSeconds;
    if (requested === undefined || requested === null || requested <= 0) {
        return {
            adaptiveBudgetSeconds,
            searchTimeSeconds: undefined,
            estimatedSolverSeconds: adaptiveBudgetSeconds,
            canRetryOnRemainingBudget: adaptiveBudgetSeconds < callerCap,
        };
    }
    const safeOrderCount = Math.max(0, Math.trunc(input.orderCount));
    const largeBatchFloorSeconds = safeOrderCount >= 200 && callerCap >= 180
        ? Math.min(callerCap, Math.max(95, Math.floor(callerCap * 0.55)))
        : safeOrderCount >= 150
            ? 65
            : safeOrderCount >= 50
                ? 48
                : 0;
    const searchTimeSeconds = Math.min(callerCap, Math.max(Math.trunc(requested), largeBatchFloorSeconds));
    return {
        adaptiveBudgetSeconds,
        searchTimeSeconds,
        estimatedSolverSeconds: searchTimeSeconds,
        canRetryOnRemainingBudget: searchTimeSeconds < callerCap,
    };
}
//# sourceMappingURL=optimization-budget.js.map