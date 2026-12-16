"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Public = exports.RequirePermission = exports.DISPATCHER_PERMISSIONS = exports.DRIVER_PERMISSIONS = exports.PERMISSIONS = void 0;
exports.hasPermission = hasPermission;
exports.hasCompanyPermission = hasCompanyPermission;
exports.assertCompanyPermission = assertCompanyPermission;
exports.assertPermission = assertPermission;
exports.branchFilter = branchFilter;
exports.requireBranch = requireBranch;
exports.tripFilter = tripFilter;
const common_1 = require("@nestjs/common");
exports.PERMISSIONS = [
    'branches.read', 'branches.manage', 'vehicles.read', 'vehicles.manage',
    'drivers.read', 'drivers.manage', 'customers.read', 'orders.read',
    'orders.write', 'trips.read', 'trips.plan', 'trips.publish',
    'users.read', 'users.create', 'users.lock',
    'settings.read', 'settings.manage',
];
exports.DRIVER_PERMISSIONS = ['driver.profile.read', 'driver.assignments.read', 'driver.assignments.respond'];
exports.DISPATCHER_PERMISSIONS = exports.PERMISSIONS.filter(p => !p.endsWith('.manage') && !p.startsWith('users.'));
const RequirePermission = (permission) => (0, common_1.SetMetadata)('permission', permission);
exports.RequirePermission = RequirePermission;
const Public = () => (0, common_1.SetMetadata)('public', true);
exports.Public = Public;
function hasPermission(user, permission, branchId) {
    if (permission.startsWith('driver.'))
        return user.grants.some(g => g.role === 'DRIVER' && g.scopeType === 'BRANCH' && !!g.branchId && (!branchId || g.branchId === branchId) && g.permissions.includes(permission));
    if (permission.startsWith('users.'))
        return user.username === 'demo_auth_admin' && user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY' && g.branchId === null && g.permissions.includes(permission));
    return user.grants.some(g => g.permissions.includes(permission) && ((g.role === 'ADMIN' && g.scopeType === 'COMPANY' && g.branchId === null) ||
        (g.role === 'DISPATCHER' && !permission.endsWith('.manage') && g.scopeType === 'BRANCH' && !!g.branchId && (!branchId || g.branchId === branchId))));
}
function hasCompanyPermission(user, permission) {
    return user.grants.some(grant => grant.role === 'ADMIN' && grant.scopeType === 'COMPANY'
        && grant.branchId === null && grant.permissions.includes(permission));
}
function assertCompanyPermission(user, permission) {
    if (!hasCompanyPermission(user, permission)) {
        throw new common_1.ForbiddenException({ code: 'COMPANY_PERMISSION_REQUIRED', message: 'Thao tác này cần quyền toàn công ty' });
    }
}
function assertPermission(user, permission, branchId) {
    if (!hasPermission(user, permission, branchId)) {
        throw new common_1.ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Bạn không có quyền thực hiện thao tác trong phạm vi này' });
    }
}
function branchFilter(user, permission, requested) {
    assertPermission(user, permission);
    const selected = requested && requested !== 'ALL' ? requested : user.selectedBranchId;
    if (selected) {
        assertPermission(user, permission, selected);
        return { equals: selected };
    }
    if (user.grants.some(g => g.role === 'ADMIN' && g.scopeType === 'COMPANY' && g.permissions.includes(permission)))
        return {};
    return { in: [...new Set(user.grants.filter(g => g.role === 'DISPATCHER' && g.scopeType === 'BRANCH' && g.permissions.includes(permission)).flatMap(g => g.branchId ? [g.branchId] : []))] };
}
function requireBranch(user, permission, requested) {
    const filter = branchFilter(user, permission, requested);
    if (typeof filter.equals === 'string')
        return filter.equals;
    if (Array.isArray(filter.in) && filter.in.length === 1)
        return filter.in[0];
    throw new common_1.BadRequestException({ code: 'BRANCH_REQUIRED', message: 'Hãy chọn chi nhánh để tiếp tục' });
}
function tripFilter(user, permission = 'trips.read', requested) {
    const scope = branchFilter(user, permission, requested);
    if (Object.keys(scope).length === 0)
        return {};
    const resources = branchFilter({ ...user, selectedBranchId: undefined }, permission);
    return {
        managingBranchId: scope,
        vehicle: { homeBranchId: resources },
        assignments: { every: { driver: { homeBranchId: resources } } },
        allocations: { every: { orderItem: { order: { branchId: resources } } } },
        stops: { every: { tasks: { every: { OR: [{ allocation: { orderItem: { order: { branchId: resources } } } }, { allocationId: null, order: { branchId: resources } }] } } } },
    };
}
//# sourceMappingURL=access.js.map