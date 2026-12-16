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
exports.FailedDeliveryDto = exports.RejectAssignmentDto = exports.AssignmentReasonDto = exports.AssignmentResponseDto = exports.AssignmentQuery = void 0;
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
class AssignmentQuery {
    constructor() {
        this.page = 1;
        this.limit = 20;
    }
}
exports.AssignmentQuery = AssignmentQuery;
__decorate([
    (0, class_transformer_1.Type)(() => Number),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(100000),
    __metadata("design:type", Object)
], AssignmentQuery.prototype, "page", void 0);
__decorate([
    (0, class_transformer_1.Type)(() => Number),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(50),
    __metadata("design:type", Object)
], AssignmentQuery.prototype, "limit", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(["ASSIGNED", "ACCEPTED", "REJECTED"]),
    __metadata("design:type", String)
], AssignmentQuery.prototype, "status", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsISO8601)({ strict: true }),
    __metadata("design:type", String)
], AssignmentQuery.prototype, "from", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsISO8601)({ strict: true }),
    __metadata("design:type", String)
], AssignmentQuery.prototype, "to", void 0);
class AssignmentResponseDto {
}
exports.AssignmentResponseDto = AssignmentResponseDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], AssignmentResponseDto.prototype, "expectedVersion", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], AssignmentResponseDto.prototype, "expectedTripVersion", void 0);
class AssignmentReasonDto extends AssignmentResponseDto {
}
exports.AssignmentReasonDto = AssignmentReasonDto;
__decorate([
    (0, class_transformer_1.Transform)(({ value }) => typeof value === "string" ? value.trim() : value),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MinLength)(1),
    (0, class_validator_1.MaxLength)(1000),
    __metadata("design:type", String)
], AssignmentReasonDto.prototype, "reason", void 0);
class RejectAssignmentDto extends AssignmentReasonDto {
}
exports.RejectAssignmentDto = RejectAssignmentDto;
class FailedDeliveryDto extends AssignmentReasonDto {
}
exports.FailedDeliveryDto = FailedDeliveryDto;
//# sourceMappingURL=driver-mobile.dto.js.map