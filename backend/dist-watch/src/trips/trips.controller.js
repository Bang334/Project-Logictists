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
exports.TripsController = void 0;
const access_1 = require("../auth/access");
const common_1 = require("@nestjs/common");
const trips_service_1 = require("./trips.service");
const create_trip_dto_1 = require("./dto/create-trip.dto");
const client_1 = require("@prisma/client");
const optimize_trip_dto_1 = require("./dto/optimize-trip.dto");
const run_automatic_optimization_dto_1 = require("./dto/run-automatic-optimization.dto");
const run_demo_optimization_dto_1 = require("./dto/run-demo-optimization.dto");
const replan_driver_schedule_demo_dto_1 = require("./dto/replan-driver-schedule-demo.dto");
const optimization_jobs_service_1 = require("./optimization-jobs.service");
const roles_decorator_1 = require("../auth/roles.decorator");
const publish_trip_dto_1 = require("./dto/publish-trip.dto");
const update_trip_plan_dto_1 = require("./dto/update-trip-plan.dto");
const apply_optimization_candidate_dto_1 = require("./dto/apply-optimization-candidate.dto");
const detach_unpicked_orders_dto_1 = require("./dto/detach-unpicked-orders.dto");
let TripsController = class TripsController {
    constructor(tripsService, optimizationJobs) {
        this.tripsService = tripsService;
        this.optimizationJobs = optimizationJobs;
    }
    findAll(req, status, branchId) {
        return this.tripsService.findAll(req.user, status, branchId);
    }
    create(req, createTripDto) {
        return this.tripsService.create(createTripDto, req.user);
    }
    getDemoCases() {
        return this.tripsService.getDemoCases();
    }
    getDemoCasePayload(caseId) {
        return this.tripsService.getDemoCasePayload(caseId);
    }
    runDemoOptimization(body) {
        return this.tripsService.runDemoOptimization(body);
    }
    getDriverScheduleDemo() {
        return this.tripsService.requestDriverScheduleDemo();
    }
    startDriverScheduleDemo(req, body) {
        return this.tripsService.requestDriverScheduleDemo('/jobs', { owner_id: req.user.id, request_id: body.requestId });
    }
    getDriverScheduleDemoJob(req, id) {
        return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}`, undefined, { owner_id: req.user.id });
    }
    cancelDriverScheduleDemoJob(req, id) {
        return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}/cancel`, { owner_id: req.user.id });
    }
    applyDriverScheduleDemoJob(req, id, body) {
        return this.tripsService.requestDriverScheduleDemo(`/jobs/${id}/apply`, { owner_id: req.user.id, candidate_number: body.candidateNumber });
    }
    applyDriverScheduleDemoDay(req, id) {
        return this.tripsService.requestDriverScheduleDemo(`/snapshots/${id}/apply`, { owner_id: req.user.id });
    }
    replanDriverScheduleDemo(req, body) {
        return this.tripsService.requestDriverScheduleDemo('/replan', { day: body.day, previous_snapshot_id: body.previousSnapshotId,
            added_order_ids: body.addedOrderIds, owner_id: req.user.id });
    }
    startDriverScheduleReplan(req, body) {
        return this.tripsService.requestDriverScheduleDemo('/replan/jobs', { day: body.day, previous_snapshot_id: body.previousSnapshotId,
            added_order_ids: body.addedOrderIds, owner_id: req.user.id });
    }
    getDriverScheduleReplan(req, id) {
        return this.tripsService.requestDriverScheduleDemo(`/replan/jobs/${id}`, undefined, { owner_id: req.user.id });
    }
    optimize(req, body) {
        return this.tripsService.runOptimization(body, req.user);
    }
    runAutomaticOptimization(req, body) {
        return this.optimizationJobs.create(req.user, body);
    }
    listAutomaticOptimizationJobs(req, branchId) {
        return this.optimizationJobs.list(req.user, branchId);
    }
    getLatestAutomaticOptimizationJob(req, branchId) {
        return this.optimizationJobs.getLatestRestorable(req.user, branchId);
    }
    getAutomaticOptimizationJob(req, jobId) {
        return this.optimizationJobs.get(req.user, jobId);
    }
    cancelAutomaticOptimizationJob(req, jobId) {
        return this.optimizationJobs.cancel(req.user, jobId);
    }
    applyAutomaticOptimizationJob(req, jobId, body) {
        return this.optimizationJobs.apply(req.user, jobId, body.candidateNumber);
    }
    getAutomaticOptimizationCandidate(req, jobId, candidateNumber) {
        return this.optimizationJobs.getCandidate(req.user, jobId, candidateNumber);
    }
    async exportAutomaticOptimizationCandidates(req, jobId) {
        const exported = await this.optimizationJobs.exportCandidates(req.user, jobId);
        return new common_1.StreamableFile(exported.buffer, {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            disposition: `attachment; filename="${exported.filename}"`,
        });
    }
    getLoadProfile(req, id) {
        return this.tripsService.getLoadProfile(id, req.user);
    }
    getLoadPlan(req, id) {
        return this.tripsService.getLoadPlan(id, req.user);
    }
    findOne(req, id) {
        return this.tripsService.findOneAuthorized(id, req.user);
    }
    publish(req, id, body) {
        return this.tripsService.publish(id, body, req.user);
    }
    updatePlan(req, id, body) {
        return this.tripsService.updatePlan(id, body, req.user);
    }
    detachUnpicked(req, id, body) {
        return this.tripsService.detachUnpickedOrders(id, body, req.user);
    }
};
exports.TripsController = TripsController;
__decorate([
    (0, common_1.Get)(),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('status')),
    __param(2, (0, common_1.Query)('branchId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "findAll", null);
__decorate([
    (0, common_1.Post)(),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, create_trip_dto_1.CreateTripDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "create", null);
__decorate([
    (0, common_1.Get)('demo/cases'),
    (0, access_1.RequirePermission)('trips.read'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getDemoCases", null);
__decorate([
    (0, common_1.Get)('demo/cases/:caseId'),
    (0, access_1.RequirePermission)('trips.read'),
    __param(0, (0, common_1.Param)('caseId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getDemoCasePayload", null);
__decorate([
    (0, common_1.Post)('demo/run'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [run_demo_optimization_dto_1.RunDemoOptimizationDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "runDemoOptimization", null);
__decorate([
    (0, common_1.Get)('demo/driver-schedule'),
    (0, common_1.Header)('Cache-Control', 'no-store'),
    (0, access_1.RequirePermission)('trips.plan'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getDriverScheduleDemo", null);
__decorate([
    (0, common_1.Post)('demo/driver-schedule/jobs'),
    (0, common_1.HttpCode)(202),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, replan_driver_schedule_demo_dto_1.StartDriverScheduleDemoDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "startDriverScheduleDemo", null);
__decorate([
    (0, common_1.Get)('demo/driver-schedule/jobs/:id'),
    (0, common_1.Header)('Cache-Control', 'no-store'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getDriverScheduleDemoJob", null);
__decorate([
    (0, common_1.Post)('demo/driver-schedule/jobs/:id/cancel'),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "cancelDriverScheduleDemoJob", null);
__decorate([
    (0, common_1.Post)('demo/driver-schedule/jobs/:id/apply'),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, replan_driver_schedule_demo_dto_1.ApplyDriverScheduleDemoDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "applyDriverScheduleDemoJob", null);
__decorate([
    (0, common_1.Post)('demo/driver-schedule/snapshots/:id/apply'),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "applyDriverScheduleDemoDay", null);
__decorate([
    (0, common_1.Post)('demo/driver-schedule/replan'),
    (0, common_1.HttpCode)(200),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, replan_driver_schedule_demo_dto_1.ReplanDriverScheduleDemoDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "replanDriverScheduleDemo", null);
__decorate([
    (0, common_1.Post)('demo/driver-schedule/replan/jobs'),
    (0, common_1.HttpCode)(202),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, replan_driver_schedule_demo_dto_1.ReplanDriverScheduleDemoDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "startDriverScheduleReplan", null);
__decorate([
    (0, common_1.Get)('demo/driver-schedule/replan/jobs/:id'),
    (0, common_1.Header)('Cache-Control', 'no-store'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseUUIDPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getDriverScheduleReplan", null);
__decorate([
    (0, common_1.Post)('optimize'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, optimize_trip_dto_1.OptimizeTripDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "optimize", null);
__decorate([
    (0, common_1.Post)('automatic-optimization'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, run_automatic_optimization_dto_1.RunAutomaticOptimizationDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "runAutomaticOptimization", null);
__decorate([
    (0, common_1.Get)('automatic-optimization/jobs'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('branchId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "listAutomaticOptimizationJobs", null);
__decorate([
    (0, common_1.Get)('automatic-optimization/jobs/latest'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('branchId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getLatestAutomaticOptimizationJob", null);
__decorate([
    (0, common_1.Get)('automatic-optimization/jobs/:jobId'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('jobId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getAutomaticOptimizationJob", null);
__decorate([
    (0, common_1.Post)('automatic-optimization/jobs/:jobId/cancel'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('jobId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "cancelAutomaticOptimizationJob", null);
__decorate([
    (0, common_1.Post)('automatic-optimization/jobs/:jobId/apply'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('jobId')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, apply_optimization_candidate_dto_1.ApplyOptimizationCandidateDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "applyAutomaticOptimizationJob", null);
__decorate([
    (0, common_1.Get)('automatic-optimization/jobs/:jobId/candidates/:candidateNumber'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('jobId')),
    __param(2, (0, common_1.Param)('candidateNumber', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Number]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getAutomaticOptimizationCandidate", null);
__decorate([
    (0, common_1.Get)('automatic-optimization/jobs/:jobId/export'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('jobId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", Promise)
], TripsController.prototype, "exportAutomaticOptimizationCandidates", null);
__decorate([
    (0, common_1.Get)(':id/load-profile'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getLoadProfile", null);
__decorate([
    (0, common_1.Get)(':id/load-plan'),
    (0, access_1.RequirePermission)('authenticated'),
    (0, roles_decorator_1.Roles)(client_1.Role.ADMIN, client_1.Role.DISPATCHER, client_1.Role.DRIVER),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "getLoadPlan", null);
__decorate([
    (0, common_1.Get)(':id'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "findOne", null);
__decorate([
    (0, common_1.Patch)(':id/publish'),
    (0, access_1.RequirePermission)('trips.publish'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, publish_trip_dto_1.PublishTripDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "publish", null);
__decorate([
    (0, common_1.Patch)(':id/plan'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, update_trip_plan_dto_1.UpdateTripPlanDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "updatePlan", null);
__decorate([
    (0, common_1.Post)(':id/detach-unpicked'),
    (0, access_1.RequirePermission)('trips.plan'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, detach_unpicked_orders_dto_1.DetachUnpickedOrdersDto]),
    __metadata("design:returntype", void 0)
], TripsController.prototype, "detachUnpicked", null);
exports.TripsController = TripsController = __decorate([
    (0, common_1.Controller)('trips'),
    (0, access_1.RequirePermission)('trips.read'),
    __metadata("design:paramtypes", [trips_service_1.TripsService,
        optimization_jobs_service_1.OptimizationJobsService])
], TripsController);
//# sourceMappingURL=trips.controller.js.map