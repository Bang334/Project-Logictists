import { hubOrderWhere, isHubOrder } from '../orders/hub-order-mode';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Principal, assertPermission, isWarehouseGrant } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { packageTotals } from '../orders/package-measurements';
import { HubCommandService, hubJson } from './hub-command.service';
import { hubExecutionTripFilter, requireWarehouse, warehouseFilter } from './hub-access';
import { CreateServiceRouteDto, CreateWarehouseDto, CreateWarehouseReceiptDto, HubCancelDto, HubPageDto, HubRouteQueryDto, HubVehicleDoorDto, ReceiptPackageDto, UpdateServiceRouteDto, UpdateWarehouseReceiptDto, VehicleCheckInDto } from './hub.dto';
import { assertHubPackingState, hubStopPlan } from './hub-packing';
import { recordHubIncidentEvidence } from './hub-incidents.service';
import { hubVehicleGeometry } from './hub-planning';
import { assertProvinceBranch } from './hub-geography';
import { activeHubTask, cancellationInstructions, executableHubStop } from './hub-order-cancellation';

const receiptInclude = { items: { orderBy: { id: 'asc' as const } }, location: { select: { id: true, name: true } } } satisfies Prisma.WarehouseReceiptInclude;
const receiptListInclude = { ...receiptInclude, tripStop: { select: {
  trip: { select: { approvedPlanVersion: true } },
  hubIncidents: { where: { returnApprovedPlanVersion: { not: null } }, select: { packageId: true, returnApprovedPlanVersion: true } },
} } } satisfies Prisma.WarehouseReceiptInclude;

