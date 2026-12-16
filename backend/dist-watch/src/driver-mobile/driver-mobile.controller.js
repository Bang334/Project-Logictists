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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DriverMobileController = void 0;
const common_1 = require("@nestjs/common");
const access_1 = require("../auth/access");
const driver_mobile_dto_1 = require("./driver-mobile.dto");
const driver_continuation_service_1 = require("./driver-continuation.service");
const driver_execution_dto_1 = require("./driver-execution.dto");
const driver_mobile_service_1 = require("./driver-mobile.service");
let DriverMobileController = class DriverMobileController {
    constructor(service, continuation) {
        this.service = service;
        this.continuation = continuation;
    }
    startStop(req, id, stopId, key, dto) {
        return this.continuation.startStop(req.user, id, stopId, key, dto);
    }
    confirmPickup(req, id, taskId, key, dto) {
        return this.continuation.confirmPickupTask(req.user, id, taskId, key, dto);
    }
    confirmDelivery(req, id, taskId, key, dto) {
        return this.continuation.confirmDeliveryTask(req.user, id, taskId, key, dto);
    }
    reportDeliveryFailure(req, id, taskId, key, dto) {
        return this.continuation.reportDeliveryFailure(req.user, id, taskId, key, dto);
    }
    returnToHub(req, id, stopId, key, dto) {
        return this.continuation.confirmReturnToHub(req.user, id, stopId, key, dto);
    }
    me(req) {
        return this.service.me(req.user);
    }
    list(req, query) {
        return this.service.list(req.user, query);
    }
    detail(req, id) {
        return this.service.detail(req.user, id);
    }
    accept(req, id, key, dto) {
        return this.service.respond(req.user, id, key, dto, "ACCEPTED");
    }
    reject(req, id, key, dto) {
        return this.service.respond(req.user, id, key, dto, "REJECTED", dto.reason);
    }
};
exports.DriverMobileController = DriverMobileController;
__decorate([
    (0, common_1.Post)("assignments/:id/stops/:stopId/start"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Param)("stopId", common_1.ParseUUIDPipe)),
    __param(3, (0, common_1.Headers)("idempotency-key")),
    __param(4, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object, driver_execution_dto_1.StartStopDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "startStop", null);
__decorate([
    (0, common_1.Post)("assignments/:id/tasks/:taskId/pickup-confirm"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Param)("taskId", common_1.ParseUUIDPipe)),
    __param(3, (0, common_1.Headers)("idempotency-key")),
    __param(4, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object, driver_execution_dto_1.ConfirmTaskDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "confirmPickup", null);
__decorate([
    (0, common_1.Post)("assignments/:id/tasks/:taskId/delivery-confirm"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Param)("taskId", common_1.ParseUUIDPipe)),
    __param(3, (0, common_1.Headers)("idempotency-key")),
    __param(4, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object, driver_execution_dto_1.ConfirmTaskDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "confirmDelivery", null);
__decorate([
    (0, common_1.Post)("assignments/:id/tasks/:taskId/delivery-failure"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Param)("taskId", common_1.ParseUUIDPipe)),
    __param(3, (0, common_1.Headers)("idempotency-key")),
    __param(4, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object, driver_execution_dto_1.EnhancedFailedDeliveryDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "reportDeliveryFailure", null);
__decorate([
    (0, common_1.Post)("assignments/:id/stops/:stopId/return-to-hub"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Param)("stopId", common_1.ParseUUIDPipe)),
    __param(3, (0, common_1.Headers)("idempotency-key")),
    __param(4, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, Object, driver_execution_dto_1.ReturnToHubDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "returnToHub", null);
__decorate([
    (0, common_1.Get)("me"),
    (0, access_1.RequirePermission)("driver.profile.read"),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "me", null);
__decorate([
    (0, common_1.Get)("assignments"),
    (0, access_1.RequirePermission)("driver.assignments.read"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, driver_mobile_dto_1.AssignmentQuery]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "list", null);
__decorate([
    (0, common_1.Get)("assignments/:id"),
    (0, access_1.RequirePermission)("driver.assignments.read"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "detail", null);
__decorate([
    (0, common_1.Post)("assignments/:id/accept"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Headers)("idempotency-key")),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object, driver_mobile_dto_1.AssignmentResponseDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "accept", null);
__decorate([
    (0, common_1.Post)("assignments/:id/reject"),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)("driver.assignments.respond"),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)("id", common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Headers)("idempotency-key")),
    __param(3, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object, driver_mobile_dto_1.RejectAssignmentDto]),
    __metadata("design:returntype", void 0)
], DriverMobileController.prototype, "reject", null);
exports.DriverMobileController = DriverMobileController = __decorate([
    (0, common_1.Controller)("driver"),
    __metadata("design:paramtypes", [driver_mobile_service_1.DriverMobileService,
        driver_continuation_service_1.DriverContinuationService])
], DriverMobileController);
//# sourceMappingURL=driver-mobile.controller.js.map