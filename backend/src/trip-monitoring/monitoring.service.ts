import { gpsTrail } from './gps-trail';
import { gpsHealthFor } from './gps-health';
import { hubOrderModeSelect, isHubOrder } from '../orders/hub-order-mode';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PodFile, Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { hubExecutionTripFilter } from '../hub/hub-access';
import { monitoringScope } from './monitoring-scope';
import { PrismaService, READ_REPEATABLE_TX_OPTIONS } from '../prisma/prisma.service';
import { StorageService } from '../common/services/storage.service';
import { MonitoringPageQuery, MonitoringQuery } from './monitoring.dto';
import { hubDeliveredPackages, hubMonitoringDetail, isHubTrip } from './hub-monitoring';
import { driverGpsFreshnessMs } from '../hub-driver/gps.boundary';
import { predictShopArrivals, presentShopLiveTrips, readShopLiveTrips } from '../hub/shop-live-tracking';
import { gpsWarehouseDepartureEnabled } from '../hub/warehouse-departure';

const headerSelect = {
  id: true, tripNumber: true, status: true, version: true, updatedAt: true, hubRelayLeg: true,
  plannedStartTime: true, plannedEndTime: true, actualStartTime: true, actualEndTime: true,
  managingBranch: { select: { id: true, name: true } },
  vehicle: { select: { id: true, plateNumber: true } },
  assignments: { orderBy: { id: 'asc' }, select: {
    id: true, status: true, role: true, startTime: true, endTime: true, actualEndTime: true,
    offeredAt: true, respondedAt: true, rejectionReason: true, startStopId: true, endStopId: true,
    _count: { select: { executionSessions: true } },
    driver: { select: { id: true, fullName: true } },
  } },
} satisfies Prisma.TripSelect;
const detailHeaderSelect = {
  ...headerSelect,
  assignments: {
    ...headerSelect.assignments,
    select: { ...headerSelect.assignments.select, driver: { select: { id: true, fullName: true, phone: true } } },
  },
} satisfies Prisma.TripSelect;
type Header = Prisma.TripGetPayload<{ select: typeof headerSelect }>;
type Fix = { measuredAt: Date; revokedAt: Date | null; expiresAt: Date };

function currentDriver(trip: Header) {
  const active = trip.assignments.filter(a => a.role === 'PRIMARY' && a.status === 'ACCEPTED' && !a.actualEndTime);
  return active.length === 1 ? active[0] : undefined;
}

function gpsStatus(trip: Header, fix: Fix | undefined, now: number) {
  if (trip.status !== 'IN_PROGRESS') return null;
  if (!fix) return trip.actualStartTime && now - trip.actualStartTime.getTime() < driverGpsFreshnessMs ? 'WAITING' : 'MISSING';
  return !fix.revokedAt && fix.expiresAt.getTime() > now && now - fix.measuredAt.getTime() <= driverGpsFreshnessMs
    ? 'FRESH' : 'STALE';
}

// One indexed lookup per running trip on the authorized page. No coordinates in list responses.
async function pageFixes(db: Prisma.TransactionClient, trips: Header[]) {
  const targets = trips.flatMap(t => {
    const a = currentDriver(t);
    return t.status === 'IN_PROGRESS' && a
      ? [Prisma.sql`(${t.id}::text, ${a.id}::text, ${a.driver.id}::text, ${t.vehicle.id}::text)`] : [];
  });
  const fixes = new Map<string, Fix>();
  if (targets.length) {
    const rows = await db.$queryRaw<(Fix & { id: string })[]>`
      SELECT t.id, latest.* FROM (VALUES ${Prisma.join(targets)}) AS t(id, assignment, driver, vehicle)
      CROSS JOIN LATERAL (
        SELECT g."measuredAt", s."revokedAt", s."expiresAt"
        FROM gps_events g JOIN driver_execution_sessions s ON s.id = g."executionSessionId"
        WHERE g."measuredAt" <= ${new Date()} AND g."tripId" = t.id AND s."tripId" = t.id AND s."assignmentId" = t.assignment
          AND g."vehicleId" = t.vehicle AND g."driverId" = t.driver
        ORDER BY g."measuredAt" DESC, g."receivedAt" DESC, g.id DESC LIMIT 1
      ) latest`;
    for (const row of rows) fixes.set(row.id, row);
  }
  return fixes;
}

