import { HUB_ORDER_NUMBER_PREFIX, hubOrderWhere } from '../orders/hub-order-mode';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Principal, assertPermission, branchFilter, grantAllows, hasCompanyPermission, isWarehouseGrant } from '../auth/access';
import { bookableCustomerAt, customerAccountFilter } from '../auth/customer-access';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { CreateOrderDto } from '../orders/dto/create-order.dto';
import { newDispatchOrderWhere, orderInclude, OrderRecord, serializeOrder, validateOrderInput } from '../orders/order-contract';
import { hubReadyOrderSelect, serializeHubReadyOrder } from '../orders/hub-ready-order';
import { hubDemoCohort, withOperationalOrders } from '../orders/hub-demo-cohort';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService, hubJson } from './hub-command.service';
import { ConfirmHubServiceDto, CreateHubOrderDto, HubCancelDto, HubOrderQueryDto, HubPageDto, HubRequestedPointDto, HubWarehouseQuoteDto, ReviewHubOrderDto, UpdateHubOrderDto } from './hub.dto';
import { hubOrderQuery } from './hub-order-query';
import { requireWarehouse, requireWarehouseIntakeOperator } from './hub-access';
import { ConfirmCounterOrderDto, CounterIntakeDecisionDto, CreateCounterOrderDto, counterPhone, counterServiceConfirmedEvent } from './counter-order.dto';
import { lookupCounterCustomers, prepareCounterCustomer } from './counter-customers';
import { WarehousesService } from './warehouses.service';
import { requireRelayWarehouse } from './hub-relay';
import { hubDispatchRouteFilters } from './hub-service-routes';
import { acceptedReceipt } from './shop-visit-eta';
import { predictShopArrivals, presentShopLiveTrips, readShopLiveTrips } from './shop-live-tracking';
import { cancellationInstructions, checkCancellationLayouts, lockHubCancellation, prepareWarehouseUnload, releaseCancelledHubOrder } from './hub-order-cancellation';
import { ConfirmSourceDamageDto, IntakeDecisionDto, IntakeQuoteDto } from './hub.dto';
import { intakeJson, readIntake, type IntakeReview } from './source-intake';
import { sourceDamageQuotes, type SourceDamageQuote } from './source-intake-damage';
import { packageTotals } from '../orders/package-measurements';
import { MapboxService } from '../mapbox/mapbox.service';
import { nearbyWarehouseOptions, optionSelection, receivingWarehouse, requestedPoint } from './warehouse-options';
import { calculateFreight, networkFreightLeg, networkFreightPolicyId, readFreightTariff } from './freight-tariff';

const counterOrderCreatedEvent = 'HUB_COUNTER_ORDER_CREATED';
const counterOrderSubmittedEvent = 'HUB_COUNTER_ORDER_SUBMITTED';
const hubOrderInclude = {
  ...orderInclude,
  _count: { select: { events: { where: { eventType: counterOrderSubmittedEvent } }, packages: { where: { OR: [
    { currentLocationId: { not: null } },
    { currentTripId: { not: null } },
    { events: { some: { eventType: 'HANDED_OVER' } } },
    { warehouseReceiptItems: { some: { receipt: { receiptType: 'FROM_SHIPPER', status: { in: ['DRAFT', 'CONFIRMED'] } } } } },
  ] } } } },
} satisfies Prisma.OrderInclude;
type HubOrderRecord = Prisma.OrderGetPayload<{ include: typeof hubOrderInclude }>;

// Match the OrderStop schema and the Shop booking default.
const defaultCounterStopMinutes = 15;
const counterDraftState = { status: 'DRAFT', reviewStatus: null, version: 1 } satisfies Prisma.OrderWhereInput;
const counterOrderSummary = {
  id: true, orderNumber: true, version: true, hubEstimatedAmountVnd: true, hubFinalAmountVnd: true,
  reviewStatus: true, reviewNote: true, status: true, hubPaidAt: true,
  customer: { select: { name: true } },
  stops: { where: { type: 'DELIVERY' }, select: { address: true } },
  charges: orderInclude.charges,
} satisfies Prisma.OrderSelect;

function counterSummary(order: Prisma.OrderGetPayload<{ select: typeof counterOrderSummary }>, createdUsername: string | null = null) {
  const stage = order.status === 'CANCELLED' ? 'CANCELLED' : order.hubPaidAt ? 'PAID'
    : order.reviewStatus === 'REJECTED' ? 'REJECTED' : order.reviewStatus === 'SUBMITTED' ? 'PENDING_REVIEW'
      : order.status === 'CONFIRMED' && order.hubFinalAmountVnd !== null ? 'PAYMENT_DUE'
        : order.status === 'DRAFT' ? 'LEGACY_DRAFT' : 'WAITING_RECEIPT';
  return { id: order.id, orderNumber: order.orderNumber, version: order.version, customerName: order.customer.name,
    destinationAddress: order.stops[0]?.address ?? '', amountVnd: order.hubFinalAmountVnd ?? order.hubEstimatedAmountVnd,
    protectionFeeVnd: Number(order.charges[0]?.amount ?? 0), status: order.status, stage, reviewNote: order.reviewNote, createdUsername };
}

function customerCanCancel(order: Pick<HubOrderRecord, 'status' | 'hubPaidAt' | 'hubCancelReason' | 'orderedAt' | '_count'>) {
  return ['DRAFT', 'CONFIRMED'].includes(order.status) && !order.hubPaidAt && !order.hubCancelReason
    && order._count.packages === 0 && Date.now() - order.orderedAt.getTime() <= 24 * 60 * 60 * 1000;
}

function hubIntakeState(order: HubOrderRecord) {
  const payload = order.events[0]?.payload;
  const returnEvidence = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  const warehouseId = returnEvidence?.sourceReturnLocationId;
  const held = Array.isArray(returnEvidence?.sourceReturnPackageIds) ? new Set(returnEvidence.sourceReturnPackageIds) : null;
  const packages = typeof warehouseId === 'string' ? order.items.flatMap(item => item.packages)
    .filter(pkg => !held || held.has(pkg.id)) : [];
  const pendingPackageCount = packages.filter(pkg => pkg.status === 'RETURN_HELD').length;
  return {
    hubCustomerCanCancel: customerCanCancel(order),
    hubWarehouseReturn: typeof warehouseId === 'string' && packages.length ? {
      warehouseId, status: pendingPackageCount ? 'PENDING' : 'RETURNED', pendingPackageCount,
      returnedPackageCount: packages.filter(pkg => pkg.status === 'CANCELLED').length,
    } : null,
  };
}

function serializeHubOrder(order: HubOrderRecord) {
  const { _count, ...record } = order;
  return { ...serializeOrder(record), ...hubIntakeState(order), ...(order._count.events > 0 ? { hubCounterAutoReceipt: true } : {}) };
}

function damageReview(order: HubOrderRecord, quote: SourceDamageQuote): IntakeReview {
  const previous = readIntake(order.hubIntakeReview);
  return {
    state: quote.missingIds.length && previous ? previous.state : 'AWAITING_CUSTOMER',
    declaredCount: quote.declaredCount, receivedCount: quote.receivedCount, damagedCount: quote.damaged.length,
    priorAmountVnd: previous?.priorAmountVnd ?? String(order.hubEstimatedAmountVnd ?? order.totalAmount.toFixed(0)),
    receiptId: quote.receiptId, missingPackageIds: quote.missingIds, extraPackageIds: previous?.extraPackageIds ?? [],
    amountVnd: quote.amountVnd, damage: { locationId: quote.locationId, packageIds: quote.damaged.map(pkg => pkg.id),
      shippableCount: quote.goodIds.length },
  };
}

