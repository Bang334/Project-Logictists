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
exports.TollCorridorInputDto = exports.WorkPolicyInputDto = void 0;
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z0-9_-]{1,32}$/;
class DrivingLimitsDto {
}
__decorate([
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], DrivingLimitsDto.prototype, "enabled", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(604800),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "maxContinuousDrivingSec", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(604800),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "shortRestDurationSec", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(604800),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "maxDailyDrivingSec", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(604800),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "dailyRestDurationSec", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(604800),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "maxWeeklyDrivingSec", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(604800),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "minInterTripRestSec", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(2147483647),
    __metadata("design:type", Number)
], DrivingLimitsDto.prototype, "overnightAllowanceVnd", void 0);
__decorate([
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], DrivingLimitsDto.prototype, "restAllowanceDuringService", void 0);
class WorkPolicyInputDto {
}
exports.WorkPolicyInputDto = WorkPolicyInputDto;
__decorate([
    (0, class_validator_1.Matches)(CODE),
    __metadata("design:type", String)
], WorkPolicyInputDto.prototype, "code", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(2147483647),
    __metadata("design:type", Number)
], WorkPolicyInputDto.prototype, "revision", void 0);
__decorate([
    (0, class_validator_1.Matches)(DATE_ONLY),
    (0, class_validator_1.IsDateString)({ strict: true }),
    __metadata("design:type", String)
], WorkPolicyInputDto.prototype, "effectiveFrom", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.Matches)(DATE_ONLY),
    (0, class_validator_1.IsDateString)({ strict: true }),
    __metadata("design:type", Object)
], WorkPolicyInputDto.prototype, "effectiveTo", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(255),
    __metadata("design:type", Object)
], WorkPolicyInputDto.prototype, "approvalReference", void 0);
__decorate([
    (0, class_validator_1.IsDefined)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => DrivingLimitsDto),
    __metadata("design:type", DrivingLimitsDto)
], WorkPolicyInputDto.prototype, "limits", void 0);
class TollCorridorInputDto {
}
exports.TollCorridorInputDto = TollCorridorInputDto;
__decorate([
    (0, class_validator_1.Matches)(CODE),
    __metadata("design:type", String)
], TollCorridorInputDto.prototype, "fromProvinceCode", void 0);
__decorate([
    (0, class_validator_1.Matches)(CODE),
    __metadata("design:type", String)
], TollCorridorInputDto.prototype, "toProvinceCode", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(120),
    __metadata("design:type", Object)
], TollCorridorInputDto.prototype, "highwayName", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(2147483647),
    __metadata("design:type", Number)
], TollCorridorInputDto.prototype, "baseTollVnd", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)(),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(10000),
    __metadata("design:type", Object)
], TollCorridorInputDto.prototype, "distanceHintKm", void 0);
__decorate([
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], TollCorridorInputDto.prototype, "active", void 0);
//# sourceMappingURL=transport-settings.dto.js.map