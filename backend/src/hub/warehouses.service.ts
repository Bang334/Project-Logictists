import { hubOrderWhere, isHubOrder } from '../orders/hub-order-mode';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Principal, assertCompanyPermission, assertPermission, grantAllows, hasCompanyPermission, hasPermission, isWarehouseGrant } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { packageTotals } from '../orders/package-measurements';
import { HubCommandService, hubJson } from './hub-command.service';
import { counterServiceConfirmedEvent } from './counter-order.dto';
import { hubExecutionTripFilter, requireWarehouse, warehouseFilter } from './hub-access';
import { CreateServiceRouteDto, CreateWarehouseDto, CreateWarehouseReceiptDto, HubCancelDto, HubPageDto, HubRouteQueryDto, HubTimestampDto, HubVehicleDoorDto, IntakeExtraDto, ReceiptPackageDto, UpdateServiceRouteDto, UpdateWarehouseDto, UpdateWarehouseReceiptDto, VehicleCheckInDto, WarehouseVehiclesQueryDto, WarehouseStopsQueryDto, WarehouseReceiptsQueryDto } from './hub.dto';
import { intakeHold, intakeJson, isSourceDamageReturn, readIntake, registerExtras, updateIntakeAfterReceipt } from './source-intake';
import { excludedSourcePackages, sourceDamageEvidence, sourceDamageQuotes } from './source-intake-damage';
import { ConfirmWarehousePaymentDto, HubVersionDto, WarehouseDestinationOrdersQueryDto, WarehouseFreightTariffDto, WarehouseInboundQueryDto, WarehouseInventoryQueryDto, WarehouseQueryDto, WarehouseReceivingDto } from './hub.dto';
import { calculateFreight, networkFreightPolicyId, readFreightSnapshot, referencedOperatingCost } from './freight-tariff';
import { hasOptionalTopLoadProtection, TOP_LOAD_PROTECTION_CHARGE } from '../orders/top-load-protection';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { assertHubPackingState, hubStopPlan } from './hub-packing';
import { recordHubIncidentEvidence } from './hub-incidents.service';
import { confirmedVehiclePresence, hubVehicleGeometry, vehicleWithoutReleasedHubTrip, warehouseArrivalData } from './hub-planning';
import { assertProvinceBranch } from './hub-geography';
import { activeHubTask, cancellationInstructions, executableHubStop, lockHubCancellation } from './hub-order-cancellation';
import { groupWarehouseVisits } from './warehouse-visits';
import { gpsWarehouseDepartureEnabled, recordWarehouseDepartureReady, warehouseDepartureReadyEvent } from './warehouse-departure';
import { getNextDayPlanningEpoch, getPlanningEpoch } from '../trips/service-day';
import { lockResourceProfile, nextProfileTimestamp } from '../vehicles/resource-profile';
import { activeDestinationPackage, collectableDestinationPackages, destinationCollectionEvent, destinationCollectionRules,
  finalDeliveryStop, isDestinationCollectionOrder } from './destination-collection';

const receiptInclude = {
  items: { orderBy: { id: 'asc' }, include: { package: { select: {
    id: true, orderId: true, packageCode: true, declaredLengthMm: true, declaredWidthMm: true,
    declaredHeightMm: true, declaredWeightG: true, order: { select: { orderNumber: true } },
  } } } },
  location: { select: { id: true, name: true } },
} satisfies Prisma.WarehouseReceiptInclude;
const sourceReturnAt = (locationId: string): Prisma.OrderEventWhereInput => ({
  eventType: 'CANCELLED', payload: { path: ['sourceReturnLocationId'], equals: locationId },
});
const confirmedSourceReceipt = (locationId: string): Prisma.WarehouseReceiptItemWhereInput => ({
  result: 'RECEIVED', condition: 'GOOD', receipt: { locationId, receiptType: 'FROM_SHIPPER', status: 'CONFIRMED' },
});
const destinationOrderSelect = {
  ...destinationCollectionRules, id: true, version: true, orderNumber: true, customerId: true, branchId: true,
  stops: { ...finalDeliveryStop, select: { locationId: true } },
} satisfies Prisma.OrderSelect;

function canConfirmDestinationCollection(user: Principal, warehouse: { id: string; managingBranchId: string | null }) {
  return user.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === warehouse.id &&
    grant.branchId === warehouse.managingBranchId && grantAllows(grant, 'warehouses.release'));
}

const receiptWithRecoveryInclude = { ...receiptInclude, tripStop: { select: {
  trip: { select: { approvedPlanVersion: true } },
  hubIncidents: { where: { returnApprovedPlanVersion: { not: null } }, select: { packageId: true, returnApprovedPlanVersion: true } },
} } } satisfies Prisma.WarehouseReceiptInclude;

function receiptWithRecovery({ tripStop, ...receipt }: Prisma.WarehouseReceiptGetPayload<{ include: typeof receiptWithRecoveryInclude }>) {
  return { ...receipt, recoveryPackageIds: receipt.status === 'DRAFT' && tripStop
    ? tripStop.hubIncidents.filter(i => i.returnApprovedPlanVersion === tripStop.trip.approvedPlanVersion).map(i => i.packageId) : [] };
}

const releasedTrip = { status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } satisfies Prisma.TripWhereInput;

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

