import { isHubOrder } from '../orders/hub-order-mode';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Principal, assertPermission, grantAllows, isWarehouseGrant, tripFilter } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService, hubJson } from './hub-command.service';
import { publishHubTripUpdate } from './hub-trip-updates';
import { hubExecutionTripFilter, requireWarehouse } from './hub-access';
import { approvedHubPackingSteps, assertHubPackingState, hubPackingAtStop } from './hub-packing';
import { HubCancelDto, HubPageDto } from './hub.dto';
import { activeHubTask, executableHubStop } from './hub-order-cancellation';
import { confirmedVehiclePresence, warehouseArrivalData } from './hub-planning';
import { activateApprovedTripSuffix } from '../trips/active-trip-suffix';
import { lockResourceProfile } from '../vehicles/resource-profile';
import { groupWarehouseVisits, visitRoute } from './warehouse-visits';
import { checkTripFinish } from './trip-finish-readiness';
import { driverIdentity, hubTripWhere } from '../hub-driver/driver.scope';

import { findWarehouseDepartureReady, gpsWarehouseDepartureEnabled, readyWarehouseVisit, recordWarehouseDepartureReady, warehouseDepartureEvidence } from './warehouse-departure';

type ExecutionScope = 'driver' | 'dispatcher' | { locationId: string; stopId: string };
const currentPrimaryAssignment = { role: 'PRIMARY', status: { in: ['ASSIGNED', 'ACCEPTED'] }, actualEndTime: null } satisfies Prisma.DriverAssignmentWhereInput;
type VisitStop = Awaited<ReturnType<typeof visitRoute>>[number];
type MilestoneTrip = { id: string; vehicleId: string; status: string; version: number; actualStartTime: Date | null; plannedStartTime: Date };

class VisitBlocked extends ConflictException {
  constructor(readonly reasonCode: string, readonly message: string) {
    super({ code: reasonCode, message });
  }
}

