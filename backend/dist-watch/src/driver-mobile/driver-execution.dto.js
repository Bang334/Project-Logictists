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
exports.ReturnToHubDto = exports.ConfirmTaskDto = exports.StartStopDto = exports.EnhancedFailedDeliveryDto = exports.DELIVERY_FAILURE_CATEGORIES = void 0;
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
const driver_mobile_dto_1 = require("./driver-mobile.dto");
exports.DELIVERY_FAILURE_CATEGORIES = [
    'CUSTOMER_BUSY',
    'UNREACHABLE',
    'REFUSED',
    'OTHER',
];
class EnhancedFailedDeliveryDto extends driver_mobile_dto_1.FailedDeliveryDto {
}
exports.EnhancedFailedDeliveryDto = EnhancedFailedDeliveryDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(exports.DELIVERY_FAILURE_CATEGORIES),
    __metadata("design:type", String)
], EnhancedFailedDeliveryDto.prototype, "failureCategory", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsDateString)(),
    __metadata("design:type", String)
], EnhancedFailedDeliveryDto.prototype, "requestedRedeliveryAt", void 0);
class StartStopDto {
}
exports.StartStopDto = StartStopDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], StartStopDto.prototype, "expectedVersion", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], StartStopDto.prototype, "expectedTripVersion", void 0);
class ConfirmTaskDto extends StartStopDto {
}
exports.ConfirmTaskDto = ConfirmTaskDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsDateString)(),
    __metadata("design:type", String)
], ConfirmTaskDto.prototype, "occurredAt", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(({ value }) => typeof value === 'string' ? value.trim() : value),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(500),
    __metadata("design:type", String)
], ConfirmTaskDto.prototype, "notes", void 0);
class ReturnToHubDto {
}
exports.ReturnToHubDto = ReturnToHubDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], ReturnToHubDto.prototype, "expectedVersion", void 0);
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], ReturnToHubDto.prototype, "expectedTripVersion", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], ReturnToHubDto.prototype, "hubLocationId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsDateString)(),
    __metadata("design:type", String)
], ReturnToHubDto.prototype, "occurredAt", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(({ value }) => typeof value === 'string' ? value.trim() : value),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(500),
    __metadata("design:type", String)
], ReturnToHubDto.prototype, "notes", void 0);
//# sourceMappingURL=driver-execution.dto.js.map