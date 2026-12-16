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
exports.SettingAuditLogsQueryDto = exports.ResetBranchOverridesDto = exports.UpdateBranchSettingsDto = exports.UpdateCompanySettingsDto = exports.CostPenaltySettingsInputDto = exports.OptimizationSettingsInputDto = exports.StackingSettingsInputDto = void 0;
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
const client_1 = require("@prisma/client");
const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
class StackingSettingsInputDto {
}
exports.StackingSettingsInputDto = StackingSettingsInputDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], StackingSettingsInputDto.prototype, "enabled", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsEnum)(client_1.StackingOwnerMode),
    __metadata("design:type", String)
], StackingSettingsInputDto.prototype, "ownerMode", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(2),
    (0, class_validator_1.Max)(20),
    __metadata("design:type", Number)
], StackingSettingsInputDto.prototype, "maxTiers", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(5000),
    __metadata("design:type", Number)
], StackingSettingsInputDto.prototype, "liftClearanceMm", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(100),
    __metadata("design:type", Number)
], StackingSettingsInputDto.prototype, "maxTopLoadPercent", void 0);
class OptimizationSettingsInputDto {
}
exports.OptimizationSettingsInputDto = OptimizationSettingsInputDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(3600),
    __metadata("design:type", Number)
], OptimizationSettingsInputDto.prototype, "defaultSearchBudgetSeconds", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(5),
    (0, class_validator_1.Max)(3600),
    __metadata("design:type", Number)
], OptimizationSettingsInputDto.prototype, "maxTimeSeconds", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(20),
    __metadata("design:type", Number)
], OptimizationSettingsInputDto.prototype, "hybridSeedCount", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(240),
    __metadata("design:type", Number)
], OptimizationSettingsInputDto.prototype, "dispatchPreparationMinutes", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], OptimizationSettingsInputDto.prototype, "enforceWeightBalance", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)(),
    (0, class_validator_1.Min)(0.01),
    (0, class_validator_1.Max)(100),
    __metadata("design:type", Object)
], OptimizationSettingsInputDto.prototype, "maxLateralImbalancePercent", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)(),
    (0, class_validator_1.Min)(0.01),
    (0, class_validator_1.Max)(100),
    __metadata("design:type", Object)
], OptimizationSettingsInputDto.prototype, "maxLongitudinalImbalancePercent", void 0);
class CostPenaltySettingsInputDto {
}
exports.CostPenaltySettingsInputDto = CostPenaltySettingsInputDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(10_000_000),
    __metadata("design:type", Number)
], CostPenaltySettingsInputDto.prototype, "fuelPricePerLiter", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(60),
    (0, class_validator_1.Max)(44_640),
    __metadata("design:type", Number)
], CostPenaltySettingsInputDto.prototype, "monthlyWorkingMinutes", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.Matches)(TIME_HH_MM_REGEX, {
        message: 'Giờ bắt đầu ca phải đúng định dạng HH:mm',
    }),
    __metadata("design:type", String)
], CostPenaltySettingsInputDto.prototype, "workStartTime", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.Matches)(TIME_HH_MM_REGEX, {
        message: 'Giờ kết thúc ca phải đúng định dạng HH:mm',
    }),
    __metadata("design:type", String)
], CostPenaltySettingsInputDto.prototype, "workEndTime", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(365),
    __metadata("design:type", Number)
], CostPenaltySettingsInputDto.prototype, "deliveryGraceDays", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(1_000_000_000),
    __metadata("design:type", Number)
], CostPenaltySettingsInputDto.prototype, "lateDeliveryPenaltyValue", void 0);
class UpdateCompanySettingsDto {
}
exports.UpdateCompanySettingsDto = UpdateCompanySettingsDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], UpdateCompanySettingsDto.prototype, "expectedVersion", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => StackingSettingsInputDto),
    __metadata("design:type", StackingSettingsInputDto)
], UpdateCompanySettingsDto.prototype, "stacking", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => OptimizationSettingsInputDto),
    __metadata("design:type", OptimizationSettingsInputDto)
], UpdateCompanySettingsDto.prototype, "optimization", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => CostPenaltySettingsInputDto),
    __metadata("design:type", CostPenaltySettingsInputDto)
], UpdateCompanySettingsDto.prototype, "costPenalty", void 0);
class UpdateBranchSettingsDto {
}
exports.UpdateBranchSettingsDto = UpdateBranchSettingsDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    __metadata("design:type", Number)
], UpdateBranchSettingsDto.prototype, "expectedVersion", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], UpdateBranchSettingsDto.prototype, "overrideStacking", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => StackingSettingsInputDto),
    __metadata("design:type", StackingSettingsInputDto)
], UpdateBranchSettingsDto.prototype, "stacking", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], UpdateBranchSettingsDto.prototype, "overrideOptimization", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => OptimizationSettingsInputDto),
    __metadata("design:type", OptimizationSettingsInputDto)
], UpdateBranchSettingsDto.prototype, "optimization", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], UpdateBranchSettingsDto.prototype, "overrideCostPenalty", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => CostPenaltySettingsInputDto),
    __metadata("design:type", CostPenaltySettingsInputDto)
], UpdateBranchSettingsDto.prototype, "costPenalty", void 0);
class ResetBranchOverridesDto {
}
exports.ResetBranchOverridesDto = ResetBranchOverridesDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    __metadata("design:type", Number)
], ResetBranchOverridesDto.prototype, "expectedVersion", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(3),
    (0, class_validator_1.IsIn)(['stacking', 'optimization', 'costPenalty'], { each: true }),
    __metadata("design:type", Array)
], ResetBranchOverridesDto.prototype, "groups", void 0);
class SettingAuditLogsQueryDto {
}
exports.SettingAuditLogsQueryDto = SettingAuditLogsQueryDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], SettingAuditLogsQueryDto.prototype, "branchId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Type)(() => Number),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], SettingAuditLogsQueryDto.prototype, "page", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Type)(() => Number),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(100),
    __metadata("design:type", Number)
], SettingAuditLogsQueryDto.prototype, "pageSize", void 0);
//# sourceMappingURL=settings.dto.js.map