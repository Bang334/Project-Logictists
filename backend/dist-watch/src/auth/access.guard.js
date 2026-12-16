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
exports.PermissionGuard = exports.SessionGuard = void 0;
const common_1 = require("@nestjs/common");
const core_1 = require("@nestjs/core");
const passport_1 = require("@nestjs/passport");
const access_1 = require("./access");
let SessionGuard = class SessionGuard extends (0, passport_1.AuthGuard)('jwt') {
    constructor(reflector) {
        super();
        this.reflector = reflector;
    }
    canActivate(context) {
        if (context.getType() !== 'http' || this.reflector.getAllAndOverride('public', [context.getHandler(), context.getClass()]))
            return true;
        return super.canActivate(context);
    }
    handleRequest(err, user) {
        if (err)
            throw err;
        if (!user)
            throw new common_1.UnauthorizedException({ code: 'SESSION_INVALID', message: 'Phiên không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại' });
        return user;
    }
};
exports.SessionGuard = SessionGuard;
exports.SessionGuard = SessionGuard = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [core_1.Reflector])
], SessionGuard);
let PermissionGuard = class PermissionGuard {
    constructor(reflector) {
        this.reflector = reflector;
    }
    canActivate(context) {
        if (context.getType() !== 'http' || this.reflector.getAllAndOverride('public', [context.getHandler(), context.getClass()]))
            return true;
        const permission = this.reflector.getAllAndOverride('permission', [context.getHandler(), context.getClass()]);
        const request = context.switchToHttp().getRequest();
        const roles = this.reflector.getAllAndOverride('roles', [context.getHandler(), context.getClass()]);
        if (!permission && roles?.length && request.user.role && request.user.role !== 'DRIVER' && roles.includes(request.user.role)) {
            if (request.user.role !== 'ADMIN' || request.user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY'))
                return true;
        }
        if (!permission) {
            (0, access_1.assertPermission)({ ...request.user, grants: [] }, 'branches.read');
            return false;
        }
        if (permission === 'authenticated')
            return true;
        const selected = request.headers['x-branch-id'];
        if (typeof selected === 'string' && selected !== 'ALL')
            request.user.selectedBranchId = selected;
        (0, access_1.assertPermission)(request.user, permission, request.user.selectedBranchId);
        return true;
    }
};
exports.PermissionGuard = PermissionGuard;
exports.PermissionGuard = PermissionGuard = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [core_1.Reflector])
], PermissionGuard);
//# sourceMappingURL=access.guard.js.map