// Keep older clients and stored profiles compatible with continuous warehouse service.
const warehouseHours = { workStartTime: '00:00', workEndTime: '24:00' };
const warehouseCalendar = { ...warehouseHours, operatingWindows: [{ start_sec: 0, end_sec: 86_400 }] };

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService, private readonly outbox: OutboxService) {}

  async list(user: Principal, page: WarehouseQueryDto) {
    const search = page.search?.trim().replace(/[\\%_]/g, '\\$&');
    const match = { contains: search, mode: 'insensitive' } as const;
    const where: Prisma.LocationWhereInput = {
      type: 'CENTRAL_WAREHOUSE',
      AND: [
        warehouseFilter(user, 'warehouses.read'),
        ...(page.branchId ? [{ managingBranchId: page.branchId }] : []),
        ...(search ? [{ OR: [{ name: match }, { address: match }] }] : []),
      ],
    };
    const [total, items] = await this.prisma.$transaction([this.prisma.location.count({ where }),
      this.prisma.location.findMany({ where, orderBy: [{ code: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, page: page.page, pageSize: page.pageSize, items: items.map(item => ({ ...item, ...warehouseCalendar })) };
  }
  async network(user: Principal, page: HubPageDto) {
    if (user.role !== 'CUSTOMER') assertPermission(user, 'warehouses.read');
    const where: Prisma.LocationWhereInput = { type: 'CENTRAL_WAREHOUSE', active: true, managingBranch: { active: true } };
    const [total, items] = await this.prisma.$transaction([this.prisma.location.count({ where }), this.prisma.location.findMany({ where,
      select: { id: true, code: true, name: true, address: true, provinceCode: true, latitude: true, longitude: true,
        managingBranchId: true, timezone: true, workStartTime: true, workEndTime: true, receivingFull: true }, orderBy: { code: 'asc' },
      skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items: items.map(item => ({ ...item, ...warehouseHours })), page: page.page, pageSize: page.pageSize };
  }
  async create(user: Principal, dto: CreateWarehouseDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_CREATE', key, dto, async (_tx, current) => { assertPermission(current, 'warehouses.manage', dto.branchId); }, async (tx, commandId, current) => {
      const { branch, provinceCode } = await assertProvinceBranch(tx, dto.provinceCode, dto.branchId);
      if (dto.workStartTime === dto.workEndTime) throw new BadRequestException('Giờ mở và đóng kho phải khác nhau.');
      const { branchId, ...fields } = dto;
      const location = await tx.location.create({ data: { ...fields, ...warehouseCalendar, provinceCode, managingBranchId: branchId, type: 'CENTRAL_WAREHOUSE', timezone: branch.timezone } });
      await tx.auditLog.create({ data: { entityType: 'Location', entityId: location.id, action: 'WAREHOUSE_CREATED', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, branchId } } });
      return hubJson(location);
    });
  }
  async receivingStatus(user: Principal, id: string) {
    const warehouse = await requireWarehouse(this.prisma, user, id, 'warehouses.read');
    return { full: warehouse.receivingFull, updatedAt: warehouse.updatedAt };
  }

  async setReceivingStatus(user: Principal, id: string, dto: WarehouseReceivingDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_RECEIVING_STATUS', key, { id, ...dto }, async (_tx, current) => {
      if (!current.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === id && grantAllows(grant, 'warehouses.receive'))) {
        throw new ForbiddenException('Chỉ nhân viên được cấp kho mới có quyền cập nhật tình trạng tiếp nhận.');
      }
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM locations WHERE id=${id} FOR UPDATE`;
      const warehouse = await requireWarehouse(tx, current, id, 'warehouses.receive');
      if (warehouse.updatedAt.getTime() !== Date.parse(dto.expectedUpdatedAt)) {
        throw new ConflictException({ code: 'WAREHOUSE_VERSION_CONFLICT', message: 'Kho đã thay đổi. Hãy kiểm tra lại tình trạng tiếp nhận trước khi xác nhận.' });
      }
      if (warehouse.receivingFull === dto.full) return hubJson({ full: dto.full, updatedAt: warehouse.updatedAt });

      const updatedAt = nextProfileTimestamp(warehouse.updatedAt);
      await tx.location.update({ where: { id }, data: { receivingFull: dto.full, updatedAt } });
      await tx.auditLog.create({ data: { entityType: 'Location', entityId: id, action: 'WAREHOUSE_UPDATED',
        actorUserId: current.id, performedBy: current.id,
        changeSummary: { commandId, receivingFull: dto.full, previousReceivingFull: warehouse.receivingFull } } });
      await this.outbox.enqueue({ aggregateType: 'Location', aggregateId: id, eventType: 'WAREHOUSE_UPDATED',
        payload: { locationIds: [id] } }, tx);
      return hubJson({ full: dto.full, updatedAt });
    });
  }

  private async lockWarehouseForEdit(tx: Prisma.TransactionClient, current: Principal, id: string, version: string) {
    await tx.$queryRaw`SELECT id FROM locations WHERE id=${id} FOR UPDATE`;
    const warehouse = await tx.location.findFirst({ where: { ...warehouseFilter(current, 'warehouses.manage'), id, type: 'CENTRAL_WAREHOUSE' } });
    if (!warehouse) throw new NotFoundException('Không tìm thấy kho trong phạm vi được cấp.');
    if (warehouse.updatedAt.getTime() !== new Date(version).getTime()) {
      throw new ConflictException({ code: 'WAREHOUSE_VERSION_CONFLICT', message: 'Kho đã thay đổi. Hãy tải lại danh sách kho.' });
    }
    return warehouse;
  }

  async update(user: Principal, id: string, { expectedUpdatedAt, ...dto }: UpdateWarehouseDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_UPDATE', key, { id, expectedUpdatedAt, ...dto },
      async (_tx, current) => { assertCompanyPermission(current, 'warehouses.manage'); }, async (tx, commandId, current) => {
        const warehouse = await this.lockWarehouseForEdit(tx, current, id, expectedUpdatedAt);
        if (dto.workStartTime === dto.workEndTime) throw new BadRequestException('Giờ mở và đóng kho phải khác nhau.');
        const profile = { ...dto, ...warehouseHours, name: dto.name.trim(), address: dto.address.trim() };
        const fields = (Object.keys(profile) as Array<keyof typeof profile>).filter(field => profile[field] !== warehouse[field]);
        if (!fields.length) return hubJson({ ...warehouse, ...warehouseCalendar });
        const updated = await tx.location.update({ where: { id }, data: { ...profile, ...warehouseCalendar, updatedAt: nextProfileTimestamp(warehouse.updatedAt) } });
        await tx.auditLog.create({ data: { entityType: 'Location', entityId: id, action: 'WAREHOUSE_UPDATED',
          actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, auditBranchIds: warehouse.managingBranchId ? [warehouse.managingBranchId] : [], fields } } });
        return hubJson(updated);
      });
  }

  async deactivate(user: Principal, id: string, { expectedUpdatedAt }: HubTimestampDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_DEACTIVATE', key, { id, expectedUpdatedAt },
      async (_tx, current) => { assertCompanyPermission(current, 'warehouses.manage'); }, async (tx, commandId, current) => {
        const warehouse = await this.lockWarehouseForEdit(tx, current, id, expectedUpdatedAt);
        if (!warehouse.active) return hubJson(warehouse);
        const [order, tripStop, cargo, draftReceipt] = await Promise.all([
          tx.order.findFirst({ where: { AND: [hubOrderWhere], status: { notIn: ['COMPLETED', 'CANCELLED'] },
            OR: [{ hubRelayLocationId: id }, { stops: { some: { locationId: id } } }] }, select: { id: true } }),
          tx.tripStop.findFirst({ where: { ...executableHubStop, locationId: id,
            trip: { status: { notIn: ['COMPLETED', 'CANCELLED'] } } }, select: { id: true } }),
          tx.package.findFirst({ where: { currentLocationId: id, status: { notIn: ['DELIVERED', 'CANCELLED'] } }, select: { id: true } }),
          tx.warehouseReceipt.findFirst({ where: { locationId: id, status: 'DRAFT' }, select: { id: true } }),
        ]);
        if (order || tripStop || cargo || draftReceipt) {
          throw new ConflictException({ code: 'WAREHOUSE_IN_USE', message: 'Kho còn đơn, chuyến, kiện hàng hoặc phiếu nháp cần xử lý.' });
        }
        const updated = await tx.location.update({ where: { id }, data: { active: false, updatedAt: nextProfileTimestamp(warehouse.updatedAt) } });
        await tx.auditLog.create({ data: { entityType: 'Location', entityId: id, action: 'WAREHOUSE_DEACTIVATED',
          actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, auditBranchIds: warehouse.managingBranchId ? [warehouse.managingBranchId] : [], active: false } } });
        return hubJson(updated);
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
  async setFreightTariff(user: Principal, id: string, dto: WarehouseFreightTariffDto, key?: string) {
    return this.commands.run(user, 'HUB_FREIGHT_TARIFF_SET', key, { id, ...dto }, async (_tx, current) => {
      assertCompanyPermission(current, 'warehouses.manage');
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM warehouse_service_routes WHERE id=${id} FOR UPDATE`;
      if (await tx.hubFreightPolicy.findUnique({ where: { id: networkFreightPolicyId }, select: { id: true } })) {
        throw new ConflictException('Mạng lưới đang dùng biểu cước chung.');
      }
      const route = await tx.warehouseServiceRoute.findUnique({ where: { id } });
      if (!route) throw new NotFoundException('Không tìm thấy tuyến phục vụ.');
      if (route.updatedAt.getTime() !== Date.parse(dto.expectedUpdatedAt)) throw new ConflictException('Tuyến đã thay đổi. Hãy tải lại.');
      const trip = await tx.trip.findUnique({ where: { tripNumber: dto.referenceTripNumber.trim().toUpperCase() },
        select: { id: true, status: true, tripNumber: true, approvedPlanVersion: true,
          stops: { where: { ...executableHubStop, stopType: { in: ['PICKUP', 'DELIVERY'] } }, select: { stopType: true, locationId: true } } } });
      if (!trip?.approvedPlanVersion || trip.status === 'CANCELLED' ||
          !trip.stops.some(stop => stop.stopType === 'PICKUP') || !trip.stops.some(stop => stop.stopType === 'DELIVERY') ||
          trip.stops.some(stop => stop.locationId !== (stop.stopType === 'PICKUP' ? route.sourceLocationId : route.destinationLocationId))) {
        throw new ConflictException('Chọn chuyến đã duyệt có toàn bộ điểm lấy và giao đúng cặp kho của tuyến.');
      }
      const estimate = await tx.tripCostEstimate.findUnique({ where: { tripId_planVersion: { tripId: trip.id, planVersion: trip.approvedPlanVersion } } });
      if (estimate?.source !== 'OPTIMIZER' || !estimate.approvedAt) throw new ConflictException('Chuyến mẫu chưa có dự toán từ bộ tối ưu đã duyệt.');
      const freightTariff = {
        routeId: id, referenceTripNumber: trip.tripNumber, referenceRevision: estimate.revision,
        operatingCostVnd: referencedOperatingCost(estimate.breakdown), referenceLoadKg: dto.referenceLoadKg,
        minimumVnd: dto.minimumVnd, volumetricKgPerM3: dto.volumetricKgPerM3,
      };
      const updated = await tx.warehouseServiceRoute.update({ where: { id },
        data: { freightTariff, updatedAt: nextProfileTimestamp(route.updatedAt) } });
      await tx.auditLog.create({ data: { entityType: 'WarehouseServiceRoute', entityId: id, action: 'HUB_FREIGHT_TARIFF_SET',
        actorUserId: current.id, performedBy: current.id, changeSummary: hubJson({ commandId, before: route.freightTariff, after: freightTariff }) } });
      return hubJson(updated);
    });
  }
  async inventory(user: Principal, id: string, page: WarehouseInventoryQueryDto) {
    await requireWarehouse(this.prisma, user, id, 'warehouses.read');
    const packageCode = page.packageCode?.trim().replace(/[\\%_]/g, '\\$&');
    const where: Prisma.PackageWhereInput = { currentLocationId: id,
      ...(packageCode ? { packageCode: { contains: packageCode, mode: 'insensitive' } } : {}) };
    const [total, items] = await this.prisma.$transaction([this.prisma.package.count({ where }), this.prisma.package.findMany({ where,
      select: { id: true, packageCode: true, orderId: true, status: true, version: true, lengthMm: true, widthMm: true, heightMm: true,
        weightG: true, currentLocationId: true, positionObservedAt: true,
        order: { select: { status: true, hubIntakeReview: true,
          events: { where: sourceReturnAt(id), take: 1, select: { id: true } } } } }, orderBy: { id: 'asc' }, skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items: hubJson(items.map(({ order, ...pkg }) => ({ ...pkg,
      intakeReturnPending: pkg.status === 'RETURN_HELD' && !!order && (
        (order.status === 'CANCELLED' && (order.events.length > 0 || readIntake(order.hubIntakeReview)?.state === 'CANCELLED')) ||
        isSourceDamageReturn(order.hubIntakeReview, id, pkg.id)
      ),
    }))), page: page.page, pageSize: page.pageSize };
  }
  private temporaryOrderAt(locationId: string): Prisma.OrderWhereInput {
    return {
      stops: { none: { locationId, type: { in: ['PICKUP', 'DELIVERY'] } } },
      packages: { some: { currentLocationId: locationId, status: { not: 'CANCELLED' } } },
    };
  }

  async destinationOrders(user: Principal, locationId: string, page: WarehouseDestinationOrdersQueryDto) {
    return this.prisma.$transaction(async tx => {
      const warehouse = await requireWarehouse(tx, user, locationId, 'warehouses.read');
      const orderNumber = page.orderNumber?.trim();
      const where: Prisma.OrderWhereInput = {
        AND: [hubOrderWhere],
        ...(page.view === 'temporary' ? this.temporaryOrderAt(locationId) :
          { status: { not: 'CANCELLED' as const }, stops: { some: { type: 'DELIVERY' as const, locationId } },
            events: { none: { eventType: destinationCollectionEvent } } }),
        ...(orderNumber ? { orderNumber: { equals: orderNumber, mode: 'insensitive' } } : {}),
      };
      const total = await tx.order.count({ where });
      const orders = await tx.order.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page.page - 1) * page.pageSize, take: page.pageSize,
        select: destinationOrderSelect });
      const custody = orders.length ? await tx.package.groupBy({ by: ['orderId'], where: {
        ...activeDestinationPackage, currentLocationId: locationId, orderId: { in: orders.map(order => order.id) },
      }, _count: { _all: true } }) : [];
      const byOrder = new Map(custody.map(row => [row.orderId, row._count._all]));
      const eligibleOrderIds = !page.view && canConfirmDestinationCollection(user, warehouse) ? orders
        .filter(order => byOrder.get(order.id) === order._count.packages && isDestinationCollectionOrder(order, locationId))
        .map(order => order.id) : [];
      const collectableCounts = new Map<string | null, number>();
      for (const pkg of await collectableDestinationPackages(tx, locationId, eligibleOrderIds)) {
        collectableCounts.set(pkg.orderId, (collectableCounts.get(pkg.orderId) ?? 0) + 1);
      }
      return { total, page: page.page, pageSize: page.pageSize, items: orders.map(order => ({
        orderNumber: order.orderNumber, expectedCount: order._count.packages, custodyCount: byOrder.get(order.id) ?? 0,
        ...(collectableCounts.get(order.id) === order._count.packages ? { collection: { orderId: order.id, version: order.version } } : {}),
      })) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async destinationOrder(user: Principal, locationId: string, orderNumber: string, view?: 'temporary') {
    return this.prisma.$transaction(async tx => {
      await requireWarehouse(tx, user, locationId, 'warehouses.read');
      const order = await tx.order.findFirst({ where: { AND: [hubOrderWhere], orderNumber: { equals: orderNumber.trim(), mode: 'insensitive' },
        ...(view === 'temporary' ? this.temporaryOrderAt(locationId) :
          { OR: [{ hubRelayLocationId: locationId }, { stops: { some: { locationId, type: { in: ['PICKUP', 'DELIVERY'] } } } }],
            events: { none: { eventType: destinationCollectionEvent, payload: { path: ['locationId'], equals: locationId } } } }) },
      select: { id: true, orderNumber: true, status: true, hubRelayLocationId: true, hubIntakeReview: true, serviceConfirmedAt: true,
        stops: { ...finalDeliveryStop, select: { locationId: true } } } });
      if (!order) throw new NotFoundException('Không tìm thấy đơn tại kho này.');
      if (!view && order.stops[0]?.locationId !== locationId) {
        return { orderNumber: order.orderNumber, role: order.hubRelayLocationId === locationId ? 'RELAY' : 'SOURCE' };
      }
      if (!view && order.status === 'CANCELLED') return { orderNumber: order.orderNumber, role: 'DESTINATION', state: 'CANCELLED', packages: [] };
      const expected = await tx.package.findMany({ where: { orderId: order.id, ...activeDestinationPackage }, orderBy: { packageCode: 'asc' },
        select: { id: true, packageCode: true, status: true, currentLocationId: true,
          _count: { select: { warehouseReceiptItems: { where: { receipt: { locationId, receiptType: 'FROM_TRIP', status: 'DRAFT' } } } } },
          warehouseReceiptItems: { where: { receipt: { locationId, receiptType: 'FROM_TRIP', status: 'CONFIRMED' } },
            orderBy: [{ receipt: { receivedAt: { sort: 'desc', nulls: 'last' } } }, { createdAt: 'desc' }, { id: 'desc' }], take: 1,
            select: { result: true, condition: true, receipt: { select: { receiptNumber: true } } } } } });
      const review = readIntake(order.hubIntakeReview);
      const packages = expected.map(pkg => {
        const receipt = pkg.warehouseReceiptItems[0];
        const result = receipt?.result ?? 'PENDING';
        const atWarehouse = pkg.currentLocationId === locationId;
        return { packageCode: pkg.packageCode, result, atWarehouse, damaged: receipt?.condition === 'DAMAGED',
          pendingReceipt: pkg._count.warehouseReceiptItems > 0,
          receiptNumber: receipt?.receipt.receiptNumber ?? null };
      });
      const receivedCount = packages.filter(pkg => pkg.result === 'RECEIVED' && pkg.atWarehouse).length;
      const custodyCount = packages.filter(pkg => pkg.atWarehouse).length;
      const pendingSource = !order.serviceConfirmedAt || (review && review.state !== 'ACCEPTED') ||
        expected.some(pkg => pkg.status === 'DRAFT');
      const state = pendingSource ? 'PENDING_SOURCE' : packages.length > 0 && receivedCount === packages.length ? 'COMPLETE' : 'INCOMPLETE';
      return { orderNumber: order.orderNumber, role: view === 'temporary' ? 'TEMPORARY' : 'DESTINATION',
        state, expectedCount: packages.length, receivedCount, custodyCount, packages };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async confirmDestinationCollection(user: Principal, locationId: string, orderId: string, dto: HubVersionDto, key?: string) {
    return this.commands.run(user, destinationCollectionEvent, key, { locationId, orderId, version: dto.version }, async (tx, current) => {
      const warehouse = await requireWarehouse(tx, current, locationId, 'warehouses.release');
      if (!canConfirmDestinationCollection(current, warehouse)) {
        throw new ForbiddenException('Chỉ nhân viên được cấp quyền bàn giao tại kho đích mới được xác nhận.');
      }
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id=${orderId} FOR UPDATE`;
      const order = await tx.order.findFirst({ where: { ...hubOrderWhere, id: orderId }, select: destinationOrderSelect });
      if (!order || order.stops[0]?.locationId !== locationId) throw new NotFoundException('Đơn không có kho đích là kho đang thao tác.');
      if (order.version !== dto.version || !isDestinationCollectionOrder(order, locationId) ||
          await tx.orderEvent.findFirst({ where: { orderId, eventType: destinationCollectionEvent }, select: { id: true } })) {
        throw new ConflictException('Đơn đã thay đổi hoặc đã được xác nhận khách lấy hàng. Vui lòng tải lại.');
      }
      // Match the receipt confirmation lock order so custody cannot change during handover.
      await tx.$queryRaw`SELECT id FROM packages WHERE "orderId"=${orderId} ORDER BY id FOR UPDATE`;
      const packages = await collectableDestinationPackages(tx, locationId, [orderId]);
      if (packages.length !== order._count.packages) throw new ConflictException('Chưa đủ kiện đã xác nhận thực nhận và còn tại kho đích.');
      const packageIds = packages.map(pkg => pkg.id);
      const collectedAt = new Date();
      await tx.package.updateMany({ where: { id: { in: packageIds } }, data: {
        currentLocationId: null, releasedAt: collectedAt, positionObservedAt: collectedAt, version: { increment: 1 },
      } });
      await tx.packageEvent.createMany({ data: packages.map(pkg => ({
        packageId: pkg.id, warehouseReceiptItemId: pkg.receiptItemId, locationId, actorUserId: current.id,
        eventType: 'COLLECTED', occurredAt: collectedAt, metadata: { commandId, destinationCollection: true },
      })) });
      const updated = await tx.order.update({ where: { id: orderId }, data: { version: { increment: 1 } } });
      await tx.orderEvent.create({ data: { orderId, actorUserId: current.id, commandId, eventType: destinationCollectionEvent,
        toStatus: order.status, occurredAt: collectedAt, payload: { locationId, packageIds, auditBranchIds: [order.branchId] } } });
      await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: updated.version,
        eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
      return hubJson({ id: orderId, version: updated.version, collectedAt });
    });
  }

  async cancelSourceIntake(user: Principal, locationId: string, orderId: string, dto: HubCancelDto, key?: string) {
    return this.commands.run(user, 'HUB_WAREHOUSE_INTAKE_CANCEL', key, { locationId, orderId, ...dto },
      (tx, current) => this.requireIntakeOperator(tx, current, locationId), async (tx, commandId, current) => {
        const where = { ...hubOrderWhere, id: orderId, stops: { some: { type: 'PICKUP', locationId } } } satisfies Prisma.OrderWhereInput;
        if (!await tx.order.findFirst({ where, select: { id: true } })) {
          throw new NotFoundException({ code: 'HUB_ORDER_NOT_FOUND', message: 'Đơn không thuộc kho nguồn này.' });
        }
        const tripIds = await lockHubCancellation(tx, orderId);
        const order = await tx.order.findFirst({ where });
        if (!order) throw new NotFoundException({ code: 'HUB_ORDER_NOT_FOUND', message: 'Đơn không còn thuộc kho nguồn này.' });
        if (order.version !== dto.version) {
          throw new ConflictException({ code: 'ORDER_VERSION_CONFLICT', message: 'Đơn đã thay đổi. Hãy tải lại.' });
        }
        if (tripIds.length || order.hubPaidAt || order.hubCancelReason || order.status !== 'CONFIRMED' ||
          order.reviewStatus !== 'APPROVED' || !order.serviceConfirmedAt) {
          throw new ConflictException({ code: 'HUB_INTAKE_CANCEL_UNAVAILABLE', message: 'Đơn đã thay đổi, đã thu tiền hoặc đã được phân chuyến.' });
        }
        if (order.hubIntakeReview !== null || order.packageDataStatus !== 'COMPLETE' ||
          this.finalIntakeAmount(order.hubFinalAmountVnd, order.hubIntakeReview, order.totalAmount) === null) {
          throw new ConflictException({ code: 'HUB_INTAKE_CANCEL_UNAVAILABLE', message: 'Đơn chưa có cước cuối hợp lệ hoặc đã được xử lý.' });
        }
        const packages = await tx.package.findMany({ where: { orderId }, select: { id: true, currentLocationId: true, currentTripId: true,
          status: true, orderItemId: true, cargoKind: true,
          warehouseReceiptItems: { where: confirmedSourceReceipt(locationId), take: 1, select: { id: true } },
        } });
        if (!packages.length || packages.some(pkg => pkg.status !== 'READY' || pkg.currentLocationId !== locationId || pkg.currentTripId ||
          !pkg.orderItemId || pkg.cargoKind === 'FROZEN' || !pkg.warehouseReceiptItems.length)) {
          throw new ConflictException({ code: 'HUB_INTAKE_CANCEL_UNAVAILABLE', message: 'Cần đối soát kiện thực nhận tại kho trước khi hủy.' });
        }
        const heldPackages = packages.filter(pkg => pkg.currentLocationId === locationId).map(pkg => pkg.id);
        await tx.package.updateMany({ where: { id: { in: heldPackages } }, data: { status: 'RETURN_HELD', version: { increment: 1 } } });
        const updated = await tx.order.update({ where: { id: orderId }, data: { status: 'CANCELLED', version: { increment: 1 } } });
        const reason = dto.reason.trim();
        await tx.orderEvent.create({ data: { orderId, commandId, actorUserId: current.id, eventType: 'CANCELLED',
          fromStatus: order.status, toStatus: updated.status, payload: { reason, sourceReturnLocationId: locationId,
            auditBranchIds: [order.branchId] } } });
        await tx.auditLog.create({ data: { entityType: 'Order', entityId: orderId, action: 'HUB_ORDER_CANCELLED', actorUserId: current.id,
          performedBy: current.id, changeSummary: { commandId, reason, branchId: order.branchId, locationId } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: updated.version,
          eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
        return { id: orderId, version: updated.version, status: updated.status, pendingPackageCount: heldPackages.length };
      });
  }
  async returnIntakePackage(user: Principal, locationId: string, packageId: string, dto: HubCancelDto, key?: string) {
    return this.commands.run(user, 'WAREHOUSE_INTAKE_RETURN', key, { locationId, packageId, ...dto },
      async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive'); },
      async (tx, commandId, current) => {
        const ref = await tx.package.findFirst({ where: { id: packageId, currentLocationId: locationId }, select: { orderId: true } });
        if (!ref?.orderId) throw new NotFoundException('Không tìm thấy kiện tại kho.');
        await tx.$queryRaw`SELECT id FROM orders WHERE id=${ref.orderId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM packages WHERE id=${packageId} FOR UPDATE`;
        const pkg = await tx.package.findUniqueOrThrow({ where: { id: packageId }, include: { order: { include: {
          events: { where: sourceReturnAt(locationId), take: 1, select: { id: true } },
        } } } });
        const orderReturn = pkg.order?.status === 'CANCELLED' &&
          (pkg.order.events.length || readIntake(pkg.order.hubIntakeReview)?.state === 'CANCELLED');
        if (pkg.currentLocationId !== locationId || pkg.currentTripId || pkg.version !== dto.version || pkg.status !== 'RETURN_HELD' ||
            !pkg.order || (!orderReturn && !isSourceDamageReturn(pkg.order.hubIntakeReview, locationId, pkg.id))) {
          throw new ConflictException('Kiện không còn chờ trả hoặc dữ liệu đã thay đổi.');
        }
        const now = new Date();
        await tx.package.update({ where: { id: packageId }, data: { status: 'CANCELLED', currentLocationId: null,
          positionObservedAt: now, version: { increment: 1 } } });
        await tx.packageEvent.create({ data: { packageId, locationId, actorUserId: current.id,
          eventType: 'RETURNED', occurredAt: now, metadata: { commandId, recipientName: dto.reason.trim(), sourceIntake: true } } });
        const order = await tx.order.update({ where: { id: pkg.order.id }, data: { version: { increment: 1 } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: order.id, aggregateVersion: order.version,
          eventType: 'HUB_ORDER_UPDATED', payload: { orderId: order.id, customerId: order.customerId, locationIds: [locationId] } }, tx);
        return { id: packageId, version: dto.version + 1 };
      });
  }
  async inbound(user: Principal, locationId: string, page: WarehouseInboundQueryDto) {
    const canConfirmPayment = page.view === 'handoff' && user.grants.some(grant =>
      isWarehouseGrant(grant) && grant.locationId === locationId && grantAllows(grant, 'warehouses.receive'));
    await requireWarehouse(this.prisma, user, locationId, canConfirmPayment ? 'warehouses.receive' : 'warehouses.read');
    const uncountedPackages: Prisma.PackageWhereInput = {
      status: 'DRAFT', currentTripId: null, currentLocationId: null,
      warehouseReceiptItems: { none: { receipt: { locationId, receiptType: 'FROM_SHIPPER', status: 'DRAFT' } } },
    };
    const awaitingCount: Prisma.OrderWhereInput = {
      OR: [{ hubIntakeReview: { equals: Prisma.DbNull } }, { hubIntakeReview: { path: ['state'], equals: 'AWAITING_SUPPLEMENT' } }],
      packages: { some: uncountedPackages },
    };
    const draftReceipt = { warehouseReceiptItems: { some: {
      receipt: { locationId, receiptType: 'FROM_SHIPPER', status: 'DRAFT' },
    } } } satisfies Prisma.PackageWhereInput;
    const invalidCargo: Prisma.PackageWhereInput = {
      NOT: excludedSourcePackages,
      OR: [{ status: { not: 'READY' } }, { currentLocationId: null }, { currentLocationId: { not: locationId } },
        { currentTripId: { not: null } }, { cargoKind: 'FROZEN' }, { warehouseReceiptItems: { none: confirmedSourceReceipt(locationId) } }],
    };
    const awaitingFollowUp: Prisma.OrderWhereInput = {
      ...hubOrderWhere, hubPaidAt: null, hubCancelReason: null,
      AND: [
        { OR: [{ hubEstimatedAmountVnd: { not: null } }, { hubFinalAmountVnd: { gt: 0 } },
          { AND: [{ NOT: { hubIntakeReview: { equals: Prisma.DbNull } } }, { NOT: { hubIntakeReview: { path: ['state'], equals: 'ACCEPTED' } } }] }] },
        { packages: { some: { warehouseReceiptItems: { some: {
          receipt: { locationId, receiptType: 'FROM_SHIPPER', status: 'CONFIRMED' },
        } } } } },
      ],
    };
    const orderNumber = page.orderNumber?.trim().replace(/[\\%_]/g, '\\$&');
    const damageEvidence = sourceDamageEvidence(locationId);
    const awaitingDamageDecision: Prisma.OrderWhereInput = {
      ...hubOrderWhere, hubPaidAt: null, hubCancelReason: null, packages: { some: damageEvidence },
    };
    const where: Prisma.OrderWhereInput = { status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null },
      ...(orderNumber ? { orderNumber: { contains: orderNumber, mode: 'insensitive' } } : {}),
      stops: { some: { type: 'PICKUP', locationId } }, OR: canConfirmPayment
        ? [awaitingCount, { packages: { some: draftReceipt } }, awaitingFollowUp, awaitingDamageDecision] : [awaitingCount] };
    const [total, items] = await this.prisma.$transaction([this.prisma.order.count({ where }), this.prisma.order.findMany({ where,
      orderBy: [{ orderedAt: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
      select: { id: true, orderNumber: true, version: true, hubIntakeReview: true, customer: { select: { name: true } },
        events: canConfirmPayment ? { where: { eventType: counterServiceConfirmedEvent }, take: 1, select: { id: true } } : false,
        hubFinalAmountVnd: canConfirmPayment, totalAmount: canConfirmPayment, hubPaidAt: canConfirmPayment,
        hubCancelReason: canConfirmPayment,
        StopTask: canConfirmPayment ? { where: { ...activeHubTask,
          tripStop: { trip: { status: { in: ['DRAFT', 'PLANNED', 'DISPATCHED', 'IN_PROGRESS'] } } } }, take: 1, select: { id: true } } : false,
        packageDataStatus: canConfirmPayment, _count: canConfirmPayment ? {
          select: { packages: { where: invalidCargo } },
        } : false,
        stops: { where: { OR: [{ type: 'PICKUP', locationId }, { type: 'DELIVERY' }] }, orderBy: { sequence: 'asc' },
          select: { type: true, contactName: true, location: { select: { name: true } } } },
        packages: { where: uncountedPackages, orderBy: { packageCode: 'asc' },
          select: { id: true, packageCode: true, declaredLengthMm: true, declaredWidthMm: true, declaredHeightMm: true, declaredWeightG: true } } } })]);
    // Read the entire draft so a row cannot silently confirm another order's packages.
    const drafts = canConfirmPayment && items.length ? await this.prisma.warehouseReceipt.findMany({
      where: { locationId, receiptType: 'FROM_SHIPPER', status: 'DRAFT',
        items: { some: { package: { orderId: { in: items.map(o => o.id) } } } } },
      select: { id: true, version: true, receiptNumber: true,
        items: { select: { result: true, package: { select: { orderId: true } } } } },
      orderBy: { receiptNumber: 'asc' },
    }) : [];
    const byOrder = new Map<string, { id: string; version: number; receiptNumber: string; count: number; pending: boolean; shared: boolean }[]>();
    for (const { items: lines, ...draft } of drafts) {
      const ids = new Set(lines.map(line => line.package.orderId));
      for (const id of ids) {
        if (!id) continue;
        const list = byOrder.get(id) ?? [];
        list.push({ ...draft, count: lines.length, pending: lines.some(line => line.result === 'PENDING'), shared: ids.size !== 1 });
        byOrder.set(id, list);
      }
    }
    const damageQuotes = await sourceDamageQuotes(this.prisma,
      canConfirmPayment ? items.filter(o => !o.StopTask?.length).map(o => o.id) : []);
    return {
      total,
      items: hubJson(items.map(({ stops, events, hubIntakeReview, hubFinalAmountVnd, totalAmount, hubPaidAt, hubCancelReason, StopTask, packageDataStatus, _count, ...order }) => {
        const review = readIntake(hubIntakeReview);
        const state = review?.state;
        const draftReceipts = byOrder.get(order.id);
        const damage = damageQuotes.get(order.id);
        const amountVnd = canConfirmPayment && !draftReceipts && !hubPaidAt && !hubCancelReason && packageDataStatus === 'COMPLETE'
          && _count?.packages === 0 && (!state || state === 'ACCEPTED') && !order.packages.length
          ? this.finalIntakeAmount(hubFinalAmountVnd, hubIntakeReview, totalAmount) : null;
        const step = damage ? 'DAMAGE_REVIEW'
          : state && state !== 'ACCEPTED' && state !== 'CANCELLED' ? state
          : !state && order.packages.length ? 'COUNT'
          : amountVnd !== null ? 'PAY' : 'WAIT_FINAL';
        return {
          ...order,
          packages: !state || state === 'AWAITING_SUPPLEMENT' ? order.packages : [],
          ...(canConfirmPayment ? { handoffStep: step } : {}),
          ...(draftReceipts ? { draftReceipts } : {}),
          ...(amountVnd !== null ? { payment: { version: order.version, amountVnd } } : {}),
          ...(amountVnd !== null && !state && !StopTask?.length ? { canCancelAtWarehouse: true } : {}),
          ...(events?.length && !draftReceipts && !hubPaidAt && !hubCancelReason && !StopTask?.length &&
            ((review && state !== 'ACCEPTED' && state !== 'CANCELLED') || damage)
            ? { counterIntake: {
              version: order.version, amountVnd: review?.amountVnd ?? null,
              canAccept: !damage && !!review && !review.missingPackageIds.length && review.amountVnd !== null &&
                ['AWAITING_CUSTOMER', 'AWAITING_FINAL_CUSTOMER'].includes(review.state),
              canSupplement: !!review && !!review.missingPackageIds.length && !review.extraPackageIds.length &&
                ['AWAITING_CUSTOMER', 'AWAITING_QUOTE'].includes(review.state),
              canCancel: !!damage || !!review && (['AWAITING_CUSTOMER', 'AWAITING_FINAL_CUSTOMER', 'AWAITING_SUPPLEMENT', 'AWAITING_FINAL_QUOTE'].includes(review.state) ||
                review.state === 'AWAITING_QUOTE' && !!review.missingPackageIds.length),
            } } : {}),
          ...(damage ? { damageReview: { version: damage.version, packages: damage.damaged, shippableCount: damage.goodIds.length,
            missingCount: damage.missingIds.length, amountVnd: damage.amountVnd } } : {}),
          intakeSupplement: state === 'AWAITING_SUPPLEMENT',
          declaredSenderName: stops.find(stop => stop.type === 'PICKUP')?.contactName ?? null,
          destinationWarehouseName: stops.find(stop => stop.type === 'DELIVERY')?.location?.name ?? null,
        };
      })),
      page: page.page,
      pageSize: page.pageSize,
    };
  }
  private finalIntakeAmount(amount: number | null, intake: Prisma.JsonValue, total: Prisma.Decimal) {
    const review = readIntake(intake);
    const finalAmount = amount ?? (review?.state === 'ACCEPTED' ? review.amountVnd : null);
    return finalAmount != null && finalAmount > 0 && total.equals(finalAmount) ? finalAmount : null;
  }
  private async requireIntakeOperator(tx: Prisma.TransactionClient, user: Principal, locationId: string) {
    if (!user.grants.some(grant => isWarehouseGrant(grant) && grant.locationId === locationId && grantAllows(grant, 'warehouses.receive'))) {
      throw new ForbiddenException('Chỉ nhân viên được cấp quyền tại kho mới được xử lý bàn giao và thanh toán.');
    }
    await requireWarehouse(tx, user, locationId, 'warehouses.receive');
  }

  async intakeBills(user: Principal, locationId: string, page: HubPageDto) {
    await this.requireIntakeOperator(this.prisma, user, locationId);
    const where: Prisma.OrderWhereInput = { ...hubOrderWhere,
      stops: { some: { type: 'PICKUP', locationId } },
      OR: [{ hubPaidAt: { not: null } }, { status: 'CONFIRMED', reviewStatus: 'APPROVED', serviceConfirmedAt: { not: null }, packages: { some: {
        warehouseReceiptItems: { some: { receipt: { locationId, receiptType: 'FROM_SHIPPER', status: 'CONFIRMED' } } },
      } } }] };
    const [total, orders] = await this.prisma.$transaction([this.prisma.order.count({ where }),
      this.prisma.order.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
        select: { id: true, orderNumber: true, version: true, hubPaidAt: true, hubPaidAmountVnd: true, hubIntakeReview: true, hubFinalAmountVnd: true, totalAmount: true } })]);
    return { total, page: page.page, pageSize: page.pageSize, items: orders.map(order => {
      const review = readIntake(order.hubIntakeReview);
      const amountVnd = order.hubPaidAmountVnd ?? this.finalIntakeAmount(order.hubFinalAmountVnd, order.hubIntakeReview, order.totalAmount);
      return { id: order.id, orderNumber: order.orderNumber, version: order.version, amountVnd,
        paidAt: order.hubPaidAt, waitingForDiscrepancy: review != null && review.state !== 'ACCEPTED' };
    }) };
  }

  async intakeInvoices(user: Principal, locationId: string, page: HubPageDto) {
    await this.requireIntakeOperator(this.prisma, user, locationId);
    const refusedHere: Prisma.OrderEventWhereInput = {
      AND: [sourceReturnAt(locationId), { payload: { path: ['severelyDamagedPackageId'], equals: Prisma.DbNull } },
        { payload: { path: ['sourceDamageCancellation'], equals: Prisma.DbNull } }],
    };
    const where: Prisma.OrderWhereInput = { ...hubOrderWhere, stops: { some: { type: 'PICKUP', locationId } },
      OR: [{ hubPaidAt: { not: null } }, { status: 'CANCELLED', events: { some: refusedHere } }] };
    const [total, orders] = await this.prisma.$transaction([this.prisma.order.count({ where }),
      this.prisma.order.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
        select: { id: true, orderNumber: true, customer: { select: { name: true } }, hubPaidAt: true, hubPaidAmountVnd: true,
          hubPaidByUser: { select: { fullName: true } }, hubFinalAmountVnd: true, totalAmount: true, hubIntakeReview: true,
          events: { where: refusedHere, orderBy: { occurredAt: 'desc' }, take: 1,
            select: { occurredAt: true, payload: true, actorUser: { select: { fullName: true } } } },
        } })]);
    return { total, page: page.page, pageSize: page.pageSize, items: orders.map(order => {
      const refusal = order.events[0];
      const payload = refusal?.payload;
      const reason = payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.reason === 'string' ? payload.reason : null;
      return { id: order.id, orderNumber: order.orderNumber, customerName: order.customer.name,
        amountVnd: order.hubPaidAt ? order.hubPaidAmountVnd : this.finalIntakeAmount(order.hubFinalAmountVnd, order.hubIntakeReview, order.totalAmount),
        paidAt: order.hubPaidAt, refusedAt: refusal?.occurredAt ?? null, refusalReason: reason,
        operatorName: order.hubPaidAt ? order.hubPaidByUser?.fullName ?? null : refusal?.actorUser?.fullName ?? null };
    }) };
  }

  async confirmPayment(user: Principal, locationId: string, orderId: string, dto: ConfirmWarehousePaymentDto, key?: string) {
    return this.commands.run(user, 'HUB_WAREHOUSE_PAYMENT', key, { locationId, orderId, ...dto },
      (tx, current) => this.requireIntakeOperator(tx, current, locationId), async (tx, commandId, current) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id=${orderId} FOR UPDATE`;
        const order = await tx.order.findFirst({ where: { ...hubOrderWhere, id: orderId,
          stops: { some: { type: 'PICKUP', locationId } } } });
        if (!order) throw new NotFoundException('Đơn không thuộc kho nguồn hoặc không có yêu cầu thanh toán tại kho.');
        if (order.hubPaidAt) {
          if (order.hubPaidAmountVnd !== dto.amountVnd) throw new ConflictException('Đơn đã có khoản thu với số tiền khác.');
          return hubJson({ id: order.id, version: order.version, amountVnd: order.hubPaidAmountVnd, paidAt: order.hubPaidAt });
        }
        if (order.version !== dto.version || order.status !== 'CONFIRMED' || order.reviewStatus !== 'APPROVED' || !order.serviceConfirmedAt ||
          order.packageDataStatus !== 'COMPLETE' || order.hubCancelReason) {
          throw new ConflictException('Đơn đã thay đổi hoặc chưa đủ điều kiện thu tiền.');
        }
        const review = readIntake(order.hubIntakeReview);
        const finalAmount = this.finalIntakeAmount(order.hubFinalAmountVnd, order.hubIntakeReview, order.totalAmount);
        if ((review && review.state !== 'ACCEPTED') || finalAmount !== dto.amountVnd) {
          throw new ConflictException('Đơn chưa có bill cuối đã chốt hoặc số tiền đã thay đổi.');
        }
        const packages = await tx.package.findMany({ where: { orderId, NOT: excludedSourcePackages },
          select: { status: true, currentLocationId: true, currentTripId: true, cargoKind: true,
            warehouseReceiptItems: { where: confirmedSourceReceipt(locationId), take: 1, select: { id: true } } } });
        if (!packages.length || packages.some(pkg => pkg.status !== 'READY' || pkg.currentLocationId !== locationId || pkg.currentTripId ||
          pkg.cargoKind === 'FROZEN' || !pkg.warehouseReceiptItems.length)) {
          throw new ConflictException('Chưa đủ kiện hợp lệ đã thực nhận tại kho nguồn.');
        }
        const paidAt = new Date();
        const updated = await tx.order.update({ where: { id: orderId }, data: { hubPaidAt: paidAt, hubPaidByUserId: current.id,
          hubPaidAmountVnd: dto.amountVnd, version: { increment: 1 } } });
        await tx.orderEvent.create({ data: { orderId, commandId, actorUserId: current.id, eventType: 'HUB_WAREHOUSE_PAYMENT_CONFIRMED',
          toStatus: order.status, payload: { amountVnd: dto.amountVnd, locationId, auditBranchIds: [order.branchId] } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: updated.version,
          eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
        return hubJson({ id: orderId, version: updated.version, amountVnd: dto.amountVnd, paidAt });
      });
  }
  async vehicles(user: Principal, locationId: string, page: WarehouseVehiclesQueryDto) {
    const overview = page.view === 'parking-overview';
    const location = overview ? await this.requireParkingOperator(this.prisma, user, locationId)
      : await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const parkedHere = { warehousePresenceLocationId: locationId, currentLatitude: location.latitude, currentLongitude: location.longitude };
    if (page.view === 'parked' || overview) {
      const parked = { ...parkedHere, warehousePresentSince: { not: null } } satisfies Prisma.VehicleWhereInput;
      const left = overview ? await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT v.id FROM vehicles v
        WHERE v."homeDepotLocationId" = ${locationId} AND v."warehousePresenceLocationId" IS NULL
          AND EXISTS (
            SELECT 1 FROM audit_logs a
            WHERE a."entityType" = 'Vehicle' AND a."entityId" = v.id AND a.action = 'WAREHOUSE_CHECK_OUT'
              AND (v."lastLocationAt" IS NULL OR
                COALESCE((a."changeSummary"->>'departedAt')::timestamptz, a.timestamp) >= v."lastLocationAt")
          )
      ` : [];
      const where: Prisma.VehicleWhereInput = { status: { not: 'ON_TRIP' }, ...vehicleWithoutReleasedHubTrip,
        ...(overview ? { OR: [parked, {
          homeDepotLocationId: locationId, homeBranchId: location.managingBranchId ?? undefined,
          warehousePresenceLocationId: null, id: { notIn: left.map(vehicle => vehicle.id) }, status: { not: 'DECOMMISSIONED' },
        }] } : parked),
      };
      const orderBy: Prisma.VehicleOrderByWithRelationInput[] = overview
        ? [{ warehousePresentSince: { sort: 'desc', nulls: 'last' } }, { plateNumber: 'asc' }, { id: 'asc' }]
        : [{ plateNumber: 'asc' }, { id: 'asc' }];
      const [total, vehicles] = await this.prisma.$transaction([this.prisma.vehicle.count({ where }), this.prisma.vehicle.findMany({ where,
        select: { id: true, plateNumber: true, updatedAt: true, status: true, warehousePresentSince: true,
          currentLatitude: overview, currentLongitude: overview, lastLocationAt: overview },
        orderBy, skip: (page.page - 1) * page.pageSize, take: page.pageSize,
      })]);
      const confirmed = vehicles.filter(vehicle => vehicle.warehousePresentSince !== null);
      const arrivals = confirmed.length ? await this.prisma.tripStop.findMany({
        where: { locationId, trip: { vehicleId: { in: confirmed.map(vehicle => vehicle.id) } },
          actualArrivalTime: { in: confirmed.flatMap(vehicle => vehicle.warehousePresentSince ?? []) } },
        select: { actualArrivalTime: true, trip: { select: { vehicleId: true } } },
      }) : [];
      const tripArrivals = new Set(arrivals.map(stop => `${stop.trip.vehicleId}:${stop.actualArrivalTime?.getTime()}`));
      return { total, page: page.page, pageSize: page.pageSize, items: vehicles.map(vehicle => {
        const { id, plateNumber, updatedAt, status, warehousePresentSince } = vehicle;
        if (warehousePresentSince) {
          const source = tripArrivals.has(`${id}:${warehousePresentSince.getTime()}`) ? 'TRIP' : 'WAREHOUSE';
          return { id, plateNumber, updatedAt, status, warehousePresentSince, source };
        }
        const matchesStoredPosition = vehicle.currentLatitude === location.latitude && vehicle.currentLongitude === location.longitude;
        return { id, plateNumber, updatedAt, status, warehousePresentSince,
          source: matchesStoredPosition ? 'LAST_POSITION' : 'REGISTERED_DEPOT',
          lastLocationAt: matchesStoredPosition ? vehicle.lastLocationAt : null };
      }) };
    }
    const roster = page.view === 'roster';
    const canReconcile = roster && !!location.managingBranchId && hasPermission(user, 'trips.plan', location.managingBranchId);
    const where: Prisma.VehicleWhereInput = roster ? { OR: [
      { homeDepotLocationId: locationId },
      { ...parkedHere, status: 'AVAILABLE', ...vehicleWithoutReleasedHubTrip },
    ] } : { status: 'AVAILABLE', ...vehicleWithoutReleasedHubTrip, OR: [
      { homeDepotLocationId: locationId, warehousePresenceLocationId: null },
      parkedHere,
      { homeDepotLocationId: locationId, warehousePresenceLocationId: locationId },
    ] };
    const [total, items] = await this.prisma.$transaction([this.prisma.vehicle.count({ where }), this.prisma.vehicle.findMany({ where,
      orderBy: [{ plateNumber: 'asc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize,
      select: { id: true, plateNumber: true, updatedAt: true, status: true,
        warehousePresenceLocationId: true, warehousePresentSince: true, currentLatitude: true, currentLongitude: true,
        homeDepotLocationId: roster, homeBranchId: roster,
        trips: roster ? { where: releasedTrip, take: 1, select: { id: true } } : false,
      } })]);
    return { total, items: items.map(vehicle => {
      const warehousePresentSince = confirmedVehiclePresence(vehicle, { ...location, locationId });
      const confirmedElsewhere = !!vehicle.warehousePresenceLocationId && vehicle.warehousePresenceLocationId !== locationId;
      const hasReleasedTrip = !!vehicle.trips?.length;
      const homeDepot = vehicle.homeDepotLocationId === locationId;
      const canRecordPresence = vehicle.status === 'AVAILABLE' && !hasReleasedTrip;
      return { id: vehicle.id, plateNumber: vehicle.plateNumber, updatedAt: vehicle.updatedAt, status: vehicle.status, warehousePresentSince,
        ...(roster ? { homeDepot, confirmedElsewhere, hasReleasedTrip,
          canCheckIn: canReconcile && canRecordPresence && homeDepot && vehicle.homeBranchId === location.managingBranchId &&
            !warehousePresentSince && !confirmedElsewhere,
          canCheckOut: canReconcile && vehicle.status !== 'ON_TRIP' && !hasReleasedTrip && !!warehousePresentSince } : {}),
      };
    }), page: page.page, pageSize: page.pageSize };
  }
  private async requireParkingOperator(tx: Prisma.TransactionClient, user: Principal, locationId: string) {
    return requireWarehouse(tx, user, locationId, 'trips.plan');
  }
  async lookupVehicle(user: Principal, locationId: string, plateNumber: string) {
    const location = await this.requireParkingOperator(this.prisma, user, locationId);
    const [match] = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM vehicles
      WHERE regexp_replace(upper("plateNumber"), '[[:space:].-]', '', 'g') = regexp_replace(upper(${plateNumber}), '[[:space:].-]', '', 'g')
    `;
    if (!match) return { state: 'NOT_FOUND' };
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: match.id },
      select: { id: true, plateNumber: true, updatedAt: true, status: true, homeBranchId: true, homeDepotLocationId: true,
        warehousePresenceLocationId: true, warehousePresentSince: true, currentLatitude: true, currentLongitude: true,
        trips: { where: releasedTrip, take: 1, select: { id: true } },
      } });
    if (!vehicle) return { state: 'NOT_FOUND' };
    if (vehicle.status === 'ON_TRIP' || vehicle.trips.length) return { state: 'TRIP' };
    if (vehicle.warehousePresenceLocationId && vehicle.warehousePresenceLocationId !== locationId) return { state: 'OTHER_WAREHOUSE' };
    if (confirmedVehiclePresence(vehicle, { ...location, locationId })) return { state: 'PARKED' };
    if (vehicle.homeDepotLocationId !== locationId || vehicle.homeBranchId !== location.managingBranchId) return { state: 'OUTSIDE_HOME_DEPOT' };
    if (vehicle.status !== 'AVAILABLE') return { state: 'UNAVAILABLE' };
    return { state: 'CHECK_IN', vehicle: { id: vehicle.id, plateNumber: vehicle.plateNumber, updatedAt: vehicle.updatedAt } };
  }
  async receipts(user: Principal, locationId: string, page: WarehouseReceiptsQueryDto) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const receiptNumber = page.receiptNumber?.trim().replace(/[\\%_]/g, '\\$&');
    const orderItems = page.orderId ? { package: { orderId: page.orderId } } : undefined;
    const where: Prisma.WarehouseReceiptWhereInput = {
      locationId,
      ...(receiptNumber ? { receiptNumber: { contains: receiptNumber, mode: 'insensitive' } } : {}),
      ...(orderItems ? { status: 'CONFIRMED', items: { some: orderItems } } : {}),
    };
    const [total, items] = await this.prisma.$transaction([this.prisma.warehouseReceipt.count({ where }), this.prisma.warehouseReceipt.findMany({ where,
      include: orderItems ? { ...receiptWithRecoveryInclude, items: { ...receiptInclude.items, where: orderItems } } : receiptWithRecoveryInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items: hubJson(items.map(receiptWithRecovery)), page: page.page, pageSize: page.pageSize };
  }
  async stops(user: Principal, locationId: string, page: WarehouseStopsQueryDto) {
    const warehouse = await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const today = page.view === 'today';
    const now = new Date();
    const day = today ? { gte: getPlanningEpoch([], warehouse.timezone, now), lt: getNextDayPlanningEpoch([], warehouse.timezone, now) } : null;
    const packageCode = page.packageCode?.trim();
    const where: Prisma.TripStopWhereInput = {
      ...executableHubStop, locationId, trip: { ...hubExecutionTripFilter, status: { in: day || packageCode
        ? ['PLANNED', 'DISPATCHED', 'IN_PROGRESS', 'COMPLETED'] : ['PLANNED', 'DISPATCHED', 'IN_PROGRESS'] } },
      ...(day ? { OR: [
        { plannedArrivalTime: day }, { actualArrivalTime: day }, { actualDepartureTime: day },
        { plannedArrivalTime: null, stopType: 'DEPOT_START', trip: { plannedStartTime: day } },
        { plannedArrivalTime: null, stopType: 'DEPOT_END', trip: { plannedEndTime: day } },
      ] } : {}),
    };
    const packageMatch = packageCode ? { packageCode: { equals: packageCode, mode: 'insensitive' as const } } : undefined;
    const matchingStops: Prisma.TripStopWhereInput = packageMatch ? { ...where, tasks: { some: {
      ...activeHubTask, action: 'UNLOAD', OR: [{ package: packageMatch }, { allocation: { package: packageMatch } }],
    } } } : where;
    const pagination = { skip: (page.page - 1) * page.pageSize, take: page.pageSize };
    const include = { trip: { select: { id: true, tripNumber: true, status: true, version: true, approvedPlanVersion: true, hubRelayLeg: true,
        plannedStartTime: true, actualStartTime: true, plannedEndTime: today, vehicle: { select: { plateNumber: true, status: today } },
        assignments: { where: { role: 'PRIMARY', actualEndTime: null, status: { in: ['ASSIGNED', 'ACCEPTED', 'REJECTED'] } },
          orderBy: [{ offeredAt: 'desc' }, { id: 'desc' }], take: 1, select: { status: true, driver: { select: { fullName: true } } } } } },
        hubIncidents: { where: { returnApprovedPlanVersion: { not: null } }, select: { packageId: true, returnApprovedPlanVersion: true } },
        executionEvents: { where: { eventType: warehouseDepartureReadyEvent }, orderBy: { occurredAt: 'desc' }, take: 1,
          select: { occurredAt: true, payload: true } },
        warehouseReceipts: { where: { locationId, receiptType: 'FROM_TRIP', status: { in: ['DRAFT', 'CONFIRMED'] } },
          select: { id: true, receiptNumber: true, version: true, status: true,
            items: { where: { result: 'PENDING' }, take: 1, select: { id: true } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] },
        tasks: { where: activeHubTask, include: { package: true, allocation: { select: { tripId: true, package: true } },
          order: { select: { id: true, orderNumber: true, hubCancelUnload: true } } } } } satisfies Prisma.TripStopInclude;
    const [total, items, visitIds] = page.pageBy === 'trip'
      ? await this.prisma.$transaction(async tx => {
        const total = await tx.trip.count({ where: { stops: { some: matchingStops } } });
        const trips = await tx.tripStop.groupBy({ by: ['tripId'], where: matchingStops, ...pagination,
          orderBy: [{ _min: { plannedArrivalTime: 'asc' } }, { tripId: 'asc' }] });
        const tripIds = trips.map(trip => trip.tripId);
        const stops = await tx.tripStop.findMany({ where: { ...where, tripId: { in: tripIds } }, include,
          orderBy: [{ sequence: 'asc' }, { id: 'asc' }] });
        const route = await tx.tripStop.findMany({ where: { ...executableHubStop, tripId: { in: tripIds } },
          orderBy: [{ tripId: 'asc' }, { sequence: 'asc' }],
          select: { id: true, tripId: true, locationId: true, stopType: true, status: true, actualDepartureTime: true } });
        const visits = new Map<string, { visitId: string; blockedByPreviousVisit: boolean; visitSize: number }>();
        const routeByTrip = new Map<string, typeof route>();
        for (const stop of route) {
          const group = routeByTrip.get(stop.tripId) ?? [];
          group.push(stop);
          routeByTrip.set(stop.tripId, group);
        }
        for (const tripRoute of routeByTrip.values()) {
          let blockedByPreviousVisit = false;
          for (const visit of groupWarehouseVisits(tripRoute)) {
            const info = { visitId: visit[0].id, blockedByPreviousVisit, visitSize: visit.length };
            for (const member of visit) visits.set(member.id, info);
            blockedByPreviousVisit ||= visit.some(s => s.status !== 'COMPLETED' || !s.actualDepartureTime);
          }
        }
        const byTrip = new Map<string, typeof stops>();
        for (const stop of stops) {
          const group = byTrip.get(stop.tripId) ?? [];
          group.push(stop);
          byTrip.set(stop.tripId, group);
        }
        return [total, tripIds.flatMap(id => byTrip.get(id) ?? []), visits] as const;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
      : await this.prisma.$transaction([this.prisma.tripStop.count({ where: matchingStops }), this.prisma.tripStop.findMany({ where: matchingStops,
        orderBy: [{ plannedArrivalTime: 'asc' }, { id: 'asc' }], ...pagination, include })]);
    return { total, items: hubJson(items.map(({ tasks, hubIncidents, ...stop }) => {
      const { plannedStartTime, actualStartTime, plannedEndTime, assignments, ...trip } = stop.trip;
      const plannedArrivalTime = stop.plannedArrivalTime ?? (stop.stopType === 'DEPOT_START' ? plannedStartTime : stop.stopType === 'DEPOT_END' ? plannedEndTime : null);
      const cancellations = new Map(tasks.flatMap(task => {
        const order = task.order;
        const row = order && cancellationInstructions(order.hubCancelUnload).find(entry => entry.stopId === stop.id);
        return order && row ? [[order.id, { orderId: order.id, orderNumber: order.orderNumber, packageCodes: row.packageIds.map(id =>
          tasks.find(t => t.packageId === id || t.package?.id === id)?.package?.packageCode ?? id) }] as const] : [];
      }));
      const { executionEvents, warehouseReceipts, ...publicStop } = stop;
      const latestReceipt = warehouseReceipts[0];
      const receiptDraft = stop.status !== 'COMPLETED' && latestReceipt?.status === 'DRAFT' ? {
        id: latestReceipt.id, receiptNumber: latestReceipt.receiptNumber, version: latestReceipt.version,
        hasPendingItems: latestReceipt.items.length > 0,
      } : null;
      const readiness = executionEvents[0];
      const payload = readiness?.payload;
      const readyAt = readiness && (stop.actualDepartureTime ||
        (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.version === trip.version))
        ? readiness.occurredAt : null;
      return { ...publicStop, ...visitIds?.get(stop.id),
        ...(page.pageBy === 'trip' ? { earliestDepartureAt: null } : {}),
        ...(gpsWarehouseDepartureEnabled() ? { gpsDeparture: true, departureReadyAt: readyAt } : {}),
        trip: { ...trip, departureDriverStatus: assignments[0]?.status ?? null,
          ...(assignments[0]?.status !== 'REJECTED' && assignments[0]?.driver.fullName
            ? { primaryDriverName: assignments[0].driver.fullName } : {}) },
        plannedArrivalTime: plannedArrivalTime ?? null, tasks: tasks.map(({ order, allocation, ...task }) => {
          const pkg = task.package ?? (allocation?.tripId === stop.tripId ? allocation.package : null);
          return { ...task, package: pkg && { ...pkg, order: order && { orderNumber: order.orderNumber } } };
        }), cancellations: [...cancellations.values()],
        receiptDraft,
        recoveryPackageIds: hubIncidents.filter(i => i.returnApprovedPlanVersion === stop.trip.approvedPlanVersion).map(i => i.packageId) };
    })), page: page.page, pageSize: page.pageSize };
  }
  async receipt(user: Principal, locationId: string, id: string) {
    await requireWarehouse(this.prisma, user, locationId, 'warehouses.read');
    const receipt = await this.prisma.warehouseReceipt.findFirst({ where: { id, locationId }, include: receiptWithRecoveryInclude });
    if (!receipt) throw new NotFoundException('Không tìm thấy phiếu tiếp nhận trong kho.');
    return hubJson(receiptWithRecovery(receipt));
  }
  async createReceipt(user: Principal, locationId: string, dto: CreateWarehouseReceiptDto, key?: string) {
    if ((dto.receiptType === 'FROM_TRIP') !== !!dto.tripStopId) throw new BadRequestException('Phiếu nhận từ chuyến phải có điểm dừng; phiếu từ người gửi không gắn chuyến.');
    if (dto.receiptType !== 'FROM_SHIPPER' && dto.intakeExtras?.length) throw new BadRequestException('Kiện ngoài bản khai chỉ áp dụng tại kho nguồn.');
    if (dto.visitDraft && dto.receiptType !== 'FROM_TRIP') throw new BadRequestException('Phiếu theo lượt ghé chỉ áp dụng khi nhận từ chuyến.');
    const source = dto.receiptType === 'FROM_SHIPPER';
    if (!source) dto.items.forEach(item => validateReceiptItem(item, false));
    return this.commands.run(user, 'WAREHOUSE_RECEIPT_CREATE', key, { locationId, ...dto }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive'); }, async tx => {
      const items = source ? await this.prepareSourceDraftItems(tx, locationId, dto.items) : dto.items;
      if (dto.visitDraft && dto.tripStopId) await this.checkVisitDraft(tx, locationId, dto.tripStopId);
      const receipt = await this.saveReceipt(tx, locationId, dto, items);
      await this.emit(tx, receipt.id, locationId, receipt.version);
      return hubJson(receipt);
    });
  }

  private saveReceipt(tx: Prisma.TransactionClient, locationId: string, dto: CreateWarehouseReceiptDto, items: ReceiptPackageDto[]) {
    // Database receipt guards check each package's source or UNLOAD task too.
    return tx.warehouseReceipt.create({ data: { receiptNumber: 'WRC-' + randomUUID().toUpperCase(), locationId,
      receiptType: dto.receiptType, tripStopId: dto.tripStopId, handedOverByName: dto.handedOverByName, notes: dto.notes,
      intakeExtras: dto.intakeExtras?.length ? hubJson(dto.intakeExtras) : Prisma.DbNull,
      items: { create: items.map(item => ({ ...item, measuredWeightG: item.measuredWeightG ? BigInt(item.measuredWeightG) : undefined })) } }, include: receiptInclude });
  }

  async receiveApprovedCounterOrder(tx: Prisma.TransactionClient, locationId: string, packageIds: string[],
    senderName: string, checkedByUserId: string, admin: Principal, commandId: string) {
    const receiptIds: string[] = [];
    if (!packageIds.length) throw new ConflictException('Đơn tại quầy cần có kiện đã kiểm đếm.');
    for (let start = 0; start < packageIds.length; start += 500) {
      const items = await this.prepareSourceDraftItems(tx, locationId, packageIds.slice(start, start + 500)
        .map(packageId => ({ packageId, result: 'RECEIVED', condition: 'GOOD' })));
      const receipt = await this.saveReceipt(tx, locationId, {
        receiptType: 'FROM_SHIPPER', handedOverByName: senderName,
        notes: 'Tự xác nhận khi Admin duyệt đơn, theo số đo và tình trạng kiện nhân viên kho đã kiểm tra tại quầy.',
        items,
      }, items);
      await this.confirmReceiptInTransaction(tx, admin, locationId, receipt.id, receipt.version, commandId, checkedByUserId);
      receiptIds.push(receipt.id);
    }
    return receiptIds;
  }
  private async checkVisitDraft(tx: Prisma.TransactionClient, locationId: string, stopId: string) {
    const stop = await tx.tripStop.findFirst({ where: { ...executableHubStop, id: stopId, locationId }, select: { tripId: true } });
    if (!stop) throw new NotFoundException('Không tìm thấy điểm giao tại kho.');
    // Serialize new drafts against other visit drafts and confirmations on the same trip.
    await tx.$queryRaw`SELECT id FROM trips WHERE id=${stop.tripId} FOR UPDATE`;
    const current = await tx.tripStop.findFirst({ where: { ...executableHubStop, id: stopId, locationId, tripId: stop.tripId,
      trip: { ...hubExecutionTripFilter, status: 'IN_PROGRESS' }, actualArrivalTime: { not: null },
      actualDepartureTime: null, status: 'ARRIVED',
    }, select: { warehouseReceipts: { where: { locationId, receiptType: 'FROM_TRIP', status: { in: ['DRAFT', 'CONFIRMED'] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { status: true } } } });
    if (!current || current.warehouseReceipts[0]?.status === 'DRAFT') {
      throw new ConflictException('Điểm giao đã thay đổi hoặc đã có phiếu nháp. Tải lại chuyến để đối chiếu.');
    }
  }
  private async prepareSourceDraftItems(tx: Prisma.TransactionClient, locationId: string, items: ReceiptPackageDto[], draftId?: string) {
    const packageIds = [...new Set(items.map(item => item.packageId))];
    // Keep the order-before-package lock order shared with confirmation and the receipt-item trigger.
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM orders WHERE id IN (
        SELECT COALESCE(p."orderId", i."orderId") FROM packages p
        LEFT JOIN order_items i ON i.id = p."orderItemId"
        WHERE p.id IN (${Prisma.join(packageIds)})
      ) ORDER BY id FOR SHARE
    `);
    // Different commands for the same package must check for drafts after acquiring the package lock.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM packages WHERE id IN (${Prisma.join(packageIds)}) ORDER BY id FOR UPDATE`);
    const duplicate = await tx.warehouseReceiptItem.findFirst({ where: {
      packageId: { in: packageIds }, receipt: { id: draftId ? { not: draftId } : undefined, locationId, receiptType: 'FROM_SHIPPER', status: 'DRAFT' },
    }, select: { id: true } });
    if (duplicate) throw new ConflictException('Kiện đã có phiếu nháp. Vào Phiếu kiểm đếm để tiếp tục.');
    const eligible = await tx.package.findMany({
      where: { id: { in: packageIds }, status: 'DRAFT', currentTripId: null, currentLocationId: null },
      select: { id: true, declaredLengthMm: true, declaredWidthMm: true, declaredHeightMm: true, declaredWeightG: true },
    });
    if (eligible.length !== packageIds.length) throw new ConflictException('Kiện không còn chờ tiếp nhận. Hãy tải lại danh sách.');
    const packages = new Map(eligible.map(pkg => [pkg.id, pkg]));
    return items.map(item => {
      const pkg = packages.get(item.packageId);
      const resolved = item.result === 'RECEIVED' && pkg ? {
        ...item,
        measuredLengthMm: item.measuredLengthMm ?? pkg.declaredLengthMm ?? undefined,
        measuredWidthMm: item.measuredWidthMm ?? pkg.declaredWidthMm ?? undefined,
        measuredHeightMm: item.measuredHeightMm ?? pkg.declaredHeightMm ?? undefined,
        measuredWeightG: item.measuredWeightG ?? pkg.declaredWeightG?.toString(),
      } : item;
      validateReceiptItem(resolved, true);
      return resolved;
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
    }, (tx, commandId, current) => this.confirmReceiptInTransaction(tx, current, locationId, id, version, commandId));
  }

  private async confirmReceiptInTransaction(tx: Prisma.TransactionClient, current: Principal, locationId: string, id: string,
    version: number, commandId: string, checkedByUserId?: string) {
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
      const source = receipt.receiptType === 'FROM_SHIPPER';
      const extras = Array.isArray(receipt.intakeExtras) ? plainToInstance(IntakeExtraDto, receipt.intakeExtras) : [];
      if (extras.length && (!source || orderIds.length !== 1 || extras.some(extra =>
        extra.orderId !== orderIds[0] || validateSync(extra, { whitelist: true, forbidNonWhitelisted: true }).length))) {
        throw new ConflictException('Kiện ngoài bản khai phải thuộc cùng đơn trên phiếu kho nguồn.');
      }
      const beforeIntake = new Map(orderIds.map(orderId => {
        const row = currentPackages.find(pkg => pkg.orderId === orderId)?.order;
        return [orderId, row ?? null] as const;
      }));
      if (source) for (const row of beforeIntake.values()) {
        const review = row && readIntake(row.hubIntakeReview);
        if (review && (review.state !== 'AWAITING_SUPPLEMENT' || extras.length)) {
          throw new ConflictException('Đơn đang chờ đối soát hoặc phiếu bổ sung có kiện ngoài bản khai.');
        }
      }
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
            measurementSource: 'WAREHOUSE_MEASURED', measuredAt: now, measuredByUserId: checkedByUserId ?? current.id } : {};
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
          metadata: { result: item.result, condition: item.condition, reason: item.discrepancyReason, commandId, relayIntake, incidentId: recovery?.id ?? null,
            ...(checkedByUserId ? { counterCheckedByUserId: checkedByUserId } : {}) } } });
        if (recovery) {
          const version = recovery.version + 1;
          await tx.hubIncident.update({ where: { id: recovery.id }, data: { status: 'RESOLVED', returnApprovedPlanVersion: null, version } });
          await tx.hubIncidentEvent.create({ data: { incidentId: recovery.id, actorId: current.id, receiptItemId: item.id,
            action: 'RECOVERY_RECEIVED', note: `Người bàn giao: ${receipt.handedOverByName}. Kiện đang giữ tại kho để đối soát tiếp.`,
            tripVersion: receiptTripVersion, occurredAt: now, incidentVersion: version } });
        } else if (stop) await recordHubIncidentEvidence(tx, stop.id, item, current.id, now);
      }
      const extraIds = await registerExtras(tx, receipt, extras, current.id, commandId, now);
      await tx.warehouseReceipt.update({ where: { id }, data: { status: 'CONFIRMED', receivedAt: now, receivedByUserId: current.id, version: { increment: 1 } } });
      for (const orderId of orderIds) {
        const all = await tx.package.findMany({ where: { orderId, ...activeDestinationPackage } });
        const totals = packageTotals(all);
        const completed = all.length > 0 && all.every(p => p.status === 'DELIVERED');
        const before = source ? beforeIntake.get(orderId) : null;
        let review = before ? updateIntakeAfterReceipt(readIntake(before.hubIntakeReview), {
          declaredCount: before.totalPackages, priorAmountVnd: String(before.hubEstimatedAmountVnd ?? before.totalAmount.toFixed(0)), receiptId: id,
          hasDiscrepancy: extraIds.length > 0 || all.some(pkg => pkg.status === 'DAMAGED') || receipt.items.some(item => ['MISSING', 'REJECTED'].includes(item.result) &&
            packages.some(pkg => pkg.id === item.packageId && pkg.orderId === orderId)),
          extraIds, packages: all,
        }) : null;
        const tariffs = before ? readFreightSnapshot(before.hubTariffSnapshot) : null;
        let finalAmount: number | undefined;
        if (tariffs) {
          const received = all.filter(pkg => pkg.currentLocationId === locationId && !pkg.currentTripId);
          const valid = received.length > 0 && received.every(pkg =>
            pkg.status === 'READY' && pkg.measurementSource === 'WAREHOUSE_MEASURED' && pkg.cargoKind !== 'FROZEN');
          const awaitingQuote = review?.state === 'AWAITING_QUOTE' || review?.state === 'AWAITING_FINAL_QUOTE';
          if (valid && (awaitingQuote || (!review && received.length === all.length))) {
            const charge = hasOptionalTopLoadProtection([{ packages: received }]) ? await tx.orderCharge.findFirst({
              where: { orderId, status: 'CONFIRMED', chargeType: TOP_LOAD_PROTECTION_CHARGE }, select: { amount: true },
            }) : null;
            const amountVnd = calculateFreight(tariffs, received, Number(charge?.amount ?? 0));
            if (review) review = { ...review, amountVnd, state: review.state === 'AWAITING_FINAL_QUOTE' ? 'AWAITING_FINAL_CUSTOMER' : 'AWAITING_CUSTOMER' };
            else finalAmount = amountVnd;
          } else if (awaitingQuote && review) {
            // Still let the customer request supplementation or cancel when nothing can be billed.
            review = { ...review, state: review.state === 'AWAITING_FINAL_QUOTE' ? 'AWAITING_FINAL_CUSTOMER' : 'AWAITING_CUSTOMER' };
          }
        }
        const order = await tx.order.update({ where: { id: orderId }, data: { totalWeightKg: Number(totals.weightG) / 1000,
          totalVolumeM3: Number(totals.volumeMm3) / 1e9, ...(completed ? { status: 'COMPLETED' } : {}),
          ...(finalAmount === undefined ? {} : { hubFinalAmountVnd: finalAmount, totalAmount: finalAmount }),
          ...(review ? { hubIntakeReview: intakeJson(review), packageDataStatus: intakeHold } : {}), version: { increment: 1 } } });
        await tx.orderEvent.create({ data: { orderId, actorUserId: current.id, eventType: completed ? 'HUB_COMPLETED' : relayIntake ? 'HUB_RELAY_RECEIPT' : 'HUB_WAREHOUSE_UPDATED',
          toStatus: order.status, payload: { receiptId: id, locationId, auditBranchIds: [order.branchId],
            ...(finalAmount === undefined ? {} : { finalAmountVnd: finalAmount }) } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: order.version, eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
      }
      if (stop) {
        const tasks = await tx.stopTask.findMany({ where: { ...activeHubTask, tripStopId: stop.id } });
        const complete = tasks.every(t => t.actualQuantity === t.plannedQuantity);
        if (complete && packing) assertHubPackingState(packing.step.placements, await tx.package.findMany({ where: { currentTripId: stop.tripId } }), packing.step.validationResult);
        await tx.tripStop.update({ where: { id: stop.id }, data: { status: complete ? 'COMPLETED' : 'ARRIVED', actualArrivalTime: stop.actualArrivalTime ?? now } });
        const trip = await tx.trip.update({ where: { id: stop.tripId }, data: { version: { increment: 1 } } });
        await recordWarehouseDepartureReady(tx, trip.id, commandId, current.id, now);
        await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version, eventType: 'HUB_TRIP_UPDATED', payload: { tripId: trip.id } }, tx);
      }
      await this.emit(tx, id, locationId, version + 1);
      return hubJson(await tx.warehouseReceipt.findUniqueOrThrow({ where: { id }, include: receiptInclude }));
  }
  async updateReceipt(user: Principal, locationId: string, id: string, dto: UpdateWarehouseReceiptDto, key?: string) {
    if (dto.receiptType !== 'FROM_SHIPPER' && dto.intakeExtras?.length) throw new BadRequestException('Kiện ngoài bản khai chỉ áp dụng tại kho nguồn.');
    const source = dto.receiptType === 'FROM_SHIPPER';
    if (!source) dto.items.forEach(item => validateReceiptItem(item, false));
    return this.commands.run(user, 'WAREHOUSE_RECEIPT_UPDATE', key, { id, locationId, ...dto }, async (tx, current) => { await requireWarehouse(tx, current, locationId, 'warehouses.receive'); }, async tx => {
      await tx.$queryRaw`SELECT id FROM warehouse_receipts WHERE id=${id} FOR UPDATE`;
      const old = await tx.warehouseReceipt.findFirst({ where: { id, locationId } });
      if (!old) throw new NotFoundException('Không tìm thấy phiếu.');
      if (old.status !== 'DRAFT' || old.version !== dto.version || old.receiptType !== dto.receiptType || old.tripStopId !== (dto.tripStopId ?? null)) throw new ConflictException('Chỉ sửa phiếu nháp đúng phiên bản và ngữ cảnh bàn giao.');
      const items = source ? await this.prepareSourceDraftItems(tx, locationId, dto.items, id) : dto.items;
      await tx.warehouseReceiptItem.deleteMany({ where: { receiptId: id } });
      const receipt = await tx.warehouseReceipt.update({ where: { id }, data: { version: { increment: 1 }, notes: dto.notes ?? null, handedOverByName: dto.handedOverByName ?? null,
        intakeExtras: dto.intakeExtras?.length ? hubJson(dto.intakeExtras) : Prisma.DbNull,
        items: { create: items.map(item => ({ ...item, measuredWeightG: item.measuredWeightG ? BigInt(item.measuredWeightG) : undefined })) } }, include: receiptInclude });
      await this.emit(tx, receipt.id, locationId, receipt.version);
      return hubJson(receipt);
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
    const authorize = (tx: Prisma.TransactionClient, current: Principal) => this.requireParkingOperator(tx, current, locationId);
    return this.commands.run(user, 'WAREHOUSE_VEHICLE_CHECK_IN', key, { locationId, vehicleId, ...dto }, async (tx, current) => { await authorize(tx, current); }, async (tx, commandId, current) => {
      const location = await authorize(tx, current);
      await lockResourceProfile(tx, 'vehicle', vehicleId);
      const vehicle = await tx.vehicle.findFirst({ where: { id: vehicleId, homeDepotLocationId: locationId, homeBranchId: location.managingBranchId ?? undefined } });
      if (!vehicle) throw new NotFoundException('Xe không thuộc kho đỗ này.');
      if (vehicle.warehousePresenceLocationId && vehicle.warehousePresenceLocationId !== locationId) {
        throw new ConflictException('Xe đã được xác nhận tại kho khác. Cần ghi nhận xe đến theo chuyến thực tế.');
      }
      if (vehicle.status !== 'AVAILABLE' ||
        await tx.trip.count({ where: { vehicleId, ...releasedTrip } })) throw new ConflictException('Xe không khả dụng hoặc đang thực hiện chuyến.');
      const position = { ...location, locationId };
      if (confirmedVehiclePresence(vehicle, position)) return hubJson(vehicle);
      if (vehicle.updatedAt.toISOString() !== new Date(dto.expectedUpdatedAt).toISOString()) {
        throw new ConflictException('Dữ liệu xe đã thay đổi. Tải lại danh sách xe.');
      }
      const observedAt = nextProfileTimestamp(vehicle.updatedAt);
      const result = await tx.vehicle.update({ where: { id: vehicleId }, data: { ...warehouseArrivalData(position, observedAt), updatedAt: observedAt } });
      await tx.auditLog.create({ data: { entityType: 'Vehicle', entityId: vehicleId, action: 'WAREHOUSE_CHECK_IN', actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, locationId } } });
      return hubJson(result);
    });
  }
  async checkOutVehicle(user: Principal, locationId: string, vehicleId: string, dto: VehicleCheckInDto, key?: string) {
    const authorize = (tx: Prisma.TransactionClient, current: Principal) => this.requireParkingOperator(tx, current, locationId);
    return this.commands.run(user, 'WAREHOUSE_VEHICLE_CHECK_OUT', key, { locationId, vehicleId, ...dto }, async (tx, current) => { await authorize(tx, current); }, async (tx, commandId, current) => {
      const location = await authorize(tx, current);
      await lockResourceProfile(tx, 'vehicle', vehicleId);
      const vehicle = await tx.vehicle.findUnique({ where: { id: vehicleId } });
      if (!vehicle || vehicle.warehousePresenceLocationId !== locationId) throw new NotFoundException('Xe không có xác nhận hiện diện tại kho này.');
      if (vehicle.status === 'ON_TRIP' || await tx.trip.count({ where: { vehicleId, ...releasedTrip } })) {
        throw new ConflictException('Xe đã có chuyến phát hành hoặc đang đi chuyến. Hãy xác nhận rời tại điểm dừng.');
      }
      const since = confirmedVehiclePresence(vehicle, { ...location, locationId });
      if (!since || vehicle.updatedAt.getTime() !== new Date(dto.expectedUpdatedAt).getTime()) {
        throw new ConflictException('Dữ liệu xe đã thay đổi. Tải lại danh sách xe.');
      }
      const departedAt = nextProfileTimestamp(vehicle.updatedAt);
      const result = await tx.vehicle.update({ where: { id: vehicleId }, data: {
        warehousePresenceLocationId: null, warehousePresentSince: null, updatedAt: departedAt,
      } });
      await tx.auditLog.create({ data: { entityType: 'Vehicle', entityId: vehicleId, action: 'WAREHOUSE_CHECK_OUT', actorUserId: current.id, performedBy: current.id,
        changeSummary: { commandId, locationId, departedAt: departedAt.toISOString(), warehousePresentSince: since.toISOString() } } });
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
    const canManage = hasCompanyPermission(user, 'warehouses.manage');
    const [total, items, policy] = await this.prisma.$transaction([this.prisma.warehouseServiceRoute.count({ where }), this.prisma.warehouseServiceRoute.findMany({ where, orderBy: { id: 'asc' }, skip: (page.page - 1) * page.pageSize, take: page.pageSize }),
      this.prisma.hubFreightPolicy.findUnique({ where: { id: networkFreightPolicyId }, select: { version: true } })]);
    return { total, items: items.map(({ freightTariff, ...route }) =>
      canManage ? { ...route, freightTariff, commonFreightPolicyVersion: policy?.version } : route), page: page.page, pageSize: page.pageSize };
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
