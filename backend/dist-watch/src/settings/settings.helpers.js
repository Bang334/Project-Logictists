"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseTimeToMinutes = parseTimeToMinutes;
exports.extractFixedLatePenaltyVnd = extractFixedLatePenaltyVnd;
exports.extractCompanySettingValues = extractCompanySettingValues;
exports.buildCompanyEffective = buildCompanyEffective;
exports.buildBranchScopedResponse = buildBranchScopedResponse;
exports.assertSettingsInvariants = assertSettingsInvariants;
exports.toResolvedStackingPolicy = toResolvedStackingPolicy;
exports.computeSettingsDiff = computeSettingsDiff;
exports.isPrismaUniqueViolation = isPrismaUniqueViolation;
exports.buildCompanySeedCreateData = buildCompanySeedCreateData;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const settings_types_1 = require("./settings.types");
function parseTimeToMinutes(hhmm) {
    const [hoursStr, minutesStr] = hhmm.split(':');
    return Number(hoursStr) * 60 + Number(minutesStr);
}
function toFiniteNumber(value, fallback) {
    if (value === null || value === undefined)
        return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
}
function extractFixedLatePenaltyVnd(mode, value, fallback) {
    if (mode === client_1.LateDeliveryPenaltyMode.NONE || mode === client_1.LateDeliveryPenaltyMode.PERCENT_ORDER_VALUE_PER_DAY) {
        return 0;
    }
    if (mode === client_1.LateDeliveryPenaltyMode.FIXED_PER_DAY) {
        return Math.max(0, Math.round(toFiniteNumber(value, fallback)));
    }
    return fallback;
}
function extractCompanySettingValues(companyRow) {
    const defaults = settings_types_1.COMPANY_SETTING_DEFAULTS;
    if (!companyRow) {
        return {
            version: 1,
            updatedAt: null,
            stacking: { ...defaults.stacking },
            optimization: { ...defaults.optimization },
            costPenalty: { ...defaults.costPenalty },
        };
    }
    const companyMaxTimeSeconds = companyRow.maxOptimizationTimeSeconds ?? defaults.optimization.maxTimeSeconds;
    return {
        version: companyRow.version,
        updatedAt: companyRow.updatedAt ? companyRow.updatedAt.toISOString() : null,
        stacking: {
            enabled: companyRow.stackingEnabled ?? defaults.stacking.enabled,
            ownerMode: companyRow.stackingOwnerMode ?? defaults.stacking.ownerMode,
            maxTiers: companyRow.stackingMaxTiers ?? defaults.stacking.maxTiers,
            liftClearanceMm: companyRow.stackingLiftClearanceMm ?? defaults.stacking.liftClearanceMm,
            maxTopLoadPercent: companyRow.stackingMaxTopLoadPercent ?? defaults.stacking.maxTopLoadPercent,
        },
        optimization: {
            defaultSearchBudgetSeconds: (0, settings_types_1.deriveSearchBudgetSeconds)(companyMaxTimeSeconds),
            maxTimeSeconds: companyMaxTimeSeconds,
            hybridSeedCount: companyRow.hybridSeedCount ?? defaults.optimization.hybridSeedCount,
            dispatchPreparationMinutes: companyRow.dispatchPreparationMinutes ?? defaults.optimization.dispatchPreparationMinutes,
            enforceWeightBalance: companyRow.enforceWeightBalance ?? defaults.optimization.enforceWeightBalance,
            maxLateralImbalancePercent: companyRow.maxLateralImbalancePercent ?? defaults.optimization.maxLateralImbalancePercent,
            maxLongitudinalImbalancePercent: companyRow.maxLongitudinalImbalancePercent ?? defaults.optimization.maxLongitudinalImbalancePercent,
        },
        costPenalty: {
            fuelPricePerLiter: toFiniteNumber(companyRow.fuelPricePerLiter, defaults.costPenalty.fuelPricePerLiter),
            monthlyWorkingMinutes: companyRow.monthlyWorkingMinutes ?? defaults.costPenalty.monthlyWorkingMinutes,
            workStartTime: companyRow.workStartTime ?? defaults.costPenalty.workStartTime,
            workEndTime: companyRow.workEndTime ?? defaults.costPenalty.workEndTime,
            deliveryGraceDays: companyRow.deliveryGraceDays ?? defaults.costPenalty.deliveryGraceDays,
            lateDeliveryPenaltyValue: extractFixedLatePenaltyVnd(companyRow.lateDeliveryPenaltyMode, companyRow.lateDeliveryPenaltyValue, defaults.costPenalty.lateDeliveryPenaltyValue),
        },
    };
}
function buildCompanyEffective(companyRow) {
    const company = extractCompanySettingValues(companyRow);
    const nowIso = new Date().toISOString();
    return {
        scopeType: 'COMPANY',
        branchId: null,
        branchCode: null,
        branchName: null,
        companyVersion: company.version,
        branchVersion: 0,
        policyVersion: `company:v${company.version}`,
        updatedAt: company.updatedAt ?? nowIso,
        overrides: {
            stacking: false,
            optimization: false,
            costPenalty: false,
        },
        sources: {
            stacking: 'COMPANY',
            optimization: 'COMPANY',
            costPenalty: 'COMPANY',
        },
        stacking: { ...company.stacking },
        optimization: { ...company.optimization },
        costPenalty: { ...company.costPenalty },
    };
}
function buildBranchScopedResponse(companyRow, branchRow, branch) {
    const company = extractCompanySettingValues(companyRow);
    const overrideStacking = branchRow?.overrideStacking ?? false;
    const overrideOptimization = branchRow?.overrideOptimization ?? false;
    const overrideCostPenalty = branchRow?.overrideCostPenalty ?? false;
    const effectiveStacking = overrideStacking && branchRow
        ? {
            enabled: branchRow.stackingEnabled ?? company.stacking.enabled,
            ownerMode: branchRow.stackingOwnerMode ?? company.stacking.ownerMode,
            maxTiers: branchRow.stackingMaxTiers ?? company.stacking.maxTiers,
            liftClearanceMm: branchRow.stackingLiftClearanceMm ?? company.stacking.liftClearanceMm,
            maxTopLoadPercent: branchRow.stackingMaxTopLoadPercent ?? company.stacking.maxTopLoadPercent,
        }
        : { ...company.stacking };
    const branchMaxTimeSeconds = branchRow?.maxOptimizationTimeSeconds ?? company.optimization.maxTimeSeconds;
    const effectiveOptimization = overrideOptimization && branchRow
        ? {
            defaultSearchBudgetSeconds: (0, settings_types_1.deriveSearchBudgetSeconds)(branchMaxTimeSeconds),
            maxTimeSeconds: branchMaxTimeSeconds,
            hybridSeedCount: branchRow.hybridSeedCount ?? company.optimization.hybridSeedCount,
            dispatchPreparationMinutes: branchRow.dispatchPreparationMinutes ?? company.optimization.dispatchPreparationMinutes,
            enforceWeightBalance: branchRow.enforceWeightBalance ?? company.optimization.enforceWeightBalance,
            maxLateralImbalancePercent: branchRow.enforceWeightBalance == null
                ? company.optimization.maxLateralImbalancePercent : branchRow.maxLateralImbalancePercent ?? null,
            maxLongitudinalImbalancePercent: branchRow.enforceWeightBalance == null
                ? company.optimization.maxLongitudinalImbalancePercent : branchRow.maxLongitudinalImbalancePercent ?? null,
        }
        : { ...company.optimization };
    const effectiveCostPenalty = overrideCostPenalty && branchRow
        ? {
            fuelPricePerLiter: toFiniteNumber(branchRow.fuelPricePerLiter, company.costPenalty.fuelPricePerLiter),
            monthlyWorkingMinutes: branchRow.monthlyWorkingMinutes ?? company.costPenalty.monthlyWorkingMinutes,
            workStartTime: branchRow.workStartTime ?? company.costPenalty.workStartTime,
            workEndTime: branchRow.workEndTime ?? company.costPenalty.workEndTime,
            deliveryGraceDays: branchRow.deliveryGraceDays ?? company.costPenalty.deliveryGraceDays,
            lateDeliveryPenaltyValue: branchRow.lateDeliveryPenaltyMode === null && branchRow.lateDeliveryPenaltyValue === null
                ? company.costPenalty.lateDeliveryPenaltyValue
                : extractFixedLatePenaltyVnd(branchRow.lateDeliveryPenaltyMode ?? client_1.LateDeliveryPenaltyMode.FIXED_PER_DAY, branchRow.lateDeliveryPenaltyValue, company.costPenalty.lateDeliveryPenaltyValue),
        }
        : { ...company.costPenalty };
    const branchVersion = branchRow?.version ?? 0;
    const branchUpdatedAt = branchRow?.updatedAt ? branchRow.updatedAt.toISOString() : null;
    const latestUpdatedAt = branchUpdatedAt && (!company.updatedAt || branchUpdatedAt > company.updatedAt)
        ? branchUpdatedAt
        : company.updatedAt ?? new Date().toISOString();
    const sourceStacking = overrideStacking ? 'BRANCH' : 'COMPANY';
    const sourceOptimization = overrideOptimization ? 'BRANCH' : 'COMPANY';
    const sourceCostPenalty = overrideCostPenalty ? 'BRANCH' : 'COMPANY';
    const effective = {
        scopeType: 'BRANCH',
        branchId: branch.id,
        branchCode: branch.code,
        branchName: branch.name,
        companyVersion: company.version,
        branchVersion,
        policyVersion: `company:v${company.version}|branch:${branch.id}:v${branchVersion}`,
        updatedAt: latestUpdatedAt,
        overrides: {
            stacking: overrideStacking,
            optimization: overrideOptimization,
            costPenalty: overrideCostPenalty,
        },
        sources: {
            stacking: sourceStacking,
            optimization: sourceOptimization,
            costPenalty: sourceCostPenalty,
        },
        stacking: effectiveStacking,
        optimization: effectiveOptimization,
        costPenalty: effectiveCostPenalty,
    };
    return {
        company,
        branch: {
            branchId: branch.id,
            branchCode: branch.code,
            branchName: branch.name,
            version: branchVersion,
            updatedAt: branchUpdatedAt,
            overrides: {
                stacking: overrideStacking,
                optimization: overrideOptimization,
                costPenalty: overrideCostPenalty,
            },
            stacking: overrideStacking ? effectiveStacking : {},
            optimization: overrideOptimization ? effectiveOptimization : {},
            costPenalty: overrideCostPenalty ? effectiveCostPenalty : {},
        },
        effective,
    };
}
function assertSettingsInvariants(params) {
    const { optimization, costPenalty } = params;
    if (optimization.enforceWeightBalance &&
        optimization.maxLateralImbalancePercent == null &&
        optimization.maxLongitudinalImbalancePercent == null) {
        throw new common_1.BadRequestException({
            code: 'MISSING_WEIGHT_BALANCE_LIMIT',
            message: 'Nhập ít nhất một ngưỡng lệch tải khi bật giới hạn bắt buộc',
        });
    }
    if (optimization.defaultSearchBudgetSeconds > optimization.maxTimeSeconds) {
        throw new common_1.BadRequestException({
            code: 'INVALID_OPTIMIZATION_BUDGET',
            message: 'Thời gian tìm phương án mặc định không được vượt quá thời gian chạy tối đa',
        });
    }
    if (parseTimeToMinutes(costPenalty.workStartTime) >= parseTimeToMinutes(costPenalty.workEndTime)) {
        throw new common_1.BadRequestException({
            code: 'INVALID_WORK_SHIFT',
            message: 'Giờ bắt đầu ca phải trước giờ kết thúc ca',
        });
    }
}
function toResolvedStackingPolicy(stacking) {
    if (!stacking.enabled)
        return undefined;
    return {
        max_tiers: stacking.maxTiers,
        lift_clearance_cm: Number((stacking.liftClearanceMm / 10).toFixed(2)),
        owner_mode: stacking.ownerMode,
        max_top_load_percent: stacking.maxTopLoadPercent,
    };
}
function computeSettingsDiff(before, after, prefix = '') {
    const diff = {};
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const path = prefix ? `${prefix}.${key}` : key;
        const prev = before[key];
        const next = after[key];
        const bothPlainObjects = typeof prev === 'object' &&
            prev !== null &&
            !Array.isArray(prev) &&
            typeof next === 'object' &&
            next !== null &&
            !Array.isArray(next);
        if (bothPlainObjects) {
            Object.assign(diff, computeSettingsDiff(prev, next, path));
        }
        else if (prev !== next) {
            diff[path] = { from: prev ?? null, to: next ?? null };
        }
    }
    return diff;
}
function isPrismaUniqueViolation(error) {
    return (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002');
}
function buildCompanySeedCreateData(actorUserId) {
    const d = settings_types_1.COMPANY_SETTING_DEFAULTS;
    return {
        scopeType: client_1.ScopeType.COMPANY,
        branchId: null,
        version: 1,
        overrideStacking: false,
        stackingEnabled: d.stacking.enabled,
        stackingOwnerMode: d.stacking.ownerMode,
        stackingMaxTiers: d.stacking.maxTiers,
        stackingLiftClearanceMm: d.stacking.liftClearanceMm,
        stackingMaxTopLoadPercent: d.stacking.maxTopLoadPercent,
        overrideOptimization: false,
        defaultSearchBudgetSeconds: d.optimization.defaultSearchBudgetSeconds,
        maxOptimizationTimeSeconds: d.optimization.maxTimeSeconds,
        hybridSeedCount: d.optimization.hybridSeedCount,
        earlyStopPatience: null,
        dispatchPreparationMinutes: d.optimization.dispatchPreparationMinutes,
        unassignedOrderPenaltyVnd: null,
        maxRoutesPerDay: null,
        enforceWeightBalance: d.optimization.enforceWeightBalance,
        weightBalancePenaltyVndPerPercent: 0,
        maxLateralImbalancePercent: d.optimization.maxLateralImbalancePercent,
        maxLongitudinalImbalancePercent: d.optimization.maxLongitudinalImbalancePercent,
        demoAllowOverride: true,
        overrideCostPenalty: false,
        fuelPricePerLiter: d.costPenalty.fuelPricePerLiter,
        monthlyWorkingMinutes: d.costPenalty.monthlyWorkingMinutes,
        workStartTime: d.costPenalty.workStartTime,
        workEndTime: d.costPenalty.workEndTime,
        deliveryGraceDays: d.costPenalty.deliveryGraceDays,
        lateDeliveryPenaltyMode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(d.costPenalty.lateDeliveryPenaltyValue),
        lateDeliveryPenaltyValue: d.costPenalty.lateDeliveryPenaltyValue,
        updatedById: actorUserId ?? null,
    };
}
//# sourceMappingURL=settings.helpers.js.map