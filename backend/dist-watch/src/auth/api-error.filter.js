"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var ApiErrorFilter_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.ApiErrorFilter = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
let ApiErrorFilter = ApiErrorFilter_1 = class ApiErrorFilter {
    constructor() {
        this.logger = new common_1.Logger(ApiErrorFilter_1.name);
    }
    catch(error, host) {
        const response = host.switchToHttp().getResponse();
        if (error instanceof common_1.HttpException) {
            const body = error.getResponse();
            response.status(error.getStatus()).json({ statusCode: error.getStatus(), code: `HTTP_${error.getStatus()}`, ...(typeof body === 'string' ? { message: body } : body) });
            return;
        }
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && ['P2002', 'P2003', 'P2025'].includes(error.code)) {
            response.status(409).json({ statusCode: 409, code: 'DATA_CONFLICT', message: 'Dữ liệu trùng, không tồn tại hoặc đã thay đổi. Vui lòng tải lại' });
            return;
        }
        this.logger.error('Unhandled exception converted to 503', error instanceof Error ? error.stack ?? error.message : String(error));
        response.status(503).json({ statusCode: 503, code: 'SERVICE_UNAVAILABLE', message: 'Dịch vụ tạm thời không khả dụng. Vui lòng thử lại' });
    }
};
exports.ApiErrorFilter = ApiErrorFilter;
exports.ApiErrorFilter = ApiErrorFilter = ApiErrorFilter_1 = __decorate([
    (0, common_1.Catch)()
], ApiErrorFilter);
//# sourceMappingURL=api-error.filter.js.map