"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveBranchScope = resolveBranchScope;
exports.resolveLocationScope = resolveLocationScope;
exports.assertLocationAccess = assertLocationAccess;
const client_1 = require("@prisma/client");
const common_1 = require("@nestjs/common");
const access_1 = require("./access");
function resolveBranchScope(user, requestedBranchId) {
    return (0, access_1.requireBranch)(user, 'trips.plan', requestedBranchId);
}
function resolveLocationScope(user, requestedLocationId) {
    if (user.role === client_1.Role.ADMIN) {
        const locationId = requestedLocationId || user.locationId;
        if (!locationId) {
            throw new common_1.ForbiddenException('Hãy chọn địa điểm để tiếp tục');
        }
        return locationId;
    }
    if (!user.locationId) {
        throw new common_1.ForbiddenException('Tài khoản chưa được gán địa điểm làm việc');
    }
    if (requestedLocationId && requestedLocationId !== user.locationId) {
        throw new common_1.ForbiddenException('Không có quyền thao tác ngoài địa điểm được gán');
    }
    return user.locationId;
}
function assertLocationAccess(user, resourceLocationId) {
    if (user.role === client_1.Role.ADMIN) {
        return;
    }
    if (!user.locationId || user.locationId !== resourceLocationId) {
        throw new common_1.ForbiddenException('Không có quyền truy cập dữ liệu ngoài địa điểm được gán');
    }
}
//# sourceMappingURL=branch-scope.js.map