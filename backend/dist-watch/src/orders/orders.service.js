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
exports.OrdersService = void 0;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const crypto_1 = require("crypto");
const access_1 = require("../auth/access");
const resource_access_service_1 = require("../auth/resource-access.service");
const prisma_service_1 = require("../prisma/prisma.service");
const order_contract_1 = require("./order-contract");
const package_measurements_1 = require("./package-measurements");
const package_orientations_1 = require("./package-orientations");
const top_load_protection_1 = require("./top-load-protection");
function json(value) { return JSON.parse(JSON.stringify(value)); }
function canonical(value) {
    if (Array.isArray(value))
        return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object')
        return '{' + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
    return JSON.stringify(value);
}
let OrdersService = class OrdersService {
    constructor(prisma, access) {
        this.prisma = prisma;
        this.access = access;
    }
    async findAll(user, status, customerId, branchId, page = 1, pageSize = 25, search) {
        const where = { orderType: 'B2B_TRANSPORT',
            ...(status ? { status } : {}), ...(customerId ? { customerId } : {}),
            branchId: (0, access_1.branchFilter)(user, 'orders.read', branchId),
            ...(search ? { OR: [{ orderNumber: { contains: search, mode: 'insensitive' } }, { customer: { name: { contains: search, mode: 'insensitive' } } }] } : {}),
        };
        const [total, rows] = await this.prisma.$transaction([
            this.prisma.order.count({ where }),
            this.prisma.order.findMany({ where, include: order_contract_1.orderInclude, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
        ], { isolationLevel: client_1.Prisma.TransactionIsolationLevel.RepeatableRead });
        return { items: rows.map(order_contract_1.serializeOrder), total, page, pageSize };
    }
    async findOne(id, user) {
        const order = await this.prisma.order.findFirst({ where: { id, orderType: 'B2B_TRANSPORT', branchId: (0, access_1.branchFilter)(user, 'orders.read') }, include: order_contract_1.orderInclude });
        if (!order)
            throw new common_1.NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
        return (0, order_contract_1.serializeOrder)(order);
    }
    async getAvailableForDispatch(user, branchId) {
        const rows = await this.prisma.order.findMany({
            where: {
                orderType: 'B2B_TRANSPORT',
                status: client_1.OrderStatus.CONFIRMED,
                packageDataStatus: 'COMPLETE',
                branchId: (0, access_1.branchFilter)(user, 'orders.read', branchId),
                items: {
                    some: { packages: { some: { status: client_1.PackageStatus.READY } } },
                    none: { allocations: { some: { releasedAt: null } } },
                },
            },
            include: order_contract_1.orderInclude, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 501,
        });
        if (rows.length > 500)
            throw new common_1.BadRequestException({ code: 'DISPATCH_SELECTION_TOO_LARGE', message: 'Có hơn 500 đơn chờ; hãy thu hẹp chi nhánh trước khi lập kế hoạch' });
        rows.forEach(order_contract_1.assertDispatchableOrder);
        return rows.map(order_contract_1.serializeOrder);
    }
    async command(user, kind, key, payload, write) {
        if (!key || !/^[a-zA-Z0-9_-]{16,100}$/.test(key))
            throw new common_1.BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Cần Idempotency-Key từ 16 đến 100 ký tự' });
        const hash = (0, crypto_1.createHash)('sha256').update(canonical(payload)).digest('hex');
        return this.prisma.$transaction(async (tx) => {
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(4201, hashtext(${user.id + ':' + kind + ':' + key}))`;
            const prior = await tx.processedCommand.findUnique({ where: { actorUserId_commandType_idempotencyKey: { actorUserId: user.id, commandType: kind, idempotencyKey: key } } });
            if (prior) {
                if (prior.requestHash !== hash)
                    throw new common_1.ConflictException({ code: 'IDEMPOTENCY_CONFLICT', message: 'Khóa yêu cầu đã dùng với nội dung khác' });
                const result = prior.result;
                if (!result || Array.isArray(result) || typeof result !== 'object' || typeof result.id !== 'string')
                    throw new common_1.ConflictException('Kết quả yêu cầu trước không hợp lệ');
                const allowed = await tx.order.findFirst({ where: { id: result.id, branchId: (0, access_1.branchFilter)(user, 'orders.write') }, select: { id: true } });
                if (!allowed)
                    throw new common_1.NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
                return result;
            }
            const commandId = (0, crypto_1.randomUUID)();
            await tx.processedCommand.create({ data: { id: commandId, actorUserId: user.id, commandType: kind, idempotencyKey: key, requestHash: hash, status: 'PROCESSING' } });
            const id = await write(tx, commandId);
            const order = await tx.order.findUniqueOrThrow({ where: { id }, include: order_contract_1.orderInclude });
            const result = json((0, order_contract_1.serializeOrder)(order));
            await tx.processedCommand.update({ where: { id: commandId }, data: { status: 'COMPLETED', result } });
            return result;
        }, { timeout: 20000, maxWait: 10000 });
    }
    async create(dto, user, key) {
        (0, order_contract_1.validateOrderInput)(dto, false);
        if (dto.stops.some(s => s.id) || dto.items.some(i => i.id || i.packages.some(p => p.id)))
            (0, order_contract_1.orderFieldError)('items', 'Đơn mới không nhận ID dòng hàng, stop hoặc kiện có sẵn');
        const branchId = (0, access_1.requireBranch)(user, 'orders.write', dto.branchId);
        return this.command(user, 'ORDER_CREATE', key, dto, async (tx, commandId) => {
            await this.access.branch(user, 'orders.write', branchId, tx);
            await this.access.customer(user, dto.customerId, branchId, tx);
            const id = (0, crypto_1.randomUUID)();
            await tx.order.create({ data: { id, orderNumber: 'ORD-' + (0, crypto_1.randomUUID)().toUpperCase(), customerId: dto.customerId, branchId, status: client_1.OrderStatus.DRAFT, packageDataStatus: 'COMPLETE', notes: dto.notes } });
            await this.writeContents(tx, id, dto, client_1.PackageStatus.DRAFT);
            await this.saveDraftProtectionFee(tx, id, dto);
            await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: 'CREATED', toStatus: 'DRAFT' } });
            return id;
        });
    }
    async lockedOrder(tx, id, user, version) {
        await tx.$queryRaw `SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
        const order = await tx.order.findFirst({ where: { id, orderType: 'B2B_TRANSPORT', branchId: (0, access_1.branchFilter)(user, 'orders.write') }, include: order_contract_1.orderInclude });
        if (!order)
            throw new common_1.NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
        if (order.version !== version)
            throw new common_1.ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Đơn đã thay đổi. Tải lại để đối chiếu trước khi lưu' });
        if (!['DRAFT', 'CONFIRMED'].includes(order.status))
            throw new common_1.ConflictException({ code: 'ORDER_LOCKED', message: 'Đơn đã tham gia vận chuyển; không được sửa dữ liệu hàng/điểm/giờ' });
        const unmapped = await tx.package.findFirst({ where: { orderId: id, orderItemId: null }, select: { id: true } });
        if (unmapped)
            throw new common_1.ConflictException({ code: 'LEGACY_PACKAGE_MAPPING_REQUIRED', message: 'Đơn đã có kiện theo mô hình cũ; cần đối soát quan hệ dòng–kiện trước khi sửa, không tự tạo lại kiện' });
        const [allocation, task, delivery, history] = await Promise.all([
            tx.allocation.findFirst({ where: { orderItem: { orderId: id } }, select: { id: true } }),
            tx.stopTask.findFirst({ where: { OR: [{ orderStop: { orderId: id } }, { orderId: id }] }, select: { id: true } }),
            tx.deliveryResult.findFirst({ where: { package: { orderItem: { orderId: id } } }, select: { id: true } }),
            tx.package.findFirst({ where: { orderItem: { orderId: id }, OR: [{ events: { some: {} } }, { loadPlacements: { some: {} } }, { loadPlanSteps: { some: {} } }, { transferShipment: { isNot: null } }] }, select: { id: true } }),
        ]);
        if (allocation || task || delivery || history || order.items.some(i => i.packages.some(p => !['DRAFT', 'READY'].includes(p.status))))
            throw new common_1.ConflictException({ code: 'ORDER_REFERENCED', message: 'Đơn/kiện có phân công hoặc lịch sử giao nhận; không thể sửa hay xóa' });
        return order;
    }
    async update(id, dto, user, key) {
        return this.command(user, 'ORDER_UPDATE', key, { id, ...dto }, async (tx, commandId) => {
            const old = await this.lockedOrder(tx, id, user, dto.version);
            if (dto.branchId !== old.branchId)
                (0, order_contract_1.orderFieldError)('branchId', 'Không chuyển chi nhánh quản lý qua thao tác sửa đơn');
            await this.access.branch(user, 'orders.write', old.branchId, tx);
            await this.access.customer(user, dto.customerId, old.branchId, tx);
            this.validateOwnedIds(old, dto);
            const existingPackages = new Map(old.items.flatMap(item => item.packages.map(pkg => [pkg.id, pkg])));
            const updated = {
                ...dto,
                items: dto.items.map(item => ({ ...item, packages: item.packages.map(pkg => {
                        const previous = pkg.id ? existingPackages.get(pkg.id) : undefined;
                        const preservedOrientations = pkg.allowedOrientations === undefined && previous
                            ? (0, package_orientations_1.normalizeAllowedOrientations)(previous.allowedOrientations)
                            : pkg.allowedOrientations;
                        if (!previous || (pkg.cargoKind != null && pkg.cargoKind !== previous.cargoKind)) {
                            return { ...pkg, allowedOrientations: preservedOrientations };
                        }
                        return {
                            ...pkg, cargoKind: previous.cargoKind,
                            allowUpperTier: pkg.allowUpperTier ?? previous.allowUpperTier,
                            noTopLoadRequested: pkg.noTopLoadRequested ?? previous.noTopLoadRequested,
                            maxTopLoadG: pkg.maxTopLoadG === undefined ? previous.maxTopLoadG : pkg.maxTopLoadG,
                            allowedOrientations: preservedOrientations,
                            requiredTemperature: pkg.requiredTemperature === undefined
                                ? previous.requiredTemperature
                                : pkg.requiredTemperature,
                            cargoGroup: pkg.cargoGroup === undefined ? previous.cargoGroup : pkg.cargoGroup,
                            incompatibleCargoGroups: pkg.incompatibleCargoGroups === undefined
                                ? previous.incompatibleCargoGroups
                                : pkg.incompatibleCargoGroups,
                            requiresLiftEquipment: pkg.requiresLiftEquipment === undefined
                                ? previous.requiresLiftEquipment
                                : pkg.requiresLiftEquipment,
                        };
                    }) })),
            };
            (0, order_contract_1.validateOrderInput)(updated, old.status === 'CONFIRMED');
            if (old.status === 'CONFIRMED' && (old.charges?.length || (0, top_load_protection_1.readTopLoadProtectionFee)(process.env)) &&
                (0, top_load_protection_1.hasOptionalTopLoadProtection)(old.items) !== (0, top_load_protection_1.hasOptionalTopLoadProtection)(updated.items)) {
                throw new common_1.ConflictException('Thay đổi dịch vụ có phụ phí cần xác nhận trên đơn nháp');
            }
            await this.writeContents(tx, id, updated, old.status === 'CONFIRMED' ? client_1.PackageStatus.READY : client_1.PackageStatus.DRAFT, old);
            if (old.status === 'DRAFT')
                await this.saveDraftProtectionFee(tx, id, updated, old.charges?.[0]?.id);
            await tx.order.update({ where: { id }, data: { customerId: dto.customerId, notes: dto.notes ?? null, packageDataStatus: 'COMPLETE', version: { increment: 1 } } });
            await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: old.packageDataStatus === 'COMPLETE' ? 'UPDATED' : 'PACKAGES_RECONCILED', fromStatus: old.status, toStatus: old.status, payload: json({ before: (0, order_contract_1.serializeOrder)(old), source: 'USER_DECLARED' }) } });
            return id;
        });
    }
    async confirm(id, dto, user, key) {
        return this.command(user, 'ORDER_CONFIRM', key, { id, ...dto }, async (tx, commandId) => {
            const order = await this.lockedOrder(tx, id, user, dto.version);
            if (order.status !== 'DRAFT')
                throw new common_1.ConflictException({ code: 'ORDER_NOT_DRAFT', message: 'Chỉ xác nhận đơn nháp' });
            (0, order_contract_1.assertPackageManifest)(order);
            (0, order_contract_1.validateOrderInput)({ ...order, notes: order.notes ?? undefined, stops: order.stops.map(s => ({ ...s, locationId: s.locationId ?? undefined, type: s.type === 'PICKUP' ? 'PICKUP' : 'DELIVERY', windowStart: s.windowStart?.toISOString(), windowEnd: s.windowEnd?.toISOString() })), items: order.items.map(i => ({ ...i, sku: i.sku ?? undefined, packages: i.packages.map(p => ({ ...p, weightG: p.weightG.toString(), allowedOrientations: (0, package_orientations_1.normalizeAllowedOrientations)(p.allowedOrientations) })) })) }, true);
            await this.access.branch(user, 'orders.write', order.branchId, tx);
            await this.access.customer(user, order.customerId, order.branchId, tx);
            const charge = order.charges?.[0];
            const fee = Number(charge?.amount ?? 0);
            if ((dto.acceptedProtectionFeeVnd ?? 0) !== fee) {
                throw new common_1.ConflictException({ code: 'PROTECTION_FEE_ACCEPTANCE_REQUIRED', message: 'Cần chấp nhận đúng phụ phí bảo vệ kiện đã báo trước khi xác nhận đơn' });
            }
            if (charge)
                await tx.orderCharge.update({ where: { id: charge.id }, data: { status: 'CONFIRMED' } });
            await tx.package.updateMany({ where: { orderItem: { orderId: id } }, data: { status: client_1.PackageStatus.READY, version: { increment: 1 } } });
            await tx.order.update({ where: { id }, data: { status: client_1.OrderStatus.CONFIRMED, version: { increment: 1 } } });
            await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: 'CONFIRMED', fromStatus: 'DRAFT', toStatus: 'CONFIRMED', ...(charge ? { payload: { acceptedProtectionFeeVnd: fee, chargeId: charge.id } } : {}) } });
            return id;
        });
    }
    async saveDraftProtectionFee(tx, orderId, dto, currentId) {
        const rate = (0, top_load_protection_1.readTopLoadProtectionFee)(process.env);
        const amount = (0, top_load_protection_1.hasOptionalTopLoadProtection)(dto.items) ? rate : undefined;
        if (currentId) {
            if (amount === undefined)
                await tx.orderCharge.delete({ where: { id: currentId } });
            else
                await tx.orderCharge.update({ where: { id: currentId }, data: { amount } });
        }
        else if (amount !== undefined) {
            await tx.orderCharge.create({ data: { orderId, chargeType: top_load_protection_1.TOP_LOAD_PROTECTION_CHARGE, amount, sourceReference: 'CUSTOMER_NO_TOP_LOAD' } });
        }
    }
    validateOwnedIds(old, dto) {
        dto.stops.forEach((s, i) => { if (!s.id || !old.stops.some(o => o.id === s.id && o.type === s.type))
            (0, order_contract_1.orderFieldError)(`stops.${i}.id`, 'Phải giữ ID và loại điểm của đơn này'); });
        dto.items.forEach((item, i) => {
            if (item.id && !old.items.some(o => o.id === item.id))
                (0, order_contract_1.orderFieldError)(`items.${i}.id`, 'Dòng hàng không thuộc đơn');
            item.packages.forEach((p, j) => { if (p.id && !old.items.find(o => o.id === item.id)?.packages.some(o => o.id === p.id))
                (0, order_contract_1.orderFieldError)(`items.${i}.packages.${j}.id`, 'Kiện không thuộc dòng hàng này'); });
        });
        if (old.packageDataStatus !== 'COMPLETE' && old.items.some(i => !dto.items.some(n => n.id === i.id)))
            (0, order_contract_1.orderFieldError)('items', 'Đối soát phải giữ các dòng hàng cũ để lưu căn cứ');
    }
    async writeContents(tx, orderId, dto, status, old) {
        const requestedLocationIds = [...new Set(dto.stops.map(s => s.locationId).filter((id) => Boolean(id)))];
        if (requestedLocationIds.length > 0) {
            const validLocations = await tx.location.findMany({
                where: { id: { in: requestedLocationIds }, active: true, type: 'CENTRAL_WAREHOUSE' },
                select: { id: true },
            });
            if (validLocations.length !== requestedLocationIds.length) {
                (0, order_contract_1.orderFieldError)('stops', 'Kho tham chiếu không tồn tại, không phải kho trung tâm hoặc đã ngừng hoạt động');
            }
        }
        for (const stop of dto.stops) {
            const { id, ...input } = stop;
            const data = { ...input, locationId: stop.locationId ?? null, orderId, sequence: stop.type === 'PICKUP' ? 1 : 2, windowBasis: 'SERVICE_START', windowStart: stop.windowStart ? new Date(stop.windowStart) : null, windowEnd: stop.windowEnd ? new Date(stop.windowEnd) : null };
            if (id)
                await tx.orderStop.update({ where: { id }, data });
            else
                await tx.orderStop.create({ data });
        }
        if (old) {
            const retained = dto.items.flatMap(i => i.packages.flatMap(p => p.id ? [p.id] : []));
            await tx.package.deleteMany({ where: { orderItem: { orderId }, id: { notIn: retained } } });
            await tx.orderItem.deleteMany({ where: { orderId, id: { notIn: dto.items.flatMap(i => i.id ? [i.id] : []) } } });
        }
        for (const item of dto.items) {
            const totals = (0, package_measurements_1.packageTotals)(item.packages.map(p => ({ ...p, weightG: BigInt(p.weightG) })));
            const data = { orderId, sku: item.sku ?? null, description: item.description.trim(), packageType: item.packageType, quantity: totals.totalPackages, weightKg: Number(totals.weightG) / 1000, volumeM3: Number(totals.volumeMm3) / 1e9, lengthCm: null, widthCm: null, heightCm: null };
            const line = item.id ? await tx.orderItem.update({ where: { id: item.id }, data }) : await tx.orderItem.create({ data });
            for (const p of item.packages) {
                const normalizedOrientations = (0, package_orientations_1.parseAllowedOrientationsInput)(p.allowedOrientations);
                const cargoKind = p.cargoKind ?? 'STANDARD';
                const noTopLoadRequested = p.noTopLoadRequested ?? false;
                const allowUpperTier = cargoKind === 'STANDARD' && !noTopLoadRequested
                    ? (p.allowUpperTier ?? true)
                    : false;
                const normalizedCargoGroup = p.cargoGroup?.trim() ? p.cargoGroup.trim().toUpperCase() : null;
                const normalizedIncompatibleGroups = Array.isArray(p.incompatibleCargoGroups)
                    ? [...new Set(p.incompatibleCargoGroups.map(g => g.trim().toUpperCase()).filter(Boolean))]
                    : [];
                const data = {
                    lengthMm: p.lengthMm, widthMm: p.widthMm, heightMm: p.heightMm, weightG: BigInt(p.weightG),
                    cargoKind, allowUpperTier,
                    noTopLoadRequested, maxTopLoadG: p.maxTopLoadG ?? null,
                    allowedOrientations: normalizedOrientations === null ? client_1.Prisma.DbNull : normalizedOrientations,
                    requiredTemperature: p.requiredTemperature ?? null,
                    cargoGroup: normalizedCargoGroup,
                    incompatibleCargoGroups: normalizedIncompatibleGroups,
                    requiresLiftEquipment: Boolean(p.requiresLiftEquipment),
                    measurementSource: 'USER_DECLARED', status,
                };
                if (p.id)
                    await tx.package.update({ where: { id: p.id }, data: { ...data, version: { increment: 1 } } });
                else
                    await tx.package.create({ data: { ...data, orderItemId: line.id, packageCode: 'PKG-' + (0, crypto_1.randomUUID)().toUpperCase() } });
            }
        }
        const totals = (0, package_measurements_1.packageTotals)(dto.items.flatMap(i => i.packages.map(p => ({ ...p, weightG: BigInt(p.weightG) }))));
        await tx.order.update({ where: { id: orderId }, data: { totalPackages: totals.totalPackages, totalWeightKg: Number(totals.weightG) / 1000, totalVolumeM3: Number(totals.volumeMm3) / 1e9 } });
    }
};
exports.OrdersService = OrdersService;
exports.OrdersService = OrdersService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService, resource_access_service_1.ResourceAccess])
], OrdersService);
//# sourceMappingURL=orders.service.js.map