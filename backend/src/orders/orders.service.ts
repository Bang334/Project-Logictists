import { automaticHubOrderScope, hubOrderWhere, isHubOrder } from './hub-order-mode';
import { configuredAutomaticDemoOrders, hubDemoCohort, withOperationalOrders } from './hub-demo-cohort';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, PackageStatus, Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { Principal, assertCompanyPermission, branchFilter, requireBranch, hasPermission } from '../auth/access';
import { ResourceAccess } from '../auth/resource-access.service';
import { READ_REPEATABLE_TX_OPTIONS, PrismaService } from '../prisma/prisma.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { ConfirmOrderDto, UpdateOrderDto } from './dto/update-order.dto';
import { assertDispatchableOrder, assertPackageManifest, newDispatchOrderWhere, packageHistory, orderFieldError, orderInclude, OrderRecord, serializeOrder, validateOrderInput } from './order-contract';
import { recoveryOrdersReady, recoveryPackageReady, relayOrdersReady, relayPackageReady } from '../hub/hub-relay';
import { hubDispatchRouteFilters } from '../hub/hub-service-routes';
import { packageTotals } from './package-measurements';
import { hubReadyOrderSelect, serializeHubReadyOrder } from './hub-ready-order';
import { CancelOrderDto } from './dto/cancel-order.dto';
import {
  normalizeAllowedOrientations,
  parseAllowedOrientationsInput,
} from './package-orientations';
import { hasOptionalTopLoadProtection, readTopLoadProtectionFee, TOP_LOAD_PROTECTION_CHARGE } from './top-load-protection';

function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)); }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
export const DEFAULT_DISPATCH_PREVIEW_LIMIT = 2_000;
export const MAX_DISPATCH_PREVIEW_LIMIT = 5_000;

export interface AvailableDispatchOrdersResult {
  items: Array<ReturnType<typeof serializeOrder> | ReturnType<typeof serializeHubReadyOrder>>;
  totalCount: number;
  totalPackages: number;
  totalWeightKg: number;
  totalVolumeM3: number;
}

@Injectable()
export class OrdersService {
  constructor(private prisma: PrismaService, private access: ResourceAccess) {}

