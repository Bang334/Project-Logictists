"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AuthModule = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const core_1 = require("@nestjs/core");
const jwt_1 = require("@nestjs/jwt");
const passport_1 = require("@nestjs/passport");
const auth_service_1 = require("./auth.service");
const auth_controller_1 = require("./auth.controller");
const jwt_strategy_1 = require("./jwt.strategy");
const auth_config_1 = require("./auth.config");
const access_guard_1 = require("./access.guard");
const api_error_filter_1 = require("./api-error.filter");
const roles_guard_1 = require("./roles.guard");
const resource_access_service_1 = require("./resource-access.service");
let AuthModule = class AuthModule {
};
exports.AuthModule = AuthModule;
exports.AuthModule = AuthModule = __decorate([
    (0, common_1.Global)(),
    (0, common_1.Module)({
        imports: [passport_1.PassportModule, jwt_1.JwtModule.registerAsync({ inject: [config_1.ConfigService], useFactory: (config) => ({ secret: (0, auth_config_1.authConfig)(config).secret, signOptions: { algorithm: 'HS256', issuer: 'tms', audience: 'tms-web' }, verifyOptions: { algorithms: ['HS256'], issuer: 'tms', audience: 'tms-web' } }) })],
        providers: [roles_guard_1.RolesGuard, auth_service_1.AuthService, jwt_strategy_1.JwtStrategy, resource_access_service_1.ResourceAccess, { provide: core_1.APP_GUARD, useClass: access_guard_1.SessionGuard }, { provide: core_1.APP_GUARD, useClass: access_guard_1.PermissionGuard }, { provide: core_1.APP_FILTER, useClass: api_error_filter_1.ApiErrorFilter }],
        controllers: [auth_controller_1.AuthController], exports: [auth_service_1.AuthService, resource_access_service_1.ResourceAccess, roles_guard_1.RolesGuard, jwt_1.JwtModule],
    })
], AuthModule);
//# sourceMappingURL=auth.module.js.map