"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SettingsService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const access_1 = require("../auth/access");
const prisma_service_1 = require("../prisma/prisma.service");
const settings_helpers_1 = require("./settings.helpers");
const settings_types_1 = require("./settings.types");
const SETTING_AUDIT_ENTITY = 'SYSTEM_SETTING';
let SettingsService = class SettingsService {
    constructor(prisma) {
        this.prisma = prisma;
    }
    async getCompanyScoped(user) {
        (0, access_1.assertPermission)(user, 'settings.read');
        const companyRow = await this.prisma.systemSetting.findFirst({
            where: { scopeType: client_1.ScopeType.COMPANY },
        });
        const company = (0, settings_helpers_1.extractCompanySettingValues)(companyRow);
        return {
            company,
            branch: null,
            effective: (0, settings_helpers_1.buildCompanyEffective)(companyRow),
        };
    }
    async getBranchScoped(branchId, user) {
        (0, access_1.assertPermission)(user, 'settings.read', branchId);
        const branch = await this.prisma.branch.findUnique({
            where: { id: branchId },
            select: { id: true, code: true, name: true },
        });
        if (!branch) {
            throw new common_1.NotFoundException('Chi nhánh không tồn tại');
        }
        const [companyRow, branchRow] = await Promise.all([
            this.prisma.systemSetting.findFirst({ where: { scopeType: client_1.ScopeType.COMPANY } }),
            this.prisma.systemSetting.findUnique({ where: { branchId } }),
        ]);
        return (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, branchRow, branch);
    }
    async getEffectiveForUser(user, branchId) {
        (0, access_1.assertPermission)(user, 'settings.read', branchId ?? undefined);
        return this.resolveEffectiveSettings(branchId ?? null);
    }
    async resolveEffectiveSettings(branchId, db = this.prisma) {
        const companyRow = await db.systemSetting.findFirst({
            where: { scopeType: client_1.ScopeType.COMPANY },
        });
        if (!branchId) {
            return (0, settings_helpers_1.buildCompanyEffective)(companyRow);
        }
        const [branch, branchRow] = await Promise.all([
            db.branch.findUnique({
                where: { id: branchId },
                select: { id: true, code: true, name: true },
            }),
            db.systemSetting.findUnique({
                where: { branchId },
            }),
        ]);
        if (!branch) {
            throw new common_1.NotFoundException('Chi nhánh không tồn tại');
        }
        return (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, branchRow, branch).effective;
    }
    async resolveStackingPolicy(branchId, db = this.prisma) {
        const effective = await this.resolveEffectiveSettings(branchId, db);
        return {
            enabled: effective.stacking.enabled,
            policy: (0, settings_helpers_1.toResolvedStackingPolicy)(effective.stacking),
            ownerMode: effective.stacking.ownerMode,
            maxTiers: effective.stacking.maxTiers,
            liftClearanceMm: effective.stacking.liftClearanceMm,
            maxTopLoadPercent: effective.stacking.maxTopLoadPercent,
            policyVersion: effective.policyVersion,
        };
    }
    async updateCompanySettings(dto, user) {
        (0, access_1.assertPermission)(user, 'settings.manage');
        try {
            return await this.prisma.$transaction(async (tx) => {
                let companyRow = await tx.systemSetting.findFirst({
                    where: { scopeType: client_1.ScopeType.COMPANY },
                });
                if (!companyRow) {
                    if (dto.expectedVersion !== 1) {
                        throw new common_1.ConflictException('Cấu hình chung đã thay đổi ở phiên bản mới hơn, vui lòng tải lại trước khi lưu');
                    }
                    companyRow = await tx.systemSetting.create({
                        data: (0, settings_helpers_1.buildCompanySeedCreateData)(user.id),
                    });
                }
                if (companyRow.version !== dto.expectedVersion) {
                    throw new common_1.ConflictException('Cấu hình công ty đã được cập nhật bởi người khác, vui lòng tải lại trang');
                }
                const before = (0, settings_helpers_1.extractCompanySettingValues)(companyRow);
                const nextStacking = {
                    ...before.stacking,
                    ...(dto.stacking ?? {}),
                };
                const mergedMaxTimeSeconds = dto.optimization?.maxTimeSeconds ?? before.optimization.maxTimeSeconds;
                const nextOptimization = {
                    ...before.optimization,
                    ...(dto.optimization ?? {}),
                    maxTimeSeconds: mergedMaxTimeSeconds,
                    defaultSearchBudgetSeconds: (0, settings_types_1.deriveSearchBudgetSeconds)(mergedMaxTimeSeconds),
                };
                const nextCostPenalty = {
                    ...before.costPenalty,
                    ...(dto.costPenalty ?? {}),
                };
                (0, settings_helpers_1.assertSettingsInvariants)({
                    optimization: nextOptimization,
                    costPenalty: nextCostPenalty,
                });
                const updatedCount = await tx.systemSetting.updateMany({
                    where: { id: companyRow.id, version: dto.expectedVersion },
                    data: {
                        version: { increment: 1 },
                        stackingEnabled: nextStacking.enabled,
                        stackingOwnerMode: nextStacking.ownerMode,
                        stackingMaxTiers: nextStacking.maxTiers,
                        stackingLiftClearanceMm: nextStacking.liftClearanceMm,
                        stackingMaxTopLoadPercent: nextStacking.maxTopLoadPercent,
                        defaultSearchBudgetSeconds: nextOptimization.defaultSearchBudgetSeconds,
                        maxOptimizationTimeSeconds: nextOptimization.maxTimeSeconds,
                        hybridSeedCount: nextOptimization.hybridSeedCount,
                        earlyStopPatience: null,
                        dispatchPreparationMinutes: nextOptimization.dispatchPreparationMinutes,
                        unassignedOrderPenaltyVnd: null,
                        maxRoutesPerDay: null,
                        enforceWeightBalance: nextOptimization.enforceWeightBalance,
                        weightBalancePenaltyVndPerPercent: 0,
                        maxLateralImbalancePercent: nextOptimization.maxLateralImbalancePercent,
                        maxLongitudinalImbalancePercent: nextOptimization.maxLongitudinalImbalancePercent,
                        demoAllowOverride: true,
                        fuelPricePerLiter: nextCostPenalty.fuelPricePerLiter,
                        monthlyWorkingMinutes: nextCostPenalty.monthlyWorkingMinutes,
                        workStartTime: nextCostPenalty.workStartTime,
                        workEndTime: nextCostPenalty.workEndTime,
                        deliveryGraceDays: nextCostPenalty.deliveryGraceDays,
                        lateDeliveryPenaltyMode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(nextCostPenalty.lateDeliveryPenaltyValue),
                        lateDeliveryPenaltyValue: nextCostPenalty.lateDeliveryPenaltyValue,
                        updatedById: user.id,
                    },
                });
                if (updatedCount.count !== 1) {
                    throw new common_1.ConflictException('Cấu hình công ty đã được cập nhật bởi người khác, vui lòng tải lại trang');
                }
                if (dto.costPenalty) {
                    await this.syncNonOverriddenBranchesCost(tx, nextCostPenalty);
                }
                const freshCompanyRow = await tx.systemSetting.findUniqueOrThrow({
                    where: { id: companyRow.id },
                });
                const after = (0, settings_helpers_1.extractCompanySettingValues)(freshCompanyRow);
                const changes = (0, settings_helpers_1.computeSettingsDiff)({
                    stacking: before.stacking,
                    optimization: before.optimization,
                    costPenalty: before.costPenalty,
                }, {
                    stacking: after.stacking,
                    optimization: after.optimization,
                    costPenalty: after.costPenalty,
                });
                await tx.auditLog.create({
                    data: {
                        entityType: SETTING_AUDIT_ENTITY,
                        entityId: 'COMPANY',
                        action: 'UPDATE_COMPANY_SETTINGS',
                        performedBy: user.username,
                        actorUserId: user.id,
                        details: JSON.stringify({
                            scopeType: 'COMPANY',
                            branchId: null,
                            settingsId: freshCompanyRow.id,
                        }),
                        changeSummary: {
                            versionFrom: before.version,
                            versionTo: after.version,
                            changes,
                        },
                    },
                });
                return {
                    company: after,
                    branch: null,
                    effective: (0, settings_helpers_1.buildCompanyEffective)(freshCompanyRow),
                };
            });
        }
        catch (error) {
            if ((0, settings_helpers_1.isPrismaUniqueViolation)(error)) {
                throw new common_1.ConflictException('Cấu hình công ty đang được cập nhật đồng thời, vui lòng tải lại trang');
            }
            throw error;
        }
    }
    async updateBranchSettings(branchId, dto, user) {
        (0, access_1.assertPermission)(user, 'settings.manage', branchId);
        try {
            return await this.prisma.$transaction(async (tx) => {
                const branch = await tx.branch.findUnique({
                    where: { id: branchId },
                    select: { id: true, code: true, name: true },
                });
                if (!branch) {
                    throw new common_1.NotFoundException('Chi nhánh không tồn tại');
                }
                const [companyRow, existingBranchRow] = await Promise.all([
                    tx.systemSetting.findFirst({ where: { scopeType: client_1.ScopeType.COMPANY } }),
                    tx.systemSetting.findUnique({ where: { branchId } }),
                ]);
                const currentVersion = existingBranchRow?.version ?? 0;
                if (currentVersion !== dto.expectedVersion) {
                    throw new common_1.ConflictException('Cấu hình chi nhánh đã được cập nhật bởi người khác, vui lòng tải lại trang');
                }
                const beforeScoped = (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, existingBranchRow, branch);
                const beforeEff = beforeScoped.effective;
                const nextOverrideStacking = dto.overrideStacking ?? existingBranchRow?.overrideStacking ?? false;
                const nextOverrideOptimization = dto.overrideOptimization ?? existingBranchRow?.overrideOptimization ?? false;
                const nextOverrideCostPenalty = dto.overrideCostPenalty ?? existingBranchRow?.overrideCostPenalty ?? false;
                const nextStacking = {
                    ...beforeEff.stacking,
                    ...(dto.stacking ?? {}),
                };
                const mergedBranchMaxTimeSeconds = dto.optimization?.maxTimeSeconds ?? beforeEff.optimization.maxTimeSeconds;
                const nextOptimization = {
                    ...beforeEff.optimization,
                    ...(dto.optimization ?? {}),
                    maxTimeSeconds: mergedBranchMaxTimeSeconds,
                    defaultSearchBudgetSeconds: (0, settings_types_1.deriveSearchBudgetSeconds)(mergedBranchMaxTimeSeconds),
                };
                const nextCostPenalty = {
                    ...beforeEff.costPenalty,
                    ...(dto.costPenalty ?? {}),
                };
                (0, settings_helpers_1.assertSettingsInvariants)({
                    optimization: nextOptimization,
                    costPenalty: nextCostPenalty,
                });
                const companyValues = (0, settings_helpers_1.extractCompanySettingValues)(companyRow);
                const dataPayload = {
                    overrideStacking: nextOverrideStacking,
                    stackingEnabled: nextOverrideStacking ? nextStacking.enabled : null,
                    stackingOwnerMode: nextOverrideStacking ? nextStacking.ownerMode : null,
                    stackingMaxTiers: nextOverrideStacking ? nextStacking.maxTiers : null,
                    stackingLiftClearanceMm: nextOverrideStacking ? nextStacking.liftClearanceMm : null,
                    stackingMaxTopLoadPercent: nextOverrideStacking ? nextStacking.maxTopLoadPercent : null,
                    overrideOptimization: nextOverrideOptimization,
                    defaultSearchBudgetSeconds: nextOverrideOptimization
                        ? nextOptimization.defaultSearchBudgetSeconds
                        : null,
                    maxOptimizationTimeSeconds: nextOverrideOptimization
                        ? nextOptimization.maxTimeSeconds
                        : null,
                    unassignedOrderPenaltyVnd: null,
                    maxRoutesPerDay: null,
                    enforceWeightBalance: nextOverrideOptimization ? nextOptimization.enforceWeightBalance : null,
                    weightBalancePenaltyVndPerPercent: null,
                    maxLateralImbalancePercent: nextOverrideOptimization ? nextOptimization.maxLateralImbalancePercent : null,
                    maxLongitudinalImbalancePercent: nextOverrideOptimization ? nextOptimization.maxLongitudinalImbalancePercent : null,
                    hybridSeedCount: nextOverrideOptimization ? nextOptimization.hybridSeedCount : null,
                    earlyStopPatience: null,
                    dispatchPreparationMinutes: nextOverrideOptimization
                        ? nextOptimization.dispatchPreparationMinutes
                        : null,
                    demoAllowOverride: null,
                    overrideCostPenalty: nextOverrideCostPenalty,
                    fuelPricePerLiter: nextOverrideCostPenalty ? nextCostPenalty.fuelPricePerLiter : null,
                    monthlyWorkingMinutes: nextOverrideCostPenalty
                        ? nextCostPenalty.monthlyWorkingMinutes
                        : null,
                    workStartTime: nextOverrideCostPenalty ? nextCostPenalty.workStartTime : null,
                    workEndTime: nextOverrideCostPenalty ? nextCostPenalty.workEndTime : null,
                    deliveryGraceDays: nextOverrideCostPenalty ? nextCostPenalty.deliveryGraceDays : null,
                    lateDeliveryPenaltyMode: nextOverrideCostPenalty
                        ? (0, settings_types_1.resolveLatePenaltyModeFromVnd)(nextCostPenalty.lateDeliveryPenaltyValue)
                        : null,
                    lateDeliveryPenaltyValue: nextOverrideCostPenalty
                        ? nextCostPenalty.lateDeliveryPenaltyValue
                        : null,
                    updatedById: user.id,
                };
                let savedBranchRow;
                if (!existingBranchRow) {
                    savedBranchRow = await tx.systemSetting.create({
                        data: {
                            scopeType: client_1.ScopeType.BRANCH,
                            branchId,
                            version: 1,
                            ...dataPayload,
                        },
                    });
                }
                else {
                    const updated = await tx.systemSetting.updateMany({
                        where: { id: existingBranchRow.id, version: dto.expectedVersion },
                        data: {
                            version: { increment: 1 },
                            ...dataPayload,
                        },
                    });
                    if (updated.count !== 1) {
                        throw new common_1.ConflictException('Cấu hình chi nhánh đã được cập nhật bởi người khác, vui lòng tải lại trang');
                    }
                    savedBranchRow = await tx.systemSetting.findUniqueOrThrow({
                        where: { id: existingBranchRow.id },
                    });
                }
                const syncedCost = nextOverrideCostPenalty ? nextCostPenalty : companyValues.costPenalty;
                await tx.branch.update({
                    where: { id: branchId },
                    data: {
                        fuelPricePerLiter: syncedCost.fuelPricePerLiter,
                        monthlyWorkingMinutes: syncedCost.monthlyWorkingMinutes,
                        workStartTime: syncedCost.workStartTime,
                        workEndTime: syncedCost.workEndTime,
                        deliveryGraceDays: syncedCost.deliveryGraceDays,
                        lateDeliveryPenaltyMode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(syncedCost.lateDeliveryPenaltyValue),
                        lateDeliveryPenaltyValue: syncedCost.lateDeliveryPenaltyValue,
                    },
                });
                const afterScoped = (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, savedBranchRow, branch);
                const changes = (0, settings_helpers_1.computeSettingsDiff)({
                    overrides: beforeEff.overrides,
                    stacking: beforeEff.stacking,
                    optimization: beforeEff.optimization,
                    costPenalty: beforeEff.costPenalty,
                }, {
                    overrides: afterScoped.effective.overrides,
                    stacking: afterScoped.effective.stacking,
                    optimization: afterScoped.effective.optimization,
                    costPenalty: afterScoped.effective.costPenalty,
                });
                await tx.auditLog.create({
                    data: {
                        entityType: SETTING_AUDIT_ENTITY,
                        entityId: branchId,
                        action: 'UPDATE_BRANCH_SETTINGS',
                        performedBy: user.username,
                        actorUserId: user.id,
                        details: JSON.stringify({
                            scopeType: 'BRANCH',
                            branchId: branch.id,
                            branchCode: branch.code,
                            branchName: branch.name,
                            settingsId: savedBranchRow.id,
                        }),
                        changeSummary: {
                            versionFrom: currentVersion,
                            versionTo: savedBranchRow.version,
                            changes,
                        },
                    },
                });
                return afterScoped;
            });
        }
        catch (error) {
            if ((0, settings_helpers_1.isPrismaUniqueViolation)(error)) {
                throw new common_1.ConflictException('Cấu hình chi nhánh đang được cập nhật đồng thời, vui lòng tải lại trang');
            }
            throw error;
        }
    }
    async resetBranchOverrides(branchId, dto, user) {
        (0, access_1.assertPermission)(user, 'settings.manage', branchId);
        const groups = dto.groups && dto.groups.length > 0
            ? dto.groups
            : ['stacking', 'optimization', 'costPenalty'];
        return this.prisma.$transaction(async (tx) => {
            const branch = await tx.branch.findUnique({
                where: { id: branchId },
                select: { id: true, code: true, name: true },
            });
            if (!branch) {
                throw new common_1.NotFoundException('Chi nhánh không tồn tại');
            }
            const [companyRow, existingBranchRow] = await Promise.all([
                tx.systemSetting.findFirst({ where: { scopeType: client_1.ScopeType.COMPANY } }),
                tx.systemSetting.findUnique({ where: { branchId } }),
            ]);
            const currentVersion = existingBranchRow?.version ?? 0;
            if (currentVersion !== dto.expectedVersion) {
                throw new common_1.ConflictException('Cấu hình chi nhánh đã được cập nhật bởi người khác, vui lòng tải lại trang');
            }
            if (!existingBranchRow) {
                return (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, null, branch);
            }
            const beforeScoped = (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, existingBranchRow, branch);
            const resetStacking = groups.includes('stacking');
            const resetOptimization = groups.includes('optimization');
            const resetCostPenalty = groups.includes('costPenalty');
            const updateData = {
                version: { increment: 1 },
                updatedById: user.id,
                ...(resetStacking
                    ? {
                        overrideStacking: false,
                        stackingEnabled: null,
                        stackingOwnerMode: null,
                        stackingMaxTiers: null,
                        stackingLiftClearanceMm: null,
                        stackingMaxTopLoadPercent: null,
                    }
                    : {}),
                ...(resetOptimization
                    ? {
                        overrideOptimization: false,
                        defaultSearchBudgetSeconds: null,
                        maxOptimizationTimeSeconds: null,
                        hybridSeedCount: null,
                        earlyStopPatience: null,
                        dispatchPreparationMinutes: null,
                        unassignedOrderPenaltyVnd: null,
                        maxRoutesPerDay: null,
                        enforceWeightBalance: null,
                        weightBalancePenaltyVndPerPercent: null,
                        maxLateralImbalancePercent: null,
                        maxLongitudinalImbalancePercent: null,
                        demoAllowOverride: null,
                    }
                    : {}),
                ...(resetCostPenalty
                    ? {
                        overrideCostPenalty: false,
                        fuelPricePerLiter: null,
                        monthlyWorkingMinutes: null,
                        workStartTime: null,
                        workEndTime: null,
                        deliveryGraceDays: null,
                        lateDeliveryPenaltyMode: null,
                        lateDeliveryPenaltyValue: null,
                    }
                    : {}),
            };
            const updated = await tx.systemSetting.updateMany({
                where: { id: existingBranchRow.id, version: dto.expectedVersion },
                data: updateData,
            });
            if (updated.count !== 1) {
                throw new common_1.ConflictException('Cấu hình chi nhánh đã được cập nhật bởi người khác, vui lòng tải lại trang');
            }
            const companyValues = (0, settings_helpers_1.extractCompanySettingValues)(companyRow);
            if (resetCostPenalty) {
                await tx.branch.update({
                    where: { id: branchId },
                    data: {
                        fuelPricePerLiter: companyValues.costPenalty.fuelPricePerLiter,
                        monthlyWorkingMinutes: companyValues.costPenalty.monthlyWorkingMinutes,
                        workStartTime: companyValues.costPenalty.workStartTime,
                        workEndTime: companyValues.costPenalty.workEndTime,
                        deliveryGraceDays: companyValues.costPenalty.deliveryGraceDays,
                        lateDeliveryPenaltyMode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(companyValues.costPenalty.lateDeliveryPenaltyValue),
                        lateDeliveryPenaltyValue: companyValues.costPenalty.lateDeliveryPenaltyValue,
                    },
                });
            }
            const freshBranchRow = await tx.systemSetting.findUniqueOrThrow({
                where: { id: existingBranchRow.id },
            });
            const afterScoped = (0, settings_helpers_1.buildBranchScopedResponse)(companyRow, freshBranchRow, branch);
            const changes = (0, settings_helpers_1.computeSettingsDiff)({
                overrides: beforeScoped.effective.overrides,
                stacking: beforeScoped.effective.stacking,
                optimization: beforeScoped.effective.optimization,
                costPenalty: beforeScoped.effective.costPenalty,
            }, {
                overrides: afterScoped.effective.overrides,
                stacking: afterScoped.effective.stacking,
                optimization: afterScoped.effective.optimization,
                costPenalty: afterScoped.effective.costPenalty,
            });
            await tx.auditLog.create({
                data: {
                    entityType: SETTING_AUDIT_ENTITY,
                    entityId: branchId,
                    action: 'RESET_BRANCH_OVERRIDES',
                    performedBy: user.username,
                    actorUserId: user.id,
                    details: JSON.stringify({
                        scopeType: 'BRANCH',
                        branchId: branch.id,
                        branchCode: branch.code,
                        branchName: branch.name,
                        resetGroups: groups,
                        settingsId: freshBranchRow.id,
                    }),
                    changeSummary: {
                        versionFrom: currentVersion,
                        versionTo: freshBranchRow.version,
                        changes,
                    },
                },
            });
            return afterScoped;
        });
    }
    async syncBranchCostOverrideFromBranchUpdate(tx, branchId, branchData, actor) {
        const [branch, existingBranchRow] = await Promise.all([
            tx.branch.findUnique({
                where: { id: branchId },
                select: { id: true, code: true, name: true },
            }),
            tx.systemSetting.findUnique({ where: { branchId } }),
        ]);
        const fuelPricePerLiter = Number(branchData.fuelPricePerLiter);
        const lateDeliveryPenaltyValue = (0, settings_helpers_1.extractFixedLatePenaltyVnd)(branchData.lateDeliveryPenaltyMode, branchData.lateDeliveryPenaltyValue, 0);
        const lateDeliveryPenaltyMode = (0, settings_types_1.resolveLatePenaltyModeFromVnd)(lateDeliveryPenaltyValue);
        const currentVersion = existingBranchRow?.version ?? 0;
        let savedRow;
        if (!existingBranchRow) {
            savedRow = await tx.systemSetting.create({
                data: {
                    scopeType: client_1.ScopeType.BRANCH,
                    branchId,
                    version: 1,
                    overrideCostPenalty: true,
                    fuelPricePerLiter,
                    monthlyWorkingMinutes: branchData.monthlyWorkingMinutes,
                    workStartTime: branchData.workStartTime,
                    workEndTime: branchData.workEndTime,
                    deliveryGraceDays: branchData.deliveryGraceDays,
                    lateDeliveryPenaltyMode,
                    lateDeliveryPenaltyValue,
                    updatedById: actor.id,
                },
            });
        }
        else {
            savedRow = await tx.systemSetting.update({
                where: { id: existingBranchRow.id },
                data: {
                    version: { increment: 1 },
                    overrideCostPenalty: true,
                    fuelPricePerLiter,
                    monthlyWorkingMinutes: branchData.monthlyWorkingMinutes,
                    workStartTime: branchData.workStartTime,
                    workEndTime: branchData.workEndTime,
                    deliveryGraceDays: branchData.deliveryGraceDays,
                    lateDeliveryPenaltyMode,
                    lateDeliveryPenaltyValue,
                    updatedById: actor.id,
                },
            });
        }
        await tx.auditLog.create({
            data: {
                entityType: SETTING_AUDIT_ENTITY,
                entityId: branchId,
                action: 'SYNC_BRANCH_COST_SETTINGS',
                performedBy: actor.username,
                actorUserId: actor.id,
                details: JSON.stringify({
                    scopeType: 'BRANCH',
                    branchId,
                    branchCode: branch?.code ?? null,
                    branchName: branch?.name ?? null,
                    settingsId: savedRow.id,
                }),
                changeSummary: {
                    versionFrom: currentVersion,
                    versionTo: savedRow.version,
                    changes: {
                        'overrides.costPenalty': {
                            from: existingBranchRow?.overrideCostPenalty ?? false,
                            to: true,
                        },
                    },
                },
            },
        });
    }
    async getAuditLogs(user, query) {
        (0, access_1.assertPermission)(user, 'settings.read', query.branchId ?? undefined);
        const page = query.page ?? 1;
        const pageSize = query.pageSize ?? 20;
        const isCompanyAdmin = user.grants.some((grant) => grant.role === 'ADMIN' &&
            grant.scopeType === 'COMPANY' &&
            grant.branchId === null &&
            grant.permissions.includes('settings.read'));
        let entityFilter;
        if (query.branchId) {
            entityFilter = query.branchId;
        }
        else if (!isCompanyAdmin) {
            const allowedBranchIds = user.grants
                .filter((grant) => grant.scopeType === 'BRANCH' &&
                Boolean(grant.branchId) &&
                grant.permissions.includes('settings.read'))
                .map((grant) => grant.branchId);
            entityFilter = { in: ['COMPANY', ...allowedBranchIds] };
        }
        const where = {
            entityType: SETTING_AUDIT_ENTITY,
            ...(entityFilter ? { entityId: entityFilter } : {}),
        };
        const [total, items] = await this.prisma.$transaction([
            this.prisma.auditLog.count({ where }),
            this.prisma.auditLog.findMany({
                where,
                orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
                skip: (page - 1) * pageSize,
                take: pageSize,
                include: {
                    actorUser: {
                        select: { id: true, username: true, fullName: true },
                    },
                },
            }),
        ]);
        return {
            items: items.map((row) => {
                let parsedDetails = null;
                if (row.details) {
                    try {
                        parsedDetails = JSON.parse(row.details);
                    }
                    catch {
                        parsedDetails = null;
                    }
                }
                return {
                    id: row.id,
                    entityId: row.entityId,
                    action: row.action,
                    performedBy: row.performedBy,
                    actorFullName: row.actorUser?.fullName ?? null,
                    timestamp: row.timestamp.toISOString(),
                    details: parsedDetails,
                    changeSummary: row.changeSummary ?? null,
                };
            }),
            total,
            page,
            pageSize,
        };
    }
    async syncNonOverriddenBranchesCost(tx, cost) {
        const overriddenRows = await tx.systemSetting.findMany({
            where: { scopeType: client_1.ScopeType.BRANCH, overrideCostPenalty: true },
            select: { branchId: true },
        });
        const overriddenIds = overriddenRows
            .map((row) => row.branchId)
            .filter((id) => Boolean(id));
        await tx.branch.updateMany({
            where: overriddenIds.length > 0 ? { id: { notIn: overriddenIds } } : {},
            data: {
                fuelPricePerLiter: cost.fuelPricePerLiter,
                monthlyWorkingMinutes: cost.monthlyWorkingMinutes,
                workStartTime: cost.workStartTime,
                workEndTime: cost.workEndTime,
                deliveryGraceDays: cost.deliveryGraceDays,
                lateDeliveryPenaltyMode: (0, settings_types_1.resolveLatePenaltyModeFromVnd)(cost.lateDeliveryPenaltyValue),
                lateDeliveryPenaltyValue: cost.lateDeliveryPenaltyValue,
            },
        });
    }
};
exports.SettingsService = SettingsService;
exports.SettingsService = SettingsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], SettingsService);
//# sourceMappingURL=settings.service.js.map