  async findAll(user: Principal, status?: OrderStatus, customerId?: string, branchId?: string, page = 1, pageSize = 25, search?: string) {
    const where: Prisma.OrderWhereInput = { orderType: 'B2B_TRANSPORT',
      ...(status ? { status } : {}), ...(customerId ? { customerId } : {}),
      branchId: branchFilter(user, 'orders.read', branchId),
      ...(search ? { OR: [{ orderNumber: { contains: search, mode: 'insensitive' } }, { customer: { name: { contains: search, mode: 'insensitive' } } }] } : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({ where, include: orderInclude, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { items: rows.map(serializeOrder), total, page, pageSize };
  }
  async findOne(id: string, user: Principal) {
    const order = await this.prisma.order.findFirst({ where: { id, orderType: 'B2B_TRANSPORT', branchId: branchFilter(user, 'orders.read') }, include: orderInclude });
    if (!order) throw new NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
    return { ...serializeOrder(order), cancellationAllowed: hasPermission(user, 'orders.write', order.branchId) && !(await this.cancellationBlocker(this.prisma, order)) };
  }
  private automaticDispatchWhere(user: Principal, branchId?: string): Prisma.OrderWhereInput {
    const companyWide = branchId === 'ALL';
    if (companyWide) assertCompanyPermission(user, 'trips.plan');
    const pickupBranchId = companyWide ? undefined : requireBranch(user, 'trips.plan', branchId);
    return { AND: [newDispatchOrderWhere, automaticHubOrderScope(pickupBranchId)] };
  }

  async manualDispatchPage(user: Principal, branchId: string, limit: number, offset: number) {
    const branch = requireBranch(user, 'trips.plan', branchId);
    branchFilter(user, 'orders.read', branch);
    return this.prisma.$transaction(async tx => {
      const routes = await hubDispatchRouteFilters(tx, new Date());
      const scope = withOperationalOrders(await hubDemoCohort(tx, routes.direct));
      const groups: { where: Prisma.OrderWhereInput; packages?: Prisma.PackageWhereInput; kind: 'origin' | 'relay' | 'recovery' }[] = [
        { kind: 'origin', where: { AND: [newDispatchOrderWhere, hubOrderWhere, routes.fromOrigin, scope,
          { OR: [{ hubRelayLocationId: null }, { hubRelayLocationId: { not: null }, branchId: branch }] }] } },
        { kind: 'relay', where: { AND: [relayOrdersReady(branch), routes.fromRelay, scope] }, packages: relayPackageReady },
        { kind: 'recovery', where: { AND: [recoveryOrdersReady(branch), routes.direct, scope] }, packages: recoveryPackageReady },
      ];
      const sizes = await Promise.all(groups.map(group => tx.order.count({ where: group.where })));
      const items: ReturnType<typeof serializeHubReadyOrder>[] = [];
      let skip = offset;
      for (const [index, group] of groups.entries()) {
        if (items.length === limit) break;
        if (skip >= sizes[index]) { skip -= sizes[index]; continue; }
        const select = group.packages ? { ...hubReadyOrderSelect, items: { ...hubReadyOrderSelect.items,
          select: { ...hubReadyOrderSelect.items.select, packages: { ...hubReadyOrderSelect.items.select.packages, where: group.packages } },
        } } : hubReadyOrderSelect;
        const rows = await tx.order.findMany({ where: group.where, select, skip, take: limit - items.length,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        items.push(...rows.map(row => serializeHubReadyOrder(row, group.kind === 'relay', group.kind === 'recovery')));
        skip = 0;
      }
      return { items, totalCount: sizes.reduce((a, b) => a + b, 0) };
    }, READ_REPEATABLE_TX_OPTIONS);
  }

  async getAvailableForDispatch(user: Principal, branchId?: string, transportMode?: 'HUB_TO_HUB', automatic = false) {
    const orderBranch = branchFilter(user, 'orders.read', branchId);
    const orderBy: Prisma.OrderOrderByWithRelationInput[] = [{ createdAt: 'asc' }, { id: 'asc' }];
    const relayBranch = typeof orderBranch.equals === 'string' ? orderBranch.equals
      : Array.isArray(orderBranch.in) && orderBranch.in.length === 1 ? orderBranch.in[0] : undefined;
    if (!automatic && transportMode && relayBranch && hasPermission(user, 'trips.plan', relayBranch)) {
      const page = await this.manualDispatchPage(user, relayBranch, 500, 0);
      if (page.totalCount > 500) throw new BadRequestException('Có hơn 500 đơn/chặng chờ lập chuyến.');
      return page.items;
    }
    const hubScope: Prisma.OrderWhereInput = automatic ? this.automaticDispatchWhere(user, branchId) : {
      AND: [newDispatchOrderWhere, hubOrderWhere, {
        ...(hasPermission(user, 'trips.plan', branchId) ? {} : { branchId: orderBranch }),
        OR: [{ hubRelayLocationId: null }, { hubRelayLocationId: { not: null }, branchId: orderBranch }],
      }],
    };
    return this.prisma.$transaction(async tx => {
      const routes = await hubDispatchRouteFilters(tx, new Date());
      const cohort = await hubDemoCohort(tx, routes.direct);
      const manualScope = withOperationalOrders(cohort);
      const hubOrders = tx.order.findMany({
        where: { AND: [hubScope, automatic ? routes.direct : routes.fromOrigin,
          automatic ? configuredAutomaticDemoOrders() ?? cohort ?? {} : manualScope] },
        select: hubReadyOrderSelect, orderBy, take: 501,
      });
      const [hubRows, legacyRows] = await Promise.all([hubOrders, transportMode || automatic ? [] : tx.order.findMany({
        where: { AND: [newDispatchOrderWhere, { NOT: hubOrderWhere, branchId: orderBranch }] },
        include: orderInclude, orderBy, take: 501,
      })]);
      if (hubRows.length + legacyRows.length > 500) throw new BadRequestException({ code: 'DISPATCH_SELECTION_TOO_LARGE', message: 'Có hơn 500 đơn chờ; hãy thu hẹp chi nhánh trước khi lập kế hoạch' });
      return [
        ...hubRows.map(row => ({ row, data: serializeHubReadyOrder(row) })),
        ...legacyRows.map(row => {
          assertDispatchableOrder(row);
          return { row, data: serializeOrder(row) };
        }),
      ].sort((a, b) => a.row.createdAt.getTime() - b.row.createdAt.getTime() || a.row.id.localeCompare(b.row.id))
        .map(entry => entry.data);
    }, READ_REPEATABLE_TX_OPTIONS);
  }
  async getAvailableForDispatchWithSummary(
    user: Principal,
    branchId?: string,
    limit = DEFAULT_DISPATCH_PREVIEW_LIMIT,
    offset = 0,
  ): Promise<AvailableDispatchOrdersResult> {
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), MAX_DISPATCH_PREVIEW_LIMIT));
    const safeOffset = Math.max(0, Math.trunc(offset));
    const where: Prisma.OrderWhereInput = {
      ...newDispatchOrderWhere,
      NOT: hubOrderWhere,
      branchId: branchFilter(user, 'orders.read', branchId),
      items: {
        some: { packages: { some: { status: PackageStatus.READY } } },
        none: { allocations: { some: { releasedAt: null } } },
      },
    };
    const rows = await this.prisma.order.findMany({
      where,
      include: orderInclude,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: safeOffset,
      take: safeLimit,
    });
    rows.forEach(assertDispatchableOrder);
    const items = rows.map(serializeOrder);
    if (safeOffset === 0 && items.length < safeLimit) {
      return {
        items,
        totalCount: items.length,
        totalPackages: items.reduce((sum, order) => sum + order.totalPackages, 0),
        totalWeightKg: items.reduce((sum, order) => sum + Number(order.totalWeightKg || 0), 0),
        totalVolumeM3: items.reduce((sum, order) => sum + Number(order.totalVolumeM3 || 0), 0),
      };
    }
    const [totalCount, itemTotals] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.orderItem.aggregate({
        where: { order: where },
        _sum: { quantity: true, weightKg: true, volumeM3: true },
      }),
    ]);
    return {
      items,
      totalCount,
      totalPackages: itemTotals._sum.quantity ?? 0,
      totalWeightKg: itemTotals._sum.weightKg ?? 0,
      totalVolumeM3: itemTotals._sum.volumeM3 ?? 0,
    };
  }
  async getAvailableHubDispatchPreview(user: Principal, branchId: string | undefined, limit: number, offset: number, automatic = false) {
    const orderBranch = branchFilter(user, 'orders.read', branchId);
    const scope: Prisma.OrderWhereInput = automatic ? this.automaticDispatchWhere(user, branchId) : {
      AND: [newDispatchOrderWhere, hubOrderWhere, {
        hubRelayLocationId: null,
        ...(hasPermission(user, 'trips.plan', branchId) ? {} : { branchId: orderBranch }),
      }],
    };
    const [rows, totals] = await this.prisma.$transaction(async tx => {
      const routes = await hubDispatchRouteFilters(tx, new Date());
      const cohort = await hubDemoCohort(tx, routes.direct);
      const where: Prisma.OrderWhereInput = { AND: [scope, routes.direct,
        automatic ? configuredAutomaticDemoOrders() ?? cohort ?? {} : withOperationalOrders(cohort)] };
      return Promise.all([
        tx.order.findMany({ where, select: hubReadyOrderSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: offset, take: limit }),
        tx.order.aggregate({ where, _count: { _all: true }, _sum: { totalPackages: true, totalWeightKg: true, totalVolumeM3: true } }),
      ]);
    }, READ_REPEATABLE_TX_OPTIONS);
    return {
      items: rows.map(row => serializeHubReadyOrder(row)),
      totalCount: totals._count._all,
      totalPackages: totals._sum.totalPackages ?? 0,
      totalWeightKg: totals._sum.totalWeightKg ?? 0,
      totalVolumeM3: totals._sum.totalVolumeM3 ?? 0,
    };
  }
  private async command(user: Principal, kind: string, key: string | undefined, payload: unknown, write: (tx: Prisma.TransactionClient, commandId: string) => Promise<string>) {
    if (!key || !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Cần Idempotency-Key từ 16 đến 100 ký tự' });
    const hash = createHash('sha256').update(canonical(payload)).digest('hex');
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(4201, hashtext(${user.id + ':' + kind + ':' + key}))`;
      const prior = await tx.processedCommand.findUnique({ where: { actorUserId_commandType_idempotencyKey: { actorUserId: user.id, commandType: kind, idempotencyKey: key } } });
      if (prior) {
        if (prior.requestHash !== hash) throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT', message: 'Khóa yêu cầu đã dùng với nội dung khác' });
        const result = prior.result;
        if (!result || Array.isArray(result) || typeof result !== 'object' || typeof result.id !== 'string') throw new ConflictException('Kết quả yêu cầu trước không hợp lệ');
        const allowed = await tx.order.findFirst({ where: { id: result.id, branchId: branchFilter(user, 'orders.write') }, select: { id: true } });
        if (!allowed) throw new NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
        return result;
      }
      const commandId = randomUUID();
      await tx.processedCommand.create({ data: { id: commandId, actorUserId: user.id, commandType: kind, idempotencyKey: key, requestHash: hash, status: 'PROCESSING' } });
      const id = await write(tx, commandId);
      const order = await tx.order.findUniqueOrThrow({ where: { id }, include: orderInclude });
      const result = json({ ...serializeOrder(order), cancellationAllowed: hasPermission(user, 'orders.write', order.branchId) && !(await this.cancellationBlocker(tx, order)) });
      await tx.processedCommand.update({ where: { id: commandId }, data: { status: 'COMPLETED', result } });
      return result;
    }, { timeout: 20000, maxWait: 10000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
  async create(dto: CreateOrderDto, user: Principal, key?: string) {
    validateOrderInput(dto, false);
    if (dto.stops.some(s => s.id) || dto.items.some(i => i.id || i.packages.some(p => p.id))) orderFieldError('items', 'Đơn mới không nhận ID dòng hàng, stop hoặc kiện có sẵn');
    const branchId = requireBranch(user, 'orders.write', dto.branchId);
    return this.command(user, 'ORDER_CREATE', key, dto, async (tx, commandId) => {
      await this.access.branch(user, 'orders.write', branchId, tx);
      await this.access.customer(user, dto.customerId, branchId, tx);
      const id = randomUUID();
      await tx.order.create({ data: { id, orderNumber: 'ORD-' + randomUUID().toUpperCase(), customerId: dto.customerId, branchId, status: OrderStatus.DRAFT, packageDataStatus: 'COMPLETE', notes: dto.notes } });
      await this.writeContents(tx, id, dto, PackageStatus.DRAFT);
      await this.saveDraftProtectionFee(tx, id, dto);
      await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: 'CREATED', toStatus: 'DRAFT', payload: { auditBranchIds: [branchId] } } });
      return id;
    });
  }
  private async lockedOrder(tx: Prisma.TransactionClient, id: string, user: Principal, version: number) {
    // Same order row protects edits from manual and automatic assignment transactions.
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
    const order = await tx.order.findFirst({ where: { id, orderType: 'B2B_TRANSPORT', branchId: branchFilter(user, 'orders.write') }, include: orderInclude });
    if (!order) throw new NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
    if (order.version !== version) throw new ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Đơn đã thay đổi. Tải lại để đối chiếu trước khi lưu' });
    if (!['DRAFT', 'CONFIRMED'].includes(order.status)) throw new ConflictException({ code: 'ORDER_LOCKED', message: 'Đơn đã tham gia vận chuyển; không được sửa dữ liệu hàng/điểm/giờ' });
    const unmapped = await tx.package.findFirst({ where: { orderId: id, orderItemId: null }, select: { id: true } });
    if (unmapped) throw new ConflictException({ code: 'LEGACY_PACKAGE_MAPPING_REQUIRED', message: 'Đơn đã có kiện theo mô hình cũ; cần đối soát quan hệ dòng–kiện trước khi sửa, không tự tạo lại kiện' });
    const [allocation, task, delivery, history] = await Promise.all([
      tx.allocation.findFirst({ where: { orderItem: { orderId: id } }, select: { id: true } }),
      tx.stopTask.findFirst({ where: { OR: [{ orderStop: { orderId: id } }, { orderId: id }] }, select: { id: true } }),
      tx.deliveryResult.findFirst({ where: { package: { orderItem: { orderId: id } } }, select: { id: true } }),
      tx.package.findFirst({ where: { orderItem: { orderId: id }, ...packageHistory }, select: { id: true } }),
    ]);
    if (allocation || task || delivery || history || order.items.some(i => i.packages.some(p => !['DRAFT', 'READY'].includes(p.status)))) throw new ConflictException({ code: 'ORDER_REFERENCED', message: 'Đơn/kiện có phân công hoặc lịch sử giao nhận; không thể sửa hay xóa' });
    return order;
  }
  async update(id: string, dto: UpdateOrderDto, user: Principal, key?: string) {
    return this.command(user, 'ORDER_UPDATE', key, { id, ...dto }, async (tx, commandId) => {
      const old = await this.lockedOrder(tx, id, user, dto.version);
      if (isHubOrder(old)) throw new ConflictException({ code: 'HUB_ORDER_ENDPOINT_REQUIRED', message: 'Sử dụng API /hub/orders để sửa yêu cầu liên kho.' });
      if (dto.branchId !== old.branchId) orderFieldError('branchId', 'Không chuyển chi nhánh quản lý qua thao tác sửa đơn');
      await this.access.branch(user, 'orders.write', old.branchId, tx);
      await this.access.customer(user, dto.customerId, old.branchId, tx);
      this.validateOwnedIds(old, dto);
      const existingPackages = new Map(old.items.flatMap(item => item.packages.map(pkg => [pkg.id, pkg] as const)));
      const updated = {
        ...dto,
        items: dto.items.map(item => ({ ...item, packages: item.packages.map(pkg => {
          const previous = pkg.id ? existingPackages.get(pkg.id) : undefined;
          const preservedOrientations =
            pkg.allowedOrientations === undefined && previous
              ? normalizeAllowedOrientations(previous.allowedOrientations)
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
          };
        }) })),
      };
      validateOrderInput(updated, old.status === 'CONFIRMED');
      if (old.status === 'CONFIRMED' && (old.charges?.length || readTopLoadProtectionFee(process.env)) &&
        hasOptionalTopLoadProtection(old.items) !== hasOptionalTopLoadProtection(updated.items)) {
        throw new ConflictException('Thay đổi dịch vụ có phụ phí cần xác nhận trên đơn nháp');
      }
      await this.writeContents(tx, id, updated, old.status === 'CONFIRMED' ? PackageStatus.READY : PackageStatus.DRAFT, old);
      if (old.status === 'DRAFT') await this.saveDraftProtectionFee(tx, id, updated, old.charges?.[0]?.id);
      await tx.order.update({ where: { id }, data: { customerId: dto.customerId, notes: dto.notes ?? null, packageDataStatus: 'COMPLETE', version: { increment: 1 } } });
      await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: old.packageDataStatus === 'COMPLETE' ? 'UPDATED' : 'PACKAGES_RECONCILED', fromStatus: old.status, toStatus: old.status, payload: json({ before: serializeOrder(old), source: 'USER_DECLARED', auditBranchIds: [old.branchId] }) } });
      return id;
    });
  }
  async confirm(id: string, dto: ConfirmOrderDto, user: Principal, key?: string) {
    return this.command(user, 'ORDER_CONFIRM', key, { id, ...dto }, async (tx, commandId) => {
      const order = await this.lockedOrder(tx, id, user, dto.version);
      if (isHubOrder(order)) throw new ConflictException({ code: 'HUB_ORDER_ENDPOINT_REQUIRED', message: 'Yêu cầu liên kho cần được duyệt và xác nhận dịch vụ qua API /hub/orders.' });
      if (order.status !== 'DRAFT') throw new ConflictException({ code: 'ORDER_NOT_DRAFT', message: 'Chỉ xác nhận đơn nháp' });
      assertPackageManifest(order);
      validateOrderInput({ ...order, notes: order.notes ?? undefined, stops: order.stops.map(s => ({ ...s, type: s.type === 'PICKUP' ? 'PICKUP' : 'DELIVERY', windowStart: s.windowStart?.toISOString(), windowEnd: s.windowEnd?.toISOString() })), items: order.items.map(i => ({ ...i, sku: i.sku ?? undefined, packages: i.packages.map(p => ({ ...p, weightG: p.weightG.toString(), allowedOrientations: normalizeAllowedOrientations(p.allowedOrientations) })) })) }, true);
      await this.access.branch(user, 'orders.write', order.branchId, tx);
      await this.access.customer(user, order.customerId, order.branchId, tx);
      const charge = order.charges?.[0];
      const fee = Number(charge?.amount ?? 0);
      if ((dto.acceptedProtectionFeeVnd ?? 0) !== fee) {
        throw new ConflictException({ code: 'PROTECTION_FEE_ACCEPTANCE_REQUIRED', message: 'Cần chấp nhận đúng phụ phí bảo vệ kiện đã báo trước khi xác nhận đơn' });
      }
      if (charge) await tx.orderCharge.update({ where: { id: charge.id }, data: { status: 'CONFIRMED' } });
      await tx.package.updateMany({ where: { orderItem: { orderId: id } }, data: { status: PackageStatus.READY, version: { increment: 1 } } });
      await tx.order.update({ where: { id }, data: { status: OrderStatus.CONFIRMED, version: { increment: 1 } } });
      await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: 'CONFIRMED', fromStatus: 'DRAFT', toStatus: 'CONFIRMED', payload: { auditBranchIds: [order.branchId], ...(charge ? { acceptedProtectionFeeVnd: fee, chargeId: charge.id } : {}) } } });
      return id;
    });
  }
  async cancel(id: string, dto: CancelOrderDto, user: Principal, key?: string) {
    return this.command(user, 'ORDER_CANCEL', key, { id, ...dto }, async (tx, commandId) => {
      // Dispatch acquires advisory resource locks before order rows. Cancellation
      // needs only the order row and never acquires a resource lock after it.
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findFirst({ where: { id, orderType: 'B2B_TRANSPORT', branchId: branchFilter(user, 'orders.write') }, include: orderInclude });
      if (!order) throw new NotFoundException('Đơn không tồn tại hoặc ngoài phạm vi');
      if (order.status === 'CANCELLED') throw new ConflictException({ code: 'ORDER_ALREADY_CANCELLED', message: 'Đơn đã hủy; không thể hủy lại hoặc phục hồi' });
      if (order.version !== dto.version) throw new ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Đơn đã thay đổi. Tải lại để đối chiếu trước khi hủy' });
      if (!['DRAFT', 'CONFIRMED'].includes(order.status)) throw new ConflictException({ code: 'ORDER_CANCEL_STATE', message: 'Chỉ hủy đơn nháp hoặc đã xác nhận chưa tham gia vận chuyển' });
      const blocker = await this.cancellationBlocker(tx, order);
      if (blocker) throw new ConflictException(blocker);
      await tx.package.updateMany({ where: { orderItem: { orderId: id } }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await tx.order.update({ where: { id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType: 'CANCELLED', fromStatus: order.status, toStatus: 'CANCELLED', payload: { reason: dto.reason.trim(), auditBranchIds: [order.branchId] } } });
      return id;
    });
  }
  private async cancellationBlocker(tx: Prisma.TransactionClient, order: OrderRecord): Promise<{ code: string; message: string } | null> {
    if (isHubOrder(order)) return { code: 'HUB_ENDPOINT_REQUIRED', message: 'Dùng /hub/orders/:id/cancel để hủy yêu cầu liên kho.' };
    if (!['DRAFT', 'CONFIRMED'].includes(order.status)) return { code: 'ORDER_CANCEL_STATE', message: 'Trạng thái đơn không cho phép hủy trước phân công' };
    const id = order.id;
    const packages: Prisma.PackageWhereInput = { OR: [{ orderItem: { orderId: id } }, { orderId: id }] };
    const tasks: Prisma.StopTaskWhereInput = { OR: [{ orderId: id }, { orderStop: { orderId: id } }, { package: packages }, { allocation: { orderItem: { orderId: id } } }] };
    const [execution, assignment, task, history, inconsistent, orderHistory, legacyItems] = await Promise.all([
      tx.package.findFirst({ where: { AND: [packages, { OR: [{ deliveryResults: { some: {} } }, { arrivedAtPickupPointAt: { not: null } }, { releasedAt: { not: null } }] }] }, select: { id: true } }),
      tx.allocation.findFirst({ where: { OR: [{ orderItem: { orderId: id } }, { package: packages }] }, select: { id: true } }),
      tx.stopTask.findFirst({ where: tasks, select: { id: true, actualQuantity: true, _count: { select: { executionEvents: true, deliveryResults: true } } } }),
      tx.package.findFirst({ where: { AND: [packages, packageHistory] }, select: { id: true } }),
      tx.package.findFirst({ where: { AND: [packages, { OR: [{ orderItemId: null }, { orderItem: { orderId: { not: id } } }, { orderId: { not: id } }, { holdingSlot: { not: null } }, { items: { some: {} } }] }] }, select: { id: true } }),
      tx.orderEvent.findFirst({ where: { orderId: id, OR: [{ eventType: { notIn: ['CREATED', 'UPDATED', 'PACKAGES_RECONCILED', 'CONFIRMED'] } }, { fromStatus: { notIn: ['DRAFT', 'CONFIRMED'] } }, { toStatus: { notIn: ['DRAFT', 'CONFIRMED'] } }] }, select: { id: true } }),
      tx.packageItem.findFirst({ where: { orderItem: { orderId: id } }, select: { id: true } }),
    ]);
    if (execution || (task && (task.actualQuantity !== null || task._count.executionEvents || task._count.deliveryResults))) return { code: 'ORDER_EXECUTION_EXISTS', message: 'Đơn/kiện có bằng chứng thực thi; không thể hủy trước phân công' };
    if (assignment || task) return { code: 'ORDER_ASSIGNMENT_EXISTS', message: 'Đơn/kiện có phân công hoặc tác vụ vận chuyển; không thể hủy' };
    const expectedPackageStatus = order.status === 'DRAFT' ? 'DRAFT' : 'READY';
    if (history || inconsistent || orderHistory || legacyItems || order.allocatedSourceId || order.selectedPickupPointId || order.packageDataStatus !== 'COMPLETE'
      || !order.items.length || order.items.some(i => i.quantity !== i.packages.length || !i.packages.length || i.packages.some(p => p.status !== expectedPackageStatus))) {
      return { code: 'ORDER_RECONCILIATION_REQUIRED', message: 'Đơn/kiện có lịch sử hoặc dữ liệu không nhất quán; cần đối soát trước khi hủy' };
    }
    return null;
  }
  async saveDraftProtectionFee(tx: Prisma.TransactionClient, orderId: string, dto: CreateOrderDto, currentId?: string) {
    const rate = readTopLoadProtectionFee(process.env);
    const amount = hasOptionalTopLoadProtection(dto.items) ? rate : undefined;
    if (currentId) {
      if (amount === undefined) await tx.orderCharge.delete({ where: { id: currentId } });
      else await tx.orderCharge.update({ where: { id: currentId }, data: { amount } });
    } else if (amount !== undefined) {
      await tx.orderCharge.create({ data: { orderId, chargeType: TOP_LOAD_PROTECTION_CHARGE, amount, sourceReference: 'CUSTOMER_NO_TOP_LOAD' } });
    }
  }
  validateOwnedIds(old: OrderRecord, dto: CreateOrderDto) {
    dto.stops.forEach((s, i) => { if (!s.id || !old.stops.some(o => o.id === s.id && o.type === s.type)) orderFieldError(`stops.${i}.id`, 'Phải giữ ID và loại điểm của đơn này'); });
    dto.items.forEach((item, i) => {
      if (item.id && !old.items.some(o => o.id === item.id)) orderFieldError(`items.${i}.id`, 'Dòng hàng không thuộc đơn');
      item.packages.forEach((p, j) => { if (p.id && !old.items.find(o => o.id === item.id)?.packages.some(o => o.id === p.id)) orderFieldError(`items.${i}.packages.${j}.id`, 'Kiện không thuộc dòng hàng này'); });
    });
    if (old.packageDataStatus !== 'COMPLETE' && old.items.some(i => !dto.items.some(n => n.id === i.id))) orderFieldError('items', 'Đối soát phải giữ các dòng hàng cũ để lưu căn cứ');
  }
  async writeContents(tx: Prisma.TransactionClient, orderId: string, dto: CreateOrderDto, status: PackageStatus, old?: OrderRecord, hub = false) {
    for (const stop of dto.stops) {
      const { id, ...input } = stop;
      const data = { ...input, orderId, sequence: stop.type === 'PICKUP' ? 1 : 2, windowBasis: 'SERVICE_START', windowStart: stop.windowStart ? new Date(stop.windowStart) : null, windowEnd: stop.windowEnd ? new Date(stop.windowEnd) : null };
      if (id) await tx.orderStop.update({ where: { id }, data });
      else await tx.orderStop.create({ data });
    }
    if (old) {
      const retained = dto.items.flatMap(i => i.packages.flatMap(p => p.id ? [p.id] : []));
      await tx.package.deleteMany({ where: { orderItem: { orderId }, id: { notIn: retained } } });
      await tx.orderItem.deleteMany({ where: { orderId, id: { notIn: dto.items.flatMap(i => i.id ? [i.id] : []) } } });
    }
    for (const item of dto.items) {
      const totals = packageTotals(item.packages.map(p => ({ ...p, weightG: BigInt(p.weightG) })));
      const data = { orderId, sku: item.sku ?? null, description: item.description.trim(), packageType: item.packageType, quantity: totals.totalPackages, weightKg: Number(totals.weightG) / 1000, volumeM3: Number(totals.volumeMm3) / 1e9, lengthCm: null, widthCm: null, heightCm: null };
      const line = item.id ? await tx.orderItem.update({ where: { id: item.id }, data }) : await tx.orderItem.create({ data });
      for (const p of item.packages) {
        const normalizedOrientations = parseAllowedOrientationsInput(p.allowedOrientations);
        const cargoKind = p.cargoKind ?? 'STANDARD';
        const noTopLoadRequested = p.noTopLoadRequested ?? false;
        const allowUpperTier =
          cargoKind === 'STANDARD' && !noTopLoadRequested
            ? (p.allowUpperTier ?? true)
            : false;
        const data = {
          ...(hub ? { orderId, declaredLengthMm: p.lengthMm, declaredWidthMm: p.widthMm, declaredHeightMm: p.heightMm, declaredWeightG: BigInt(p.weightG) } : {}),
          lengthMm: p.lengthMm, widthMm: p.widthMm, heightMm: p.heightMm, weightG: BigInt(p.weightG),
          cargoKind, allowUpperTier,
          noTopLoadRequested, maxTopLoadG: p.maxTopLoadG ?? null,
          allowedOrientations: normalizedOrientations === null ? Prisma.DbNull : normalizedOrientations,
          measurementSource: 'USER_DECLARED' as const, status,
        };
        if (p.id) await tx.package.update({ where: { id: p.id }, data: { ...data, version: { increment: 1 } } });
        else await tx.package.create({ data: { ...data, orderItemId: line.id, packageCode: 'PKG-' + randomUUID().toUpperCase() } });
      }
    }
    const totals = packageTotals(dto.items.flatMap(i => i.packages.map(p => ({ ...p, weightG: BigInt(p.weightG) }))));
    await tx.order.update({ where: { id: orderId }, data: { totalPackages: totals.totalPackages, totalWeightKg: Number(totals.weightG) / 1000, totalVolumeM3: Number(totals.volumeMm3) / 1e9 } });
  }
}
