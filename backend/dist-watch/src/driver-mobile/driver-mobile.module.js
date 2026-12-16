"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DriverMobileModule = void 0;
const common_1 = require("@nestjs/common");
const settings_module_1 = require("../settings/settings.module");
const driver_continuation_service_1 = require("./driver-continuation.service");
const driver_mobile_controller_1 = require("./driver-mobile.controller");
const driver_mobile_service_1 = require("./driver-mobile.service");
let DriverMobileModule = class DriverMobileModule {
};
exports.DriverMobileModule = DriverMobileModule;
exports.DriverMobileModule = DriverMobileModule = __decorate([
    (0, common_1.Module)({
        imports: [settings_module_1.SettingsModule],
        controllers: [driver_mobile_controller_1.DriverMobileController],
        providers: [driver_mobile_service_1.DriverMobileService, driver_continuation_service_1.DriverContinuationService],
        exports: [driver_continuation_service_1.DriverContinuationService],
    })
], DriverMobileModule);
//# sourceMappingURL=driver-mobile.module.js.map