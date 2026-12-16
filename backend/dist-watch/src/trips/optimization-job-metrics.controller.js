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
exports.OptimizationJobMetricsController = void 0;
const common_1 = require("@nestjs/common");
const passport_1 = require("@nestjs/passport");
const client_1 = require("@prisma/client");
const roles_decorator_1 = require("../auth/roles.decorator");
const roles_guard_1 = require("../auth/roles.guard");
const optimization_job_metrics_service_1 = require("./optimization-job-metrics.service");
let OptimizationJobMetricsController = class OptimizationJobMetricsController {
    constructor(metricsService) {
        this.metricsService = metricsService;
    }
    getMetrics() {
        return this.metricsService.getSnapshot();
    }
};
exports.OptimizationJobMetricsController = OptimizationJobMetricsController;
__decorate([
    (0, common_1.Get)('metrics'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", void 0)
], OptimizationJobMetricsController.prototype, "getMetrics", null);
exports.OptimizationJobMetricsController = OptimizationJobMetricsController = __decorate([
    (0, common_1.Controller)('admin/optimization-jobs'),
    (0, common_1.UseGuards)((0, passport_1.AuthGuard)('jwt'), roles_guard_1.RolesGuard),
    (0, roles_decorator_1.Roles)(client_1.Role.ADMIN),
    __metadata("design:paramtypes", [optimization_job_metrics_service_1.OptimizationJobMetricsService])
], OptimizationJobMetricsController);
//# sourceMappingURL=optimization-job-metrics.controller.js.map