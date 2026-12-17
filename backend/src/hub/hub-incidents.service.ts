import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, WarehouseReceiptItem } from '@prisma/client';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { PermissionCode, Principal, tripFilter } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService, hubJson } from './hub-command.service';
import { hubExecutionTripFilter } from './hub-access';
import { HubPageDto } from './hub.dto';

const proofSelect = { driverProof:{select:{ id:true, capturedAt:true, replacement:{select:{id:true}} }} } as const;
function attachProof<T extends {driverProof:{id:string;capturedAt:Date;replacement:{id:string}|null}|null}>(event:T) {
  const {driverProof,...rest}=event;
  return {...rest,driverProof:driverProof ? {id:driverProof.id,capturedAt:driverProof.capturedAt,isCurrent:!driverProof.replacement} : null};
}

const states = ['OPEN', 'IN_PROGRESS', 'PENDING_REVIEW', 'RESOLVED'] as const;
const actions = ['take', 'update', 'submit', 'approve', 'return', 'withdraw', 'resolve', 'revoke_recovery'] as const;
const incidentSelect = {
  id: true, kind: true, status: true, version: true, dueAt: true, proposalTripVersion: true,
  stop: { select: { address: true } }, assignee: { select: { id: true, fullName: true } },
  returnRequested: true, returnApprovedPlanVersion: true,
  package: { select: { packageCode: true, currentLocation: { select: { name: true } }, currentTrip: { select: { tripNumber: true } },
    order: { select: { orderNumber: true } } } },
  events: { where: { receiptItemId: { not: null } }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 1,
    select: { receiptItem: { select: { result: true, condition: true, discrepancyReason: true } } } },
} satisfies Prisma.HubIncidentSelect;

export class HubIncidentQuery extends HubPageDto {
  @IsOptional() @IsIn(states) status?: typeof states[number];
  @IsOptional() @IsIn(['DRIVER']) source?: 'DRIVER';
}

export class HubIncidentCommand {
  @IsInt() @Min(1) version!: number;
  @IsIn(actions) action!: typeof actions[number];
  @IsString() @MaxLength(2000) note!: string;
  @IsOptional() @IsISO8601({ strict: true }) dueAt?: string | null;
  @IsOptional() @IsString() @MaxLength(500) evidenceRef?: string;
  @IsOptional() @IsBoolean() returnToWarehouse?: boolean;
}

export class HubBreakdownReport {
  @IsUUID() taskId!: string;
  @IsString() @MaxLength(2000) note!: string;
}

/** Called while the receipt confirmation holds the trip and package locks. */
export async function recordHubIncidentEvidence(tx: Prisma.TransactionClient, stopId: string,
  item: WarehouseReceiptItem, actorId: string, at: Date) {
  const kind = item.result === 'MISSING' || item.result === 'REJECTED' ? item.result
    : item.condition === 'DAMAGED' ? 'DAMAGED' : undefined;
  const where = { stopId_packageId: { stopId, packageId: item.packageId } };
  const current = await tx.hubIncident.findUnique({ where });
  if (!kind && !current) return;
  const incident = current ? await tx.hubIncident.update({
    where: { id: current.id }, data: {
      version: { increment: 1 },
      ...(kind && !current.returnRequested && current.returnApprovedPlanVersion === null ? { kind } : {}),
      ...(current.status === 'RESOLVED' && kind ? { status: 'OPEN', dueAt: null, assigneeId: null } : {}),
    },
  }) : kind ? await tx.hubIncident.create({ data: { stopId, packageId: item.packageId, kind, createdAt: at } }) : undefined;
  if (!incident) return;
  await tx.hubIncidentEvent.create({ data: {
    incidentId: incident.id, receiptItemId: item.id, actorId, action: 'RECEIPT',
    note: item.discrepancyReason, occurredAt: at, incidentVersion: incident.version,
  } });
}

@Injectable()
export class HubIncidentsService {
  constructor(private readonly db: PrismaService, private readonly commands: HubCommandService, private readonly outbox: OutboxService) {}

