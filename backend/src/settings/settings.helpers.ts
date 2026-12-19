import { BadRequestException } from '@nestjs/common';
import { LateDeliveryPenaltyMode, Prisma, ScopeType, StackingOwnerMode, SystemSetting } from '@prisma/client';
import {
  COMPANY_SETTING_DEFAULTS,
  CostPenaltySettings,
  DEFAULT_CONVERGENCE_PATIENCE,
  DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS,
  deriveSearchBudgetSeconds,
  EffectiveSettings,
  OptimizationSettings,
  OptimizationStopMode,
  ResolvedStackingPolicy,
  resolveLatePenaltyModeFromVnd,
  ScopedSettingsResponse,
  SettingSource,
  StackingSettings,
} from './settings.types';

function resolveOptimizationSettingsFromRow(
  row: SystemSetting | null,
  fallback: OptimizationSettings,
): OptimizationSettings {
  const rawPatience = row?.earlyStopPatience;
  const stopMode: OptimizationStopMode =
    rawPatience === 0 ? 'FIXED_CEILING' : 'CONVERGENCE';
  const maxTimeSeconds =
    stopMode === 'FIXED_CEILING'
      ? (row?.maxOptimizationTimeSeconds ?? fallback.maxTimeSeconds)
      : DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS;
  const earlyStopPatience =
    stopMode === 'FIXED_CEILING'
      ? 0
      : rawPatience != null && rawPatience > 0
        ? rawPatience
        : fallback.earlyStopPatience || DEFAULT_CONVERGENCE_PATIENCE;
  const convergencePatienceSeconds =
    stopMode === 'FIXED_CEILING'
      ? null
      : (row?.convergencePatienceSeconds !== undefined
          ? row.convergencePatienceSeconds
          : (fallback.convergencePatienceSeconds ?? null));
  const defaultSearchBudgetSeconds =
    stopMode === 'FIXED_CEILING' ? deriveSearchBudgetSeconds(maxTimeSeconds) : 0;
  return {
    stopMode,
    earlyStopPatience,
    convergencePatienceSeconds,
    defaultSearchBudgetSeconds,
    maxTimeSeconds,
    hybridSeedCount: row?.hybridSeedCount ?? fallback.hybridSeedCount,
    planningMode:
      row?.planningMode === 'BALANCED'
        ? 'BALANCED'
        : row?.planningMode === 'ECONOMY'
          ? 'ECONOMY'
          : fallback.planningMode,
    dispatchPreparationMinutes:
      row?.dispatchPreparationMinutes ?? fallback.dispatchPreparationMinutes,
    enforceWeightBalance: row?.enforceWeightBalance ?? fallback.enforceWeightBalance,
    maxLateralImbalancePercent:
      row?.enforceWeightBalance == null
        ? fallback.maxLateralImbalancePercent
        : row.maxLateralImbalancePercent ?? null,
    maxLongitudinalImbalancePercent:
      row?.enforceWeightBalance == null
        ? fallback.maxLongitudinalImbalancePercent
        : row.maxLongitudinalImbalancePercent ?? null,
  };
}

export function parseTimeToMinutes(hhmm: string): number {
  const [hoursStr, minutesStr] = hhmm.split(':');
  return Number(hoursStr) * 60 + Number(minutesStr);
}