function checkArrival(stops: VisitStop[]) {
  const pending = stops.filter(stop => !stop.actualArrivalTime && !stop.actualDepartureTime);
  if (!pending.length) throw new VisitBlocked('HUB_VISIT_ALREADY_ARRIVED', 'Xe đã được xác nhận đến lượt ghé này.');
  const recorded = stops.find(stop => stop.actualArrivalTime)?.actualArrivalTime;
  if (stops.some(stop => stop.actualDepartureTime) || (recorded && (!stops[0].actualArrivalTime ||
      stops.some(stop => stop.actualArrivalTime && +stop.actualArrivalTime !== +recorded)))) {
    throw new VisitBlocked('HUB_VISIT_ARRIVAL_INCONSISTENT', 'Giờ đến của lượt ghé không nhất quán. Cần kiểm tra lịch sử tại kho.');
  }
  return { pending, recorded };
}
function driverTripScope(userId: string): Prisma.TripWhereInput {
  return {
    status: { in: ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED'] },
    assignments: { some: { role: 'PRIMARY', status: { in: ['ASSIGNED', 'ACCEPTED'] }, driver: { userId } } },
  };
}

@Injectable()
export class HubExecutionService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService, private readonly outbox: OutboxService) {}

  async list(user: Principal, page: HubPageDto) {
    assertPermission(user, 'driver.assignments.read');
    const where: Prisma.TripWhereInput = { ...hubExecutionTripFilter, ...driverTripScope(user.id) };
    const [total, items] = await this.prisma.$transaction([this.prisma.trip.count({ where }), this.prisma.trip.findMany({ where, orderBy: [{ plannedStartTime: 'desc' }, { id: 'asc' }], skip: (page.page - 1) * page.pageSize, take: page.pageSize })]);
    return { total, items, page: page.page, pageSize: page.pageSize };
  }
  async detail(user: Principal, id: string) {
    assertPermission(user, 'driver.trips.execute');
    const trip = await this.prisma.trip.findFirst({
      where: { id, AND: [hubExecutionTripFilter, driverTripScope(user.id)] },
      include: {
        stops: { orderBy: { sequence: 'asc' }, include: { tasks: { where: activeHubTask, include: { package: true } } } },
        LoadPlan: { where: { validationStatus: 'VALID' }, orderBy: { revision: 'desc' }, take: 1, include: {
          steps: { orderBy: { stepNumber: 'asc' }, include: { placements: true, tasks: { select: { id: true } } } },
        } },
      },
    });
    if (!trip) throw new NotFoundException('Không tìm thấy chuyến liên kho được phân công.');
    return hubJson(trip);
  }

  async acceptAssignment(user: Principal, tripId: string, version: number, key?: string) {
    const authorize = async (tx: Prisma.TransactionClient, current: Principal) => {
      assertPermission(current, 'driver.assignments.respond');
      return this.executionTrip(tx, current, tripId, 'driver');
    };
    return this.commands.run(user, 'HUB_DRIVER_ACCEPT', key, { tripId, version }, async (tx, current) => {
      await authorize(tx, current);
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await authorize(tx, current);
      if (!['DISPATCHED', 'IN_PROGRESS'].includes(trip.status) || trip.version !== version) {
        throw new ConflictException('Chuyến chưa phát hành, đã kết thúc hoặc đã thay đổi. Hãy tải lại chuyến.');
      }
      const assignment = await tx.driverAssignment.findFirst({
        where: { tripId, ...currentPrimaryAssignment, driver: { userId: current.id } },
      });
      if (!assignment) throw new ConflictException('Phân công tài xế chính đã thay đổi.');
      if (assignment.status === 'ACCEPTED') {
        return hubJson({ id: tripId, version: trip.version, assignmentId: assignment.id, status: assignment.status, respondedAt: assignment.respondedAt });
      }
      const respondedAt = new Date();
      const updatedAssignment = await tx.driverAssignment.updateMany({
        where: { id: assignment.id, status: 'ASSIGNED', version: assignment.version },
        data: { status: 'ACCEPTED', respondedAt, version: { increment: 1 } },
      });
      if (updatedAssignment.count !== 1) throw new ConflictException('Phân công tài xế chính đã thay đổi.');
      const updatedTrip = await tx.trip.update({ where: { id: tripId }, data: { version: { increment: 1 } } });
      await tx.executionEvent.create({ data: {
        tripId, eventType: 'driver.assignment.accepted', occurredAt: respondedAt, actorUserId: current.id, commandId,
        payload: { assignmentId: assignment.id, version: updatedTrip.version },
      } });
      await publishHubTripUpdate(this.outbox, tx, updatedTrip, true);
      await recordWarehouseDepartureReady(tx, tripId, commandId, current.id, respondedAt);
      return hubJson({ id: tripId, version: updatedTrip.version, assignmentId: assignment.id, status: 'ACCEPTED', respondedAt });
    });
  }

  private async event(tx: Prisma.TransactionClient, commandId: string, user: Principal, tripId: string, tripStopId: string | undefined, eventType: string, visitStopIds?: string[], occurredAt = new Date(), evidence?: Prisma.InputJsonObject) {
    const trip = await tx.trip.update({ where: { id: tripId }, data: { version: { increment: 1 } } });
    await tx.executionEvent.create({ data: { tripId, tripStopId, eventType, occurredAt, actorUserId: user.id, commandId, payload: { version: trip.version, ...evidence, ...(visitStopIds ? { visitStopIds } : {}) } } });
    await publishHubTripUpdate(this.outbox, tx, trip, eventType.startsWith('warehouse.') || eventType === 'dispatcher.hub.cancelled');
    return trip;
  }

  async load(user: Principal, locationId: string, stopId: string, expectedTripVersion: number, key?: string, visit?: boolean, checkedTaskIds?: string[]) {
    const selection = checkedTaskIds?.slice().sort();
    return this.commands.run(user, 'HUB_WAREHOUSE_LOAD', key, { locationId, stopId, expectedTripVersion, ...(visit ? { visit } : {}),
      ...(selection ? { checkedTaskIds: selection } : {}) }, async (tx, current) => {
      await requireWarehouse(tx, current, locationId, 'warehouses.release');
      if (!await tx.tripStop.findFirst({ where: { id: stopId, locationId }, select: { id: true } })) throw new NotFoundException('Điểm dừng không thuộc kho.');
    }, async (tx, commandId, current) => {
      const ref = await tx.tripStop.findUniqueOrThrow({ where: { id: stopId }, select: { tripId: true } });
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${ref.tripId} FOR UPDATE`;
      const stop = await tx.tripStop.findUniqueOrThrow({ where: { id: stopId } });
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: stop.tripId } });
      if (stop.locationId !== locationId || !['DISPATCHED', 'IN_PROGRESS'].includes(trip.status) || trip.version !== expectedTripVersion || !stop.actualArrivalTime || stop.actualDepartureTime) throw new ConflictException('Chuyến chưa phát hành, chưa đến kho hoặc phiên bản đã thay đổi.');
      await this.assertNoPendingCancellation(tx, trip.id);
      const stops = visit ? await this.warehouseVisit(tx, trip.id, stopId, locationId) : null;
      if (stops?.some(row => !row.actualArrivalTime || row.actualDepartureTime)) {
        throw new ConflictException('Chưa hoàn tất xác nhận xe đến cho lượt ghé.');
      }
      const pending = stops?.filter(row => row.status !== 'COMPLETED');
      const batch: string[] = [];
      if (pending) for (const row of pending) {
        if (!row.actualArrivalTime || row.actualDepartureTime ||
            !row.tasks.some(task => task.action === 'LOAD' && task.actualQuantity === null) ||
            row.tasks.some(task => task.action === 'UNLOAD' && task.actualQuantity !== task.plannedQuantity)) break;
        batch.push(row.id);
      }
      if (pending && batch[0] !== stopId) throw new ConflictException('Chưa thể xuất kiện. Hãy hoàn tất nhiệm vụ trước theo thứ tự xếp dỡ.');
      const loadIds = pending ? batch : [stopId];
      if (selection) {
        const required = await tx.stopTask.findMany({ where: {
          ...activeHubTask, tripStopId: { in: loadIds }, action: 'LOAD', actualQuantity: null,
        }, select: { id: true } });
        const checked = new Set(selection);
        if (selection.length !== required.length || required.some(task => !checked.has(task.id))) {
          throw new ConflictException({ code: 'WAREHOUSE_LOAD_SELECTION_MISMATCH', message: 'Danh sách đã tích chưa khớp các kiện cần xuất. Hãy tải lại và đối chiếu đủ kiện.' });
        }
      }
      await this.loadAtStops(tx, trip, stop.sequence, loadIds, locationId, commandId, current);
      const updated = await this.event(tx, commandId, current, trip.id, loadIds[0], 'warehouse.packages.loaded', visit ? loadIds : undefined);
      await recordWarehouseDepartureReady(tx, trip.id, commandId, current.id, new Date());
      return hubJson(updated);
    });
  }

  private async loadAtStops(tx: Prisma.TransactionClient, trip: { id: string; approvedPlanVersion: number | null },
    firstSequence: number, stopIds: string[], locationId: string, commandId: string, current: Principal) {
    const priorStop = await tx.tripStop.findFirst({ where: { ...executableHubStop, tripId: trip.id,
      sequence: { lt: firstSequence }, stopType: { in: ['PICKUP', 'DELIVERY'] }, status: { not: 'COMPLETED' } }, select: { id: true } });
    if (priorStop) throw new ConflictException('Phải hoàn tất điểm dừng trước.');

    const steps = await approvedHubPackingSteps(tx, trip);
    const tasks = await tx.stopTask.findMany({ where: { ...activeHubTask, tripStopId: { in: stopIds } }, include: { allocation: true } });
    const loads = tasks.filter(task => task.action === 'LOAD');
    const pkgId = (task: typeof tasks[number]) => task.packageId ?? task.allocation?.packageId;
    const ids = loads.map(pkgId).filter((id): id is string => !!id).sort();
    if (!ids.length || ids.length !== loads.length || new Set(ids).size !== ids.length) throw new ConflictException('Nhiệm vụ thiếu hoặc trùng kiện vật lý.');

    // Lock every affected order before locking packages, as in single-stop loading.
    const packageRows = await tx.package.findMany({ where: { id: { in: ids } }, select: { orderId: true } });
    const orderIds = [...new Set(packageRows.flatMap(p => p.orderId ? [p.orderId] : []))].sort();
    if (orderIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM packages WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
    const packages = await tx.package.findMany({ where: { id: { in: ids } }, include: { order: true } });
    if (packages.length !== ids.length || packages.some(p => !isHubOrder(p.order) || p.status !== 'ALLOCATED' || p.currentLocationId !== locationId || p.currentTripId)) throw new ConflictException('Kiện thực tế không sẵn sàng ở kho này.');
    const cargo = await tx.package.findMany({ where: { currentTripId: trip.id } });
    const now = new Date();
    const packageEvents: Prisma.PackageEventCreateManyInput[] = [];
    const orderUpdates: string[] = [];
    // Validate the actual cargo against each approved step in visit order before writing any loads.
    for (const stopId of stopIds) {
      const stopTasks = tasks.filter(task => task.tripStopId === stopId);
      const stopLoads = stopTasks.filter(task => task.action === 'LOAD');
      if (!stopLoads.length || stopLoads.some(task => task.actualQuantity !== null) ||
          stopTasks.some(task => task.action === 'UNLOAD' && task.actualQuantity !== 1)) {
        throw new ConflictException('Nhiệm vụ lấy hàng đã xử lý hoặc chưa dỡ xong hàng cần giao.');
      }
      const step = hubPackingAtStop(steps, stopTasks, cargo);
      const stopPackageIds = new Set(stopLoads.map(pkgId));
      const loaded = packages.filter(pkg => stopPackageIds.has(pkg.id));
      cargo.push(...loaded);
      assertHubPackingState(step.placements, cargo, step.validationResult);
      for (const pkg of loaded) {
        packageEvents.push({ packageId: pkg.id, eventType: 'HANDED_OVER', locationId, tripId: trip.id,
          actorUserId: current.id, occurredAt: now, metadata: { commandId, stopId } });
      }
      orderUpdates.push(...new Set(loaded.flatMap(pkg => pkg.orderId ? [pkg.orderId] : [])));
    }
    await tx.package.updateMany({ where: { id: { in: ids } }, data: { status: 'LOADED', currentLocationId: null,
      currentTripId: trip.id, positionObservedAt: now, version: { increment: 1 } } });
    await tx.packageEvent.createMany({ data: packageEvents });
    for (const orderId of orderUpdates) {
      const order = await tx.order.update({ where: { id: orderId }, data: { version: { increment: 1 } }, select: { id: true, version: true, customerId: true } });
      await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: order.id, aggregateVersion: order.version, eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: order.customerId, locationIds: [locationId] } }, tx);
    }
    await tx.stopTask.updateMany({ where: { id: { in: loads.map(task => task.id) } }, data: { actualQuantity: 1 } });
    await tx.tripStop.updateMany({ where: { id: { in: stopIds } }, data: { status: 'COMPLETED' } });
  }
  private async warehouseVisit(tx: Prisma.TransactionClient, tripId: string, stopId: string, locationId: string) {
    const visit = groupWarehouseVisits(await visitRoute(tx, tripId)).find(group => group.some(stop => stop.id === stopId));
    if (!visit || visit[0].locationId !== locationId) throw new VisitBlocked('HUB_VISIT_TARGET_CHANGED', 'Lượt ghé đã thay đổi. Hãy tải lại chuyến.');
    return visit;
  }
  private async executionTrip(tx: Prisma.TransactionClient, user: Principal, id: string, scope: ExecutionScope) {
    let access: Prisma.TripWhereInput;
    if (scope === 'driver') {
      assertPermission(user, 'driver.trips.execute');
      access = driverTripScope(user.id);
    } else if (scope === 'dispatcher') {
      access = tripFilter(user, 'trips.publish');
    } else {
      const warehouse = await requireWarehouse(tx, user, scope.locationId, 'warehouses.release');
      if (!user.grants.some(g => isWarehouseGrant(g) && g.locationId === warehouse.id &&
        g.branchId === warehouse.managingBranchId && grantAllows(g, 'warehouses.release'))) {
        throw new ForbiddenException('Chỉ nhân viên được cấp kho mới có quyền xác nhận xe đến hoặc rời.');
      }
      access = { stops: { some: { id: scope.stopId, locationId: scope.locationId } } };
    }
    const trip = await tx.trip.findFirst({ where: { id, AND: [access, hubExecutionTripFilter] } });
    if (!trip) throw new NotFoundException('Không tìm thấy chuyến liên kho tại điểm dừng hoặc trong phạm vi được cấp.');
    return trip;
  }
  async driverVisitReadiness(tx: Prisma.TransactionClient, trip: MilestoneTrip, authority: {
    allowed: boolean; acceptedPrimary: boolean; driverId: string;
  }) {
    const route = await visitRoute(tx, trip.id);
    const stops = groupWarehouseVisits(route).find(group =>
      group.some(stop => stop.stopType === 'DEPOT_END' || !stop.actualDepartureTime));
    const visit = stops?.[0].locationId ? { stopId: stops[0].id, locationId: stops[0].locationId,
      stopIds: stops.map(stop => stop.id), isFinal: stops.some(stop => stop.stopType === 'DEPOT_END') } : null;
    const inspect = async (check: (target: VisitStop[]) => Promise<unknown>) => {
      try {
        if (!authority.allowed) throw new VisitBlocked('HUB_DRIVER_EXECUTION_FORBIDDEN', 'Tài khoản không có quyền thao tác chuyến.');
        if (!['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) throw new VisitBlocked('HUB_TRIP_NOT_EXECUTABLE', 'Chuyến không ở trạng thái thực hiện.');
        if (!authority.acceptedPrimary) throw new VisitBlocked('HUB_PRIMARY_DRIVER_NOT_ACCEPTED', 'Tài xế chính cần nhận chuyến trước.');
        if (!visit || !stops) throw new VisitBlocked('HUB_NO_PENDING_VISIT', 'Không còn lượt ghé để ghi nhận.');
        await check(stops);
        return { reasonCode: null, message: null };
      } catch (error) {
        if (!(error instanceof VisitBlocked)) throw error;
        return { reasonCode: error.reasonCode, message: error.message };
      }
    };
    const [arrival, departure] = await Promise.all([
      inspect(async target => {
        checkArrival(target);
        await this.checkPriorStops(tx, trip.id, target[0]);
        await this.checkStandaloneEndArrival(tx, trip.id, target);
        await this.checkPriorResourceTrip(tx, trip, authority.driverId);
      }),
      inspect(target => this.checkDeparture(tx, trip, target, authority.driverId)),
    ]);
    return {
      arrivalReadiness: { visit, canArrive: arrival.reasonCode === null, ...arrival },
      departureReadiness: { visit, canDepart: departure.reasonCode === null, ...departure },
    };
  }

  private async checkStandaloneEndArrival(tx: Prisma.TransactionClient, tripId: string, stops: VisitStop[]) {
    if (stops.length === 1 && stops[0].stopType === 'DEPOT_END' && await tx.package.count({ where: { currentTripId: tripId } })) {
      throw new VisitBlocked('HUB_CARGO_REMAINING', 'Còn hàng chưa bàn giao trên xe.');
    }
  }

  private async acceptedDriver(tx: Prisma.TransactionClient, tripId: string, userId: string) {
    const assignments = await tx.driverAssignment.findMany({ where: { tripId, ...currentPrimaryAssignment }, include: { driver: { select: { userId: true } } }, take: 2 });
    const [assignment] = assignments;
    if (assignments.length !== 1 || assignment.status !== 'ACCEPTED' || assignment.driver.userId !== userId) {
      throw new VisitBlocked('HUB_PRIMARY_DRIVER_NOT_ACCEPTED', 'Tài xế chính cần nhận chuyến trước.');
    }
    return assignment;
  }

  private async checkPriorStops(tx: Prisma.TransactionClient, tripId: string, first: VisitStop) {
    if (await tx.tripStop.findFirst({ where: { ...executableHubStop, tripId, sequence: { lt: first.sequence },
      OR: [{ status: { not: 'COMPLETED' } }, { actualDepartureTime: null }] }, select: { id: true } })) {
      throw new VisitBlocked('HUB_PREVIOUS_VISIT_PENDING', 'Phải hoàn tất và rời điểm dừng trước.');
    }
  }

  private async driverVisitTrip(tx: Prisma.TransactionClient, user: Principal, tripId: string) {
    await driverIdentity(tx, user, 'driver.trips.execute');
    const trip = await tx.trip.findFirst({ where: { AND: [hubTripWhere(user, tripId), driverTripScope(user.id)] } });
    if (!trip) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND', message: 'Không tìm thấy chuyến trong phạm vi tài xế.' });
    return trip;
  }

  async arrive(user: Principal, tripId: string, stopId: string, version: number, key: string | undefined, locationId?: string, visit?: boolean) {
    const scope = locationId ? { locationId, stopId } : 'driver';
    const byDriver = scope === 'driver';
    const authorize = (tx: Prisma.TransactionClient, current: Principal) => byDriver
      ? this.driverVisitTrip(tx, current, tripId) : this.executionTrip(tx, current, tripId, scope);
    return this.commands.run(user, byDriver ? 'HUB_DRIVER_VISIT_ARRIVE' : 'HUB_WAREHOUSE_ARRIVE', key, { tripId, stopId, version, locationId, ...(visit ? { visit } : {}) }, async (tx, current) => { await authorize(tx, current); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await authorize(tx, current);
      const stop = await tx.tripStop.findFirst({ where: { id: stopId, tripId }, include: { tasks: { where: activeHubTask } } });
      if (trip.version !== version) throw new VisitBlocked('HUB_TRIP_VERSION_CONFLICT', 'Chuyến đã thay đổi. Hãy tải lại.');
      if (!stop?.locationId || stop.status === 'SKIPPED' || !['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) throw new VisitBlocked('HUB_VISIT_UNAVAILABLE', 'Điểm dừng không thể xác nhận đến.');
      const stops = visit || byDriver ? await this.warehouseVisit(tx, tripId, stopId, stop.locationId) : [stop];
      if (byDriver && stops[0].id !== stopId) throw new VisitBlocked('HUB_VISIT_TARGET_CHANGED', 'Hãy dùng điểm đầu của lượt ghé trong dữ liệu mới nhất.');
      await this.checkPriorStops(tx, tripId, stops[0]);
      const { pending, recorded } = checkArrival(stops);
      await this.checkStandaloneEndArrival(tx, tripId, stops);
      if (byDriver) {
        const assignment = await this.acceptedDriver(tx, tripId, current.id);
        await lockResourceProfile(tx, 'vehicle', trip.vehicleId);
        await lockResourceProfile(tx, 'driver', assignment.driverId);
        await this.checkPriorResourceTrip(tx, trip, assignment.driverId);
      }
      // A legacy arrival can cover just the first stop of this physical visit.
      // Extend its timestamp without registering another vehicle arrival.
      const now = recorded ?? new Date();
      for (const row of pending) await tx.tripStop.update({ where: { id: row.id }, data: { status: row.tasks.length ? 'ARRIVED' : 'COMPLETED', actualArrivalTime: now } });
      if (recorded) {
        const updated = await this.event(tx, commandId, current, tripId, pending[0].id,
          'warehouse.hub.visit.resumed', pending.map(row => row.id));
        await recordWarehouseDepartureReady(tx, tripId, commandId, current.id, new Date());
        return hubJson({ id: updated.id, version: updated.version, status: updated.status });
      }
      await tx.$queryRaw`SELECT id FROM vehicles WHERE id=${trip.vehicleId} FOR UPDATE`;
      const vehicle = await tx.vehicle.findUniqueOrThrow({ where: { id: trip.vehicleId } });
      const position = { locationId: stop.locationId, latitude: stop.latitude, longitude: stop.longitude };
      if (!confirmedVehiclePresence(vehicle, position)) {
        await tx.vehicle.update({ where: { id: vehicle.id }, data: warehouseArrivalData(position, now) });
      }
      const updated = await this.event(tx, commandId, current, tripId, stopId, 'warehouse.hub.arrived', visit || byDriver ? pending.map(row => row.id) : undefined);
      await recordWarehouseDepartureReady(tx, tripId, commandId, current.id, now);
      return hubJson({ id: updated.id, version: updated.version, status: updated.status });
    });
  }
  async depart(user: Principal, tripId: string, stopId: string, version: number, key: string | undefined, locationId?: string, visit?: boolean) {
    const scope = locationId ? { locationId, stopId } : 'driver';
    const byDriver = scope === 'driver';
    const authorize = (tx: Prisma.TransactionClient, current: Principal) => byDriver
      ? this.driverVisitTrip(tx, current, tripId) : this.executionTrip(tx, current, tripId, scope);
    return this.commands.run(user, byDriver ? 'HUB_DRIVER_VISIT_DEPART' : 'HUB_WAREHOUSE_DEPART', key, { tripId, stopId, version, locationId, ...(visit ? { visit } : {}) }, async (tx, current) => { await authorize(tx, current); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await authorize(tx, current);
      const stop = await tx.tripStop.findFirst({ where: { id: stopId, tripId, locationId: { not: null } }, include: { tasks: { where: activeHubTask } } });
      if (trip.version !== version) throw new VisitBlocked('HUB_TRIP_VERSION_CONFLICT', 'Chuyến đã thay đổi. Hãy tải lại.');
      if (!stop?.locationId || stop.status === 'SKIPPED' || !['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) throw new VisitBlocked('HUB_VISIT_UNAVAILABLE', 'Điểm dừng không thể xác nhận rời.');
      const stops = visit || byDriver ? await this.warehouseVisit(tx, tripId, stopId, stop.locationId) : [stop];
      if (byDriver && stops[0].id !== stopId) throw new VisitBlocked('HUB_VISIT_TARGET_CHANGED', 'Hãy dùng điểm đầu của lượt ghé trong dữ liệu mới nhất.');
      const assignment = byDriver ? await this.acceptedDriver(tx, tripId, current.id)
        : await tx.driverAssignment.findFirst({ where: { tripId, ...currentPrimaryAssignment } });
      if (!assignment) throw new ConflictException({ code: 'HUB_PRIMARY_DRIVER_REQUIRED', message: 'Cần có tài xế chính hợp lệ trước khi xe rời kho.' });
      if (!trip.actualStartTime && assignment.status !== 'ACCEPTED') {
        throw new ConflictException({ code: 'HUB_PRIMARY_DRIVER_NOT_ACCEPTED', message: 'Chờ tài xế chính nhận chuyến trên ứng dụng trước khi xác nhận xe rời kho.' });
      }
      await lockResourceProfile(tx, 'vehicle', trip.vehicleId);
      await lockResourceProfile(tx, 'driver', assignment.driverId);
      const now = new Date();
      await this.checkDeparture(tx, trip, stops, assignment.driverId, now);
      return this.applyDeparture(tx, trip, stops, assignment.driverId, commandId, current, now, visit || byDriver);
    });
  }

  private async checkDeparture(tx: Prisma.TransactionClient, trip: MilestoneTrip, stops: VisitStop[], driverId: string, now = new Date()) {
    if (stops.some(stop => stop.stopType === 'DEPOT_END')) throw new VisitBlocked('HUB_FINAL_VISIT_USE_FINISH', 'Dùng Hoàn thành chuyến tại điểm kết thúc.');
    if (stops.some(stop => stop.actualDepartureTime)) throw new VisitBlocked('HUB_VISIT_ALREADY_DEPARTED', 'Lượt ghé đã ghi nhận xe rời.');
    if (stops.some(stop => !stop.actualArrivalTime)) throw new VisitBlocked('HUB_VISIT_ARRIVAL_REQUIRED', 'Chờ xác nhận xe đến toàn bộ lượt ghé.');
    if (stops.some(stop => stop.status !== 'COMPLETED' || stop.tasks.some(task => task.actualQuantity !== task.plannedQuantity))) {
      throw new VisitBlocked('HUB_HANDOFF_PENDING', 'Còn kiện chưa được kho xác nhận bàn giao tại lượt ghé.');
    }
    if (!trip.actualStartTime && now < trip.plannedStartTime) {
      throw new VisitBlocked('HUB_TRIP_DEPARTURE_TOO_EARLY',
        `Chưa đến giờ khởi hành theo kế hoạch (${trip.plannedStartTime.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}).`);
    }
    await this.checkPriorStops(tx, trip.id, stops[0]);
    await this.assertNoPendingCancellation(tx, trip.id);
    await this.checkPriorResourceTrip(tx, trip, driverId);
    if (gpsWarehouseDepartureEnabled()) throw new VisitBlocked('HUB_GPS_DEPARTURE_REQUIRED', 'Xe rời kho được xác nhận tự động bằng GPS.');
  }

  private async checkPriorResourceTrip(tx: Prisma.TransactionClient, trip: MilestoneTrip, driverId: string) {
    const activePriorTrip = await tx.trip.findFirst({
      where: {
        id: { not: trip.id },
        status: 'IN_PROGRESS',
        OR: [
          { vehicleId: trip.vehicleId },
          { assignments: { some: { driverId, ...currentPrimaryAssignment } } },
        ],
      },
      select: { tripNumber: true },
    });
    if (activePriorTrip) {
      throw new VisitBlocked('PRIOR_TRIP_NOT_FINISHED',
        `Xe hoặc tài xế đang thực hiện chuyến trước (${activePriorTrip.tripNumber}) chưa hoàn tất. Hãy hoàn tất chuyến trước hoặc điều phối lại.`);
    }
  }

  private async applyDeparture(tx: Prisma.TransactionClient, trip: { id: string; vehicleId: string; actualStartTime: Date | null },
    stops: { id: string; locationId: string | null }[], driverId: string, commandId: string, actor: Principal,
    now: Date, visit?: boolean, evidence?: Prisma.InputJsonObject) {
    const tripId = trip.id;
    const boundary = stops.at(-1) ?? stops[0];
    await tx.tripStop.updateMany({ where: { id: { in: stops.map(row => row.id) } }, data: { actualDepartureTime: now } });
    await tx.trip.update({ where: { id: tripId }, data: { status: 'IN_PROGRESS', actualStartTime: trip.actualStartTime ?? now } });
    await tx.vehicle.update({ where: { id: trip.vehicleId }, data: {
      status: 'ON_TRIP', warehousePresenceLocationId: null, warehousePresentSince: null,
    } });
    await tx.driver.update({ where: { id: driverId }, data: { status: 'ON_DUTY' } });
    const locationId = stops[0].locationId;
    const cargo = await tx.package.findMany({ where: { currentTripId: tripId }, select: { id: true, orderId: true } });
    const orderIds = [...new Set(cargo.flatMap(p => p.orderId ? [p.orderId] : []))];
    if (orderIds.length) {
      // Acquire order locks in the same order as loading and receipt confirmation.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
      const where = { id: { in: orderIds } };
      const updatedOrders = await tx.order.updateMany({ where, data: { status: 'IN_TRANSIT', version: { increment: 1 } } });
      if (updatedOrders.count !== orderIds.length) throw new ConflictException('Danh sách đơn trên xe đã thay đổi.');
      const orders = await tx.order.findMany({ where, select: { id: true, status: true, version: true, branchId: true, customerId: true } });
      await tx.orderEvent.createMany({ data: orders.map(order => ({
        orderId: order.id, commandId, actorUserId: actor.id, eventType: 'HUB_DEPARTED', toStatus: order.status,
        payload: { tripId, stopId: boundary.id, auditBranchIds: [order.branchId] },
      })) });
      await this.outbox.enqueueMany(orders.map(order => ({
        aggregateType: 'Order', aggregateId: order.id, aggregateVersion: order.version, eventType: 'HUB_ORDER_UPDATED',
        payload: { orderId: order.id, customerId: order.customerId, locationIds: [locationId] },
      })), tx);
    }
    if (cargo.length) await tx.packageEvent.createMany({ data: cargo.map(pkg => ({
      packageId: pkg.id, eventType: 'DEPARTED', tripId, locationId, actorUserId: actor.id, occurredAt: now, metadata: { commandId },
    })) });
    const updated = await this.event(tx, commandId, actor, tripId, boundary.id, evidence ? 'warehouse.hub.departed_gps' : 'warehouse.hub.departed', visit ? stops.map(row => row.id) : undefined, now, evidence);
    await activateApprovedTripSuffix(tx, tripId, boundary.id, updated.version, now, actor.id);
    return hubJson({ id: updated.id, version: updated.version, status: updated.status });
  }

  async observeGpsDeparture(tx: Prisma.TransactionClient, actor: Principal, tripId: string, executionId: string, now: Date) {
    if (!gpsWarehouseDepartureEnabled()) return;
    const candidate = await readyWarehouseVisit(tx, tripId, now);
    if (!candidate || !candidate.first.actualArrivalTime) return;
    const readiness = await findWarehouseDepartureReady(tx, candidate);
    if (!readiness) {
      const command = await this.gpsObservationCommand(tx, actor.id, tripId, executionId);
      await recordWarehouseDepartureReady(tx, tripId, command, actor.id, now);
      return;
    }
    const rows = await tx.gpsEvent.findMany({
      where: { tripId, executionSessionId: executionId, measuredAt: { gte: new Date(Math.max(
        +candidate.first.actualArrivalTime, +now - 120_000,
      )), lte: now }, receivedAt: { lte: now } },
      orderBy: [{ measuredAt: 'desc' }, { sequence: 'desc' }], take: 30,
      select: { measuredAt: true, latitude: true, longitude: true, accuracyM: true },
    });
    const samples = rows.reverse().map(row => ({
      measuredAt: row.measuredAt, latitude: row.latitude.toNumber(), longitude: row.longitude.toNumber(),
      accuracyM: row.accuracyM?.toNumber() ?? null,
    }));
    const departedAt = warehouseDepartureEvidence(candidate.first, samples, readiness.occurredAt);
    if (departedAt) {
      await lockResourceProfile(tx, 'vehicle', candidate.trip.vehicleId);
      await lockResourceProfile(tx, 'driver', candidate.assignment.driverId);
      if (!await readyWarehouseVisit(tx, tripId, now)) return;
      const token = await this.gpsObservationCommand(tx, actor.id, tripId, executionId);
      await this.applyDeparture(tx, candidate.trip, candidate.stops, candidate.assignment.driverId, token, actor,
        departedAt, true, { source: 'GPS', executionSessionId: executionId, readyAt: readiness.occurredAt.toISOString() });
    }
  }

  private async gpsObservationCommand(tx: Prisma.TransactionClient, actorUserId: string, tripId: string, executionId: string) {
    const id = randomUUID();
    await tx.processedCommand.create({ data: {
      id, actorUserId, commandType: 'HUB_GPS_WAREHOUSE_OBSERVATION', idempotencyKey: id,
      requestHash: id, status: 'COMPLETED', result: { tripId, executionId },
    } });
    return id;
  }

  private async assertNoPendingCancellation(tx: Prisma.TransactionClient, tripId: string) {
    if (await tx.stopTask.count({ where: { tripStop: { tripId }, ...activeHubTask, order: { hubCancelReason: { not: null } } } })) {
      throw new VisitBlocked('HUB_CANCEL_UNLOAD_PENDING', 'Chờ kho xác nhận nhận lại kiện của đơn đang yêu cầu hủy.');
    }
  }

  async cancel(user: Principal, tripId: string, dto: HubCancelDto, key?: string) {
    const authorize = async (tx: Prisma.TransactionClient, current: Principal) => {
      const trip = await tx.trip.findFirst({
        where: { id: tripId, AND: [tripFilter(current, 'trips.publish'), hubExecutionTripFilter] },
      });
      if (!trip) throw new NotFoundException('Không tìm thấy chuyến liên kho trong phạm vi được cấp.');
      return trip;
    };
    return this.commands.run(user, 'HUB_TRIP_CANCEL', key, { tripId, ...dto }, async (tx, current) => {
      await authorize(tx, current);
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await authorize(tx, current);
      if (!['DRAFT', 'PLANNED', 'DISPATCHED', 'IN_PROGRESS'].includes(trip.status) || trip.version !== dto.version) {
        throw new ConflictException('Chuyến đã thay đổi hoặc không ở trạng thái có thể hủy.');
      }
      await this.assertNoPendingCancellation(tx, tripId);
      const [move, loadedTask, custody, event] = await Promise.all([
        tx.tripStop.findFirst({ where: { tripId, OR: [{ actualArrivalTime: { not: null } }, { actualDepartureTime: { not: null } }] }, orderBy: { sequence: 'desc' } }),
        tx.stopTask.count({ where: { tripStop: { tripId }, actualQuantity: { gt: 0 } } }),
        tx.package.count({ where: { currentTripId: tripId } }),
        tx.packageEvent.findFirst({ where: { tripId, eventType: { in: ['HANDED_OVER', 'DEPARTED', 'WAREHOUSE_RECEIVED', 'WAREHOUSE_DISCREPANCY'] } }, select: { id: true } }),
      ]);
      if (loadedTask || custody || event) throw new ConflictException({ code: 'HUB_TRIP_ALREADY_HANDLED', message: 'Chuyến đã bàn giao kiện. Cần xử lý hàng thực tế trước khi thay đổi chuyến.' });
      if ((trip.actualStartTime || trip.status === 'IN_PROGRESS') && (!move?.locationId || !move.actualArrivalTime || move.actualDepartureTime)) {
        throw new ConflictException({ code: 'HUB_EMPTY_VEHICLE_MOVING', message: 'Xe đang di chuyển. Cần xác nhận xe tại kho trước khi hủy và giải phóng lịch.' });
      }
      const allocations = await tx.allocation.findMany({ where: { tripId, releasedAt: null }, select: {
        id: true, packageId: true, orderItem: { select: { orderId: true } },
      } });
      const packageIds = [...new Set(allocations.flatMap(a => a.packageId ? [a.packageId] : []))].sort();
      const orderIds = [...new Set(allocations.map(a => a.orderItem.orderId))].sort();
      if (packageIds.length !== allocations.length) throw new ConflictException('Phân bổ chuyến chưa đối soát đủ kiện.');
      if (orderIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`);
      if (packageIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM packages WHERE id IN (${Prisma.join(packageIds)}) ORDER BY id FOR UPDATE`);
      const now = new Date();
      const restored = await tx.package.updateMany({
        where: { id: { in: packageIds }, currentTripId: null, currentLocationId: { not: null }, status: 'ALLOCATED',
          allocations: { none: { tripId: { not: tripId }, releasedAt: null } } },
        data: { status: 'READY', version: { increment: 1 } },
      });
      if (restored.count !== packageIds.length) throw new ConflictException('Vị trí hoặc phân bổ kiện đã thay đổi. Hãy đối soát trước khi hủy.');
      await tx.stopTask.updateMany({ where: { ...activeHubTask, tripStop: { tripId } }, data: { cancelledAt: now } });
      await tx.allocation.updateMany({ where: { id: { in: allocations.map(a => a.id) } }, data: { status: 'RELEASED', releasedAt: now } });
      await tx.resourceReservation.updateMany({ where: { tripId, status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] } }, data: { status: 'RELEASED' } });
      await tx.driverAssignment.updateMany({
        where: { tripId, actualEndTime: null, status: { in: ['OFFERED', 'ASSIGNED', 'ACCEPTED', 'ACTIVE'] } },
        data: { status: 'CANCELLED', version: { increment: 1 } },
      });
      await tx.trip.update({ where: { id: tripId }, data: { status: 'CANCELLED', ...(trip.actualStartTime ? { actualEndTime: now } : {}) } });
      await tx.driverExecutionSession.updateMany({ where: { tripId, revokedAt: null }, data: { revokedAt: now } });
      if (trip.actualStartTime && move?.actualArrivalTime) {
        await tx.vehicle.update({ where: { id: trip.vehicleId }, data: { status: 'AVAILABLE', currentLatitude: move.latitude, currentLongitude: move.longitude, lastLocationAt: move.actualArrivalTime } });
        await tx.driver.updateMany({ where: { assignments: { some: { tripId, role: 'PRIMARY' } } }, data: { status: 'AVAILABLE' } });
      }
      for (const orderId of orderIds) {
        const active = await tx.allocation.count({ where: { orderItem: { orderId }, releasedAt: null } });
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { stops: { select: { locationId: true } } } });
        const updated = await tx.order.update({ where: { id: orderId }, data: { version: { increment: 1 },
          ...(!active && order.status === 'ASSIGNED' ? { status: 'CONFIRMED' } : {}),
        } });
        await tx.orderEvent.create({ data: { orderId, commandId, actorUserId: current.id, eventType: 'HUB_TRIP_CANCELLED',
          fromStatus: order.status, toStatus: updated.status, payload: { tripId, reason: dto.reason.trim(), auditBranchIds: [order.branchId] } } });
        await this.outbox.enqueue({ aggregateType: 'Order', aggregateId: orderId, aggregateVersion: updated.version,
          eventType: 'HUB_ORDER_UPDATED', payload: { orderId, customerId: updated.customerId, locationIds: order.stops.flatMap(s => s.locationId ? [s.locationId] : []) } }, tx);
      }
      await tx.auditLog.create({ data: { entityType: 'Trip', entityId: tripId, action: 'HUB_TRIP_CANCELLED',
        actorUserId: current.id, performedBy: current.id, changeSummary: { commandId, reason: dto.reason.trim(), orderIds, packageIds, branchId: trip.managingBranchId } } });
      const updated = await this.event(tx, commandId, current, tripId, undefined, 'dispatcher.hub.cancelled');
      return hubJson({ id: tripId, version: updated.version, status: updated.status });
    });
  }

  async finish(user: Principal, tripId: string, version: number, key?: string, scope: 'driver' | 'dispatcher' = 'driver') {
    const authorize = (tx: Prisma.TransactionClient, current: Principal) => this.executionTrip(tx, current, tripId, scope);
    return this.commands.run(user, scope === 'dispatcher' ? 'HUB_DISPATCHER_FINISH' : 'HUB_DRIVER_FINISH', key, { tripId, version }, async (tx, current) => { await authorize(tx, current); }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE`;
      const trip = await authorize(tx, current);
      if (trip.version !== version) throw new ConflictException('Chuyến chưa chạy hoặc đã thay đổi.');
      const assignment = await tx.driverAssignment.findFirst({ where: { tripId, ...currentPrimaryAssignment, status: 'ACCEPTED',
        ...(scope === 'driver' ? { driver: { userId: current.id } } : {}),
      } });
      const { readiness, end } = await checkTripFinish(tx, trip, { allowed: true, acceptedPrimary: !!assignment });
      if (!end || !assignment) {
        const code = readiness.reasonCode === 'PRIMARY_DRIVER_NOT_ACCEPTED' ? 'HUB_PRIMARY_DRIVER_NOT_ACCEPTED' : 'HUB_TRIP_NOT_FINISHED';
        throw new ConflictException({ code, reasonCode: readiness.reasonCode, message: readiness.message });
      }
      const now = new Date();
      const updated = await tx.trip.update({ where: { id: tripId }, data: { status: 'COMPLETED', actualEndTime: now, version: { increment: 1 } } });
      const completion = await tx.executionEvent.create({ data: { tripId, eventType: 'TRIP_COMPLETED', occurredAt: now,
        actorUserId: current.id, commandId, payload: { assignmentId: assignment.id, version: updated.version },
      } });
      await tx.driverAssignment.update({ where: { id: assignment.id }, data: { actualEndTime: now, completionEventId: completion.id, version: { increment: 1 } } });
      await tx.driverExecutionSession.updateMany({ where: { tripId, revokedAt: null }, data: { revokedAt: now } });
      await tx.resourceReservation.updateMany({ where: { tripId, status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] } }, data: { status: 'RELEASED' } });
      await tx.allocation.updateMany({ where: { tripId, releasedAt: null }, data: { releasedAt: now, status: 'RELEASED' } });
      await tx.vehicle.update({ where: { id: trip.vehicleId }, data: {
        status: 'AVAILABLE',
        ...warehouseArrivalData({ locationId: end.locationId, latitude: end.latitude, longitude: end.longitude }, end.actualArrivalTime),
      } });
      await tx.driver.update({ where: { id: assignment.driverId }, data: { status: 'AVAILABLE' } });
      await publishHubTripUpdate(this.outbox, tx, updated, true);
      // Surface a deferred evidence violation before the command result can be returned.
      await tx.$executeRaw`SET CONSTRAINTS trip_completion_evidence IMMEDIATE`;
      return hubJson(scope === 'dispatcher' ? { id: updated.id, version: updated.version, status: updated.status } : updated);
    });
  }
}