  private async trip(db: Prisma.TransactionClient, user: Principal, id: string, permission: PermissionCode) {
    const trip = await db.trip.findFirst({
      where: { id, AND: [tripFilter(user, permission), hubExecutionTripFilter] },
      select: { id: true, status: true, approvedPlanVersion: true, version: true },
    });
    if (!trip) throw new NotFoundException('Không tìm thấy chuyến liên kho trong phạm vi được cấp.');
    return trip;
  }

  async list(user: Principal, tripId: string, q: HubIncidentQuery) {
    await this.trip(this.db, user, tripId, 'trips.read');
    const where: Prisma.HubIncidentWhereInput = { stop: { tripId }, status: q.status,
      ...(q.source === 'DRIVER' ? { events: { some: { action: 'DRIVER_REPORTED' } } } : {}) };
    const [total, items] = await this.db.$transaction([
      this.db.hubIncident.count({ where }),
      this.db.hubIncident.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: q.source === 'DRIVER' ? { ...incidentSelect, events: {
          where: { action: 'DRIVER_REPORTED' }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 1,
          select: { ...proofSelect, id:true, note: true, occurredAt: true, receiptItem: { select: { result: true, condition: true, discrepancyReason: true } } },
        } } : incidentSelect,
      }),
    ]);
    return { total, items:items.map(row=>({...row,events:row.events.map(event=>'driverProof' in event ? attachProof(event) : event)})), page: q.page, pageSize: q.pageSize };
  }

  async driverReports(user: Principal, q: HubPageDto) {
    const dispatcher = {
      ...user,
      grants: user.grants.filter(grant => grant.role === 'TRANSPORT_DISPATCHER' && grant.scopeType === 'BRANCH'),
    };
    const where: Prisma.HubIncidentEventWhereInput = {
      action: 'DRIVER_REPORTED',
      incident: { stop: { trip: tripFilter(dispatcher, 'trips.read', q.branchId) } },
    };
    const [total, rows] = await this.db.$transaction([
      this.db.hubIncidentEvent.count({ where }),
      this.db.hubIncidentEvent.findMany({
        where, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: {
          ...proofSelect, incidentId:true, id: true, note: true, observedAt: true, occurredAt: true,
          actor: { select: { fullName: true } },
          incident: { select: {
            package: { select: { packageCode: true, order: { select: { orderNumber: true } } } },
            stop: { select: { address: true, location: { select: { name: true } }, trip: { select: { id:true, tripNumber: true } } } },
          } },
        },
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const items = rows.map(({ actor, incident: { stop, package: pkg }, ...event }) => ({
      ...attachProof(event), tripId:stop.trip.id, eventId:event.id,
      driverName: actor?.fullName ?? null,
      tripNumber: stop.trip.tripNumber,
      locationName: stop.location?.name ?? stop.address,
      packageCode: pkg.packageCode,
      orderNumber: pkg.order?.orderNumber ?? null,
    }));
    return { total, items, page: q.page, pageSize: q.pageSize };
  }

  async detail(user: Principal, tripId: string, id: string) {
    await this.trip(this.db, user, tripId, 'trips.read');
    const incident = await this.db.hubIncident.findFirst({ where: { id, stop: { tripId } }, select: incidentSelect });
    if (!incident) throw new NotFoundException('Không tìm thấy hồ sơ sự cố trên chuyến.');
    return incident;
  }

  async history(user: Principal, tripId: string, id: string, q: HubPageDto) {
    await this.trip(this.db, user, tripId, 'trips.read');
    if (!await this.db.hubIncident.findFirst({ where: { id, stop: { tripId } }, select: { id: true } })) {
      throw new NotFoundException('Không tìm thấy hồ sơ sự cố trên chuyến.');
    }
    const where = { incidentId: id };
    const [total, items] = await this.db.$transaction([
      this.db.hubIncidentEvent.count({ where }),
      this.db.hubIncidentEvent.findMany({ where, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: { ...proofSelect, id: true, action: true, note: true, evidenceRef: true, occurredAt: true, tripVersion: true, incidentVersion: true,
          actor: { select: { fullName: true } }, receiptItem: { select: { result: true, condition: true,
            receipt: { select: { id: true, receiptNumber: true } } } },
        },
      }),
    ]);
    return { total, items:items.map(attachProof), page: q.page, pageSize: q.pageSize };
  }

  async reportBreakdown(user: Principal, tripId: string, dto: HubBreakdownReport, key?: string) {
    const note = dto.note.trim();
    if (!note) throw new BadRequestException('Cần mô tả sự cố xe.');
    return this.commands.run(user, 'HUB_BREAKDOWN_REPORT', key, { tripId, ...dto }, async (tx, current) => {
      await this.trip(tx, current, tripId, 'trips.publish');
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId} FOR UPDATE`;
      const trip = await this.trip(tx, current, tripId, 'trips.publish');
      const task = await tx.stopTask.findFirst({ where: { id: dto.taskId, action: 'UNLOAD', cancelledAt: null,
        plannedQuantity: 1, OR: [{ actualQuantity: null }, { actualQuantity: 0 }],
        package: { currentTripId: tripId, status: { in: ['LOADED', 'DAMAGED'] } },
        tripStop: { tripId, actualDepartureTime: null, locationId: { not: null } } },
        select: { packageId: true, tripStopId: true },
      });
      if (trip.status !== 'IN_PROGRESS' || !task?.packageId) throw new ConflictException('Kiện phải còn trên xe ở chuyến đang chạy và có điểm dỡ chưa thực hiện.');
      const existing = await tx.hubIncident.findUnique({ where: { stopId_packageId: { stopId: task.tripStopId, packageId: task.packageId } } });
      if (existing) throw new ConflictException('Kiện đã có hồ sơ tại điểm dừng. Cập nhật sự cố xe trong hồ sơ đó.');
      const incident = await tx.hubIncident.create({ data: { stopId: task.tripStopId, packageId: task.packageId, kind: 'BREAKDOWN' } });
      await tx.hubIncidentEvent.create({ data: { incidentId: incident.id, action: 'REPORT_BREAKDOWN', actorId: current.id,
        note, tripVersion: trip.version, incidentVersion: incident.version } });
      await this.outbox.enqueue({ aggregateType: 'HubIncident', aggregateId: incident.id, aggregateVersion: incident.version,
        eventType: 'HUB_INCIDENT_UPDATED', payload: { tripId, commandId } }, tx);
      return hubJson({ id: incident.id, status: incident.status, version: incident.version });
    });
  }

  async change(user: Principal, tripId: string, id: string, dto: HubIncidentCommand, key?: string) {
    const note = dto.note.trim();
    const evidenceRef = dto.evidenceRef?.trim();
    if (!note) throw new BadRequestException('Cần ghi rõ nội dung hoặc lý do xử lý.');
    if (dto.dueAt && !/(Z|[+-]\d{2}:\d{2})$/i.test(dto.dueAt)) throw new BadRequestException('Hạn xử lý cần có múi giờ.');
    if (dto.dueAt !== undefined && !['take', 'update'].includes(dto.action)) throw new BadRequestException('Chỉ đặt hạn khi tiếp nhận hoặc cập nhật sự cố.');
    if (dto.returnToWarehouse !== undefined && dto.action !== 'submit') throw new BadRequestException('Chỉ chọn phương án giữ kiện khi trình duyệt.');
    const review = dto.action === 'approve' || dto.action === 'return';
    const permission = review || dto.action === 'revoke_recovery' ? 'trips.approve' : 'trips.publish';
    return this.commands.run(user, 'HUB_INCIDENT_CHANGE', key, { tripId, id, ...dto }, async (tx, current) => {
      await this.trip(tx, current, tripId, permission);
    }, async (tx, commandId, current) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId} FOR UPDATE`;
      const trip = await this.trip(tx, current, tripId, permission);
      const incident = await tx.hubIncident.findFirst({ where: { id, stop: { tripId } } });
      if (!incident) throw new NotFoundException('Không tìm thấy hồ sơ sự cố trên chuyến.');
      if (incident.version !== dto.version) throw new ConflictException('Sự cố đã thay đổi. Hãy tải lại hồ sơ.');
      const data: Prisma.HubIncidentUncheckedUpdateInput = { version: { increment: 1 } };
      const returning = incident.returnApprovedPlanVersion !== null;
      if (returning && ['submit', 'resolve'].includes(dto.action)) throw new ConflictException('Phương án đã duyệt cần thực hiện tại kho hoặc thu hồi trước.');
      const validateReturn = async () => {
        const eligible = await tx.stopTask.findFirst({ where: { tripStopId: incident.stopId, packageId: incident.packageId,
          action: 'UNLOAD', plannedQuantity: 1, cancelledAt: null, OR: [{ actualQuantity: null }, { actualQuantity: 0 }],
          package: { currentTripId: tripId, status: { in: ['LOADED', 'DAMAGED'] } },
          tripStop: { locationId: { not: null }, actualDepartureTime: null } }, select: { id: true } });
        if (!eligible || trip.status !== 'IN_PROGRESS' || !['REJECTED', 'BREAKDOWN'].includes(incident.kind)) {
          throw new ConflictException('Chỉ giữ kiện bị từ chối hoặc gặp sự cố xe, còn trên xe và tại đúng điểm dỡ theo kế hoạch.');
        }
      };
      if (dto.action === 'take' && ['OPEN', 'IN_PROGRESS'].includes(incident.status)) {
        data.status = 'IN_PROGRESS';
        data.assigneeId = current.id;
      } else if (incident.status === 'IN_PROGRESS' && dto.action === 'update') {
        // Keep the assigned dispatcher and record the update in history.
      } else if (incident.status === 'IN_PROGRESS' && dto.action === 'submit' && trip.approvedPlanVersion !== null &&
        ['DISPATCHED', 'IN_PROGRESS'].includes(trip.status)) {
        if (dto.returnToWarehouse) await validateReturn();
        data.status = 'PENDING_REVIEW';
        data.proposalTripVersion = trip.version;
        data.returnRequested = dto.returnToWarehouse ?? false;
      } else if (incident.status === 'PENDING_REVIEW' && (review || dto.action === 'withdraw')) {
        if (dto.action === 'approve' && incident.proposalTripVersion !== trip.version) {
          throw new ConflictException('Chuyến đã đổi phiên bản. Cần trả lại và trình phương án mới.');
        }
        data.status = 'IN_PROGRESS';
        data.proposalTripVersion = null;
        data.returnRequested = false;
        if (dto.action === 'approve' && incident.returnRequested) {
          await validateReturn();
          if (trip.approvedPlanVersion === null) throw new ConflictException('Chuyến chưa có kế hoạch đã duyệt.');
          data.returnApprovedPlanVersion = trip.approvedPlanVersion;
        }
      } else if (returning && dto.action === 'revoke_recovery') {
        data.returnApprovedPlanVersion = null;
      } else if (incident.status === 'IN_PROGRESS' && dto.action === 'resolve') {
        const latest = await tx.hubIncidentEvent.findFirst({
          where: { incidentId: id, receiptItemId: { not: null } }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          select: { receiptItem: { select: { result: true, condition: true } } },
        });
        if (!evidenceRef && !(latest?.receiptItem?.result === 'RECEIVED' && latest.receiptItem.condition === 'GOOD')) {
          throw new BadRequestException('Cần phiếu nhận tốt bổ sung hoặc mã chứng từ chứng minh đã xử lý.');
        }
        data.status = 'RESOLVED';
      } else {
        throw new ConflictException('Thao tác không phù hợp với trạng thái sự cố hoặc chuyến.');
      }
      if (dto.dueAt !== undefined) data.dueAt = dto.dueAt ? new Date(dto.dueAt) : null;
      const changed = await tx.hubIncident.update({ where: { id }, data });
      await tx.hubIncidentEvent.create({ data: {
        incidentId: id, action: dto.returnToWarehouse ? 'SUBMIT_RECOVERY' :
          dto.action === 'approve' && incident.returnRequested ? 'APPROVE_RECOVERY' : dto.action.toUpperCase(), actorId: current.id, note,
        evidenceRef, tripVersion: incident.proposalTripVersion ?? trip.version, incidentVersion: changed.version,
      } });
      await this.outbox.enqueue({ aggregateType: 'HubIncident', aggregateId: id, aggregateVersion: changed.version,
        eventType: 'HUB_INCIDENT_UPDATED', payload: { tripId, commandId } }, tx);
      return hubJson({ id, status: changed.status, version: changed.version });
    });
  }
}
