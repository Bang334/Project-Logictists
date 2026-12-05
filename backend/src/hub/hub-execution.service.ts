import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Principal, assertPermission } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService, hubJson } from './hub-command.service';
import { requireWarehouse } from './hub-access';
import { assertHubPackingState, hubStopPlan } from './hub-packing';
import { HubPageDto } from './hub.dto';

@Injectable()
export class HubExecutionService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService, private readonly outbox: OutboxService) {}

  async list(user: Principal, page: HubPageDto) {
    assertPermission(user, 'driver.assignments.read');
    const where: Prisma.TripWhereInput = { assignments: { some: { role: 'PRIMARY', driver: { userId: user.id } } }, stops: { some: { tasks: { some: { order: { transportMode: 'HUB_TO_HUB' } } } } } };
    const [total, items] = await this.prisma.$transaction([this.prisma.trip.count({ where }), this.prisma.trip.findMany({ where, orderBy: [{ plannedStartTime: 'desc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items, page: page.page, pageSize: page.pageSize };
  }
  async detail(user: Principal, id: string) {
    await this.ownTrip(this.prisma, user, id);
    return hubJson(await this.prisma.trip.findUniqueOrThrow({
      where: { id },
      include: {
        stops: { orderBy: { sequence: 'asc' }, include: { tasks: { include: { package: true } } } },
        LoadPlan: { orderBy: { revision: 'desc' }, take: 1, include: {
          steps: { orderBy: { stepNumber: 'asc' }, include: { placements: true, tasks: { select: { id: true } } } },
        } },
      },
    }));
  }

  private async event(tx: Prisma.TransactionClient, commandId: string, user: Principal, tripId: string, tripStopId: string | undefined, eventType: string) {
    const trip = await tx.trip.update({ where: { id: tripId }, data: { version: { increment: 1 } } });
    await tx.executionEvent.create({ data: { tripId, tripStopId, eventType, occurredAt: new Date(), actorUserId: user.id, commandId, payload: { version: trip.version } } });
    await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: tripId, aggregateVersion: trip.version, eventType: 'HUB_TRIP_UPDATED', payload: { tripId } }, tx);
    return trip;
  }
  async load(user: Principal, locationId: string, stopId: string, expectedTripVersion: number, key?: string) {
    return this.commands.run(user, 'HUB_WAREHOUSE_LOAD', key, { locationId, stopId, expectedTripVersion }, async (tx, current) => {
      await requireWarehouse(tx, current, locationId, 'warehouses.release');
      if (!await tx.tripStop.findFirst({ where: { id: stopId, locationId }, select: { id: true } })) throw new NotFoundException('Điểm dừng không thuộc kho.');
    }, async (tx, commandId, current) => {
      const stop = await tx.tripStop.findUniqueOrThrow({ where: { id: stopId } });
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${stop.tripId} FOR UPDATE`;
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: stop.tripId } });
      if (!['DISPATCHED', 'IN_PROGRESS'].includes(trip.status) || trip.version !== expectedTripVersion || !stop.actualArrivalTime || stop.actualDepartureTime) throw new ConflictException('Chuyến chưa phát hành, chưa đến kho hoặc phiên bản đã thay đổi.');
      if (await tx.tripStop.findFirst({ where: { tripId: trip.id, sequence: { lt: stop.sequence }, stopType: { in: ['PICKUP', 'DELIVERY'] }, status: { not: 'COMPLETED' } }, select: { id: true } })) throw new ConflictException('Phải hoàn tất điểm dừng trước.');
      const { step, tasks, cargo } = await hubStopPlan(tx, trip, stopId);
      const loads = tasks.filter(t => t.action === 'LOAD');
      if (!loads.length || loads.some(t => t.actualQuantity !== null) || tasks.some(t => t.action === 'UNLOAD' && t.actualQuantity !== 1)) throw new ConflictException('Nhiệm vụ lấy hàng đã xử lý hoặc chưa dỡ xong hàng cần giao.');
      const packageIds = loads.map(t => t.packageId ?? t.allocation?.packageId);
      if (packageIds.some(id => !id)) throw new ConflictException('Nhiệm vụ thiếu kiện vật lý.');
      const ids = packageIds.filter((id): id is string => !!id).sort();
      const packageRows = await tx.package.findMany({ where: { id: { in: ids } }, select: { orderId: true } });
      const orderIds = [...new Set(packageRows.flatMap(p => p.orderId ? [p.orderId] : []))].sort();
      if (orderIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM packages WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
      const packages = await tx.package.findMany({ where: { id: { in: ids } }, include: { order: true } });
      if (packages.length !== ids.length || packages.some(p => p.order?.transportMode !== 'HUB_TO_HUB' || p.status !== 'ALLOCATED' || p.currentLocationId !== locationId || p.currentTripId)) throw new ConflictException('Kiện thực tế không sẵn sàng ở kho này.');
      assertHubPackingState(step.placements, [...cargo, ...packages], step.validationResult);
      const now = new Date();
      for (const pkg of packages) {
        await tx.package.update({ where: { id: pkg.id }, data: { status: 'LOADED', currentLocationId: null, currentTripId: trip.id, positionObservedAt: now, version: { increment: 1 } } });
        await tx.packageEvent.create({ data: { packageId: pkg.id, eventType: 'HANDED_OVER', locationId, tripId: trip.id, actorUserId: current.id, occurredAt: now, metadata: { commandId, stopId } } });
      }
      for (const orderId of orderIds) {
        const order = await tx.order.update({ where: { id: orderId }, data: { version: { increment: 1 } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: order.version, eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
      }
      await this.outbox.enqueue({ aggregateType: 'Trip', aggregateId: trip.id, aggregateVersion: trip.version + 1, eventType: 'WAREHOUSE_UPDATED', payload: { locationIds: [locationId] } }, tx);
      await tx.stopTask.updateMany({ where: { id: { in: loads.map(t => t.id) } }, data: { actualQuantity: 1 } });
      await tx.tripStop.update({ where: { id: stopId }, data: { status: 'COMPLETED', actualArrivalTime: stop.actualArrivalTime ?? now } });
      return hubJson(await this.event(tx, commandId, current, trip.id, stopId, 'warehouse.packages.loaded'));
    });
  }
  private async ownTrip(tx: Prisma.TransactionClient, user: Principal, id: string) {
    assertPermission(user, 'driver.trips.execute');
    const trip = await tx.trip.findFirst({ where: { id, assignments: { some: { role: 'PRIMARY', driver: { userId: user.id } } },
      stops: { some: { tasks: { some: { order: { transportMode: 'HUB_TO_HUB' } } } }, none: { tasks: { some: { order: { transportMode: null } } } } } } });
    if (!trip) throw new NotFoundException('Chuyến không được phân công cho tài xế này.');
    return trip;
  }
  async arrive(user: Principal, tripId: string, stopId: string, version: number, key?: string) {
    return this.commands.run(user, 'HUB_DRIVER_ARRIVE', key, { tripId, stopId, version }, async (tx, current) => { await this.ownTrip(tx, current, tripId); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await this.ownTrip(tx, current, tripId);
      const stop = await tx.tripStop.findFirst({ where: { id: stopId, tripId }, include: { tasks: true } });
      if (!stop?.locationId || stop.actualArrivalTime || trip.version !== version || !['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) throw new ConflictException('Điểm dừng không thể xác nhận đến hoặc chuyến đã thay đổi.');
      if (await tx.tripStop.count({ where: { tripId, sequence: { lt: stop.sequence }, OR: [{ status: { not: 'COMPLETED' } }, { actualDepartureTime: null }] } })) throw new ConflictException('Phải hoàn tất và rời điểm dừng trước.');
      if (stop.stopType === 'DEPOT_END' && await tx.package.count({ where: { currentTripId: tripId } })) throw new ConflictException('Còn hàng chưa bàn giao trên xe.');
      await tx.tripStop.update({ where: { id: stopId }, data: { status: stop.tasks.length ? 'ARRIVED' : 'COMPLETED', actualArrivalTime: new Date() } });
      return hubJson(await this.event(tx, commandId, current, tripId, stopId, 'driver.hub.arrived'));
    });
  }
  async depart(user: Principal, tripId: string, stopId: string, version: number, key?: string) {
    return this.commands.run(user, 'HUB_DRIVER_DEPART', key, { tripId, stopId, version }, async (tx, current) => { await this.ownTrip(tx, current, tripId); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await this.ownTrip(tx, current, tripId);
      const stop = await tx.tripStop.findFirst({ where: { id: stopId, tripId, locationId: { not: null } } });
      if (!stop || stop.stopType === 'DEPOT_END' || stop.status !== 'COMPLETED' || !stop.actualArrivalTime || stop.actualDepartureTime || trip.version !== version || !['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) throw new ConflictException('Chưa hoàn tất bàn giao hoặc chuyến đã thay đổi.');
      if (await tx.tripStop.findFirst({ where: { tripId, sequence: { lt: stop.sequence }, stopType: { in: ['PICKUP', 'DELIVERY'] }, OR: [{ status: { not: 'COMPLETED' } }, { actualDepartureTime: null }] } })) throw new ConflictException('Chưa rời điểm dừng trước.');
      const now = new Date();
      await tx.tripStop.update({ where: { id: stopId }, data: { actualDepartureTime: now } });
      await tx.trip.update({ where: { id: tripId }, data: { status: 'IN_PROGRESS', actualStartTime: trip.actualStartTime ?? now } });
      await tx.vehicle.update({ where: { id: trip.vehicleId }, data: { status: 'ON_TRIP' } });
      await tx.driver.updateMany({ where: { assignments: { some: { tripId, role: 'PRIMARY' } } }, data: { status: 'ON_DUTY' } });
      const cargo = await tx.package.findMany({ where: { currentTripId: tripId } });
      const orderIds = [...new Set(cargo.flatMap(p => p.orderId ? [p.orderId] : []))].sort();
      for (const orderId of orderIds) {
        const order = await tx.order.update({ where: { id: orderId }, data: { status: 'IN_TRANSIT', version: { increment: 1 } } });
        await tx.orderEvent.create({ data: { orderId, commandId, actorUserId: current.id, eventType: 'HUB_DEPARTED', toStatus: order.status, payload: { tripId, stopId, auditBranchIds: [order.branchId] } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: order.version, eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [stop.locationId] } }, tx);
      }
      for (const pkg of cargo) await tx.packageEvent.create({ data: { packageId: pkg.id, eventType: 'DEPARTED', tripId, locationId: stop.locationId, actorUserId: current.id, occurredAt: now, metadata: { commandId } } });
      return hubJson(await this.event(tx, commandId, current, tripId, stopId, 'driver.hub.departed'));
    });
  }
  async finish(user: Principal, tripId: string, version: number, key?: string) {
    return this.commands.run(user, 'HUB_DRIVER_FINISH', key, { tripId, version }, async (tx, current) => { await this.ownTrip(tx, current, tripId); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await this.ownTrip(tx, current, tripId);
      if (trip.status !== 'IN_PROGRESS' || trip.version !== version) throw new ConflictException('Chuyến chưa chạy hoặc đã thay đổi.');
      const [pending, cargo] = await Promise.all([tx.tripStop.count({ where: { tripId, stopType: { in: ['PICKUP', 'DELIVERY'] }, status: { not: 'COMPLETED' } } }), tx.package.count({ where: { currentTripId: tripId } })]);
      if (pending || cargo) throw new ConflictException({ code: 'HUB_TRIP_NOT_FINISHED', message: 'Còn điểm dừng chưa xử lý hoặc hàng trên xe.' });
      const end = await tx.tripStop.findFirst({ where: { tripId, stopType: 'DEPOT_END', status: 'COMPLETED', actualArrivalTime: { not: null }, locationId: { not: null } }, orderBy: { sequence: 'desc' } });
      if (!end) throw new ConflictException('Chưa xác nhận đến điểm kết thúc đã lập kế hoạch.');
      await tx.trip.update({ where: { id: tripId }, data: { status: 'COMPLETED', actualEndTime: new Date() } });
      await tx.resourceReservation.updateMany({ where: { tripId }, data: { status: 'RELEASED' } });
      await tx.allocation.updateMany({ where: { tripId, releasedAt: null }, data: { releasedAt: new Date(), status: 'RELEASED' } });
      await tx.vehicle.update({ where: { id: trip.vehicleId }, data: { status: 'AVAILABLE', currentLatitude: end.latitude, currentLongitude: end.longitude, lastLocationAt: end.actualArrivalTime } });
      await tx.driver.updateMany({ where: { assignments: { some: { tripId, role: 'PRIMARY' } } }, data: { status: 'AVAILABLE' } });
      return hubJson(await this.event(tx, commandId, current, tripId, undefined, 'driver.hub.finished'));
    });
  }
}