@Injectable()
export class HubOrdersService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService,
    private readonly orders: OrdersService, private readonly outbox: OutboxService, private readonly routing: MapboxService,
    private readonly warehouses: WarehousesService) {}

  private filter(user: Principal, permission: 'orders.read' | 'orders.write'): Prisma.OrderWhereInput {
    return { ...hubOrderWhere, ...(user.role === 'CUSTOMER'
      ? { customer: customerAccountFilter(user.id) }
      : { branchId: branchFilter(user, permission) }) };
  }
  async list(user: Principal, query: HubOrderQueryDto) {
    const [total, items] = await this.prisma.$transaction(async tx => {
      const cohort = user.role === 'CUSTOMER' ? undefined : await hubDemoCohort(tx);
      const where: Prisma.OrderWhereInput = { AND: [
        this.filter(user, 'orders.read'), hubOrderQuery(query), withOperationalOrders(cohort),
        ...(query.branchId ? [{ branchId: query.branchId }] : []),
      ] };
      const [total, rows] = await Promise.all([tx.order.count({ where }), tx.order.findMany({ where, include: hubOrderInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize })]);
      if (user.role === 'CUSTOMER') return [total, rows.map(serializeHubOrder)] as const;
      const full = await this.fullOrderWarehouses(tx, rows);
      return [total, rows.map(row => ({ ...serializeHubOrder(row),
        fullWarehouseStops: row.stops.filter(stop => stop.locationId && full.has(stop.locationId)).map(stop => stop.id),
      }))] as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { total, page: query.page, pageSize: query.pageSize, items };
  }
  private async fullOrderWarehouses(tx: Prisma.TransactionClient, orders: OrderRecord[]) {
    const ids = [...new Set(orders.flatMap(order => order.stops.flatMap(stop =>
      stop.locationId && (stop.type === 'PICKUP' || stop.type === 'DELIVERY') ? [stop.locationId] : [])))];
    if (!ids.length) return new Set<string>();
    const warehouses = await tx.location.findMany({ where: {
      id: { in: ids }, active: true, type: 'CENTRAL_WAREHOUSE', receivingFull: true,
    }, select: { id: true } });
    return new Set(warehouses.map(warehouse => warehouse.id));
  }
  async readyQueue(user: Principal, query: HubOrderQueryDto) {
    assertPermission(user, 'trips.plan', query.branchId);
    const filters = hubOrderQuery(query, 'READY');
    const [total, rows] = await this.prisma.$transaction(async tx => {
      const routes = await hubDispatchRouteFilters(tx, new Date());
      const scope = withOperationalOrders(await hubDemoCohort(tx, routes.direct));
      const where: Prisma.OrderWhereInput = { AND: [newDispatchOrderWhere, hubOrderWhere, filters, routes.fromOrigin, scope] };
      return Promise.all([tx.order.count({ where }), tx.order.findMany({ where,
        select: hubReadyOrderSelect, orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize, take: query.pageSize })]);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return { total, items: rows.map(row => serializeHubReadyOrder(row)), page: query.page, pageSize: query.pageSize };
  }
  async detail(tx: Prisma.TransactionClient, user: Principal, id: string, permission: 'orders.read' | 'orders.write' = 'orders.read') {
    const order = await tx.order.findFirst({ where: { id, ...this.filter(user, permission) }, include: hubOrderInclude });
    if (!order) throw new NotFoundException({ code: 'HUB_ORDER_NOT_FOUND', message: 'Không tìm thấy yêu cầu liên kho trong phạm vi.' });
    return order;
  }
  async get(user: Principal, id: string) {
    if (user.role === 'CUSTOMER') return this.prisma.$transaction(async tx => {
      const order = await this.detail(tx, user, id);
      const damage = order.status === 'CONFIRMED' && !order.hubPaidAt &&
        order.items.some(item => item.packages.some(pkg => pkg.status === 'DAMAGED'))
        ? (await sourceDamageQuotes(tx, [id])).get(id) : undefined;
      return { ...serializeHubOrder(order), ...(damage ? { hubIntakeReview: intakeJson(damageReview(order, damage)) } : {}) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return this.prisma.$transaction(async tx => {
      const order = await this.detail(tx, user, id);
      const full = await this.fullOrderWarehouses(tx, [order]);
      const reports = full.size ? await tx.auditLog.groupBy({ by: ['entityId'], where: {
        entityType: 'Location', entityId: { in: [...full] }, action: 'WAREHOUSE_UPDATED',
        changeSummary: { path: ['receivingFull'], equals: true },
      }, _max: { timestamp: true } }) : [];
      const reportedAt = new Map(reports.map(report => [report.entityId, report._max.timestamp]));
      return { ...serializeHubOrder(order), fullWarehouseStops: order.stops
        .filter(stop => stop.locationId && full.has(stop.locationId)).map(stop => stop.id),
      warehouseFullReportedAt: Object.fromEntries(reportedAt) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
  private async canonical(tx: Prisma.TransactionClient, user: Principal, input: CreateHubOrderDto, relayId = input.relayLocationId,
    counterWarehouse?: { id: string; managingBranchId: string }): Promise<CreateOrderDto> {
    if (input.sourceLocationId === input.destinationLocationId) throw new BadRequestException('Kho nguồn và kho đích phải khác nhau.');
    const locationIds = [...new Set([input.sourceLocationId, input.destinationLocationId, ...(relayId ? [relayId] : [])])];
    await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(locationIds)}) ORDER BY id FOR SHARE`);
    const locations = await tx.location.findMany({ where: { id: { in: [input.sourceLocationId, input.destinationLocationId] }, active: true,
      type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true } } });
    const source = locations.find(l => l.id === input.sourceLocationId);
    const destination = locations.find(l => l.id === input.destinationLocationId);
    if (!source?.managingBranchId || !destination) throw new BadRequestException({ code: 'HUB_ENDPOINT_UNAVAILABLE', message: 'Kho nguồn hoặc đích không hoạt động.' });
    const isCounterWarehouse = source.id === counterWarehouse?.id && source.managingBranchId === counterWarehouse.managingBranchId;
    if (user.role !== 'CUSTOMER' && !isCounterWarehouse) {
      assertPermission(user, 'orders.write', source.managingBranchId);
    }
    const customerScope = user.role === 'CUSTOMER' ? customerAccountFilter(user.id)
      : isCounterWarehouse ? {}
        : hasCompanyPermission(user, 'orders.write') ? bookableCustomerAt(source.managingBranchId)
          : { branches: { some: { branchId: source.managingBranchId } } };
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, ...customerScope } });
    if (!customer) throw new NotFoundException('Khách hàng không thuộc phạm vi phục vụ được cấp.');
    const contacts = [input.sender, input.recipient];
    const dto: CreateOrderDto = { customerId: customer.id, branchId: source.managingBranchId, items: input.items, notes: input.notes,
      stops: [source, destination].map((location, i) => ({ type: i === 0 ? 'PICKUP' : 'DELIVERY', locationId: location.id,
        address: location.address, latitude: location.latitude, longitude: location.longitude, contactName: contacts[i].name,
        contactPhone: contacts[i].phone, contactEmail: contacts[i].email, serviceDurationMinutes: i === 0 ? input.pickupServiceDurationMinutes : input.deliveryServiceDurationMinutes })) };
    validateOrderInput(dto, false);
    return dto;
  }
  private async activeServiceRoute(tx: Prisma.TransactionClient, source: string | null, destination: string | null) {
    const now = new Date();
    const route = source && destination && await tx.warehouseServiceRoute.findFirst({ where: { sourceLocationId: source,
      destinationLocationId: destination, active: true, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } });
    if (!route) return null;
    await tx.$queryRaw`SELECT id FROM warehouse_service_routes WHERE id=${route.id} FOR SHARE`;
    const current = await tx.warehouseServiceRoute.findFirst({ where: { id: route.id, active: true, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } });
    if (!current) throw new ConflictException('Tuyến phục vụ vừa thay đổi.');
    return current;
  }
  private async serviceRoute(tx: Prisma.TransactionClient, source: string | null, destination: string | null) {
    const route = await this.activeServiceRoute(tx, source, destination);
    if (!route) throw new ConflictException({ code: 'HUB_ROUTE_UNAVAILABLE', message: 'Cặp kho chưa có tuyến phục vụ còn hiệu lực.' });
    return route;
  }
  private async servicePath(tx: Prisma.TransactionClient, source: string | null, destination: string | null, relayId: string | null | undefined, branchId: string) {
    if (!relayId) return [await this.serviceRoute(tx, source, destination)];
    if (!source || !destination) throw new ConflictException('Đơn trung chuyển cần đủ kho nguồn và kho đích.');
    const relay = await requireRelayWarehouse(tx, relayId, source, destination);
    if (relay.managingBranchId === branchId) throw new ConflictException('Chọn kho trung chuyển do chi nhánh khác quản lý.');
    return [await this.serviceRoute(tx, source, relayId), await this.serviceRoute(tx, relayId, destination)];
  }
  private async emit(tx: Prisma.TransactionClient, id: string, user: Principal, commandId: string, eventType: string, payload: Prisma.InputJsonObject = {}) {
    const order = await this.detail(tx, user, id, 'orders.write');
    await this.recordOrderUpdate(tx, order, user.id, commandId, eventType, payload);
    return hubJson(serializeHubOrder(eventType === 'CANCELLED' ? await this.detail(tx, user, id, 'orders.write') : order));
  }
  private async recordOrderUpdate(tx: Prisma.TransactionClient, order: HubOrderRecord, actorUserId: string, commandId: string,
    eventType: string, payload: Prisma.InputJsonObject) {
    await tx.orderEvent.create({ data: { orderId: order.id, commandId, actorUserId, eventType,
      toStatus: order.status, payload: { ...payload, auditBranchIds: [order.branchId], reviewStatus: order.reviewStatus } } });
    await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: order.id, aggregateVersion: order.version,
      eventType: 'HUB_ORDER_UPDATED', payload: { orderId: order.id, customerId: order.customerId,
        locationIds: order.stops.flatMap(s => s.locationId ? [s.locationId] : []) } }, tx);
  }
  async create(user: Principal, input: CreateHubOrderDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_CREATE', key, input, async (tx, current) => { await this.canonical(tx, current, input); }, async (tx, commandId, current) => {
      const dto = await this.canonical(tx, current, input);
      const routes = await this.servicePath(tx, dto.stops[0].locationId ?? null, dto.stops[1].locationId ?? null, input.relayLocationId, dto.branchId);
      const draft = await this.writeDraft(tx, dto, input);
      const estimate = await this.freightQuote(tx, draft, routes, true);
      if (estimate) await tx.order.update({ where: { id: draft.id }, data: { hubEstimatedAmountVnd: estimate.amountVnd } });
      return this.emit(tx, draft.id, current, commandId, 'CREATED');
    });
  }

  private async writeDraft(tx: Prisma.TransactionClient, dto: CreateOrderDto, input: CreateHubOrderDto) {
    if (input.items.some(i => i.id || i.packages.some(p => p.id))) throw new BadRequestException('Yêu cầu mới không nhận ID kiện/dòng có sẵn.');
    const id = randomUUID();
    await tx.order.create({ data: { id, orderNumber: HUB_ORDER_NUMBER_PREFIX + randomUUID().toUpperCase(),
      customerId: dto.customerId, branchId: dto.branchId, hubRelayLocationId: input.relayLocationId, status: 'DRAFT', packageDataStatus: 'COMPLETE', notes: dto.notes,
      ...(input.requestedAddresses ? { hubRequestedAddresses: hubJson(input.requestedAddresses) } : {}) } });
    await this.orders.writeContents(tx, id, dto, 'DRAFT', undefined, true);
    await this.orders.saveDraftProtectionFee(tx, id, dto);
    return tx.order.findUniqueOrThrow({ where: { id }, include: hubOrderInclude });
  }

  private counterOrderAt(locationId: string, branchId: string): Prisma.OrderWhereInput {
    return { ...hubOrderWhere, branchId, stops: { some: { type: 'PICKUP', locationId } },
      events: { some: { eventType: counterOrderCreatedEvent } } };
  }

  private async counterLock(tx: Prisma.TransactionClient, locationId: string, branchId: string, id: string, version: number) {
    const where = { ...this.counterOrderAt(locationId, branchId), id };
    if (!await tx.order.findFirst({ where, select: { id: true } })) throw new NotFoundException('Đơn tại quầy không thuộc kho này.');
    await tx.$queryRaw`SELECT id FROM orders WHERE id=${id} FOR UPDATE`;
    const order = await tx.order.findFirst({ where, include: hubOrderInclude });
    if (!order) throw new NotFoundException('Đơn tại quầy không thuộc kho này.');
    if (order.version !== version) throw new ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Đơn đã thay đổi. Hãy tải lại.' });
    return order;
  }

  private async checkCounterEndpoints(tx: Prisma.TransactionClient, source: string, destination: string, checkedBranchId?: string) {
    const ids = [source, destination].sort();
    await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
    // A full source can still confirm goods it verified before marking itself full.
    if (await tx.location.count({ where: { ...receivingWarehouse, OR: [
      { id: source, ...(checkedBranchId ? { managingBranchId: checkedBranchId } : { receivingFull: false }) },
      { id: destination, receivingFull: false },
    ] } }) !== 2) {
      throw new ConflictException({ code: 'HUB_WAREHOUSE_RECEIVING_CHANGED', message: 'Kho nguồn hoặc kho đích hiện không tiếp nhận.' });
    }
  }

  async counterCustomers(user: Principal, locationId: string, phone: string) {
    return this.prisma.$transaction(async tx => {
      await requireWarehouseIntakeOperator(tx, user, locationId);
      return lookupCounterCustomers(tx, phone);
    });
  }

  async counterDestination(user: Principal, locationId: string, point: HubRequestedPointDto) {
    const candidates = await this.prisma.$transaction(async tx => {
      await requireWarehouseIntakeOperator(tx, user, locationId);
      const now = new Date();
      const routes = await tx.warehouseServiceRoute.findMany({ where: {
        sourceLocationId: locationId, active: true, effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        destinationLocation: { ...receivingWarehouse, id: { not: locationId }, receivingFull: false },
      }, select: { id: true, freightTariff: true, destinationLocation: { select: optionSelection } } });
      const tariffFor = await this.freightTariffReader(tx);
      return routes.filter(tariffFor).map(route => route.destinationLocation);
    });
    if (!candidates.length) {
      throw new ConflictException({ code: 'HUB_COUNTER_NO_DESTINATION',
        message: 'Kho nguồn chưa có tuyến trực tiếp còn hiệu lực, có biểu cước đến kho đang tiếp nhận.' });
    }
    // Routing runs after the authorization and candidate queries release their database locks.
    const signal = AbortSignal.timeout(18000);
    const options = await nearbyWarehouseOptions(this.routing, point, candidates, 'recipient', Infinity, signal).catch(error => {
      if (signal.aborted) throw new ServiceUnavailableException('Tìm kho đích quá thời gian. Vui lòng thử lại.');
      throw error;
    });
    const nearest = options[0];
    if (!nearest) {
      throw new ConflictException({ code: 'HUB_COUNTER_NO_REACHABLE_DESTINATION',
        message: 'Không tìm được đường bộ từ kho đủ điều kiện đến địa chỉ này. Hãy kiểm tra lại địa chỉ gửi đến.' });
    }
    const { id, code, name, address, distanceMeters } = nearest;
    return { id, code, name, address, distanceMeters };
  }

  async counterDrafts(user: Principal, locationId: string, page: HubPageDto) {
    return this.prisma.$transaction(async tx => {
      const source = await requireWarehouseIntakeOperator(tx, user, locationId);
      const where: Prisma.OrderWhereInput = { ...hubOrderWhere, branchId: source.managingBranchId, stops: { some: { type: 'PICKUP', locationId } },
        OR: [{ events: { some: { eventType: counterOrderSubmittedEvent } } }, { ...this.counterOrderAt(locationId, source.managingBranchId), ...counterDraftState }] };
      const total = await tx.order.count({ where });
      const rows = await tx.order.findMany({ where, select: counterOrderSummary, orderBy: [{ orderedAt: 'desc' }, { id: 'asc' }],
        skip: (page.page - 1) * page.pageSize, take: page.pageSize });
      return { total, items: rows.map(row => counterSummary(row)), page: page.page, pageSize: page.pageSize };
    });
  }

  async createAtCounter(user: Principal, locationId: string, input: CreateCounterOrderDto, key?: string) {
    return this.commands.run(user, 'HUB_COUNTER_ORDER_CREATE', key, { locationId, ...input },
      async (tx, current) => { await requireWarehouseIntakeOperator(tx, current, locationId); },
      async (tx, commandId, current) => {
        if (input.packagesVerified !== true) throw new BadRequestException('Cần xác nhận đã kiểm đếm và đối chiếu số đo từng kiện tại quầy.');
        if (input.items.some(item => item.packages.some(pkg => pkg.cargoKind === 'FROZEN'))) {
          throw new BadRequestException('Luồng đặt đơn tại quầy hiện chưa tiếp nhận hàng đông lạnh.');
        }
        const source = await requireWarehouseIntakeOperator(tx, current, locationId);
        const customer = await prepareCounterCustomer(tx, source.managingBranchId, current.id, input);
        const booking: CreateHubOrderDto = { customerId: customer.id, sourceLocationId: locationId,
          destinationLocationId: input.destinationLocationId, relayLocationId: input.relayLocationId,
          requestedAddresses: input.recipientAddress ? {
            sender: { address: source.address, latitude: source.latitude, longitude: source.longitude },
            recipient: input.recipientAddress,
          } : undefined,
          recipient: input.recipient, items: input.items, notes: input.notes,
          pickupServiceDurationMinutes: input.pickupServiceDurationMinutes ?? defaultCounterStopMinutes,
          deliveryServiceDurationMinutes: input.deliveryServiceDurationMinutes ?? defaultCounterStopMinutes,
          sender: { ...input.sender, phone: counterPhone(input.sender.phone) } };
        const dto = await this.canonical(tx, current, booking, booking.relayLocationId, source);
        await this.checkCounterEndpoints(tx, locationId, booking.destinationLocationId);
        const routes = await this.servicePath(tx, locationId, booking.destinationLocationId, booking.relayLocationId, dto.branchId);
        const draft = await this.writeDraft(tx, dto, booking);
        const quote = await this.freightQuote(tx, draft, routes);
        if (!quote || quote.amountVnd <= 0 || quote.amountVnd > 999999999) {
          throw new ConflictException({ code: 'HUB_COUNTER_TARIFF_REQUIRED', message: 'Chưa có cước hợp lệ cho phương án này. Hãy kiểm tra biểu cước tuyến.' });
        }
        const order = await tx.order.update({ where: { id: draft.id }, data: {
          hubEstimatedAmountVnd: quote.amountVnd, hubTariffSnapshot: hubJson(quote.tariffs), reviewStatus: 'SUBMITTED', submittedAt: new Date(),
        }, include: hubOrderInclude });
        await this.recordOrderUpdate(tx, order, current.id, commandId, counterOrderSubmittedEvent,
          { locationId, packagesVerified: input.packagesVerified, customerIdentityVerified: true,
            customerVerificationSource: 'WAREHOUSE_SUBMISSION', createdAccount: customer.createdUsername !== null });
        const summary = await tx.order.findUniqueOrThrow({ where: { id: order.id }, select: counterOrderSummary });
        return counterSummary(summary, customer.createdUsername);
      });
  }

  async confirmAtCounter(user: Principal, locationId: string, id: string, input: ConfirmCounterOrderDto, key?: string) {
    return this.commands.run(user, 'HUB_COUNTER_ORDER_CONFIRM', key, { locationId, id, ...input },
      async (tx, current) => { await requireWarehouseIntakeOperator(tx, current, locationId); },
      async (tx, commandId, current) => {
        const source = await requireWarehouseIntakeOperator(tx, current, locationId);
        const order = await this.counterLock(tx, locationId, source.managingBranchId, id, input.version);
        if (order.status !== counterDraftState.status || order.reviewStatus !== null || order.version !== counterDraftState.version ||
          order.hubEstimatedAmountVnd === null || !order.hubTariffSnapshot) {
          throw new ConflictException('Đơn không còn chờ xác nhận tại quầy.');
        }
        const destination = order.stops.find(stop => stop.type === 'DELIVERY')?.locationId;
        if (!destination) throw new ConflictException('Đơn chưa có kho đích.');
        await this.checkCounterEndpoints(tx, locationId, destination);
        await this.acceptService(tx, order, input, { reviewStatus: 'APPROVED', reviewedByUserId: current.id, reviewedAt: new Date() });
        const updated = await tx.order.findUniqueOrThrow({ where: { id }, include: hubOrderInclude });
        await this.recordOrderUpdate(tx, updated, current.id, commandId, counterServiceConfirmedEvent,
          { locationId, customerAgreed: input.customerAgreed, amountVnd: order.hubEstimatedAmountVnd });
        const summary = await tx.order.findUniqueOrThrow({ where: { id }, select: counterOrderSummary });
        return counterSummary(summary);
      });
  }

  async cancelCounterDraft(user: Principal, locationId: string, id: string, input: HubCancelDto, key?: string) {
    return this.commands.run(user, 'HUB_COUNTER_DRAFT_CANCEL', key, { locationId, id, ...input },
      async (tx, current) => { await requireWarehouseIntakeOperator(tx, current, locationId); },
      async (tx, commandId, current) => {
        const source = await requireWarehouseIntakeOperator(tx, current, locationId);
        const order = await this.counterLock(tx, locationId, source.managingBranchId, id, input.version);
        if (order.status !== 'DRAFT' || order.reviewStatus !== null || order.version !== counterDraftState.version || order._count.packages) {
          throw new ConflictException('Đơn không còn là báo giá chờ xác nhận tại quầy.');
        }
        const reason = input.reason.trim();
        await this.finalizeCancellation(tx, id, reason, order.branchId, current.id, commandId, [], order.items.flatMap(item => item.packages.map(pkg => pkg.id)));
        const updated = await tx.order.findUniqueOrThrow({ where: { id }, include: hubOrderInclude });
        await this.recordOrderUpdate(tx, updated, current.id, commandId, 'CANCELLED', { reason, locationId });
        return { id };
      });
  }
  async update(user: Principal, id: string, input: UpdateHubOrderDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_UPDATE', key, { id, ...input }, async (tx, current) => { await this.detail(tx, current, id, 'orders.write'); }, async (tx, commandId, current) => {
      const old = await this.lock(tx, current, id, input.version);
      if (old.status !== 'DRAFT' || ![null, 'NEEDS_INFORMATION'].includes(old.reviewStatus)) throw new ConflictException('Chỉ sửa bản nháp hoặc yêu cầu cần bổ sung.');
      if (await tx.warehouseReceiptItem.findFirst({ where: { package: { orderId: id } }, select: { id: true } })) throw new ConflictException('Kiện đã có chứng từ kho, không được sửa bản khai.');
      const relayId = input.relayLocationId === undefined ? old.hubRelayLocationId : input.relayLocationId;
      const dto = await this.canonical(tx, current, input, relayId);
      if (dto.branchId !== old.branchId || dto.customerId !== old.customerId) throw new BadRequestException('Không đổi khách hàng hoặc chi nhánh chủ trì của yêu cầu.');
      const source = dto.stops[0].locationId ?? null;
      const destination = dto.stops[1].locationId ?? null;
      const directRoute = relayId ? null : await this.activeServiceRoute(tx, source, destination);
      const routes = relayId ? await this.servicePath(tx, source, destination, relayId, dto.branchId) : directRoute ? [directRoute] : [];
      dto.stops = dto.stops.map(s => ({ ...s, id: old.stops.find(o => o.type === s.type)?.id }));
      this.orders.validateOwnedIds(old, dto);
      await this.orders.writeContents(tx, id, dto, 'DRAFT', old, true);
      await this.orders.saveDraftProtectionFee(tx, id, dto, old.charges[0]?.id);
      const draft = await this.detail(tx, current, id, 'orders.write');
      const estimate = await this.freightQuote(tx, draft, routes, true);
      await tx.order.update({ where: { id }, data: { notes: input.notes ?? null, hubRelayLocationId: relayId, reviewStatus: null, submittedAt: null,
        ...(input.requestedAddresses ? { hubRequestedAddresses: hubJson(input.requestedAddresses) } : {}),
        hubEstimatedAmountVnd: estimate?.amountVnd ?? null, reviewedAt: null, reviewedByUserId: null, reviewNote: null, version: { increment: 1 } } });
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
      const routes = await this.servicePath(tx, order.stops.find(s => s.type === 'PICKUP')?.locationId ?? null,
        order.stops.find(s => s.type === 'DELIVERY')?.locationId ?? null, order.hubRelayLocationId, order.branchId);
      const estimate = await this.freightQuote(tx, order, routes, true);
      await tx.order.update({ where: { id }, data: { reviewStatus: 'SUBMITTED', submittedAt: new Date(),
        hubEstimatedAmountVnd: estimate?.amountVnd ?? null, version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'HUB_SUBMITTED');
    });
  }
  async warehouseOptions(user: Principal, id: string) {
    if (user.role === 'CUSTOMER') throw new ForbiddenException();
    const order = await this.detail(this.prisma, user, id, 'orders.write');
    if (order.status !== 'DRAFT' || !(order.reviewStatus === 'SUBMITTED' ||
        (order.reviewStatus === 'APPROVED' && order.hubEstimatedAmountVnd != null))) {
      throw new ConflictException('Đơn chưa ở bước duyệt yêu cầu.');
    }
    const sourceId = order.stops.find(stop => stop.type === 'PICKUP')?.locationId;
    const destinationId = order.stops.find(stop => stop.type === 'DELIVERY')?.locationId;
    const warehouses = await this.prisma.location.findMany({ where: receivingWarehouse,
      select: { ...optionSelection, managingBranchId: true } });
    const source = warehouses.find(warehouse => warehouse.id === sourceId);
    const destination = warehouses.find(warehouse => warehouse.id === destinationId);
    if (!source || !destination) throw new ConflictException('Kho nguồn hoặc kho đích không còn hoạt động.');
    const available = warehouses.filter(warehouse => !warehouse.receivingFull && warehouse.id !== sourceId && warehouse.id !== destinationId);
    const suggest = async (full: boolean, end: 'sender' | 'recipient') => {
      if (!full || !order.hubRequestedAddresses) return [];
      const candidates = end === 'sender' ? available.filter(warehouse => warehouse.managingBranchId === order.branchId) : available;
      return nearbyWarehouseOptions(this.routing, requestedPoint(order.hubRequestedAddresses, end), candidates, end);
    };
    const [sourceOptions, destinationOptions] = await Promise.all([
      suggest(source.receivingFull, 'sender'), suggest(destination.receivingFull, 'recipient'),
    ]);
    return { version: order.version, hasRequestedAddresses: !!order.hubRequestedAddresses,
      source: { full: source.receivingFull, options: sourceOptions },
      destination: { full: destination.receivingFull, options: destinationOptions } };
  }

  private async freightTariffReader(tx: Prisma.TransactionClient) {
    const policy = await tx.hubFreightPolicy.findUnique({ where: { id: networkFreightPolicyId } });
    return (route: { id: string; freightTariff: Prisma.JsonValue }) =>
      policy ? networkFreightLeg(policy, route.id) : readFreightTariff(route.freightTariff);
  }

  private async freightQuote(tx: Prisma.TransactionClient, order: OrderRecord,
    routes: readonly { id: string; freightTariff: Prisma.JsonValue }[], allowIncomplete = false) {
    if (!routes.length) return null;
    const tariffFor = await this.freightTariffReader(tx);
    const tariffs = routes.map(tariffFor).filter(tariff => tariff !== null);
    if (!tariffs.length) return null;
    if (tariffs.length !== routes.length) {
      if (allowIncomplete || 'kind' in tariffs[0]) return null;
      throw new ConflictException('Cần cấu hình biểu cước cho đủ các chặng.');
    }
    return { tariffs, amountVnd: calculateFreight(tariffs, order.items.flatMap(item => item.packages), Number(order.charges[0]?.amount ?? 0)) };
  }

  private async quotedFreight(tx: Prisma.TransactionClient, order: OrderRecord, source: string, destination: string) {
    if (source === destination) throw new ConflictException('Kho nguồn và kho đích phải khác nhau.');
    return this.freightQuote(tx, order, await this.servicePath(tx, source, destination, order.hubRelayLocationId, order.branchId));
  }

  async warehouseQuote(user: Principal, id: string, input: HubWarehouseQuoteDto) {
    const verified = await this.warehouseOptions(user, id);
    const replacements = [input.sourceReplacementId, input.destinationReplacementId];
    return this.prisma.$transaction(async tx => {
      const order = await this.detail(tx, user, id, 'orders.write');
      if (verified.version !== input.version || order.version !== input.version) {
        throw new ConflictException('Yêu cầu đã thay đổi. Hãy tải lại trước khi xem cước.');
      }
      const stops = [order.stops.find(stop => stop.type === 'PICKUP'), order.stops.find(stop => stop.type === 'DELIVERY')];
      const chosen = [verified.source, verified.destination].map((end, index) => {
        const replacement = replacements[index];
        const selected = end.full && replacement ? end.options.find(option => option.id === replacement)?.id
          : !end.full && !replacement ? stops[index]?.locationId : null;
        if (!selected) throw new ConflictException('Kho thay thế không hợp lệ. Hãy tải lại danh sách kho.');
        return selected;
      });
      const quote = await this.quotedFreight(tx, order, chosen[0], chosen[1]);
      return { amountVnd: quote?.amountVnd ?? null };
    });
  }

  async review(user: Principal, id: string, input: ReviewHubOrderDto, key?: string) {
    if (!['APPROVED', 'NEEDS_INFORMATION', 'REJECTED'].includes(input.decision)) throw new BadRequestException('Quyết định duyệt không hợp lệ.');
    if (input.decision !== 'APPROVED' && !input.note?.trim()) throw new BadRequestException('Cần nêu lý do hoặc thông tin cần bổ sung.');
    const replacementIds = [input.sourceReplacementId, input.destinationReplacementId];
    if (input.decision !== 'APPROVED' && (replacementIds.some(Boolean) || input.estimatedAmountVnd !== undefined || input.expectedAutomaticAmountVnd !== undefined)) {
      throw new BadRequestException('Chỉ gửi kho và cước đề xuất khi duyệt yêu cầu.');
    }
    let verified: Awaited<ReturnType<typeof this.warehouseOptions>> | undefined;
    if (replacementIds.some(Boolean)) {
      if (user.role === 'CUSTOMER') throw new ForbiddenException();
      const before = await this.detail(this.prisma, user, id, 'orders.write');
      if (before.version === input.version) verified = await this.warehouseOptions(user, id);
    }
    return this.commands.run(user, 'HUB_ORDER_REVIEW', key, { id, ...input }, async (tx, current) => {
      if (current.role === 'CUSTOMER') throw new ForbiddenException('Khách không được tự duyệt yêu cầu.');
      await this.detail(tx, current, id, 'orders.write');
    }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, input.version);
      if (order._count.events > 0) return this.reviewCounterOrder(tx, current, order, input, commandId);
      if (order.status !== 'DRAFT' || !(order.reviewStatus === 'SUBMITTED' ||
          (order.reviewStatus === 'APPROVED' && order.hubEstimatedAmountVnd != null && input.decision === 'APPROVED'))) {
        throw new ConflictException('Chỉ duyệt yêu cầu đã gửi hoặc cập nhật đề xuất đang chờ khách.');
      }
      let estimatedAmountVnd = input.estimatedAmountVnd ?? (input.decision === 'NEEDS_INFORMATION' ? order.hubEstimatedAmountVnd : null);
      let tariffSnapshot: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
      if (input.decision === 'APPROVED') {
        const stops = [order.stops.find(stop => stop.type === 'PICKUP'), order.stops.find(stop => stop.type === 'DELIVERY')];
        const ids = [...new Set([...stops.map(stop => stop?.locationId), ...replacementIds].filter((value): value is string => !!value))].sort();
        if (ids.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
        const endpoints = await tx.location.findMany({ where: { ...receivingWarehouse, id: { in: ids } } });
        const chosen: string[] = [];
        for (const [index, stop] of stops.entries()) {
          const original = endpoints.find(warehouse => warehouse.id === stop?.locationId);
          if (!stop || !original) throw new ConflictException('Kho nguồn hoặc kho đích không còn hoạt động.');
          const replacementId = replacementIds[index];
          if (original.receivingFull !== !!replacementId) {
            throw new ConflictException(original.receivingFull ? 'Kho đã đầy. Hãy chọn kho thay thế.' : 'Kho đã mở lại. Hãy tải lại phương án.');
          }
          const selected = replacementId ? endpoints.find(warehouse => warehouse.id === replacementId) : original;
          const option = (index === 0 ? verified?.source : verified?.destination)?.options.find(row => row.id === replacementId);
          if (!selected || selected.receivingFull || (replacementId && (!option || option.updatedAt.getTime() !== selected.updatedAt.getTime())) ||
              (index === 0 && selected.managingBranchId !== order.branchId)) {
            throw new ConflictException('Kho thay thế đã thay đổi hoặc nằm ngoài phạm vi 20 km. Hãy tải lại đề xuất.');
          }
          chosen.push(selected.id);
          if (replacementId) await tx.orderStop.update({ where: { id: stop.id }, data: { locationId: selected.id,
            address: selected.address, latitude: selected.latitude, longitude: selected.longitude } });
        }
        const quote = await this.quotedFreight(tx, order, chosen[0], chosen[1]);
        if (input.expectedAutomaticAmountVnd !== undefined && quote?.amountVnd !== input.expectedAutomaticAmountVnd) {
          throw new ConflictException('Cước dự kiến đã thay đổi. Hãy xem lại cước trước khi gửi khách.');
        }
        if (quote) {
          estimatedAmountVnd = input.estimatedAmountVnd ?? quote.amountVnd;
          tariffSnapshot = hubJson(quote.tariffs);
        } else if ((order.hubRequestedAddresses || replacementIds.some(Boolean)) && estimatedAmountVnd == null) {
          throw new BadRequestException('Tuyến chưa có biểu cước. Cần nhập cước dự kiến hoặc cấu hình biểu cước tuyến.');
        }
      }
      await tx.order.update({ where: { id }, data: { reviewStatus: input.decision, reviewedAt: new Date(), reviewedByUserId: current.id,
        hubEstimatedAmountVnd: estimatedAmountVnd, hubTariffSnapshot: tariffSnapshot, reviewNote: input.note?.trim() ?? null, version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'HUB_' + input.decision, {
        sourceReplacementId: input.sourceReplacementId ?? null, destinationReplacementId: input.destinationReplacementId ?? null,
        estimatedAmountVnd,
      });
    });
  }

  private async reviewCounterOrder(tx: Prisma.TransactionClient, admin: Principal, order: HubOrderRecord,
    input: ReviewHubOrderDto, commandId: string) {
    if (!hasCompanyPermission(admin, 'orders.write')) throw new ForbiddenException('Chỉ Admin được duyệt đơn tại quầy.');
    if (order.status !== 'DRAFT' || order.reviewStatus !== 'SUBMITTED') throw new ConflictException('Đơn tại quầy không còn chờ duyệt.');
    if (input.decision === 'NEEDS_INFORMATION' || input.sourceReplacementId || input.destinationReplacementId ||
      input.estimatedAmountVnd !== undefined || input.expectedAutomaticAmountVnd !== undefined) {
      throw new BadRequestException('Duyệt hoặc từ chối theo bản khai của kho. Kho cần tạo lại đơn nếu thông tin hàng hoặc kho giao nhận thay đổi.');
    }
    const reviewed = { reviewedByUserId: admin.id, reviewedAt: new Date(), reviewNote: input.note?.trim() ?? null };
    if (input.decision === 'REJECTED') {
      await tx.order.update({ where: { id: order.id }, data: { ...reviewed, reviewStatus: 'REJECTED', version: { increment: 1 } } });
      return this.emit(tx, order.id, admin, commandId, 'HUB_REJECTED');
    }
    const pickup = order.stops.find(stop => stop.type === 'PICKUP');
    const destination = order.stops.find(stop => stop.type === 'DELIVERY')?.locationId;
    const estimate = order.hubEstimatedAmountVnd;
    if (!pickup?.locationId || !destination || !estimate || !order.hubTariffSnapshot || order._count.packages) {
      throw new ConflictException('Đơn thiếu cước, kho giao nhận hoặc đã có chứng từ kho. Hãy đối chiếu lại trước khi duyệt.');
    }
    const checked = await tx.orderEvent.findFirst({ where: { orderId: order.id, eventType: counterOrderSubmittedEvent },
      select: { actorUserId: true } });
    if (!checked?.actorUserId) throw new ConflictException('Đơn thiếu thông tin nhân viên đã kiểm đếm.');
    await this.checkCounterEndpoints(tx, pickup.locationId, destination, order.branchId);
    await this.servicePath(tx, pickup.locationId, destination, order.hubRelayLocationId, order.branchId);
    if (order.charges[0]) await tx.orderCharge.update({ where: { id: order.charges[0].id }, data: { status: 'CONFIRMED' } });
    await tx.order.update({ where: { id: order.id }, data: { ...reviewed, reviewStatus: 'APPROVED',
      status: 'CONFIRMED', serviceConfirmedAt: reviewed.reviewedAt, version: { increment: 1 } } });
    const receiptIds = await this.warehouses.receiveApprovedCounterOrder(tx, pickup.locationId,
      order.items.flatMap(item => item.packages.map(pkg => pkg.id)), pickup.contactName, checked.actorUserId, admin, commandId);
    const updated = await this.detail(tx, admin, order.id, 'orders.write');
    if (updated.hubFinalAmountVnd !== estimate || updated.hubIntakeReview !== null) {
      throw new ConflictException('Không thể chốt cước trực tiếp từ bản khai đã kiểm đếm tại quầy.');
    }
    await this.recordOrderUpdate(tx, updated, admin.id, commandId, 'HUB_APPROVED',
      { receiptIds, counterCheckedByUserId: checked.actorUserId, estimatedAmountVnd: estimate });
    return hubJson(serializeHubOrder(updated));
  }
  async confirm(user: Principal, id: string, input: ConfirmHubServiceDto, key?: string) {
    return this.commands.run(user, 'HUB_ORDER_CONFIRM', key, { id, ...input }, async (tx, current) => {
      if (current.role !== 'CUSTOMER') throw new ForbiddenException('Khách hàng cần tự xác nhận dịch vụ trên ứng dụng.');
      await this.detail(tx, current, id, 'orders.write');
    }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, input.version);
      if (order.status !== 'DRAFT' || order.reviewStatus !== 'APPROVED') throw new ConflictException('Chỉ xác nhận dịch vụ sau khi yêu cầu được duyệt.');
      if (order.hubEstimatedAmountVnd != null) {
        const ids = order.stops.flatMap(stop => stop.locationId ? [stop.locationId] : []).sort();
        await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`);
        if (await tx.location.count({ where: { ...receivingWarehouse, id: { in: ids }, receivingFull: false } }) !== 2) {
          throw new ConflictException({ code: 'HUB_WAREHOUSE_RECEIVING_CHANGED', message: 'Tình trạng tiếp nhận của kho đã thay đổi. Chờ điều phối viên gửi lại phương án.' });
        }
      }
      await this.acceptService(tx, order, input);
      return this.emit(tx, id, current, commandId, 'CONFIRMED');
    });
  }

  private async acceptService(tx: Prisma.TransactionClient, order: HubOrderRecord, input: ConfirmHubServiceDto,
    review?: { reviewStatus: 'APPROVED'; reviewedByUserId: string; reviewedAt: Date }) {
    if (order.hubEstimatedAmountVnd != null && input.acceptedEstimatedAmountVnd !== order.hubEstimatedAmountVnd) {
      throw new ConflictException('Khách cần xác nhận đúng tổng cước dự kiến và phương án kho đã gửi.');
    }
    if (input.acceptedProtectionFeeVnd !== Number(order.charges[0]?.amount ?? 0)) throw new ConflictException('Cần chấp nhận đúng phụ phí đã báo.');
    await this.servicePath(tx, order.stops.find(s => s.type === 'PICKUP')?.locationId ?? null,
      order.stops.find(s => s.type === 'DELIVERY')?.locationId ?? null, order.hubRelayLocationId, order.branchId);
    if (order.charges[0]) await tx.orderCharge.update({ where: { id: order.charges[0].id }, data: { status: 'CONFIRMED' } });
    await tx.order.update({ where: { id: order.id }, data: { ...review, status: 'CONFIRMED',
      serviceConfirmedAt: new Date(), version: { increment: 1 } } });
  }
  async tracking(user: Principal, id: string) {
    const read = (forPrediction: boolean) => this.prisma.$transaction(async tx => {
      const asOf = new Date();
      if (user.role === 'CUSTOMER' && !await tx.authSession.findFirst({ where: {
        id: user.sessionId, userId: user.id, revokedAt: null, expiresAt: { gt: asOf },
        user: { active: true, role: 'CUSTOMER' },
      }, select: { id: true } })) throw new UnauthorizedException();
      // Keep the same authorization boundary on both sides of routing I/O.
      const where = { id, ...this.filter(user, 'orders.read') };
      const current = await tx.order.findFirst({ where, select: {
        id: true, status: true, hubPaidAt: true, orderedAt: true, hubCancelReason: true,
        hubEstimatedAmountVnd: true, hubFinalAmountVnd: true, hubPaidAmountVnd: true,
        _count: hubOrderInclude._count,
      } });
      if (!current) throw new NotFoundException({ code: 'HUB_ORDER_NOT_FOUND', message: 'Không tìm thấy yêu cầu liên kho trong phạm vi.' });
      const trips = user.role === 'CUSTOMER' ? await readShopLiveTrips(tx, id, asOf) : [];
      // Receipt history is needed only in the snapshot returned to the customer.
      if (forPrediction && trips.some(trip => trip.arrivals.some(arrival => arrival.legs))) {
        return { detail: null, trips, asOf };
      }
      const intake = current.status === 'CANCELLED'
        ? hubIntakeState(await this.detail(tx, user, id))
        : { hubCustomerCanCancel: customerCanCancel(current), hubWarehouseReturn: null };
      const order = await tx.order.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, reviewStatus: true,
        packages: { select: { id: true, packageCode: true, status: true, currentLocation: { select: { id: true, name: true } },
          currentTrip: { select: { id: true, tripNumber: true } },
          events: { take: 100, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], select: { id: true, eventType: true, occurredAt: true, tripId: true,
            warehouseReceiptItem: { select: { result: true, condition: true, packageId: true, receipt: { select: {
              status: true, receiptType: true, receivedAt: true, tripStopId: true, locationId: true,
            } } } }, location: { select: { id: true, name: true } } } } } },
        events: { take: 100, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], select: { id: true, eventType: true, occurredAt: true } } } });
      const itinerary = await tx.tripStop.findMany({ where: { tasks: { some: { orderId: id } } }, take: 100,
        orderBy: [{ plannedArrivalTime: 'asc' }, { id: 'asc' }], select: { id: true, locationId: true, stopType: true, sequence: true, latitude: true, longitude: true, status: true,
          plannedArrivalTime: true, plannedDepartureTime: true, actualArrivalTime: true, actualDepartureTime: true,
          location: { select: { id: true, name: true } }, trip: { select: { id: true, status: true, version: true, tripNumber: true, hubRelayLeg: true } } } });
      const itineraryTripIds = [...new Set(itinerary.filter(stop => ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED'].includes(stop.trip.status)).map(stop => stop.trip.id))];
      const links = itineraryTripIds.length && order.packages.length ? await tx.allocation.findMany({
        where: { orderItem: { orderId: id }, packageId: { in: order.packages.map(pkg => pkg.id) },
          tripId: { in: itineraryTripIds },
          OR: [{ releasedAt: null }, { tasks: { some: { orderId: id, actualQuantity: { gt: 0 } } } }] },
        select: { packageId: true, tripId: true }, orderBy: [{ legNumber: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }) : [];
      const tripsByPackage = new Map<string, Set<string>>();
      for (const link of links) {
        if (!link.packageId) continue;
        const tripIds = tripsByPackage.get(link.packageId) ?? new Set<string>();
        tripIds.add(link.tripId);
        tripsByPackage.set(link.packageId, tripIds);
      }
      const detail = { ...order, ...intake, hubEstimatedAmountVnd: current.hubEstimatedAmountVnd,
        hubFinalAmountVnd: current.hubFinalAmountVnd, hubPaidAt: current.hubPaidAt, hubPaidAmountVnd: current.hubPaidAmountVnd,
        itinerary, itineraryLimit: 100, eventLimitPerStream: 100, events: order.events.reverse(),
        packages: order.packages.map(pkg => {
          const tripIds = [...(tripsByPackage.get(pkg.id) ?? [])];
          const events = pkg.events.reverse().map(({ warehouseReceiptItem, tripId, ...event }) => {
            const stop = itinerary.find(s => s.id === warehouseReceiptItem?.receipt.tripStopId && s.trip.id === tripId);
            const acceptance = tripId && tripIds.includes(tripId) && stop?.locationId && stop.locationId === event.location?.id
              ? acceptedReceipt(pkg.id, tripId, stop.locationId, warehouseReceiptItem) : null;
            const item = warehouseReceiptItem;
            const missing = event.eventType === 'WAREHOUSE_DISCREPANCY' && item?.result === 'MISSING' &&
              item.packageId === pkg.id && item.receipt.status === 'CONFIRMED' && item.receipt.receivedAt && item.receipt.receiptType === 'FROM_TRIP' &&
              tripId && tripIds.includes(tripId) && stop?.stopType === 'DELIVERY' && stop.status !== 'SKIPPED' &&
              stop.locationId === item.receipt.locationId && event.location?.id === stop.locationId;
            return { ...event, ...(acceptance ? { ...acceptance, receiptCondition: item?.condition } :
              missing ? { receiptResult: 'MISSING', tripId, stopId: stop.id } : {}) };
          });
          return { ...pkg, tripIds, events };
        }) };
      return { detail, trips, asOf };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 10_000 });
    const snapshot = await read(true);
    if (snapshot.detail) {
      return { ...snapshot.detail, liveTracking: presentShopLiveTrips(snapshot.trips, snapshot.asOf) };
    }
    const predictions = await predictShopArrivals(snapshot.trips, snapshot.asOf);
    // Reauthorize after I/O and compare against the current custody, GPS sample and plan revision.
    const latest = await read(false);
    if (!latest.detail) throw new ServiceUnavailableException();
    return { ...latest.detail, liveTracking: presentShopLiveTrips(latest.trips, latest.asOf, predictions) };
  }
  async cancel(user: Principal, id: string, input: HubCancelDto, key?: string) {
    const reason = input.reason.trim();
    if (!reason) throw new BadRequestException('Cần nhập lý do hủy đơn.');
    return this.commands.run(user, 'HUB_ORDER_CANCEL', key, { id, ...input }, async (tx, current) => {
      await this.detail(tx, current, id, 'orders.write');
    }, async (tx, commandId, current) => {
      const tripIds = await lockHubCancellation(tx, id);
      const order = await this.lock(tx, current, id, input.version);
      const intake = readIntake(order.hubIntakeReview);
      if (intake && !['ACCEPTED', 'CANCELLED'].includes(intake.state)) {
        throw new ConflictException('Đơn đang đối soát kiện. Hãy xử lý hủy trong yêu cầu chênh lệch.');
      }
      if (order.hubCancelReason || !['DRAFT', 'CONFIRMED', 'ASSIGNED'].includes(order.status)) {
        throw new ConflictException('Đơn đã được xử lý hủy hoặc chưa ở trạng thái cho phép hủy.');
      }
      const packages = order.items.flatMap(item => item.packages);
      if (current.role === 'CUSTOMER' && !customerCanCancel(order)) {
        throw new ForbiddenException({ code: 'HUB_CUSTOMER_CANCEL_UNAVAILABLE',
          message: 'Khách chỉ có thể tự hủy trong 24 giờ trước khi giao kho. Vui lòng liên hệ kho hoặc tổng đài.' });
      }
      if (!tripIds.length && !intake && order.hubEstimatedAmountVnd != null && !order.hubPaidAt && packages.some(p => p.currentLocationId)) {
        throw new ConflictException({ code: 'HUB_WAREHOUSE_CANCELLATION_REQUIRED',
          message: 'Hàng đã được tiếp nhận. Nhân viên kho cần hủy đơn và ghi nhận bàn giao trả kiện.' });
      }
      if (packages.some(p => !['DRAFT', 'READY', 'ALLOCATED', 'LOADED'].includes(p.status) || (p.status === 'LOADED') !== !!p.currentTripId)) {
        throw new ConflictException('Vị trí hoặc trạng thái kiện cần được đối soát trước khi hủy.');
      }
      const loadedTrips = [...new Set(packages.flatMap(p => p.currentTripId ? [p.currentTripId] : []))];
      if (loadedTrips.some(tripId => !tripIds.includes(tripId))) throw new ConflictException('Chuyến đang giữ kiện cần được đối soát.');
      const packageIds = packages.map(p => p.id);
      await checkCancellationLayouts(tx, tripIds, packageIds);
      if (!loadedTrips.length) {
        await this.finalizeCancellation(tx, id, reason, order.branchId, current.id, commandId, tripIds, packageIds);
        return this.emit(tx, id, current, commandId, 'CANCELLED', { reason });
      }
      const sourceId = order.stops.find(stop => stop.type === 'PICKUP')?.locationId ?? null;
      const instructions = await Promise.all(loadedTrips.map(tripId => prepareWarehouseUnload(tx, tripId, id, sourceId)));
      await tx.order.update({ where: { id }, data: { hubCancelReason: reason, hubCancelUnload: hubJson(instructions), version: { increment: 1 } } });
      for (const tripId of tripIds) {
        const trip = await tx.trip.update({ where: { id: tripId }, data: { version: { increment: 1 } } });
        await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: tripId, aggregateVersion: trip.version,
          eventType: 'HUB_TRIP_UPDATED', payload: { tripId } }, tx);
      }
      return this.emit(tx, id, current, commandId, 'HUB_CANCELLATION_REQUESTED', { reason, instructions: hubJson(instructions) });
    });
  }

  async quoteIntake(user: Principal, id: string, input: IntakeQuoteDto, key?: string) {
    return this.commands.run(user, 'HUB_INTAKE_QUOTE', key, { id, ...input }, async (tx, current) => {
      if (!hasCompanyPermission(current, 'orders.write')) throw new ForbiddenException('Chỉ quản trị viên được gửi báo giá.');
      await this.detail(tx, current, id, 'orders.write');
    }, async (tx, commandId, current) => {
      const order = await this.lock(tx, current, id, input.version);
      if (order.hubTariffSnapshot) throw new ConflictException('Đơn dùng biểu cước đã chốt. Cước đối soát được tính từ phiếu kho.');
      const review = readIntake(order.hubIntakeReview);
      if (order.items.some(item => item.packages.some(pkg => pkg.status === 'DAMAGED'))) {
        throw new ConflictException('Cước cho các kiện còn nguyên được tính tự động từ biểu cước, khi khách xử lý hư hỏng.');
      }
      if (order.status !== 'CONFIRMED' || !review || !['AWAITING_QUOTE', 'AWAITING_CUSTOMER', 'AWAITING_FINAL_QUOTE', 'AWAITING_FINAL_CUSTOMER'].includes(review.state)) {
        throw new ConflictException('Đơn chưa ở bước gửi báo giá đối soát.');
      }
      if (review.missingPackageIds.length) throw new ConflictException('Chờ khách bổ sung đủ kiện hoặc hủy đơn trước khi chốt cước.');
      const final = review.state === 'AWAITING_FINAL_QUOTE' || review.state === 'AWAITING_FINAL_CUSTOMER';
      const next = intakeJson({ ...review, state: final ? 'AWAITING_FINAL_CUSTOMER' : 'AWAITING_CUSTOMER', amountVnd: input.amountVnd });
      await tx.order.update({ where: { id }, data: { hubIntakeReview: next, version: { increment: 1 } } });
      return this.emit(tx, id, current, commandId, 'HUB_INTAKE_QUOTED', { intake: next });
    });
  }

  async acceptRemainingAtWarehouse(user: Principal, locationId: string, id: string, input: ConfirmSourceDamageDto, key?: string) {
    return this.commands.run(user, 'HUB_WAREHOUSE_ACCEPT_REMAINING', key, { locationId, id, ...input }, async (tx, current) => {
      const warehouse = await requireWarehouse(tx, current, locationId, 'warehouses.receive');
      if (!current.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === locationId &&
        grant.branchId === warehouse.managingBranchId && grantAllows(grant, 'warehouses.receive'))) {
        throw new ForbiddenException('Chỉ nhân viên tại kho nguồn mới được ghi nhận sự đồng ý của khách.');
      }
    }, async (tx, commandId, current) => {
      const where = { ...hubOrderWhere, id, stops: { some: { type: 'PICKUP', locationId } } } satisfies Prisma.OrderWhereInput;
      if (!await tx.order.findFirst({ where, select: { id: true } })) throw new NotFoundException('Đơn không thuộc kho nguồn này.');
      const tripIds = await lockHubCancellation(tx, id);
      const order = await tx.order.findFirst({ where, include: hubOrderInclude });
      if (!order) throw new NotFoundException('Đơn không thuộc kho nguồn này.');
      const { version, status, hubFinalAmountVnd } = await this.applyDamageDecision(tx, order, input.version, tripIds, current, commandId,
        'ACCEPT_REMAINING', input.acceptedAmountVnd, locationId);
      return { id, version, status, amountVnd: hubFinalAmountVnd };
    });
  }

  private async applyDamageDecision(tx: Prisma.TransactionClient, order: HubOrderRecord, version: number, tripIds: string[],
    current: Principal, commandId: string, decision: 'ACCEPT_REMAINING' | 'CANCEL', acceptedAmountVnd?: number, warehouseId?: string) {
    const id = order.id;
    if (version !== order.version) throw new ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Yêu cầu đã thay đổi; tải lại.' });
    if (tripIds.length || order.hubPaidAt || order.hubCancelReason || order.status !== 'CONFIRMED') {
      throw new ConflictException('Đơn đã được phân chuyến, đã thanh toán hoặc không còn chờ xử lý hư hỏng.');
    }
    const quote = (await sourceDamageQuotes(tx, [id])).get(id);
    if (!quote || (warehouseId && quote.locationId !== warehouseId)) {
      throw new ConflictException({ code: 'HUB_INTAKE_DAMAGE_EVIDENCE_REQUIRED', message: 'Phiếu kho nguồn chưa xác nhận kiện hư hỏng.' });
    }
    const next = damageReview(order, quote);
    const packages = order.items.flatMap(item => item.packages);
    if (decision === 'CANCEL') {
      if (packages.some(pkg => pkg.currentTripId || !['READY', 'DAMAGED', 'DRAFT'].includes(pkg.status))) {
        throw new ConflictException('Vị trí hoặc trạng thái kiện đã thay đổi. Cần đối soát trước khi hủy.');
      }
      const held = packages.filter(pkg => pkg.currentLocationId === quote.locationId).map(pkg => pkg.id);
      const pending = packages.filter(pkg => pkg.currentLocationId === null).map(pkg => pkg.id);
      await tx.package.updateMany({ where: { id: { in: pending } }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await tx.package.updateMany({ where: { id: { in: held } }, data: { status: 'RETURN_HELD', version: { increment: 1 } } });
      const updated = await tx.order.update({ where: { id }, data: { status: 'CANCELLED', packageDataStatus: 'INTAKE_REVIEW',
        hubIntakeReview: intakeJson({ ...next, state: 'CANCELLED' }), version: { increment: 1 } }, include: hubOrderInclude });
      await this.recordOrderUpdate(tx, updated, current.id, commandId, 'CANCELLED', { reason: 'Khách hủy đơn sau khi kho ghi nhận kiện hư hỏng',
        sourceDamageCancellation: true, sourceReturnLocationId: quote.locationId, sourceReturnPackageIds: held,
        ...(warehouseId ? { customerConsentRecordedAtWarehouse: true } : {}) });
      return tx.order.findUniqueOrThrow({ where: { id }, include: hubOrderInclude });
    }
    if (quote.missingIds.length) {
      throw new ConflictException({ code: 'HUB_INTAKE_MISSING_PACKAGES', message: 'Đơn còn thiếu kiện. Hãy bổ sung đủ kiện hoặc hủy đơn.' });
    }
    if (quote.amountVnd === null || quote.amountVnd !== acceptedAmountVnd) {
      throw new ConflictException({ code: 'HUB_INTAKE_PRICE_CHANGED', message: 'Chưa có cước cho kiện đủ điều kiện hoặc cước đã thay đổi. Hãy tải lại.' });
    }
    const goodIds = new Set(quote.goodIds);
    const damagedIds = quote.damaged.map(pkg => pkg.id);
    const totals = packageTotals(packages.filter(pkg => goodIds.has(pkg.id)));
    // The trigger admits detach only after the accepted, unpaid decision is recorded in this transaction.
    await tx.order.update({ where: { id }, data: { hubIntakeReview: intakeJson({ ...next, state: 'ACCEPTED' }), packageDataStatus: 'COMPLETE',
      totalPackages: totals.totalPackages, totalWeightKg: Number(totals.weightG) / 1000, totalVolumeM3: Number(totals.volumeMm3) / 1e9,
      totalAmount: quote.amountVnd, hubFinalAmountVnd: quote.amountVnd, hubTariffSnapshot: quote.tariffs, version: { increment: 1 } } });
    await tx.package.updateMany({ where: { id: { in: damagedIds } }, data: { orderItemId: null, status: 'RETURN_HELD', version: { increment: 1 } } });
    for (const item of order.items) {
      const good = item.packages.filter(pkg => goodIds.has(pkg.id));
      if (good.length === item.packages.length) continue;
      if (!good.length) {
        await tx.orderItem.delete({ where: { id: item.id } });
      } else {
        const line = packageTotals(good);
        await tx.orderItem.update({ where: { id: item.id }, data: { quantity: line.totalPackages,
          weightKg: Number(line.weightG) / 1000, volumeM3: Number(line.volumeMm3) / 1e9 } });
      }
    }
    if (!quote.protectionVnd && order.charges[0]) {
      await tx.orderCharge.update({ where: { id: order.charges[0].id }, data: { status: 'CANCELLED' } });
    }
    const updated = await tx.order.findUniqueOrThrow({ where: { id }, include: hubOrderInclude });
    await this.recordOrderUpdate(tx, updated, current.id, commandId, 'HUB_INTAKE_DAMAGED_PACKAGES_EXCLUDED', {
      sourceLocationId: quote.locationId, receiptId: quote.receiptId, amountVnd: quote.amountVnd, damagedPackageIds: damagedIds,
      customerConsentRecordedAtWarehouse: !!warehouseId,
      originalManifest: hubJson(order.items.map(({ packages: before, ...item }) => ({
        ...item, packages: before.map(pkg => ({ id: pkg.id, code: pkg.packageCode })),
      }))),
    });
    return updated;
  }

  async resolveIntake(user: Principal, id: string, input: IntakeDecisionDto | CounterIntakeDecisionDto, key?: string, locationId?: string) {
    const kind = locationId ? 'HUB_COUNTER_INTAKE_DECISION' : 'HUB_INTAKE_DECISION';
    return this.commands.run(user, kind, key, { locationId, id, ...input }, async (tx, current) => {
      if (locationId) {
        const source = await requireWarehouseIntakeOperator(tx, current, locationId);
        const where = { ...this.counterOrderAt(locationId, source.managingBranchId), id,
          events: { some: { eventType: counterServiceConfirmedEvent } } };
        if (!('customerAgreed' in input) || input.customerAgreed !== true) throw new BadRequestException('Cần ghi nhận quyết định trực tiếp của khách.');
        if (!await tx.order.findFirst({ where, select: { id: true } })) throw new NotFoundException('Đơn chưa được xác nhận tại quầy này.');
        return;
      }
      if (current.role !== 'CUSTOMER') throw new ForbiddenException('Chỉ khách hàng của đơn được phản hồi.');
      await this.detail(tx, current, id, 'orders.write');
    }, async (tx, commandId, current) => {
      const tripIds = input.decision === 'ACCEPT_REMAINING' || input.decision === 'CANCEL' ? await lockHubCancellation(tx, id) : [];
      const order = locationId
        ? await this.counterLock(tx, locationId, (await requireWarehouseIntakeOperator(tx, current, locationId)).managingBranchId, id, input.version)
        : await this.lock(tx, current, id, input.version);
      const recordDecision = async (eventType: string, payload: Prisma.InputJsonObject = {}) => {
        if (!locationId) return this.emit(tx, id, current, commandId, eventType, payload);
        const updated = await tx.order.findUniqueOrThrow({ where: { id }, include: hubOrderInclude });
        await this.recordOrderUpdate(tx, updated, current.id, commandId, eventType, { ...payload, locationId, customerAgreed: true });
        return { id, version: updated.version, status: updated.status };
      };
      if (input.decision === 'ACCEPT_REMAINING' || (input.decision === 'CANCEL' &&
        order.items.some(item => item.packages.some(pkg => pkg.status === 'DAMAGED')))) {
        const updated = await this.applyDamageDecision(tx, order, input.version, tripIds, current, commandId,
          input.decision, input.acceptedAmountVnd, locationId);
        return locationId ? { id, version: updated.version, status: updated.status } : hubJson(serializeHubOrder(updated));
      }
      const existingReview = readIntake(order.hubIntakeReview);
      const legacyDamage = !existingReview && input.decision === 'SUPPLEMENT' &&
        order.items.some(item => item.packages.some(pkg => pkg.status === 'DAMAGED'))
        ? (await sourceDamageQuotes(tx, [id])).get(id) : undefined;
      const review = existingReview ?? (legacyDamage ? damageReview(order, legacyDamage) : null);
      if (order.hubPaidAt || order.status !== 'CONFIRMED' || !review ||
          !(['AWAITING_CUSTOMER', 'AWAITING_FINAL_CUSTOMER', 'AWAITING_SUPPLEMENT', 'AWAITING_FINAL_QUOTE'].includes(review.state) ||
            (review.state === 'AWAITING_QUOTE' && review.missingPackageIds.length))) {
        throw new ConflictException('Yêu cầu chênh lệch đã thay đổi hoặc chưa gửi cho khách.');
      }
      const packages = order.items.flatMap(item => item.packages);
      if (packages.some(pkg => pkg.currentTripId || !['DRAFT', 'READY', 'DAMAGED'].includes(pkg.status)) ||
        await tx.allocation.count({ where: { orderItem: { orderId: id }, releasedAt: null } })) {
        throw new ConflictException('Đơn hoặc kiện đã được phân bổ. Cần kho đối soát lại.');
      }
      if (input.decision === 'SUPPLEMENT') {
        if (!['AWAITING_CUSTOMER', 'AWAITING_QUOTE'].includes(review.state) || !review.missingPackageIds.length || review.extraPackageIds.length) {
          throw new ConflictException('Bổ sung chỉ áp dụng khi còn thiếu kiện khai ban đầu và không có kiện dư.');
        }
        await tx.order.update({ where: { id }, data: { hubIntakeReview: intakeJson({ ...review, state: 'AWAITING_SUPPLEMENT', amountVnd: null }), version: { increment: 1 } } });
        return recordDecision('HUB_INTAKE_SUPPLEMENT_REQUESTED');
      }
      if (input.decision === 'CANCEL') {
        await tx.package.updateMany({ where: { orderId: id, currentLocationId: null }, data: { status: 'CANCELLED', version: { increment: 1 } } });
        await tx.package.updateMany({ where: { orderId: id, currentLocationId: { not: null } }, data: { status: 'RETURN_HELD', version: { increment: 1 } } });
        await tx.order.update({ where: { id }, data: { status: 'CANCELLED', hubIntakeReview: intakeJson({ ...review, state: 'CANCELLED' }), version: { increment: 1 } } });
        return recordDecision('CANCELLED', { reason: 'Khách hủy khi đối soát số kiện tại kho nguồn',
          ...(locationId ? { sourceReturnLocationId: locationId } : {}) });
      }
      if (review.missingPackageIds.length || packages.some(pkg => !pkg.currentLocationId)) {
        throw new ConflictException({ code: 'HUB_INTAKE_MISSING_PACKAGES', message: 'Đơn còn thiếu kiện. Hãy chờ bổ sung hoặc hủy để tạo đơn mới.' });
      }
      if (!['AWAITING_CUSTOMER', 'AWAITING_FINAL_CUSTOMER'].includes(review.state) ||
          review.amountVnd === null || input.acceptedAmountVnd !== review.amountVnd) {
        throw new ConflictException({ code: 'HUB_INTAKE_PRICE_CHANGED', message: 'Cước đã thay đổi hoặc chưa được gửi. Hãy tải lại báo giá.' });
      }
      const sourceId = order.stops.find(stop => stop.type === 'PICKUP')?.locationId;
      const received = packages.filter(pkg => pkg.currentLocationId === sourceId);
      if (!sourceId || !received.length || received.length !== packages.length ||
          received.some(pkg => pkg.status !== 'READY' || pkg.cargoKind === 'FROZEN')) {
        throw new ConflictException('Kiện thực nhận chưa đủ điều kiện vận chuyển.');
      }
      const originalManifest = hubJson(order.items.map(item => ({ id: item.id, description: item.description, packageType: item.packageType,
        quantity: item.quantity, packages: item.packages.map(pkg => ({ id: pkg.id, code: pkg.packageCode })) })));
      const totals = packageTotals(received);
      await tx.order.update({ where: { id }, data: {
        hubIntakeReview: intakeJson({ ...review, state: 'ACCEPTED' }), packageDataStatus: 'COMPLETE',
        totalPackages: received.length, totalWeightKg: Number(totals.weightG) / 1000, totalVolumeM3: Number(totals.volumeMm3) / 1e9,
        totalAmount: review.amountVnd, hubFinalAmountVnd: review.amountVnd, version: { increment: 1 },
      } });
      return recordDecision('HUB_INTAKE_ACCEPTED', { originalManifest, amountVnd: review.amountVnd });
    });
  }

  async confirmCancellationUnload(user: Principal, locationId: string, stopId: string, id: string, version: number, key?: string) {
    return this.commands.run(user, 'HUB_CANCEL_UNLOAD', key, { locationId, stopId, id, version }, async (tx, current) => {
      const warehouse = await requireWarehouse(tx, current, locationId, 'warehouses.receive');
      if (!current.grants.some(g => isWarehouseGrant(g) && g.locationId === warehouse.id && g.branchId === warehouse.managingBranchId && grantAllows(g, 'warehouses.receive'))) {
        throw new ForbiddenException('Chỉ nhân viên được cấp kho mới xác nhận nhận lại kiện.');
      }
      if (!await tx.tripStop.findFirst({ where: { id: stopId, locationId, tasks: { some: { orderId: id, action: 'LOAD' } } } })) {
        throw new NotFoundException('Không tìm thấy kiện của đơn tại điểm kho được cấp.');
      }
    }, async (tx, commandId, current) => {
      const tripIds = await lockHubCancellation(tx, id);
      const stop = await tx.tripStop.findUniqueOrThrow({ where: { id: stopId }, include: { trip: { select: { version: true } } } });
      const order = await tx.order.findUniqueOrThrow({ where: { id }, include: orderInclude });
      const instructions = cancellationInstructions(order.hubCancelUnload);
      const selected = instructions.find(row => row.stopId === stopId && row.tripId === stop.tripId);
      if (stop.trip.version !== version || stop.locationId !== locationId || !stop.actualArrivalTime || stop.actualDepartureTime
        || !order.hubCancelReason || !selected || !tripIds.includes(stop.tripId)) {
        throw new ConflictException('Yêu cầu dỡ kiện hoặc chuyến đã thay đổi. Hãy tải lại.');
      }
      const now = new Date();
      const changed = await tx.package.updateMany({ where: { id: { in: selected.packageIds }, orderId: id, currentTripId: stop.tripId, status: 'LOADED' },
        data: { currentTripId: null, currentLocationId: locationId, positionObservedAt: now, status: 'ALLOCATED', version: { increment: 1 } } });
      if (changed.count !== selected.packageIds.length) throw new ConflictException('Kiện thực tế chưa khớp danh sách nhận lại.');
      await tx.packageEvent.createMany({ data: selected.packageIds.map(packageId => ({ packageId, eventType: 'RETURNED', locationId,
        tripId: stop.tripId, actorUserId: current.id, occurredAt: now, metadata: { commandId, stopId, reason: order.hubCancelReason } })) });
      const remaining = instructions.filter(row => row.stopId !== stopId);
      const reason = order.hubCancelReason;
      if (!remaining.length) {
        if (await tx.package.count({ where: { orderId: id, currentTripId: { not: null } } })) throw new ConflictException('Vẫn còn kiện trên xe.');
        await this.finalizeCancellation(tx, id, reason, order.branchId, current.id, commandId, tripIds, order.items.flatMap(item => item.packages.map(p => p.id)));
      } else {
        await tx.order.update({ where: { id }, data: { hubCancelUnload: hubJson(remaining), version: { increment: 1 } } });
        const trip = await tx.trip.update({ where: { id: stop.tripId }, data: { version: { increment: 1 } } });
        await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: stop.tripId, aggregateVersion: trip.version,
          eventType: 'HUB_TRIP_UPDATED', payload: { tripId: stop.tripId } }, tx);
      }
      const updated = await tx.order.findUniqueOrThrow({ where: { id }, select: { status: true, version: true, customerId: true } });
      await tx.orderEvent.create({ data: { orderId: id, commandId, actorUserId: current.id,
        eventType: remaining.length ? 'HUB_CANCELLATION_UNLOADED' : 'CANCELLED', toStatus: updated.status,
        payload: { reason, stopId, locationId, packageIds: selected.packageIds, auditBranchIds: [order.branchId] } } });
      await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: id, aggregateVersion: updated.version,
        eventType: 'HUB_ORDER_UPDATED', payload: { orderId: id, customerId: updated.customerId,
          locationIds: order.stops.flatMap(s => s.locationId ? [s.locationId] : []) } }, tx);
      return hubJson({ id, status: updated.status, version: updated.version });
    });
  }

  private async finalizeCancellation(tx: Prisma.TransactionClient, id: string, reason: string, branchId: string | null,
    actorId: string, commandId: string, tripIds: string[], packageIds: string[]) {
    await releaseCancelledHubOrder(tx, this.outbox, tripIds, id, packageIds, new Date());
    await tx.package.updateMany({ where: { orderId: id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
    await tx.order.update({ where: { id }, data: { status: 'CANCELLED', hubCancelReason: null, hubCancelUnload: Prisma.DbNull, version: { increment: 1 } } });
    await tx.auditLog.create({ data: { entityType: 'Order', entityId: id, action: 'HUB_ORDER_CANCELLED', actorUserId: actorId,
      performedBy: actorId, changeSummary: { commandId, reason, branchId, tripIds } } });
  }
}