function toFiniteNumber(value: unknown, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function extractFixedLatePenaltyVnd(
  mode: LateDeliveryPenaltyMode | null | undefined,
  value: unknown,
  fallback: number,
): number {
  if (mode === LateDeliveryPenaltyMode.NONE || mode === LateDeliveryPenaltyMode.PERCENT_ORDER_VALUE_PER_DAY) {
    return 0;
  }
  if (mode === LateDeliveryPenaltyMode.FIXED_PER_DAY) {
    return Math.max(0, Math.round(toFiniteNumber(value, fallback)));
  }
  return fallback;
}

export function extractCompanySettingValues(companyRow: SystemSetting | null): {
  version: number;
  updatedAt: string | null;
  stacking: StackingSettings;
  optimization: OptimizationSettings;
  costPenalty: CostPenaltySettings;
} {
  const defaults = COMPANY_SETTING_DEFAULTS;
  if (!companyRow) {
    return {
      version: 1,
      updatedAt: null,
      stacking: { ...defaults.stacking },
      optimization: { ...defaults.optimization },
      costPenalty: { ...defaults.costPenalty },
    };
  }

  return {
    version: companyRow.version,
    updatedAt: companyRow.updatedAt ? companyRow.updatedAt.toISOString() : null,
    stacking: {
      enabled: companyRow.stackingEnabled ?? defaults.stacking.enabled,
      ownerMode: companyRow.stackingOwnerMode ?? defaults.stacking.ownerMode,
      maxTiers: companyRow.stackingMaxTiers ?? defaults.stacking.maxTiers,
      liftClearanceMm: companyRow.stackingLiftClearanceMm ?? defaults.stacking.liftClearanceMm,
      maxTopLoadPercent:
        companyRow.stackingMaxTopLoadPercent ?? defaults.stacking.maxTopLoadPercent,
    },
    optimization: resolveOptimizationSettingsFromRow(companyRow, defaults.optimization),
    costPenalty: {
      fuelPricePerLiter: toFiniteNumber(companyRow.fuelPricePerLiter, defaults.costPenalty.fuelPricePerLiter),
      monthlyWorkingMinutes:
        companyRow.monthlyWorkingMinutes ?? defaults.costPenalty.monthlyWorkingMinutes,
      workStartTime: companyRow.workStartTime ?? defaults.costPenalty.workStartTime,
      workEndTime: companyRow.workEndTime ?? defaults.costPenalty.workEndTime,
      deliveryGraceDays: companyRow.deliveryGraceDays ?? defaults.costPenalty.deliveryGraceDays,
      lateDeliveryPenaltyValue: extractFixedLatePenaltyVnd(
        companyRow.lateDeliveryPenaltyMode,
        companyRow.lateDeliveryPenaltyValue,
        defaults.costPenalty.lateDeliveryPenaltyValue,
      ),
    },
  };
}

export function buildCompanyEffective(companyRow: SystemSetting | null): EffectiveSettings {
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

export function buildBranchScopedResponse(
  companyRow: SystemSetting | null,
  branchRow: SystemSetting | null,
  branch: { id: string; code: string; name: string },
): ScopedSettingsResponse {
  const company = extractCompanySettingValues(companyRow);
  const overrideStacking = branchRow?.overrideStacking ?? false;
  const overrideOptimization = branchRow?.overrideOptimization ?? false;
  const overrideCostPenalty = branchRow?.overrideCostPenalty ?? false;

  const effectiveStacking: StackingSettings = overrideStacking && branchRow
    ? {
        enabled: branchRow.stackingEnabled ?? company.stacking.enabled,
        ownerMode: branchRow.stackingOwnerMode ?? company.stacking.ownerMode,
        maxTiers: branchRow.stackingMaxTiers ?? company.stacking.maxTiers,
        liftClearanceMm: branchRow.stackingLiftClearanceMm ?? company.stacking.liftClearanceMm,
        maxTopLoadPercent:
          branchRow.stackingMaxTopLoadPercent ?? company.stacking.maxTopLoadPercent,
      }
    : { ...company.stacking };

  const effectiveOptimization: OptimizationSettings = overrideOptimization && branchRow
    ? resolveOptimizationSettingsFromRow(branchRow, company.optimization)
    : { ...company.optimization };

  const effectiveCostPenalty: CostPenaltySettings = overrideCostPenalty && branchRow
    ? {
        fuelPricePerLiter: toFiniteNumber(
          branchRow.fuelPricePerLiter,
          company.costPenalty.fuelPricePerLiter,
        ),
        monthlyWorkingMinutes:
          branchRow.monthlyWorkingMinutes ?? company.costPenalty.monthlyWorkingMinutes,
        workStartTime: branchRow.workStartTime ?? company.costPenalty.workStartTime,
        workEndTime: branchRow.workEndTime ?? company.costPenalty.workEndTime,
        deliveryGraceDays: branchRow.deliveryGraceDays ?? company.costPenalty.deliveryGraceDays,
        lateDeliveryPenaltyValue:
          branchRow.lateDeliveryPenaltyMode === null && branchRow.lateDeliveryPenaltyValue === null
            ? company.costPenalty.lateDeliveryPenaltyValue
            : extractFixedLatePenaltyVnd(
                branchRow.lateDeliveryPenaltyMode ?? LateDeliveryPenaltyMode.FIXED_PER_DAY,
                branchRow.lateDeliveryPenaltyValue,
                company.costPenalty.lateDeliveryPenaltyValue,
              ),
      }
    : { ...company.costPenalty };

  const branchVersion = branchRow?.version ?? 0;
  const branchUpdatedAt = branchRow?.updatedAt ? branchRow.updatedAt.toISOString() : null;
  const latestUpdatedAt =
    branchUpdatedAt && (!company.updatedAt || branchUpdatedAt > company.updatedAt)
      ? branchUpdatedAt
      : company.updatedAt ?? new Date().toISOString();

  const sourceStacking: SettingSource = overrideStacking ? 'BRANCH' : 'COMPANY';
  const sourceOptimization: SettingSource = overrideOptimization ? 'BRANCH' : 'COMPANY';
  const sourceCostPenalty: SettingSource = overrideCostPenalty ? 'BRANCH' : 'COMPANY';

  const effective: EffectiveSettings = {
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

export function mergeOptimizationSettings(
  before: OptimizationSettings,
  incoming?: Partial<OptimizationSettings>,
): OptimizationSettings {
  const stopMode: OptimizationStopMode =
    incoming?.stopMode ??
    (incoming?.earlyStopPatience === 0
      ? 'FIXED_CEILING'
      : incoming?.earlyStopPatience != null && incoming.earlyStopPatience > 0
        ? 'CONVERGENCE'
        : before.stopMode);
  const maxTimeSeconds =
    stopMode === 'FIXED_CEILING'
      ? (incoming?.maxTimeSeconds ??
        (before.stopMode === 'FIXED_CEILING' ? before.maxTimeSeconds : 600))
      : DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS;
  const earlyStopPatience =
    stopMode === 'FIXED_CEILING'
      ? 0
      : incoming?.earlyStopPatience !== undefined
        ? incoming.earlyStopPatience
        : before.earlyStopPatience > 0
          ? before.earlyStopPatience
          : DEFAULT_CONVERGENCE_PATIENCE;
  const convergencePatienceSeconds =
    stopMode === 'FIXED_CEILING'
      ? null
      : incoming?.convergencePatienceSeconds !== undefined
        ? incoming.convergencePatienceSeconds
        : (before.convergencePatienceSeconds ?? null);
  const defaultSearchBudgetSeconds =
    stopMode === 'FIXED_CEILING' ? deriveSearchBudgetSeconds(maxTimeSeconds) : 0;
  return {
    ...before,
    ...(incoming ?? {}),
    stopMode,
    earlyStopPatience,
    convergencePatienceSeconds,
    maxTimeSeconds,
    defaultSearchBudgetSeconds,
  };
}

export function assertSettingsInvariants(params: {
  optimization: OptimizationSettings;
  costPenalty: CostPenaltySettings;
}): void {
  const { optimization, costPenalty } = params;
  if (optimization.enforceWeightBalance &&
    optimization.maxLateralImbalancePercent == null &&
    optimization.maxLongitudinalImbalancePercent == null) {
    throw new BadRequestException({
      code: 'MISSING_WEIGHT_BALANCE_LIMIT',
      message: 'Nhập ít nhất một ngưỡng lệch tải khi bật giới hạn bắt buộc',
    });
  }
  if (optimization.defaultSearchBudgetSeconds > optimization.maxTimeSeconds) {
    throw new BadRequestException({
      code: 'INVALID_OPTIMIZATION_BUDGET',
      message: 'Thời gian tìm phương án mặc định không được vượt quá thời gian chạy tối đa',
    });
  }
  if (optimization.stopMode === 'CONVERGENCE' && (optimization.earlyStopPatience < 1 || optimization.earlyStopPatience > 50)) {
    throw new BadRequestException({
      code: 'INVALID_EARLY_STOP_PATIENCE',
      message: 'Ngưỡng kiên nhẫn hội tụ phải nằm trong khoảng 1 đến 50',
    });
  }
  if (
    optimization.stopMode === 'CONVERGENCE' &&
    optimization.convergencePatienceSeconds != null &&
    (optimization.convergencePatienceSeconds < 5 || optimization.convergencePatienceSeconds > 600)
  ) {
    throw new BadRequestException({
      code: 'INVALID_CONVERGENCE_PATIENCE_SECONDS',
      message: 'Trần dừng sớm ALNS phải nằm trong khoảng 5 đến 600 giây',
    });
  }
  if (parseTimeToMinutes(costPenalty.workStartTime) >= parseTimeToMinutes(costPenalty.workEndTime)) {
    throw new BadRequestException({
      code: 'INVALID_WORK_SHIFT',
      message: 'Giờ bắt đầu ca phải trước giờ kết thúc ca',
    });
  }
}

export function toPersistedSearchBudgetSeconds(optimization: OptimizationSettings): number | null {
  return optimization.stopMode === 'FIXED_CEILING' && optimization.defaultSearchBudgetSeconds > 0
    ? optimization.defaultSearchBudgetSeconds
    : null;
}

export function toResolvedStackingPolicy(stacking: StackingSettings): ResolvedStackingPolicy | undefined {
  if (!stacking.enabled) return undefined;
  return {
    max_tiers: stacking.maxTiers,
    lift_clearance_cm: Number((stacking.liftClearanceMm / 10).toFixed(2)),
    owner_mode: stacking.ownerMode,
    max_top_load_percent: stacking.maxTopLoadPercent,
  };
}

export function computeSettingsDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  prefix = '',
): Record<string, { from: unknown; to: unknown }> {
  const diff: Record<string, { from: unknown; to: unknown }> = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key;
    const prev = before[key];
    const next = after[key];
    const bothPlainObjects =
      typeof prev === 'object' &&
      prev !== null &&
      !Array.isArray(prev) &&
      typeof next === 'object' &&
      next !== null &&
      !Array.isArray(next);
    if (bothPlainObjects) {
      Object.assign(
        diff,
        computeSettingsDiff(prev as Record<string, unknown>, next as Record<string, unknown>, path),
      );
    } else if (prev !== next) {
      diff[path] = { from: prev ?? null, to: next ?? null };
    }
  }
  return diff;
}

export function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export function buildCompanySeedCreateData(
  actorUserId?: string | null,
): Prisma.SystemSettingUncheckedCreateInput {
  const d = COMPANY_SETTING_DEFAULTS;
  return {
    scopeType: ScopeType.COMPANY,
    branchId: null,
    version: 1,
    overrideStacking: false,
    stackingEnabled: d.stacking.enabled,
    stackingOwnerMode: d.stacking.ownerMode as StackingOwnerMode,
    stackingMaxTiers: d.stacking.maxTiers,
    stackingLiftClearanceMm: d.stacking.liftClearanceMm,
    stackingMaxTopLoadPercent: d.stacking.maxTopLoadPercent,
    overrideOptimization: false,
    defaultSearchBudgetSeconds: toPersistedSearchBudgetSeconds(d.optimization),
    maxOptimizationTimeSeconds: d.optimization.maxTimeSeconds,
    hybridSeedCount: d.optimization.hybridSeedCount,
    planningMode: d.optimization.planningMode,
    earlyStopPatience: d.optimization.earlyStopPatience,
    convergencePatienceSeconds: d.optimization.convergencePatienceSeconds ?? null,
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
    lateDeliveryPenaltyMode: resolveLatePenaltyModeFromVnd(d.costPenalty.lateDeliveryPenaltyValue),
    lateDeliveryPenaltyValue: d.costPenalty.lateDeliveryPenaltyValue,
    updatedById: actorUserId ?? null,
  };
}
