"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.orderInclude = void 0;
exports.orderFieldError = orderFieldError;
exports.validateOrderInput = validateOrderInput;
exports.assertPackageManifest = assertPackageManifest;
exports.assertDispatchableOrder = assertDispatchableOrder;
exports.serializeOrder = serializeOrder;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const package_measurements_1 = require("./package-measurements");
const package_orientations_1 = require("./package-orientations");
const top_load_protection_1 = require("./top-load-protection");
exports.orderInclude = {
    branch: { select: { id: true, code: true, name: true } },
    customer: { select: { id: true, code: true, name: true, phone: true } },
    stops: { orderBy: { sequence: 'asc' } },
    items: {
        include: {
            packages: {
                orderBy: { packageCode: 'asc' },
                include: {
                    custodyLocation: {
                        select: {
                            id: true,
                            code: true,
                            name: true,
                            address: true,
                            latitude: true,
                            longitude: true,
                        },
                    },
                },
            },
        },
        orderBy: { createdAt: 'asc' },
    },
    charges: { where: { chargeType: top_load_protection_1.TOP_LOAD_PROTECTION_CHARGE, status: { in: ['DRAFT', 'CONFIRMED'] } }, select: { id: true, amount: true, status: true } },
};
function orderFieldError(field, message) {
    throw new common_1.BadRequestException({ code: 'ORDER_VALIDATION', message, fieldErrors: [{ field, message }] });
}
function validateOrderInput(dto, _confirmed) {
    if (dto.stops.length !== 2 || dto.stops.filter(s => s.type === 'PICKUP').length !== 1 || dto.stops.filter(s => s.type === 'DELIVERY').length !== 1) {
        orderFieldError('stops', 'Đơn MVP phải có đúng một điểm lấy và một điểm giao');
    }
    const pickupStop = dto.stops.find(s => s.type === 'PICKUP');
    const deliveryStop = dto.stops.find(s => s.type === 'DELIVERY');
    if (pickupStop?.locationId && deliveryStop?.locationId && pickupStop.locationId === deliveryStop.locationId) {
        orderFieldError('stops', 'Kho lấy và kho giao không được trùng nhau');
    }
    dto.stops.forEach((stop, i) => {
        for (const field of ['address', 'contactName', 'contactPhone'])
            if (!stop[field].trim())
                orderFieldError(`stops.${i}.${field}`, 'Không được để trống');
        for (const field of ['windowStart', 'windowEnd'])
            if (stop[field] && !Number.isFinite(Date.parse(stop[field])))
                orderFieldError(`stops.${i}.${field}`, 'Ngày–giờ không hợp lệ');
        if (stop.type === 'DELIVERY') {
            if (Boolean(stop.windowStart) !== Boolean(stop.windowEnd))
                orderFieldError(`stops.${i}.windowStart`, 'Dữ liệu lịch cũ cần đủ bắt đầu và kết thúc');
        }
        else {
            if (Boolean(stop.windowStart) !== Boolean(stop.windowEnd))
                orderFieldError(`stops.${i}.windowStart`, 'Nếu nhập khung giờ lấy cần nhập cả bắt đầu và kết thúc');
        }
        if (stop.windowStart && stop.windowEnd && Date.parse(stop.windowStart) > Date.parse(stop.windowEnd))
            orderFieldError(`stops.${i}.windowEnd`, 'Kết thúc khung giờ phải bằng hoặc sau bắt đầu');
    });
    const ids = new Set();
    const unique = (id, field) => {
        if (id && ids.has(id))
            orderFieldError(field, 'ID bị lặp trong yêu cầu');
        if (id)
            ids.add(id);
    };
    dto.stops.forEach((s, i) => unique(s.id, `stops.${i}.id`));
    dto.items.forEach((item, i) => {
        if (!item.description.trim() || !item.packageType.trim())
            orderFieldError(`items.${i}.description`, 'Dòng hàng phải có mô tả và kiểu đóng gói');
        unique(item.id, `items.${i}.id`);
        item.packages.forEach((p, j) => {
            unique(p.id, `items.${i}.packages.${j}.id`);
            if (BigInt(p.weightG) > 9223372036854775807n)
                orderFieldError(`items.${i}.packages.${j}.weightG`, 'Khối lượng vượt giới hạn lưu trữ gram');
            if (p.cargoKind !== 'STANDARD' && (p.allowUpperTier || p.noTopLoadRequested || p.maxTopLoadG != null)) {
                orderFieldError(`items.${i}.packages.${j}.cargoKind`, 'Chỉ kiện thường mới có thể khai báo tùy chọn xếp chồng');
            }
            const selfGroup = p.cargoGroup?.trim().toUpperCase();
            if (selfGroup && p.incompatibleCargoGroups?.some(g => g.trim().toUpperCase() === selfGroup)) {
                orderFieldError(`items.${i}.packages.${j}.incompatibleCargoGroups`, 'Nhóm hàng không thể tự xung đột với chính nó');
            }
            try {
                (0, package_orientations_1.parseAllowedOrientationsInput)(p.allowedOrientations);
            }
            catch (err) {
                orderFieldError(`items.${i}.packages.${j}.allowedOrientations`, err instanceof Error ? err.message : 'allowedOrientations không hợp lệ');
            }
        });
        (0, package_measurements_1.packageTotals)(item.packages.map(p => ({ ...p, weightG: BigInt(p.weightG) })));
    });
}
function assertPackageManifest(order) {
    if (order.packageDataStatus !== 'COMPLETE' || !order.items.length || order.items.some(i => !i.packages.length || i.quantity !== i.packages.length)) {
        throw new common_1.ConflictException({ code: 'PACKAGE_REVIEW_REQUIRED', message: 'Đơn chưa có danh sách kiện đã đối soát; không thể điều phối/tối ưu' });
    }
    (0, package_measurements_1.packageTotals)(order.items.flatMap(i => i.packages));
}
function assertDispatchableOrder(order) {
    if (order.orderType && order.orderType !== 'B2B_TRANSPORT') {
        throw new common_1.ConflictException({ code: 'ORDER_NOT_DISPATCHABLE', message: 'Chỉ điều phối đơn vận chuyển' });
    }
    assertPackageManifest(order);
    const allPackages = order.items.flatMap((i) => i.packages);
    const hasReady = allPackages.some((p) => p.status === 'READY');
    const hasInvalidNonReady = allPackages.some((p) => p.status !== 'READY' && p.status !== 'DELIVERED');
    if (order.status !== 'CONFIRMED' || !hasReady || hasInvalidNonReady) {
        throw new common_1.ConflictException({ code: 'ORDER_NOT_DISPATCHABLE', message: 'Đơn phải được xác nhận và có kiện ở trạng thái READY' });
    }
    if (order.stops.length !== 2 || order.stops.filter(s => s.type === 'PICKUP').length !== 1 || order.stops.filter(s => s.type === 'DELIVERY').length !== 1) {
        throw new common_1.ConflictException({ code: 'ORDER_WINDOWS_INVALID', message: 'Cần đúng một điểm lấy, một điểm giao' });
    }
    const pickup = order.stops.find(s => s.type === 'PICKUP');
    if (pickup.windowStart && pickup.windowEnd && pickup.windowStart > pickup.windowEnd) {
        throw new common_1.ConflictException({ code: 'ORDER_WINDOWS_INVALID', message: 'Khung giờ điểm lấy hàng không hợp lệ' });
    }
}
function serializeOrder(order) {
    const complete = order.packageDataStatus === 'COMPLETE';
    if (complete)
        assertPackageManifest(order);
    const pickup = order.stops.find(s => s.type === client_1.StopType.PICKUP);
    const delivery = order.stops.find(s => s.type === client_1.StopType.DELIVERY);
    const { charges, ...record } = order;
    return {
        ...record,
        protectionFeeVnd: Number(charges?.[0]?.amount ?? 0),
        ...(complete ? (0, package_measurements_1.serializePackageTotals)(order.items.flatMap(i => i.packages)) : { totalWeightG: null, totalVolumeMm3: null }),
        operationalTimezone: 'Asia/Ho_Chi_Minh',
        items: order.items.map(item => ({ ...item, packages: item.packages.map(p => ({
                ...p, weightG: p.weightG.toString(), orderId: order.id,
                pickupStopId: complete ? pickup?.id : null, deliveryStopId: complete ? delivery?.id : null,
            })) })),
    };
}
//# sourceMappingURL=order-contract.js.map