const eventSelect = { id: true, eventType: true, tripStopId: true, stopTaskId: true, occurredAt: true, receivedAt: true, sourceSnapshotId: true } satisfies Prisma.ExecutionEventSelect;
const podSelect = { id: true, uploadStatus: true, mediaType: true, sizeBytes: true, capturedAt: true, uploadedAt: true, discardedAt: true } satisfies Prisma.PodFileSelect;
const podLinks = { tripStopId: true, assignment: { select: { tripId: true } }, sourceSnapshot: { select: { tripId: true } } } satisfies Prisma.PodFileSelect;

@Injectable()
export class MonitoringService {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  private scope(user: Principal, branchId?: string): Prisma.TripWhereInput {
    return monitoringScope(user, branchId);
  }
  private async trip<S extends Prisma.TripSelect>(db: Prisma.TransactionClient, user: Principal, id: string, select: S) {
    const trip = await db.trip.findFirst({ where: { id, ...this.scope(user) }, select });
    if (!trip) throw new NotFoundException('Chuyến không tồn tại hoặc ngoài phạm vi được cấp');
    return trip;
  }
  async latestPosition(user: Principal, id: string) {
    return this.prisma.$transaction(async db => {
      const trip = await this.trip(db, user, id, headerSelect);
      if (trip.status !== 'IN_PROGRESS') return { position: null };
      const gpsHealth = (await gpsHealthFor(db, [trip])).get(id);
      const assignment = currentDriver(trip);
      if (!assignment) return { position: null, gpsHealth, gpsStatus: gpsStatus(trip, undefined, Date.now()) };
      const gps = await db.gpsEvent.findFirst({
        where: { tripId: id, measuredAt: { lte: new Date() }, driverId: assignment.driver.id, vehicleId: trip.vehicle.id, executionSession: { tripId: id, assignmentId: assignment.id } },
        orderBy: [{ measuredAt: 'desc' }, { receivedAt: 'desc' }, { id: 'desc' }],
        select: { latitude: true, longitude: true, accuracyM: true, measuredAt: true, receivedAt: true, executionSession: { select: { revokedAt: true, expiresAt: true } } },
      });
      if (!gps?.executionSession) return { position: null, gpsHealth, gpsStatus: gpsStatus(trip, undefined, Date.now()) };
      const freshness = gpsStatus(trip, { measuredAt: gps.measuredAt, ...gps.executionSession }, Date.now());
      const trail = trip.actualStartTime ? await gpsTrail(db, {
        tripId: id, driverId: assignment.driver.id, vehicleId: trip.vehicle.id, assignmentId: assignment.id,
      }, trip.actualStartTime, gps.measuredAt) : [];
      return { gpsHealth, gpsStatus: freshness, trail, position: { accuracyM: gps.accuracyM?.toNumber() ?? null, latitude: Number(gps.latitude), longitude: Number(gps.longitude),
        measuredAt: gps.measuredAt, receivedAt: gps.receivedAt, freshness,
      } };
    }, READ_REPEATABLE_TX_OPTIONS);
  }
  async resources(user: Principal, q: MonitoringQuery) {
    const trips = this.scope(user, q.branchId);
    const [vehicles, drivers] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { trips: { some: trips }, plateNumber: { contains: q.search?.trim() || '', mode: 'insensitive' } }, select: { id: true, plateNumber: true }, orderBy: [{ plateNumber: 'asc' }, { id: 'asc' }], take: 30 }),
      this.prisma.driver.findMany({ where: { assignments: { some: { trip: trips } }, fullName: { contains: q.search?.trim() || '', mode: 'insensitive' } }, select: { id: true, fullName: true }, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], take: 30 }),
    ]);
    return { vehicles, drivers };
  }
  async list(user: Principal, q: MonitoringQuery) {
    if (q.from && q.to && new Date(q.from) >= new Date(q.to)) throw new BadRequestException('Khoảng khởi hành phải có từ < đến');
    if (q.from && q.to && Date.parse(q.to) - Date.parse(q.from) > 366 * 86400000) throw new BadRequestException('Khoảng lọc tối đa 366 ngày');
    const search = q.search?.trim();
    const where: Prisma.TripWhereInput = { AND: [this.scope(user, q.branchId), {
      status: q.status, vehicleId: q.vehicleId,
      ...(q.driverId ? { assignments: { some: { driverId: q.driverId } } } : {}),
      ...((q.from || q.to) ? { [q.timeBasis || 'plannedStartTime']: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lt: new Date(q.to) } : {}) } } : {}),
      ...(search ? { OR: [{ tripNumber: { contains: search, mode: 'insensitive' } }, { vehicle: { plateNumber: { contains: search, mode: 'insensitive' } } }, { assignments: { some: { driver: { fullName: { contains: search, mode: 'insensitive' } } } } }] } : {}),
    }] };
    return this.prisma.$transaction(async db => {
      const orderBy: Prisma.TripOrderByWithRelationInput[] = [{plannedStartTime:'desc'},{id:'desc'}];
      const moving = await db.trip.findMany({where:{AND:[where,hubExecutionTripFilter,{status:'IN_PROGRESS'}]},select:headerSelect,orderBy});
      const levels = await gpsHealthFor(db,moving);
      const high = moving.filter(t=>levels.get(t.id)?.level==='HIGH');
      const warning = moving.filter(t=>levels.get(t.id)?.level==='WARNING');
      const attention = [...high,...warning];
      const skip = (q.page-1)*q.pageSize;
      const filtered = q.gpsLevel==='HIGH'?high:q.gpsLevel==='WARNING'?warning:q.gpsAttention==='true'?attention:null;
      const total = filtered ? filtered.length : await db.trip.count({where});
      const trips = filtered ? filtered.slice(skip,skip+q.pageSize) :
        await db.trip.findMany({where,select:headerSelect,orderBy,skip,take:q.pageSize});
      const ids = trips.map(t => t.id);
      const stops = await db.tripStop.findMany({ where: { tripId: { in: ids } }, select: { tripId: true, status: true,
        _count: { select: { hubIncidents: { where: { status: 'OPEN', events: { some: { action: 'DRIVER_REPORTED' } } } } } },
        tasks: { select: { packageId: true, order: { select: hubOrderModeSelect }, allocation: { select: { packageId: true } } } } } });
      const reports = await db.tripIncident.groupBy({ by:['tripId','kind','continuation'],
        where:{tripId:{in:ids},status:{in:['OPEN','ACKNOWLEDGED']}}, _count:true });
      const hubIds = ids.filter(id => stops.some(s => s.tripId === id && s.tasks.some(t => isHubOrder(t.order))));
      if (stops.some(s => hubIds.includes(s.tripId) && s.tasks.some(t => !isHubOrder(t.order)))) throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Chuyến trộn nhiệm vụ liên kho và nhiệm vụ cũ.' });

      const legacyIds = ids.filter(id => !hubIds.includes(id));
      const received = await hubDeliveredPackages(db, hubIds);
      // Only aggregate identifiers, never event payloads or POD bytes for the list.
      const delivered = legacyIds.length ? await db.deliveryResult.findMany({ where: { result: 'DELIVERED', stopTask: { tripStop: { tripId: { in: legacyIds } } } }, select: { packageId: true, stopTask: { select: { packageId: true, allocation: { select: { packageId: true } }, tripStop: { select: { tripId: true, id: true } } } }, deliveryAttempt: { select: { tripStopId: true } } } }) : [];
      if (delivered.some(r => r.deliveryAttempt.tripStopId !== r.stopTask.tripStop.id || r.packageId !== (r.stopTask.packageId || r.stopTask.allocation?.packageId))) {
        throw new ConflictException('Kết quả giao tham chiếu sai điểm/kiện; cần đối soát trước khi thống kê');
      }
      // The tab covers the full authorized inbox, independent of list filters and pagination.
      const activeReportTotal = await db.tripIncident.count({ where: {
        status: { in: ['OPEN','ACKNOWLEDGED'] },
        trip: { AND: [this.scope(user, q.branchId), hubExecutionTripFilter] },
      } });
      const fixes = await pageFixes(db, trips);
      const now = Date.now();
      return { gpsHighTotal: high.length, gpsWarningTotal: warning.length, activeReportTotal, items: trips.map(t => {
        const own = stops.filter(s => s.tripId === t.id);
        const packages = new Set(own.flatMap(s => s.tasks.flatMap(task => task.packageId || task.allocation?.packageId ? [task.packageId || task.allocation?.packageId] : [])));
        const deliveredCount = hubIds.includes(t.id) ? new Set(received.filter(r => r.tripId === t.id).map(r => r.packageId)).size : new Set(delivered.filter(r => r.stopTask.tripStop.tripId === t.id && r.deliveryAttempt.tripStopId === r.stopTask.tripStop.id && r.packageId === (r.stopTask.packageId || r.stopTask.allocation?.packageId)).map(r => r.packageId)).size;
        return { ...t, executionSource: hubIds.includes(t.id) ? 'HUB_WAREHOUSE' : undefined,
          gpsHealth: levels.get(t.id), gpsStatus: gpsStatus(t, fixes.get(t.id), now), stopCount: own.length, completedStopCount: own.filter(s => s.status === 'COMPLETED').length, packageCount: packages.size, deliveredCount,
          activeReportCount: reports.filter(r=>r.tripId===t.id).reduce((n,r)=>n+r._count,0),
          urgentReportCount: reports.filter(r=>r.tripId===t.id && (r.kind==='ACCIDENT'||r.continuation==='STOP_REQUIRED')).reduce((n,r)=>n+r._count,0),
          pendingDriverIncidentCount: own.reduce((sum, stop) => sum + stop._count.hubIncidents, 0) };
      }), total, page: q.page, pageSize: q.pageSize, fetchedAt: new Date() };
    }, READ_REPEATABLE_TX_OPTIONS);
  }

  async detail(user: Principal, id: string) {
    const result = await this.prisma.$transaction(async db => {
      const header = await this.trip(db, user, id, detailHeaderSelect);
      const trip = { ...header, assignments: header.assignments.map(({ driver: { phone, ...driver }, ...assignment }) => ({
        ...assignment,
        driver: { ...driver, ...(assignment.role !== 'FORMER_PRIMARY' &&
          (assignment.status === 'ASSIGNED' || assignment.status === 'ACCEPTED') ? { phone: phone.trim() || null } : {}) },
      })) };
      if (await isHubTrip(db, id)) {
        const fetchedAt = new Date();
        return { ...trip, ...await hubMonitoringDetail(db, id, trip.status, fetchedAt), fetchedAt,
          gpsHistory: await db.gpsAlertEvent.findMany({where:{alert:{tripId:id}},
            select:{id:true,occurredAt:true,action:true,level:true,reason:true},
            orderBy:[{occurredAt:'desc'},{version:'desc'}],take:20}),
          liveEta: gpsWarehouseDepartureEnabled() ? await readShopLiveTrips(db, null, fetchedAt, id) : undefined };
      }
      const stops = await db.tripStop.findMany({ where: { tripId: id }, orderBy: { sequence: 'asc' }, select: {
        id: true, sequence: true, stopType: true, address: true, status: true, latitude:true, longitude:true,
        plannedArrivalTime: true, plannedDepartureTime: true, actualArrivalTime: true, actualDepartureTime: true,
        tasks: { orderBy: { id: 'asc' }, select: {
          id: true, action: true, plannedQuantity: true, actualQuantity: true,
          package: { select: { id: true, packageCode: true } },
          order: { select: { id: true, orderNumber: true } },
          allocation: { select: { tripId: true, package: { select: { id: true, packageCode: true } }, orderItem: { select: { order: { select: { id: true, orderNumber: true } } } } } },
          orderStop: { select: { windowStart: true, windowEnd: true, windowBasis: true, serviceDurationMinutes: true } },
          pickupResult: { select: { outcome: true, reason: true, packageId: true, event: { select: { ...eventSelect, tripId: true } } } },
          deliveryState: { select: { state: true, pickupResult: { select: { packageId: true, event: { select: { tripId: true } } } }, lastEvent: { select: { ...eventSelect, tripId: true } } } },
          deliveryResults: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: {
            id: true, result: true, reason: true, packageId: true,
            deliveryAttempt: { select: { id: true, tripStopId: true, attemptNumber: true, occurredAt: true, recipientName: true, podFiles: { select: { ...podSelect, ...podLinks } } } },
          } },
        } },
      } });
      // Fail closed for inconsistent legacy links instead of selecting a convenient source.
      for (const stop of stops) for (const task of stop.tasks) {
        const packageId = task.package?.id || task.allocation?.package?.id;
        if ((task.allocation && task.allocation.tripId !== id) || (task.package && task.allocation?.package && task.package.id !== task.allocation.package.id) ||
          (task.order && task.allocation && task.order.id !== task.allocation.orderItem.order.id) ||
          (task.pickupResult && (task.pickupResult.packageId !== packageId || task.pickupResult.event.tripId !== id || task.pickupResult.event.stopTaskId !== task.id)) ||
          (task.deliveryState && (task.deliveryState.lastEvent.tripId !== id || task.deliveryState.lastEvent.stopTaskId !== task.id || task.deliveryState.pickupResult.packageId !== packageId || task.deliveryState.pickupResult.event.tripId !== id)) ||
          task.deliveryResults.some(r => r.packageId !== packageId || r.deliveryAttempt.tripStopId !== stop.id || r.deliveryAttempt.podFiles.some(p =>
            (p.tripStopId !== null && p.tripStopId !== stop.id) || (p.assignment !== null && p.assignment.tripId !== id) || (p.sourceSnapshot !== null && p.sourceSnapshot.tripId !== id)))) {
          throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Quan hệ dữ liệu thực thi mâu thuẫn; cần đối soát' });
        }
      }
      const snapshot = await db.tripExecutionSnapshot.findUnique({ where: { tripId: id }, select: { id: true, sourceTripVersion: true, createdAt: true } });
      const loadPlan = await db.loadPlan.findFirst({ where: { tripId: id }, orderBy: { revision: 'desc' }, select: {
        id: true, revision: true, validationStatus: true, validatorVersion: true,
        steps: { orderBy: { stepNumber: 'asc' }, select: { id: true, stepNumber: true, operationType: true, tasks: { select: { id: true } }, placements: { select: { packageId: true, xMm: true, yMm: true, zMm: true, orientation: true, effectiveLengthMm: true, effectiveWidthMm: true, effectiveHeightMm: true } } } },
      } });
      const taskIds = new Set(stops.flatMap(s => s.tasks.map(t => t.id)));
      const packageIds = new Set(stops.flatMap(s => s.tasks.map(t => t.package?.id || t.allocation?.package?.id)));
      if (loadPlan?.steps.some(s => s.tasks.some(t => !taskIds.has(t.id)) || s.placements.some(p => !packageIds.has(p.packageId)))) {
        throw new ConflictException('Load Plan tham chiếu task/kiện ngoài chuyến; cần đối soát');
      }
      const route = await db.trip.findUniqueOrThrow({ where: { id }, select: { routeGeometry: true } });
      return { ...trip, routeGeometry: route.routeGeometry, stops: stops.map(s => ({ ...s, tasks: s.tasks.map(t => ({ ...t, package: t.package || t.allocation?.package || null, order: t.order || t.allocation?.orderItem.order || null, allocation: undefined,
        deliveryState: t.deliveryState ? { state: t.deliveryState.state, lastEvent: t.deliveryState.lastEvent } : null,
        deliveryResults: t.deliveryResults.map(r => ({ ...r, deliveryAttempt: { ...r.deliveryAttempt, podFiles: r.deliveryAttempt.podFiles.map(p => ({ id: p.id, uploadStatus: p.uploadStatus, mediaType: p.mediaType, sizeBytes: p.sizeBytes, capturedAt: p.capturedAt, uploadedAt: p.uploadedAt, discardedAt: p.discardedAt })) } })),
      })) })), snapshot, loadPlan, fetchedAt: new Date() };
    }, READ_REPEATABLE_TX_OPTIONS);
    if (!('liveEta' in result) || !result.liveEta || result.executionSource !== 'HUB_WAREHOUSE') return result;
    const { liveEta, ...detail } = result;
    const predictions = await predictShopArrivals(liveEta, detail.fetchedAt);
    // Routing runs outside the transaction. Recheck scope and the latest fix before exposing an ETA.
    const latest = predictions.get(id)?.times.size ? await this.prisma.$transaction(async db => {
      await this.trip(db, user, id, headerSelect);
      return readShopLiveTrips(db, null, new Date(), id);
    }, READ_REPEATABLE_TX_OPTIONS) : liveEta;
    const liveStops = presentShopLiveTrips(latest, new Date(), predictions).trips[0]?.arrivals ?? [];
    const byStop = new Map(liveStops.map(stop => [stop.stopId, stop]));
    return { ...detail, stops: detail.stops.map(stop => {
      if (!stop.timing || stop.actualArrivalTime) return stop;
      const live = byStop.get(stop.id);
      const eta = live?.predictedAt ?? null;
      return { ...stop, timing: { status: eta && stop.plannedArrivalTime && eta > stop.plannedArrivalTime
        ? 'AT_RISK' : !eta && stop.plannedArrivalTime && detail.fetchedAt > stop.plannedArrivalTime
          ? 'ARRIVAL_UNCONFIRMED' : 'AWAITING_ARRIVAL', eta, basedOnDepartureAt: null,
        ...(live?.includedRestSec != null ? { includedRestSec: live.includedRestSec } : {}) } };
    }) };
  }
  async events(user: Principal, id: string, q: MonitoringPageQuery) {
    return this.prisma.$transaction(async db => {
      const trip = await this.trip(db, user, id, headerSelect);
      const where = { tripId: id };
      const total = await db.executionEvent.count({ where });
      const items = await db.executionEvent.findMany({ where, select: eventSelect, orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize });
      return { items, total, page: q.page, pageSize: q.pageSize, version: trip.version };
    }, READ_REPEATABLE_TX_OPTIONS);
  }
  async packageEvents(user: Principal, id: string, q: MonitoringPageQuery) {
    return this.prisma.$transaction(async db => {
      const trip = await this.trip(db, user, id, headerSelect);
      const where = { tripId: id };
      const total = await db.packageEvent.count({ where });
      const items = await db.packageEvent.findMany({ where, select: { id: true, packageId: true, eventType: true, locationId: true, warehouseReceiptItemId: true, occurredAt: true },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize });
      return { items, total, page: q.page, pageSize: q.pageSize, version: trip.version };
    }, READ_REPEATABLE_TX_OPTIONS);
  }
  async pod(user: Principal, id: string, podId: string) {
    await this.trip(this.prisma, user, id, headerSelect);
    if (await isHubTrip(this.prisma, id)) {
      const pod = await this.prisma.podFile.findFirst({ where: { id: podId, warehouseReceipt: { receiptType: 'FROM_TRIP', status: 'CONFIRMED', tripStop: { tripId: id } } },
        include: { warehouseReceipt: { select: { tripStopId: true } }, assignment: { select: { tripId: true } } } });
      if (!pod?.warehouseReceipt || pod.sourceSnapshotId || (pod.tripStopId && pod.tripStopId !== pod.warehouseReceipt.tripStopId) || (pod.assignment && pod.assignment.tripId !== id)) throw new NotFoundException('POD không thuộc phiếu nhận của chuyến được phép.');
      return this.downloadPod(user, pod);
    }
    const pod = await this.prisma.podFile.findFirst({
      where: { id: podId, deliveryAttempt: { tripStop: { tripId: id } } },
      include: {
        deliveryAttempt: { include: { results: { include: { stopTask: { select: {
          tripStopId: true, packageId: true, allocation: { select: { packageId: true } },
        } } } } } },
        assignment: { select: { tripId: true } },
        sourceSnapshot: { select: { tripId: true } },
      },
    });
    if (!pod?.deliveryAttempt || !pod.deliveryAttempt.results.length ||
      (pod.tripStopId && pod.tripStopId !== pod.deliveryAttempt.tripStopId) ||
      (pod.assignment && pod.assignment.tripId !== id) || (pod.sourceSnapshot && pod.sourceSnapshot.tripId !== id) ||
      pod.deliveryAttempt.results.some(r => r.stopTask.tripStopId !== pod.deliveryAttempt?.tripStopId || r.packageId !== (r.stopTask.packageId || r.stopTask.allocation?.packageId))) throw new NotFoundException('POD không thuộc chuyến/lần giao được phép');
    return this.downloadPod(user, pod);
  }
  private async downloadPod(user: Principal, pod: Pick<PodFile, 'id' | 'uploadStatus' | 'discardedAt' | 'mediaType' | 'storageKey' | 'checksum' | 'sizeBytes'>) {
    if (pod.uploadStatus !== 'UPLOADED' || pod.discardedAt) throw new ConflictException('POD chưa xác minh hoặc không còn khả dụng');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(pod.mediaType) || !pod.storageKey.startsWith('pod/')) throw new ConflictException('Định dạng POD không được hỗ trợ');
    const signed = new URL(await this.storage.getSignedDownloadUrl(pod.storageKey, user.id, 60), 'http://internal');
    const file = await this.storage.downloadWithSignature(pod.storageKey, user.id, Number(signed.searchParams.get('expires')), signed.searchParams.get('signature') || '');
    if (file.checksum !== pod.checksum || file.mimeType !== pod.mediaType || (pod.sizeBytes !== null && file.sizeBytes !== pod.sizeBytes)) throw new ConflictException('Nội dung POD không khớp dữ liệu đã xác minh');
    await this.prisma.auditLog.create({ data: { entityType: 'PodFile', entityId: pod.id, action: 'VIEW', performedBy: user.id, actorUserId: user.id } });
    return file;
  }
}
