"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COMPANY_SETTING_DEFAULTS = exports.DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM = exports.DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM = exports.DEFAULT_UNASSIGNED_ORDER_PENALTY_VND = exports.DERIVED_SEARCH_BUDGET_RATIO = exports.MAX_OPTIMIZATION_CEILING_SECONDS = void 0;
exports.resolveLatePenaltyModeFromVnd = resolveLatePenaltyModeFromVnd;
exports.deriveSearchBudgetSeconds = deriveSearchBudgetSeconds;
const client_1 = require("@prisma/client");
exports.MAX_OPTIMIZATION_CEILING_SECONDS = 3600;
exports.DERIVED_SEARCH_BUDGET_RATIO = 0.63;
exports.DEFAULT_UNASSIGNED_ORDER_PENALTY_VND = 1_000_000_000;
exports.DEFAULT_CARGO_DETOUR_FIXED_VND_PER_KM = 500;
exports.DEFAULT_CARGO_DETOUR_VALUE_RATE_PER_KM = 0.00001;
function resolveLatePenaltyModeFromVnd(value) {
    return value > 0 ? client_1.LateDeliveryPenaltyMode.FIXED_PER_DAY : client_1.LateDeliveryPenaltyMode.NONE;
}
function deriveSearchBudgetSeconds(maxTimeSeconds) {
    const callerCap = Math.max(1, Math.min(Math.trunc(maxTimeSeconds), exports.MAX_OPTIMIZATION_CEILING_SECONDS));
    return Math.max(1, Math.min(callerCap, Math.round(callerCap * exports.DERIVED_SEARCH_BUDGET_RATIO)));
}
exports.COMPANY_SETTING_DEFAULTS = {
    stacking: {
        enabled: true,
        ownerMode: client_1.StackingOwnerMode.ANY_CUSTOMER,
        maxTiers: 3,
        liftClearanceMm: 50,
        maxTopLoadPercent: 30,
    },
    optimization: {
        defaultSearchBudgetSeconds: deriveSearchBudgetSeconds(600),
        maxTimeSeconds: 600,
        hybridSeedCount: 0,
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
        lateDeliveryPenaltyValue: 0,
    },
};
//# sourceMappingURL=settings.types.js.map