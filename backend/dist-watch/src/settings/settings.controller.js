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
exports.SettingsController = void 0;
const common_1 = require("@nestjs/common");
const access_1 = require("../auth/access");
const settings_dto_1 = require("./dto/settings.dto");
const settings_service_1 = require("./settings.service");
let SettingsController = class SettingsController {
    constructor(settingsService) {
        this.settingsService = settingsService;
    }
    getCompanySettings(req) {
        return this.settingsService.getCompanyScoped(req.user);
    }
    updateCompanySettings(dto, req) {
        return this.settingsService.updateCompanySettings(dto, req.user);
    }
    getEffectiveSettings(req, branchId) {
        return this.settingsService.getEffectiveForUser(req.user, branchId);
    }
    getAuditLogs(query, req) {
        return this.settingsService.getAuditLogs(req.user, query);
    }
    getBranchSettings(branchId, req) {
        return this.settingsService.getBranchScoped(branchId, req.user);
    }
    updateBranchSettings(branchId, dto, req) {
        return this.settingsService.updateBranchSettings(branchId, dto, req.user);
    }
    resetBranchOverrides(branchId, dto, req) {
        return this.settingsService.resetBranchOverrides(branchId, dto, req.user);
    }
};
exports.SettingsController = SettingsController;
__decorate([
    (0, access_1.RequirePermission)('settings.read'),
    (0, common_1.Get)('company'),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "getCompanySettings", null);
__decorate([
    (0, access_1.RequirePermission)('settings.manage'),
    (0, common_1.Put)('company'),
    __param(0, (0, common_1.Body)()),
    __param(1, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [settings_dto_1.UpdateCompanySettingsDto, Object]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "updateCompanySettings", null);
__decorate([
    (0, access_1.RequirePermission)('settings.read'),
    (0, common_1.Get)('effective'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Query)('branchId', new common_1.ParseUUIDPipe({ optional: true }))),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "getEffectiveSettings", null);
__decorate([
    (0, access_1.RequirePermission)('settings.read'),
    (0, common_1.Get)('audit-logs'),
    __param(0, (0, common_1.Query)()),
    __param(1, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [settings_dto_1.SettingAuditLogsQueryDto, Object]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "getAuditLogs", null);
__decorate([
    (0, access_1.RequirePermission)('settings.read'),
    (0, common_1.Get)('branches/:branchId'),
    __param(0, (0, common_1.Param)('branchId', common_1.ParseUUIDPipe)),
    __param(1, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "getBranchSettings", null);
__decorate([
    (0, access_1.RequirePermission)('settings.manage'),
    (0, common_1.Put)('branches/:branchId'),
    __param(0, (0, common_1.Param)('branchId', common_1.ParseUUIDPipe)),
    __param(1, (0, common_1.Body)()),
    __param(2, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, settings_dto_1.UpdateBranchSettingsDto, Object]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "updateBranchSettings", null);
__decorate([
    (0, access_1.RequirePermission)('settings.manage'),
    (0, common_1.Delete)('branches/:branchId/overrides'),
    __param(0, (0, common_1.Param)('branchId', common_1.ParseUUIDPipe)),
    __param(1, (0, common_1.Body)()),
    __param(2, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, settings_dto_1.ResetBranchOverridesDto, Object]),
    __metadata("design:returntype", void 0)
], SettingsController.prototype, "resetBranchOverrides", null);
exports.SettingsController = SettingsController = __decorate([
    (0, common_1.Controller)('settings'),
    __metadata("design:paramtypes", [settings_service_1.SettingsService])
], SettingsController);
//# sourceMappingURL=settings.controller.js.map