export function validateReceiptItem(item: ReceiptPackageDto, source: boolean) {
  const dimensions = [item.measuredLengthMm, item.measuredWidthMm, item.measuredHeightMm];
  if (dimensions.some(v => v != null) && dimensions.some(v => v == null)) throw new BadRequestException('Số đo phải có đủ dài, rộng và cao.');
  if (item.measuredWeightG && BigInt(item.measuredWeightG) > 9223372036854775807n) throw new BadRequestException('Khối lượng vượt giới hạn lưu trữ.');
  if (item.result === 'RECEIVED' && (!item.condition || (source && (dimensions.some(v => v == null) || !item.measuredWeightG)))) throw new BadRequestException('Kiện thực nhận ở kho nguồn cần đủ số đo, trọng lượng và tình trạng.');
  if (item.result === 'RETURNED_TO_WAREHOUSE' && (source || !item.condition || dimensions.some(v => v != null) || !!item.measuredWeightG)) {
    throw new BadRequestException('Phiếu giữ kiện từ chuyến cần tình trạng thực nhận và không nhập lại số đo.');
  }
  if ((['MISSING', 'REJECTED'].includes(item.result) || item.condition === 'DAMAGED') && !item.discrepancyReason?.trim()) throw new BadRequestException('Chênh lệch hoặc hư hỏng cần lý do.');
  if (['MISSING', 'REJECTED'].includes(item.result) && (item.condition || dimensions.some(v => v != null) || item.measuredWeightG)) throw new BadRequestException('Không ghi số đo hoặc tình trạng cho kiện chưa thực nhận.');
}

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService, private readonly outbox: OutboxService) {}

  async list(user: Principal, page: HubPageDto) {
    const where: Prisma.LocationWhereInput = { type: 'CENTRAL_WAREHOUSE', ...warehouseFilter(user, 'warehouses.read'),
      ...(page.branchId ? { AND: [{ managingBranchId: page.branchId }] } : {}) };
    const [total, items] = await this.prisma.$transaction([this.prisma.location.count({ where }),
      this.prisma.location.findMany({ where, orderBy: [{ code: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, page: page.page, pageSize: page.pageSize, items };
  }
  async network(user: Principal, page: HubPageDto) {
    if (user.role !== 'CUSTOMER') assertPermission(user, 'warehouses.read');
    const where: Prisma.LocationWhereInput = { type: 'CENTRAL_WAREHOUSE', active: true, managingBranch: { active: true } };
    const [total, items] = await this.prisma.$transaction([this.prisma.location.count({ where }), this.prisma.location.findMany({ where,
      select: { id: true, code: true, name: true, address: true, provinceCode: true, latitude: true, longitude: true,
        managingBranchId: true, timezone: true, workStartTime: true, workEndTime: true }, orderBy: { code: 'asc' },
      skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items, page: page.page, pageSize: page.pageSize };
  }
  async create(user: Principal, dto: CreateWarehouseDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_CREATE', key, dto, async (_tx, current) => { assertPermission(current, 'warehouses.manage', dto.branchId); }, async (tx, commandId, current) => {
      const { branch, provinceCode } = await assertProvinceBranch(tx, dto.provinceCode, dto.branchId);
      if (dto.workStartTime === dto.workEndTime) throw new BadRequestException('Giờ mở và đóng kho phải khác nhau.');
      const { branchId, ...fields } = dto;
      const location = await tx.location.create({ data: { ...fields, provinceCode, managingBranchId: branchId, type: 'CENTRAL_WAREHOUSE', timezone: branch.timezone } });
      await tx.auditLog.create({ data: { entityType: 'Location', entityId: location.id, action: 'WAREHOUSE_CREATED', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, branchId } } });
      return hubJson(location);
    });
  }
  async createRoute(user: Principal, dto: CreateServiceRouteDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_ROUTE_CREATE', key, dto, async (_tx, current) => { assertPermission(current, 'warehouses.manage'); }, async (tx, commandId, current) => {
      if (dto.sourceLocationId === dto.destinationLocationId || (dto.effectiveTo && new Date(dto.effectiveTo) <= new Date(dto.effectiveFrom))) throw new BadRequestException('Cặp kho hoặc thời gian hiệu lực không hợp lệ.');
      // This is company network configuration, independent of a branch selected for operational lists.
      const networkAdmin = { ...current, selectedBranchId: undefined };
      await requireWarehouse(tx, networkAdmin, dto.sourceLocationId, 'warehouses.manage');
      await requireWarehouse(tx, networkAdmin, dto.destinationLocationId, 'warehouses.manage');
      const route = await tx.warehouseServiceRoute.create({ data: { sourceLocationId: dto.sourceLocationId, destinationLocationId: dto.destinationLocationId,
        effectiveFrom: new Date(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null } });
      await tx.auditLog.create({ data: { entityType: 'WarehouseServiceRoute', entityId: route.id, action: 'ROUTE_CREATED', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, sourceLocationId: dto.sourceLocationId, destinationLocationId: dto.destinationLocationId } } });
      return hubJson(route);
    });
  }
  async updateRoute(user: Principal, id: string, dto: UpdateServiceRouteDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_ROUTE_UPDATE', key, { id, ...dto }, async (tx, current) => {
      assertPermission(current, 'warehouses.manage');
      const route = await tx.warehouseServiceRoute.findUnique({ where: { id } });
      if (!route) throw new NotFoundException('Không tìm thấy tuyến phục vụ.');
      const admin = { ...current, selectedBranchId: undefined };
      for (const locationId of [route.sourceLocationId, route.destinationLocationId].sort()) await requireWarehouse(tx, admin, locationId, 'warehouses.manage');
    }, async (tx, commandId, current) => {
      // Planning holds a shared route lock through publish. Re-read after the write lock.
      await tx.$queryRaw`SELECT id FROM warehouse_service_routes WHERE id=${id} FOR UPDATE`;
      const old = await tx.warehouseServiceRoute.findUniqueOrThrow({ where: { id } });
      if (old.updatedAt.toISOString() !== new Date(dto.expectedUpdatedAt).toISOString()) throw new ConflictException({ code: 'VERSION_CONFLICT', message: 'Tuyến đã thay đổi. Tải lại trước khi lưu.' });
      if (dto.active == null && dto.effectiveFrom == null && dto.effectiveTo === undefined) throw new BadRequestException('Cần ít nhất một thay đổi hiệu lực tuyến.');
      const now = new Date(), effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : old.effectiveFrom;
      const effectiveTo = dto.effectiveTo === undefined ? old.effectiveTo : dto.effectiveTo === null ? null : new Date(dto.effectiveTo);
      if ((effectiveTo && effectiveTo <= effectiveFrom) || (dto.effectiveTo != null && effectiveTo && effectiveTo <= now)
        || (dto.effectiveFrom && effectiveFrom.getTime() !== old.effectiveFrom.getTime() && (old.effectiveFrom <= now || effectiveFrom < now))) {
        throw new BadRequestException('Không sửa hồi tố mốc bắt đầu hoặc đặt mốc kết thúc không hợp lệ.');
      }
      const pickup = { stops: { some: { type: 'PICKUP', locationId: old.sourceLocationId } } } satisfies Prisma.OrderWhereInput;
      const delivery = { stops: { some: { type: 'DELIVERY', locationId: old.destinationLocationId } } } satisfies Prisma.OrderWhereInput;
      const affectedOrder: Prisma.OrderWhereInput = { AND: [hubOrderWhere], OR: [
        { hubRelayLocationId: null, AND: [pickup, delivery] },
        { hubRelayLocationId: old.destinationLocationId, ...pickup },
        { hubRelayLocationId: old.sourceLocationId, ...delivery },
      ] };
      const affected = await tx.trip.count({ where: { status: { in: ['DRAFT', 'PLANNED', 'DISPATCHED', 'IN_PROGRESS'] },
        stops: { some: { tasks: { some: { order: affectedOrder } } } } } });
      if (affected) throw new ConflictException({ code: 'HUB_ROUTE_HAS_OPEN_PLANS', message: 'Tuyến còn chuyến chưa kết thúc. Cần xử lý kế hoạch liên quan trước khi đổi hiệu lực.', affectedTrips: affected });
      const updated = await tx.warehouseServiceRoute.update({ where: { id }, data: { active: dto.active ?? old.active, effectiveFrom, effectiveTo,
        updatedAt: new Date(Math.max(now.getTime(), old.updatedAt.getTime() + 1)) } });
      await tx.auditLog.create({ data: { entityType: 'WarehouseServiceRoute', entityId: id, action: 'ROUTE_EFFECTIVITY_UPDATED', actorUserId: current.id, performedBy: current.id,
        changeSummary: hubJson({ commandId, reason: dto.reason, before: { active: old.active, effectiveFrom: old.effectiveFrom, effectiveTo: old.effectiveTo }, after: { active: updated.active, effectiveFrom, effectiveTo } }) } });
      return hubJson(updated);
    });
  }
  async inventory(user: Principal, id: string, page: HubPageDto) {
    await requireWarehouse(this.prisma, user, id, 'warehouses.read');
    const where: Prisma.PackageWhereInput = { currentLocationId: id };
    const [total, items] = await this.prisma.$transaction([this.prisma.package.count({ where }), this.prisma.package.findMany({ where,
      select: { id: true, packageCode: true, orderId: true, status: true, version: true, lengthMm: true, widthMm: true, heightMm: true,
        weightG: true, currentLocationId: true, positionObservedAt: true }, orderBy: { id: 'asc' }, skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items: hubJson(items), page: page.page, pageSize: page.pageSize };
  }
  async inbound(user: Principal, locationId: string, page: HubPageDto) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const where: Prisma.OrderWhereInput = { status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null },
      stops: { some: { type: 'PICKUP', locationId } }, packages: { some: { status: 'DRAFT', currentTripId: null, currentLocationId: null } } };
    const [total, items] = await this.prisma.$transaction([this.prisma.order.count({ where }), this.prisma.order.findMany({ where,
      orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
      select: { id: true, orderNumber: true, version: true, customer: { select: { name: true } },
        packages: { where: { status: 'DRAFT', currentTripId: null, currentLocationId: null }, orderBy: { packageCode: 'asc' },
          select: { id: true, packageCode: true, declaredLengthMm: true, declaredWidthMm: true, declaredHeightMm: true, declaredWeightG: true } } } })]);
    return { total, items: hubJson(items), page: page.page, pageSize: page.pageSize };
  }
  async vehicles(user: Principal, locationId: string, page: HubPageDto) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const where: Prisma.VehicleWhereInput = { homeDepotLocationId: locationId, status: 'AVAILABLE' };
    const [total, items] = await this.prisma.$transaction([this.prisma.vehicle.count({ where }), this.prisma.vehicle.findMany({ where,
      orderBy: [{ plateNumber: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
      select: { id: true, plateNumber: true, updatedAt: true, status: true } })]);
    return { total, items, page: page.page, pageSize: page.pageSize };
  }
  async receipts(user: Principal, locationId: string, page: HubPageDto) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const where = { locationId };
    const [total, items] = await this.prisma.$transaction([this.prisma.warehouseReceipt.count({ where }), this.prisma.warehouseReceipt.findMany({ where,
      include: receiptListInclude, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items: hubJson(items.map(({ tripStop, ...receipt }) => ({ ...receipt, recoveryPackageIds: receipt.status === 'DRAFT' && tripStop
      ? tripStop.hubIncidents.filter(i => i.returnApprovedPlanVersion === tripStop.trip.approvedPlanVersion).map(i => i.packageId) : [] }))), page: page.page, pageSize: page.pageSize };
  }
  async stops(user: Principal, locationId: string, page: HubPageDto) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const where: Prisma.TripStopWhereInput = {
      ...executableHubStop, locationId, trip: { ...hubExecutionTripFilter, status: { in: ['PLANNED', 'DISPATCHED', 'IN_PROGRESS'] } },
    };
    const [total, items] = await this.prisma.$transaction([this.prisma.tripStop.count({ where }), this.prisma.tripStop.findMany({ where, orderBy: [{ plannedArrivalTime: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
      include: { trip: { select: { id: true, tripNumber: true, status: true, version: true, approvedPlanVersion: true, hubRelayLeg: true } },
        hubIncidents: { where: { returnApprovedPlanVersion: { not: null } }, select: { packageId: true, returnApprovedPlanVersion: true } },
        tasks: { where: activeHubTask, include: { package: true, order: { select: { id: true, orderNumber: true, hubCancelUnload: true } } } } } })]);
    return { total, items: hubJson(items.map(({ tasks, hubIncidents, ...stop }) => {
      const cancellations = new Map(tasks.flatMap(task => {
        const order = task.order;
        const row = order && cancellationInstructions(order.hubCancelUnload).find(entry => entry.stopId === stop.id);
        return order && row ? [[order.id, { orderId: order.id, orderNumber: order.orderNumber, packageCodes: row.packageIds.map(id =>
          tasks.find(t => t.packageId === id || t.package?.id === id)?.package?.packageCode ?? id) }] as const] : [];
      }));
      return { ...stop, tasks: tasks.map(({ order: _order, ...task }) => task), cancellations: [...cancellations.values()],
        recoveryPackageIds: hubIncidents.filter(i => i.returnApprovedPlanVersion === stop.trip.approvedPlanVersion).map(i => i.packageId) };
    })), page: page.page, pageSize: page.pageSize };
  }
  async receipt(user: Principal, locationId: string, id: string) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const receipt = await this.prisma.warehouseReceipt.findFirst({ where: { id, locationId }, include: receiptInclude });
    if (!receipt) throw new NotFoundException('Không tìm thấy phiếu tiếp nhận trong kho.');
    return hubJson(receipt);
  }
  async createReceipt(user: Principal, locationId: string, dto: CreateWarehouseReceiptDto, key?: string) {
    if ((dto.receiptType === 'FROM_TRIP') !== !!dto.tripStopId) throw new BadRequestException('Phiếu nhận từ chuyến phải có điểm dừng; phiếu từ người gửi không gắn chuyến.');
    dto.items.forEach(item => validateReceiptItem(item, dto.receiptType === 'FROM_SHIPPER'));
    return this.commands.run(user, 'WAREHOUSE_RECEIPT_CREATE', key, { locationId, ...dto }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive'); }, async tx => {
      // Database receipt guards check each package's source or UNLOAD task too.
      const receipt = await tx.warehouseReceipt.create({ data: { receiptNumber: 'WRC-' + randomUUID().toUpperCase(), locationId,
        receiptType: dto.receiptType, tripStopId: dto.tripStopId, handedOverByName: dto.handedOverByName, notes: dto.notes,
        items: { create: dto.items.map(item => ({ ...item, measuredWeightG: item.measuredWeightG ? BigInt(item.measuredWeightG) : undefined })) } }, include: receiptInclude });
      return hubJson(receipt);
    });
  }
  private async emit(tx: Prisma.TransactionClient, id: string, locationId: string, version: number) {
    await this.outbox.enqueue({ aggregateType: 'WarehouseReceipt', aggregateId: id, aggregateVersion: version,
      eventType: 'WAREHOUSE_UPDATED', payload: { locationIds: [locationId], receiptId: id } }, tx);
  }
  private async nextStop(tx: Prisma.TransactionClient, stop: { tripId: string; sequence: number }) {
    if (await tx.tripStop.findFirst({ where: { ...executableHubStop, tripId: stop.tripId, sequence: { lt: stop.sequence }, stopType: { in: ['PICKUP', 'DELIVERY'] }, status: { not: 'COMPLETED' } }, select: { id: true } })) {
      throw new ConflictException({ code: 'HUB_STOP_OUT_OF_SEQUENCE', message: 'Chưa hoàn tất điểm dừng trước đó.' });
    }
  }
  async confirmReceipt(user: Principal, locationId: string, id: string, version: number, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_RECEIPT_CONFIRM', key, { id, locationId, version }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive');
      const receipt = await tx.warehouseReceipt.findFirst({ where: { id, locationId },
        select: { items: { where: { result: 'RETURNED_TO_WAREHOUSE' }, take: 1, select: { id: true } } } });
      if (!receipt) throw new NotFoundException('Không tìm thấy phiếu trong kho.');
      if (receipt.items.length && !current.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === locationId)) {
        throw new ForbiddenException('Chỉ nhân viên được cấp kho này mới được xác nhận giữ kiện.');
      }
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM warehouse_receipts WHERE id=${id} FOR UPDATE`;
      const receipt = await tx.warehouseReceipt.findUniqueOrThrow({ where: { id }, include: receiptInclude });
      if (receipt.status !== 'DRAFT' || receipt.version !== version || receipt.items.some(i => i.result === 'PENDING')) throw new ConflictException('Phiếu đã thay đổi hoặc còn kiện chưa kiểm đếm.');
      let stop: Awaited<ReturnType<typeof tx.tripStop.findUnique>> = null;
      let relayIntake = false;
      let packing: Awaited<ReturnType<typeof hubStopPlan>> | undefined;
      const recoveryItems = receipt.items.filter(item => item.result === 'RETURNED_TO_WAREHOUSE');
      if (recoveryItems.length) {
        if (!current.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === locationId)) {
          throw new ForbiddenException('Chỉ nhân viên được cấp kho này mới được xác nhận giữ kiện.');
        }
        if (!receipt.handedOverByName?.trim() || !receipt.tripStopId ||
          receipt.items.some(item => !['RECEIVED', 'RETURNED_TO_WAREHOUSE'].includes(item.result))) {
          throw new ConflictException('Cần ghi người bàn giao và dỡ đủ các kiện còn phải dỡ theo phương án tại điểm dừng.');
        }
      }
      const recoveryByPackage = new Map<string, { id: string; version: number }>();
      let receiptTripVersion: number | null = null;
      if (receipt.tripStopId) {
        stop = await tx.tripStop.findUnique({ where: { id: receipt.tripStopId } });
        if (!stop || stop.locationId !== locationId) throw new ConflictException('Điểm dừng không khớp kho.');
        await tx.$queryRaw`SELECT id FROM trips WHERE id=${stop.tripId} FOR UPDATE`;
        const trip = await tx.trip.findUniqueOrThrow({ where: { id: stop.tripId } });
        stop = await tx.tripStop.findUnique({ where: { id: receipt.tripStopId } });
        if (!stop || stop.tripId !== trip.id || stop.locationId !== locationId) throw new ConflictException('Điểm dừng đã thay đổi khi xác nhận phiếu.');
        relayIntake = trip.hubRelayLeg === 'INBOUND';
        if (trip.status !== 'IN_PROGRESS' || !stop.actualArrivalTime || stop.actualDepartureTime) throw new ConflictException('Tài xế chưa xác nhận đến kho hoặc đã rời kho.');
        await this.nextStop(tx, stop);
        packing = await hubStopPlan(tx, trip, stop.id);
        const expected = packing.tasks.filter(t => t.action === 'UNLOAD' && t.actualQuantity !== 1).map(t => t.packageId ?? t.allocation?.packageId);
        if (expected.length !== receipt.items.length || expected.some(p => !receipt.items.some(i => i.packageId === p))) throw new ConflictException('Phiếu phải kiểm đếm đủ các kiện còn cần dỡ tại điểm dừng.');
        receiptTripVersion = trip.version;
        const approvals = await tx.hubIncident.findMany({ where: { stopId: stop.id, returnApprovedPlanVersion: { not: null } },
          select: { id: true, packageId: true, version: true, returnApprovedPlanVersion: true } });
        for (const item of receipt.items) {
          const approved = approvals.find(i => i.packageId === item.packageId);
          if (item.result === 'RETURNED_TO_WAREHOUSE') {
            if (!approved || approved.returnApprovedPlanVersion !== trip.approvedPlanVersion) {
              throw new ConflictException('Kiện chưa có phương án giữ tại kho được duyệt cho bố trí hiện tại.');
            }
            recoveryByPackage.set(item.packageId, approved);
          } else if (item.result === 'RECEIVED' && approved) {
            throw new ConflictException('Kiện có phương án giữ tại kho. Xác nhận theo phương án hoặc yêu cầu thu hồi trước.');
          }
        }
      }
      const packageIds = receipt.items.map(i => i.packageId).sort();
      const packages = await tx.package.findMany({ where: { id: { in: packageIds } }, include: { order: { include: { stops: true } } } });
      const orderIds = [...new Set(packages.flatMap(p => p.orderId ? [p.orderId] : []))].sort();
      if (orderIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM packages WHERE id IN (${Prisma.join(packageIds)}) ORDER BY id FOR UPDATE`);
      // Reload after acquiring shared write boundaries used by planning and edits.
      const currentPackages = await tx.package.findMany({ where: { id: { in: packageIds } }, include: { order: true } });
      const now = new Date();
      for (const item of receipt.items) {
        const pkg = currentPackages.find(p => p.id === item.packageId);
        if (!pkg?.order || !isHubOrder(pkg.order) || pkg.order.reviewStatus !== 'APPROVED' || !pkg.order.serviceConfirmedAt) throw new ConflictException('Yêu cầu chưa đủ điều kiện tiếp nhận.');
        if (receipt.receiptType === 'FROM_SHIPPER' && (pkg.order.status !== 'CONFIRMED' || pkg.status !== 'DRAFT' || pkg.currentTripId)) throw new ConflictException('Kiện nguồn đã được tiếp nhận hoặc đã tham gia vận chuyển.');
        if (stop && (pkg.currentTripId !== stop.tripId || !['LOADED', 'DAMAGED'].includes(pkg.status))) throw new ConflictException('Kiện không nằm trên chuyến bàn giao.');
        const input: ReceiptPackageDto = { ...item, condition: item.condition ?? undefined, measuredLengthMm: item.measuredLengthMm ?? undefined,
          measuredWidthMm: item.measuredWidthMm ?? undefined, measuredHeightMm: item.measuredHeightMm ?? undefined, measuredWeightG: item.measuredWeightG?.toString(), discrepancyReason: item.discrepancyReason ?? undefined };
        validateReceiptItem(input, receipt.receiptType === 'FROM_SHIPPER');
        if (receipt.receiptType === 'FROM_SHIPPER' && item.result === 'RECEIVED'
          && (item.measuredLengthMm !== pkg.declaredLengthMm || item.measuredWidthMm !== pkg.declaredWidthMm || item.measuredHeightMm !== pkg.declaredHeightMm || item.measuredWeightG !== pkg.declaredWeightG)
          && !item.discrepancyReason?.trim()) throw new BadRequestException('Số đo thực tế khác bản khai cần ghi lý do chênh lệch.');
        const recovery = recoveryByPackage.get(pkg.id);
        const received = item.result === 'RECEIVED' || !!recovery;
        if (relayIntake && pkg.order.hubRelayLocationId !== locationId) throw new ConflictException('Kiện không thuộc chặng vào kho trung chuyển này.');
        if (received) {
          const measured = receipt.receiptType === 'FROM_SHIPPER' ? { lengthMm: item.measuredLengthMm ?? pkg.lengthMm,
            widthMm: item.measuredWidthMm ?? pkg.widthMm, heightMm: item.measuredHeightMm ?? pkg.heightMm, weightG: item.measuredWeightG ?? pkg.weightG,
            measurementSource: 'WAREHOUSE_MEASURED', measuredAt: now, measuredByUserId: current.id } : {};
          await tx.package.update({ where: { id: pkg.id }, data: { ...measured,
            status: recovery ? 'RETURN_HELD' : item.condition === 'DAMAGED' ? 'DAMAGED' : stop && !relayIntake ? 'DELIVERED' : 'READY', currentLocationId: locationId,
            currentTripId: null, positionObservedAt: now, version: { increment: 1 } } });
          if ((relayIntake || recovery) && stop) {
            const released = await tx.allocation.updateMany({ where: { tripId: stop.tripId, packageId: pkg.id, releasedAt: null },
              data: { releasedAt: now, status: 'RELEASED' } });
            if (released.count !== 1) throw new ConflictException('Thiếu phân bổ đang hiệu lực của kiện bàn giao.');
          }
        }
        if (stop) await tx.stopTask.updateMany({ where: { ...activeHubTask, tripStopId: stop.id, action: 'UNLOAD', OR: [{ packageId: pkg.id }, { allocation: { packageId: pkg.id } }] }, data: { actualQuantity: received ? 1 : 0 } });
        await tx.packageEvent.create({ data: { packageId: pkg.id, eventType: recovery ? 'RETURNED' : received && item.condition === 'GOOD' ? 'WAREHOUSE_RECEIVED' : 'WAREHOUSE_DISCREPANCY',
          locationId, tripId: stop?.tripId, warehouseReceiptItemId: item.id, actorUserId: current.id, occurredAt: now,
          metadata: { result: item.result, condition: item.condition, reason: item.discrepancyReason, commandId, relayIntake, incidentId: recovery?.id ?? null } } });
        if (recovery) {
          const version = recovery.version + 1;
          await tx.hubIncident.update({ where: { id: recovery.id }, data: { status: 'RESOLVED', returnApprovedPlanVersion: null, version } });
          await tx.hubIncidentEvent.create({ data: { incidentId: recovery.id, actorId: current.id, receiptItemId: item.id,
            action: 'RECOVERY_RECEIVED', note: `Người bàn giao: ${receipt.handedOverByName}. Kiện đang giữ tại kho để đối soát tiếp.`,
            tripVersion: receiptTripVersion, occurredAt: now, incidentVersion: version } });
        } else if (stop) await recordHubIncidentEvidence(tx, stop.id, item, current.id, now);
      }
      await tx.warehouseReceipt.update({ where: { id }, data: { status: 'CONFIRMED', receivedAt: now, receivedByUserId: current.id, version: { increment: 1 } } });
      for (const orderId of orderIds) {
        const all = await tx.package.findMany({ where: { orderId } });
        const totals = packageTotals(all);
        const completed = all.length > 0 && all.every(p => p.status === 'DELIVERED');
        const order = await tx.order.update({ where: { id: orderId }, data: { totalWeightKg: Number(totals.weightG) / 1000,
          totalVolumeM3: Number(totals.volumeMm3) / 1e9, ...(completed ? { status: 'COMPLETED' } : {}), version: { increment: 1 } } });
        await tx.orderEvent.create({ data: { orderId, actorUserId: current.id, eventType: completed ? 'HUB_COMPLETED' : relayIntake ? 'HUB_RELAY_RECEIPT' : 'HUB_WAREHOUSE_UPDATED',
          toStatus: order.status, payload: { receiptId: id, locationId, auditBranchIds: [order.branchId] } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: order.version, eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
      }
      if (stop) {
        const tasks = await tx.stopTask.findMany({ where: { ...activeHubTask, tripStopId: stop.id } });
        const complete = tasks.every(t => t.actualQuantity === t.plannedQuantity);
        if (complete && packing) assertHubPackingState(packing.step.placements, await tx.package.findMany({ where: { currentTripId: stop.tripId } }), packing.step.validationResult);
        await tx.tripStop.update({ where: { id: stop.id }, data: { status: complete ? 'COMPLETED' : 'ARRIVED', actualArrivalTime: stop.actualArrivalTime ?? now } });
        const trip = await tx.trip.update({ where: { id: stop.tripId }, data: { version: { increment: 1 } } });
        await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version, eventType: 'HUB_TRIP_UPDATED', payload: { tripId: trip.id } }, tx);
      }
      await this.emit(tx, id, locationId, version + 1);
      return hubJson(await tx.warehouseReceipt.findUniqueOrThrow({ where: { id }, include: receiptInclude }));
    });
  }
  async updateReceipt(user: Principal, locationId: string, id: string, dto: UpdateWarehouseReceiptDto, key?: string) {
    dto.items.forEach(item => validateReceiptItem(item, dto.receiptType === 'FROM_SHIPPER'));
    return this.commands.run(user, 'WAREHOUSE_RECEIPT_UPDATE', key, { id, locationId, ...dto }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive'); }, async tx => {
      await tx.$queryRaw`SELECT id FROM warehouse_receipts WHERE id=${id} FOR UPDATE`;
      const old = await tx.warehouseReceipt.findFirst({ where: { id, locationId } });
      if (!old) throw new NotFoundException('Không tìm thấy phiếu.');
      if (old.status !== 'DRAFT' || old.version !== dto.version || old.receiptType !== dto.receiptType || old.tripStopId !== (dto.tripStopId ?? null)) throw new ConflictException('Chỉ sửa phiếu nháp đúng phiên bản và ngữ cảnh bàn giao.');
      await tx.warehouseReceiptItem.deleteMany({ where: { receiptId: id } });
      return hubJson(await tx.warehouseReceipt.update({ where: { id }, data: { version: { increment: 1 }, notes: dto.notes ?? null, handedOverByName: dto.handedOverByName ?? null,
        items: { create: dto.items.map(item => ({ ...item, measuredWeightG: item.measuredWeightG ? BigInt(item.measuredWeightG) : undefined })) } }, include: receiptInclude }));
    });
  }
  async cancelReceipt(user: Principal, locationId: string, id: string, dto: HubCancelDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_RECEIPT_CANCEL', key, { id, locationId, ...dto }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive'); }, async (tx, commandId, current) => {
      const result = await tx.warehouseReceipt.updateMany({ where: { id, locationId, status: 'DRAFT', version: dto.version }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      if (!result.count) throw new ConflictException('Phiếu không còn là bản nháp đúng phiên bản.');
      await tx.auditLog.create({ data: { entityType: 'WarehouseReceipt', entityId: id, action: 'RECEIPT_CANCELLED', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, reason: dto.reason, locationId } } });
      await this.emit(tx, id, locationId, dto.version + 1);
      return hubJson(await tx.warehouseReceipt.findUniqueOrThrow({ where: { id }, include: receiptInclude }));
    });
  }
  async checkInVehicle(user: Principal, locationId: string, vehicleId: string, dto: VehicleCheckInDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_VEHICLE_CHECK_IN', key, { locationId, vehicleId, ...dto }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.release'); }, async (tx, commandId, current) => {
      const location = await requireWarehouse(tx, current, locationId, 'warehouses.release');
      await tx.$queryRaw`SELECT id FROM vehicles WHERE id=${vehicleId} FOR UPDATE`;
      const vehicle = await tx.vehicle.findFirst({ where: { id: vehicleId, homeDepotLocationId: locationId, homeBranchId: location.managingBranchId ?? undefined } });
      if (!vehicle) throw new NotFoundException('Xe không thuộc kho đỗ này.');
      if (vehicle.status !== 'AVAILABLE' || vehicle.updatedAt.toISOString() !== new Date(dto.expectedUpdatedAt).toISOString()
        || await tx.trip.count({ where: { vehicleId, status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } })) throw new ConflictException('Xe đã thay đổi hoặc đang thực hiện chuyến.');
      const checkedInAt = new Date();
      const result = await tx.vehicle.update({ where: { id: vehicleId }, data: {
        warehousePresenceLocationId: locationId, warehousePresentSince: checkedInAt,
        currentLatitude: location.latitude, currentLongitude: location.longitude, lastLocationAt: checkedInAt,
      } });
      await tx.auditLog.create({ data: { entityType: 'Vehicle', entityId: vehicleId, action: 'WAREHOUSE_CHECK_IN', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, locationId } } });
      return hubJson(result);
    });
  }
  async routes(user: Principal, page: HubRouteQueryDto) {
    if (user.role !== 'CUSTOMER') assertPermission(user, 'warehouses.read');
    if (page.status && page.status !== 'current') assertPermission(user, 'warehouses.manage');
    const now = new Date();
    const status = page.status ?? 'current';
    const where: Prisma.WarehouseServiceRouteWhereInput = { sourceLocationId: page.sourceLocationId, destinationLocationId: page.destinationLocationId,
      ...(status === 'current' ? { active: true, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }], sourceLocation: { active: true, managingBranch: { active: true } }, destinationLocation: { active: true, managingBranch: { active: true } } } : {}),
      ...(status === 'inactive' ? { active: false } : {}), ...(status === 'scheduled' ? { active: true, effectiveFrom: { gt: now } } : {}),
      ...(status === 'expired' ? { effectiveTo: { lte: now } } : {}),
    };
    const [total, items] = await this.prisma.$transaction([this.prisma.warehouseServiceRoute.count({ where }), this.prisma.warehouseServiceRoute.findMany({ where, orderBy: { id: 'asc' }, skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items, page: page.page, pageSize: page.pageSize };
  }
  async setVehicleDoor(user: Principal, id: string, dto: HubVehicleDoorDto, key?: string) {
    return this.commands.run(user, 'HUB_VEHICLE_DOOR_UPDATE', key, { id, ...dto }, async (_tx, current) => { assertPermission(current, 'warehouses.manage'); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM vehicles WHERE "vehicleTypeId"=${id} ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM vehicle_types WHERE id=${id} FOR UPDATE`;
      const type = await tx.vehicleType.findUnique({ where: { id } });
      if (!type) throw new NotFoundException('Không tìm thấy cấu hình xe.');
      if (type.updatedAt.toISOString() !== new Date(dto.expectedUpdatedAt).toISOString()) throw new ConflictException('Cấu hình xe đã thay đổi.');
      if (await tx.trip.count({ where: { vehicle: { vehicleTypeId: id }, status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } })) throw new ConflictException('Không đổi số đo cửa khi xe đang thực hiện chuyến.');
      hubVehicleGeometry({ ...type, ...dto });
      const updated = await tx.vehicleType.update({ where: { id }, data: { rearDoorHeightMm: dto.rearDoorHeightMm, rearDoorWidthMm: dto.rearDoorWidthMm } });
      await tx.auditLog.create({ data: { entityType: 'VehicleType', entityId: id, action: 'HUB_DOOR_UPDATED', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, rearDoorWidthMm: dto.rearDoorWidthMm, rearDoorHeightMm: dto.rearDoorHeightMm } } });
      return hubJson(updated);
    });
  }
}
