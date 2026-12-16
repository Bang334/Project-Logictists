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
exports.RoutingController = void 0;
const common_1 = require("@nestjs/common");
const access_1 = require("../auth/access");
const mapbox_service_1 = require("./mapbox.service");
let RoutingController = class RoutingController {
    constructor(routing) {
        this.routing = routing;
    }
    route(req, coordinates) {
        if (!(0, access_1.hasPermission)(req.user, 'trips.read') && !(0, access_1.hasPermission)(req.user, 'orders.read')) {
            throw new common_1.ForbiddenException('Bạn không có quyền xem tuyến đường.');
        }
        if (!Array.isArray(coordinates) || coordinates.length < 2 || coordinates.length > 100 ||
            coordinates.some(point => !Array.isArray(point) || point.length !== 2 ||
                point.some(value => typeof value !== 'number' || !Number.isFinite(value)))) {
            throw new common_1.BadRequestException('Cần từ 2 đến 100 điểm dạng [kinh độ, vĩ độ].');
        }
        return this.routing.getRoute(coordinates);
    }
};
exports.RoutingController = RoutingController;
__decorate([
    (0, common_1.Post)('route'),
    (0, common_1.HttpCode)(200),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)('coordinates')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", void 0)
], RoutingController.prototype, "route", null);
exports.RoutingController = RoutingController = __decorate([
    (0, common_1.Controller)('routing'),
    (0, access_1.RequirePermission)('authenticated'),
    __metadata("design:paramtypes", [mapbox_service_1.MapboxService])
], RoutingController);
//# sourceMappingURL=routing.controller.js.map