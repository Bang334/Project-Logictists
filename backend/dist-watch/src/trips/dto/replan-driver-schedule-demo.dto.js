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
exports.ApplyDriverScheduleDemoDto = exports.StartDriverScheduleDemoDto = exports.ReplanDriverScheduleDemoDto = void 0;
const class_validator_1 = require("class-validator");
const DEMO_ORDER_IDS = ['MOI-01', 'MOI-02', 'MOI-03', 'MOI-04', 'MOI-05'];
class ReplanDriverScheduleDemoDto {
}
exports.ReplanDriverScheduleDemoDto = ReplanDriverScheduleDemoDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(2),
    (0, class_validator_1.Max)(7),
    __metadata("design:type", Number)
], ReplanDriverScheduleDemoDto.prototype, "day", void 0);
__decorate([
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], ReplanDriverScheduleDemoDto.prototype, "previousSnapshotId", void 0);
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(DEMO_ORDER_IDS.length),
    (0, class_validator_1.ArrayUnique)(),
    (0, class_validator_1.IsIn)(DEMO_ORDER_IDS, { each: true }),
    __metadata("design:type", Array)
], ReplanDriverScheduleDemoDto.prototype, "addedOrderIds", void 0);
class StartDriverScheduleDemoDto {
}
exports.StartDriverScheduleDemoDto = StartDriverScheduleDemoDto;
__decorate([
    (0, class_validator_1.IsUUID)(),
    __metadata("design:type", String)
], StartDriverScheduleDemoDto.prototype, "requestId", void 0);
class ApplyDriverScheduleDemoDto {
}
exports.ApplyDriverScheduleDemoDto = ApplyDriverScheduleDemoDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    (0, class_validator_1.Max)(3),
    __metadata("design:type", Number)
], ApplyDriverScheduleDemoDto.prototype, "candidateNumber", void 0);
//# sourceMappingURL=replan-driver-schedule-demo.dto.js.map