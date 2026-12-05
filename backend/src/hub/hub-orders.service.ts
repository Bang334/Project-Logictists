import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Principal, assertPermission, branchFilter } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { CreateOrderDto } from '../orders/dto/create-order.dto';
import { newDispatchOrderWhere, orderInclude, serializeOrder, validateOrderInput } from '../orders/order-contract';
import { hubReadyOrderSelect, serializeHubReadyOrder } from '../orders/hub-ready-order';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService, hubJson } from './hub-command.service';
import { ConfirmHubServiceDto, CreateHubOrderDto, HubCancelDto, HubOrderQueryDto, ReviewHubOrderDto, UpdateHubOrderDto } from './hub.dto';
import { hubOrderQuery } from './hub-order-query';

@Injectable()
export class HubOrdersService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService,
    private readonly orders: OrdersService, private readonly outbox: OutboxService) {}

  private filter(user: Principal, permission: 'orders.read' | 'orders.write'): Prisma.OrderWhereInput {
    return { transportMode: 'HUB_TO_HUB', ...(user.role === 'CUSTOMER'
      ? { customer: { OR: [{ userId: user.id }, { userAccounts: { some: { userId: user.id, active: true } } }] } }
      : { branchId: branchFilter(user, permission) }) };
  }
  async list(user: Principal, query: HubOrderQueryDto) {
    const where: Prisma.OrderWhereInput = { AND: [this.filter(user, 'orders.read'), hubOrderQuery(query), ...(query.branchId ? [{ branchId: query.branchId }] : [])] };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.order.count({ where }), this.prisma.order.findMany({ where, include: orderInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { total, page: query.page, pageSize: query.pageSize, items: rows.map(serializeOrder) };
  }
  async readyQueue(user: Principal, query: HubOrderQueryDto) {
    assertPermission(user, 'trips.plan', query.branchId);
    const where: Prisma.OrderWhereInput = { AND: [newDispatchOrderWhere, { transportMode: 'HUB_TO_HUB' }, hubOrderQuery(query, 'READY')] };
    const [total, rows] = await this.prisma.$transaction([this.prisma.order.count({ where }), this.prisma.order.findMany({ where,
      select: hubReadyOrderSelect, orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize })],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { total, items: rows.map(serializeHubReadyOrder), page: query.page, pageSize: query.pageSize };
  }
  async detail(tx: Prisma.TransactionClient, user: Principal, id: string, permission: 'orders.read' | 'orders.write' = 'orders.read') {
    const order = await tx.order.findFirst({ where: { id, ...this.filter(user, permission) }, include: orderInclude });
    if (!order) throw new NotFoundException({ code: 'HUB_ORDER_NOT_FOUND', message: 'Không tìm thấy yêu cầu liên kho trong phạm vi.' });
    return order;
  }
  async get(user: Principal, id: string) { return serializeOrder(await this.detail(this.prisma, user, id)); }
  private async canonical(tx: Prisma.TransactionClient, user: Principal, input: CreateHubOrderDto): Promise<CreateOrderDto> {
    if (input.sourceLocationId === input.destinationLocationId) throw new BadRequestException('Kho nguồn và kho đích phải khác nhau.');
    const locations = await tx.location.findMany({ where: { id: { in: [input.sourceLocationId, input.destinationLocationId] }, active: true,
      type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true } } });
    const source = locations.find(l => l.id === input.sourceLocationId);
    const destination = locations.find(l => l.id === input.destinationLocationId);
    if (!source?.managingBranchId || !destination) throw new BadRequestException({ code: 'HUB_ENDPOINT_UNAVAILABLE', message: 'Kho nguồn hoặc đích không hoạt động.' });
    if (user.role !== 'CUSTOMER') assertPermission(user, 'orders.write', source.managingBranchId);
    const customer = await tx.customer.findFirst({ where: { id: input.customerId,
      branches: { some: { branchId: source.managingBranchId } },
      ...(user.role === 'CUSTOMER' ? { OR: [{ userId: user.id }, { userAccounts: { some: { userId: user.id, active: true } } }] } : {}) } });
    if (!customer) throw new NotFoundException('Khách hàng không thuộc phạm vi phục vụ được cấp.');
    const contacts = [input.sender, input.recipient];
    const dto: CreateOrderDto = { customerId: customer.id, branchId: source.managingBranchId, items: input.items, notes: input.notes,
      stops: [source, destination].map((location, i) => ({ type: i === 0 ? 'PICKUP' : 'DELIVERY', locationId: location.id,
        address: location.address, latitude: location.latitude, longitude: location.longitude, contactName: contacts[i].name,
        contactPhone: contacts[i].phone, contactEmail: contacts[i].email, serviceDurationMinutes: i === 0 ? input.pickupServiceDurationMinutes : input.deliveryServiceDurationMinutes })) };
    validateOrderInput(dto, false);
    return dto;
  }
  private async serviceRoute(tx: Prisma.TransactionClient, source: string | null, destination: string | null) {
    const now = new Date();
    const route = source && destination && await tx.warehouseServiceRoute.findFirst({ where: { sourceLocationId: source,
      destinationLocationId: destination, active: true, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } });
    if (!route) throw new ConflictException({ code: 'HUB_ROUTE_UNAVAILABLE', message: 'Cặp kho chưa có tuyến phục vụ còn hiệu lực.' });
    await tx.$queryRaw`SELECT id FROM warehouse_service_routes WHERE id=${route.id} FOR SHARE`;
    if (!await tx.warehouseServiceRoute.findFirst({ where: { id: route.id, active: true, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } })) throw new ConflictException('Tuyến phục vụ vừa thay đổi.');
  }
  private async emit(tx: Prisma.TransactionClient, id: string, user: Principal, commandId: string, eventType: string, payload: Prisma.InputJsonObject = {}) {
    const order = await this.detail(tx, user, id, 'orders.write');
    await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: user.id, eventType,
      toStatus: order.status, payload: { ...payload, auditBranchIds: [order.branchId], reviewStatus: order.reviewStatus } } });
    await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: id, aggregateVersion: order.version,
      eventType: 'HUB_ORDER_UPDATED', payload: { orderId: id, customerId: order.customerId,
        locationIds: order.stops.flatMap(s => s.locationId ? [s.locationId] : []) } }, tx);
    return hubJson(serializeOrder(order));
  }
  async create(user: Principal, input: CreateHubOrderDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_CREATE', key, input, async (tx, current) => { await this.canonical(tx, current, input); }, async (tx, commandId, current) => {
      if (input.items.some(i => i.id || i.packages.some(p => p.id))) throw new BadRequestException('Yêu cầu mới không nhận ID kiện/dòng có sẵn.');
      const dto = await this.canonical(tx, current, input);
      await this.serviceRoute(tx, dto.stops[0].locationId ?? null, dto.stops[1].locationId ?? null);
      const id = randomUUID();
      await tx.order.create({ data: { id, orderNumber: 'HUB-' + randomUUID().toUpperCase(), transportMode: 'HUB_TO_HUB',
        customerId: dto.customerId, branchId: dto.branchId, status: 'DRAFT', packageDataStatus: 'COMPLETE', notes: dto.notes } });
      await this.orders.writeContents(tx, id, dto, 'DRAFT', undefined, true);
      await this.orders.saveDraftProtectionFee(tx, id, dto);
      return this.emit(tx, id, current, commandId, 'CREATED');
    });
  }
  async update(user: Principal, id: string, input: UpdateHubOrderDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_UPDATE', key, { id, ...input }, async (tx, current) => { await this.detail(tx, current, id, 'orders.write'); }, async (tx, commandId, current) => {
      const old = await this.lock(tx, current, id, input.version);
      if (old.status !== 'DRAFT' || ![null, 'NEEDS_INFORMATION'].includes(old.reviewStatus)) throw new ConflictException('Chỉ sửa bản nháp hoặc yêu cầu cần bổ sung.');
      if (await tx.warehouseReceiptItem.findFirst({ where: { package: { orderId: id } }, select: { id: true } })) throw new ConflictException('Kiện đã có chứng từ kho, không được sửa bản khai.');
      const dto = await this.canonical(tx, current, input);
      if (dto.branchId !== old.branchId || dto.customerId !== old.customerId) throw new BadRequestException('Không đổi khách hàng hoặc chi nhánh chủ trì của yêu cầu.');
      dto.stops = dto.stops.map(s => ({ ...s, id: old.stops.find(o => o.type === s.type)?.id }));
      this.orders.validateOwnedIds(old, dto);
      await this.orders.writeContents(tx, id, dto, 'DRAFT', old, true);
      await this.orders.saveDraftProtectionFee(tx, id, dto, old.charges[0]?.id);
      await tx.order.update({ where: { id }, data: { notes: input.notes ?? null, reviewStatus: null, submittedAt: null,
        reviewedAt: null, reviewedByUserId: null, reviewNote: null, version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'UPDATED');
    });
  }
  private async lock(tx: Prisma.TransactionClient, user: Principal, id: string, version: number) {
    await tx.$queryRaw`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
    const order = await this.detail(tx, user, id, 'orders.write');
    if (order.version !== version) throw new ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Yêu cầu đã thay đổi; tải lại.' });
    return order;
  }
  async submit(user: Principal, id: string, version: number, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_SUBMIT', key, { id, version }, async (tx, current) => { await this.detail(tx, current, id, 'orders.write'); }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, version);
      if (order.status !== 'DRAFT' || ![null, 'NEEDS_INFORMATION'].includes(order.reviewStatus)) throw new ConflictException('Yêu cầu không ở trạng thái có thể gửi duyệt.');
      await this.serviceRoute(tx, order.stops.find(s => s.type === 'PICKUP')?.locationId ?? null, order.stops.find(s => s.type === 'DELIVERY')?.locationId ?? null);
      await tx.order.update({ where: { id }, data: { reviewStatus: 'SUBMITTED', submittedAt: new Date(), version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'HUB_SUBMITTED');
    });
  }
  async review(user: Principal, id: string, input: ReviewHubOrderDto, key?: string) {
    if (!['APPROVED', 'NEEDS_INFORMATION', 'REJECTED'].includes(input.decision)) throw new BadRequestException('Quyết định duyệt không hợp lệ.');
    if (input.decision !== 'APPROVED' && !input.note?.trim()) throw new BadRequestException('Cần nêu lý do hoặc thông tin cần bổ sung.');
    return this.commands.run(user, 'HUB_ORDER_REVIEW', key, { id, ...input }, async (tx, current) => {
      if (current.role === 'CUSTOMER') throw new ForbiddenException('Khách không được tự duyệt yêu cầu.');
      await this.detail(tx, current, id, 'orders.write');
    }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, input.version);
      if (order.status !== 'DRAFT' || order.reviewStatus !== 'SUBMITTED') throw new ConflictException('Chỉ duyệt yêu cầu đã gửi và chưa xử lý.');
      await tx.order.update({ where: { id }, data: { reviewStatus: input.decision, reviewedAt: new Date(), reviewedByUserId: current.id,
        reviewNote: input.note?.trim() ?? null, version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'HUB_' + input.decision);
    });
  }
  async confirm(user: Principal, id: string, input: ConfirmHubServiceDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_CONFIRM', key, { id, ...input }, async (tx, current) => { await this.detail(tx, current, id, 'orders.write'); }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, input.version);
      if (order.status !== 'DRAFT' || order.reviewStatus !== 'APPROVED') throw new ConflictException('Chỉ xác nhận dịch vụ sau khi yêu cầu được duyệt.');
      if (input.acceptedProtectionFeeVnd !== Number(order.charges[0]?.amount ?? 0)) throw new ConflictException('Cần chấp nhận đúng phụ phí đã báo.');
      await this.serviceRoute(tx, order.stops.find(s => s.type === 'PICKUP')?.locationId ?? null, order.stops.find(s => s.type === 'DELIVERY')?.locationId ?? null);
      if (order.charges[0]) await tx.orderCharge.update({ where: { id: order.charges[0].id }, data: { status: 'CONFIRMED' } });
      // Approval and customer acceptance are not proof that any package is in the warehouse.
      await tx.order.update({ where: { id }, data: { status: 'CONFIRMED', serviceConfirmedAt: new Date(), version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'CONFIRMED');
    });
  }
  async tracking(user: Principal, id: string) {
    await this.detail(this.prisma, user, id);
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, reviewStatus: true,
      packages: { select: { id: true, packageCode: true, status: true, currentLocation: { select: { id: true, name: true } },
        events: { take: 100, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], select: { id: true, eventType: true, occurredAt: true, location: { select: { id: true, name: true } } } } } },
      events: { take: 100, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], select: { id: true, eventType: true, occurredAt: true } } } });
    const itinerary = await this.prisma.tripStop.findMany({ where: { tasks: { some: { orderId: id } } }, take: 100,
      orderBy: [{ plannedArrivalTime: 'asc' }, { id: 'asc' }], select: { id: true, locationId: true, stopType: true, sequence: true, latitude: true, longitude: true, status: true,
        plannedArrivalTime: true, plannedDepartureTime: true, actualArrivalTime: true, actualDepartureTime: true,
        location: { select: { id: true, name: true } }, trip: { select: { id: true, status: true, version: true } } } });
    return { ...order, itinerary, itineraryLimit: 100, eventLimitPerStream: 100, events: order.events.reverse(), packages: order.packages.map(p => ({ ...p, events: p.events.reverse() })) };
  }
  async cancel(user: Principal, id: string, input: HubCancelDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_CANCEL', key, { id, ...input }, async (tx, current) => { await this.detail(tx, current, id, 'orders.write'); }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, input.version);
      const physicalHistory = await tx.warehouseReceiptItem.count({ where: { package: { orderId: id }, receipt: { status: 'CONFIRMED' } } });
      if (!['DRAFT', 'CONFIRMED'].includes(order.status) || physicalHistory || order.items.some(i => i.packages.some(p => p.currentLocationId || p.currentTripId || !['DRAFT', 'CANCELLED'].includes(p.status)))
        || await tx.allocation.count({ where: { orderItem: { orderId: id } } })) throw new ConflictException('Không hủy đơn đã tiếp nhận hàng hoặc phân công; cần xử lý hàng và lịch sử bàn giao.');
      await tx.package.updateMany({ where: { orderId: id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await tx.order.update({ where: { id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await tx.auditLog.create({ data: { entityType: 'Order', entityId: id, action: 'HUB_ORDER_CANCELLED', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, reason: input.reason.trim(), branchId: order.branchId } } });
      return this.emit(tx, id, current, commandId, 'CANCELLED', { reason: input.reason.trim() });
    });
  }
}
