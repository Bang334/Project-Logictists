import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { Principal, tripFilter } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { RecordTripCostDto, ReviewTripCostDto, SaveTripEstimateDto, SelectCostOptionDto } from './trip-cost.dto';
import { findTripCostDraft, presentCostBreakdown } from './trip-cost-estimate';
import { OptimizationJobsService } from './optimization-jobs.service';
import { HubPageDto } from '../hub/hub.dto';

const entryFields = {
  id: true, category: true, amount: true, currency: true, occurredAt: true,
  sourceReference: true, approvalStatus: true, reviewReason: true,
} satisfies Prisma.CostEntrySelect;

const tripCostFields = {
  id: true, managingBranchId: true, status: true, version: true, approvedPlanVersion: true, actualStartTime: true,
  notes: true, plannedStartTime: true, vehicleId: true, totalDistanceKm: true,
  assignments: { where: { role: 'PRIMARY' }, select: { driverId: true } },
} satisfies Prisma.TripSelect;

function branchLead(user: Principal): Principal {
  return { ...user, grants: user.grants.filter(grant => grant.role === 'BRANCH_DISPATCH_LEAD' && grant.scopeType === 'BRANCH') };
}

function costConfirmationToken(version: number, entries: { id: string; updatedAt: Date }[]) {
  return createHash('sha256').update(JSON.stringify([version, entries.map(entry => [entry.id, entry.updatedAt.toISOString()])])).digest('hex');
}

@Injectable()
export class TripCostService {
  constructor(private readonly prisma: PrismaService, private readonly jobs: OptimizationJobsService) {}

  listActualCosts(user: Principal, page: HubPageDto) {
    const where: Prisma.TripWhereInput = {
      AND: [tripFilter(branchLead(user), 'trips.approve', page.branchId)],
      status: { in: ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED'] },
    };
    return this.prisma.$transaction(async tx => {
      const total = await tx.trip.count({ where });
      const trips = await tx.trip.findMany({
        where, orderBy: [{ plannedStartTime: 'desc' }, { id: 'desc' }],
        skip: (page.page - 1) * page.pageSize, take: page.pageSize,
        select: {
          id: true, tripNumber: true, status: true, version: true, actualEndTime: true, approvedPlanVersion: true,
          assignments: { where: { role: 'PRIMARY', status: { in: ['ASSIGNED', 'ACCEPTED', 'COMPLETED'] } },
            orderBy: [{ startTime: 'desc' }, { id: 'desc' }], take: 1, select: { driver: { select: { fullName: true } } } },
          costEntries: { where: { basis: 'ACTUAL', approvalStatus: { in: ['PENDING', 'APPROVED'] } },
            orderBy: { id: 'asc' }, select: { id: true, updatedAt: true, currency: true, amount: true, approvalStatus: true } },
        },
      });
      const estimateKeys = trips.map(trip => ({ tripId: trip.id, planVersion: trip.approvedPlanVersion ?? trip.version }));
      const estimates = estimateKeys.length ? await tx.tripCostEstimate.findMany({
        where: { approvedAt: { not: null }, OR: estimateKeys }, select: { tripId: true, amountVnd: true },
      }) : [];
      const estimateByTrip = new Map(estimates.map(estimate => [estimate.tripId, estimate.amountVnd]));
      return { total, page: page.page, pageSize: page.pageSize, items: trips.map(trip => {
        const pending = trip.costEntries.filter(entry => entry.approvalStatus === 'PENDING');
        const totals = new Map<string, { reported: Prisma.Decimal; approved: Prisma.Decimal | null }>();
        for (const entry of trip.costEntries) {
          const row = totals.get(entry.currency) ?? { reported: new Prisma.Decimal(0), approved: null };
          row.reported = row.reported.plus(entry.amount);
          if (entry.approvalStatus === 'APPROVED') row.approved = row.approved?.plus(entry.amount) ?? entry.amount;
          totals.set(entry.currency, row);
        }
        const estimate = estimateByTrip.get(trip.id);
        const reportedVnd = totals.get('VND')?.reported;
        return {
          id: trip.id, tripNumber: trip.tripNumber, status: trip.status, actualEndTime: trip.actualEndTime,
          driverName: trip.assignments[0]?.driver.fullName ?? null,
          estimateVnd: estimate?.toFixed(4) ?? null,
          actual: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, row]) => ({
            currency, reported: row.reported.toFixed(4), approved: row.approved?.toFixed(4) ?? null,
          })),
          differenceVnd: estimate && reportedVnd ? reportedVnd.minus(estimate).toFixed(4) : null,
          pendingCount: pending.length,
          confirmationToken: trip.status === 'COMPLETED' && pending.length ? costConfirmationToken(trip.version, pending) : null,
        };
      }) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  confirmActualCosts(id: string, confirmationToken: string, user: Principal) {
    const action = 'TRIP_ACTUAL_COSTS_CONFIRMED';
    return this.prisma.$transaction(async tx => {
      // Recording and reviewing individual expenses use the same trip lock.
      const trip = await this.lockTrip(tx, id, branchLead(user), 'trips.approve');
      if (trip.status !== 'COMPLETED') throw new ConflictException('Chỉ xác nhận chi phí sau khi chuyến kết thúc.');
      const previous = await tx.auditLog.findFirst({
        where: { entityType: 'Trip', entityId: id, action, changeSummary: { path: ['confirmationToken'], equals: confirmationToken } },
        select: { id: true },
      });
      if (previous) return { confirmed: true };
      const where = { tripId: id, basis: 'ACTUAL', approvalStatus: 'PENDING' } as const;
      const pending = await tx.costEntry.findMany({ where, orderBy: { id: 'asc' }, select: { id: true, updatedAt: true } });
      if (!pending.length || costConfirmationToken(trip.version, pending) !== confirmationToken) {
        throw new ConflictException('Các khoản chi đã thay đổi. Hãy tải lại để đối soát trước khi xác nhận.');
      }
      const ids = pending.map(entry => entry.id);
      const updated = await tx.costEntry.updateMany({
        where: { ...where, id: { in: ids } }, data: { approvalStatus: 'APPROVED', reviewReason: null },
      });
      if (updated.count !== ids.length) throw new ConflictException('Các khoản chi đã thay đổi. Hãy tải lại trước khi xác nhận.');
      await this.audit(tx, id, user, action, { confirmationToken, costEntryIds: ids });
      return { confirmed: true };
    });
  }

  async applyOption(jobId: string, dto: SelectCostOptionDto, user: Principal) {
    const job = await this.jobs.get(user, jobId);
    const reason = dto.costSelectionReason?.trim();
    const comparable = job.candidates.filter(option =>
      option.unassignedOrderCount === 0 && !option.deferredOrderCount && Number.isFinite(option.totalCostVnd));
    const chosen = comparable.find(option => option.candidateNumber === dto.candidateNumber);
    if (!reason && chosen && comparable.some(option => option.totalCostVnd < chosen.totalCostVnd)) {
      throw new BadRequestException('Cần ghi lý do khi chọn phương án có chi phí cao hơn phương án giao đủ đơn.');
    }
    const applied = await this.jobs.apply(user, jobId, dto.candidateNumber);
    if (reason && applied.trips.length) {
      await this.prisma.auditLog.createMany({ data: applied.trips.map(trip => ({
        entityType: 'Trip', entityId: trip.id, action: 'TRIP_COST_OPTION_SELECTED',
        performedBy: user.id, actorUserId: user.id,
        changeSummary: { jobId, candidateNumber: dto.candidateNumber, reason },
      })) });
    }
    return applied;
  }

  ledger(id: string, user: Principal, page: number) {
    const where = { id, AND: [tripFilter(user)] };
    return this.prisma.$transaction(async tx => {
      const trip = await tx.trip.findFirst({
        where, select: tripCostFields,
      });
      if (!trip) throw new NotFoundException('Không tìm thấy chuyến.');
      const planVersion = ['DRAFT', 'PLANNED'].includes(trip.status) ? trip.version : trip.approvedPlanVersion ?? trip.version;
      const actual = { tripId: id, basis: 'ACTUAL' };
      const [estimate, entries, count, approved, selection] = await Promise.all([
        ['DRAFT', 'PLANNED'].includes(trip.status) ? findTripCostDraft(tx, trip) :
          tx.tripCostEstimate.findUnique({ where: { tripId_planVersion: { tripId: id, planVersion } } }),
        tx.costEntry.findMany({
          where: actual, select: entryFields, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * 25, take: 25,
        }),
        tx.costEntry.count({ where: actual }),
        tx.costEntry.groupBy({
          by: ['currency'], where: { ...actual, approvalStatus: 'APPROVED' },
          _sum: { amount: true }, _count: { _all: true }, orderBy: { currency: 'asc' },
        }),
        tx.auditLog.findFirst({
          where: { entityType: 'Trip', entityId: id, action: 'TRIP_COST_OPTION_SELECTED' },
          select: { changeSummary: true }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
        }),
      ]);
      const approvedVnd = approved.find(row => row.currency === 'VND')?._sum.amount;
      const selectionSummary = selection?.changeSummary;
      const selectionReason = selectionSummary && typeof selectionSummary === 'object' && !Array.isArray(selectionSummary) &&
        typeof selectionSummary.reason === 'string' ? selectionSummary.reason : null;
      return {
        planVersion, estimate: estimate && { ...estimate, ...presentCostBreakdown(estimate.breakdown) }, entries, count, page,
        selectionReason,
        approved: approved.map(row => ({ currency: row.currency, amount: row._sum.amount?.toFixed(4) ?? null, count: row._count._all })),
        differenceVnd: estimate?.approvedAt && approvedVnd ? approvedVnd.minus(estimate.amountVnd).toFixed(4) : null,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  saveEstimate(id: string, dto: SaveTripEstimateDto, user: Principal) {
    return this.prisma.$transaction(async tx => {
      const trip = await this.lockTrip(tx, id, user, 'trips.publish');
      if (!['DRAFT', 'PLANNED'].includes(trip.status) || trip.approvedPlanVersion === trip.version || trip.version !== dto.planVersion) {
        throw new ConflictException('Dự toán chỉ được cập nhật trên phiên bản kế hoạch chưa duyệt.');
      }
      const key = { tripId: id, planVersion: dto.planVersion };
      const where = { tripId_planVersion: key };
      const current = await findTripCostDraft(tx, trip);
      const amountVnd = new Prisma.Decimal(dto.amountVnd);
      const sourceReference = dto.sourceReference.trim();
      if (current?.source === 'MANUAL' && current.amountVnd.equals(amountVnd) && current.sourceReference === sourceReference) {
        return current;
      }
      if (current?.revision !== dto.expectedRevision) {
        throw new ConflictException('Dự toán đã thay đổi. Hãy tải lại trước khi cập nhật.');
      }
      const values = { amountVnd, sourceReference, source: 'MANUAL', revision: randomUUID(), breakdown: Prisma.DbNull };
      const estimate = await tx.tripCostEstimate.upsert({ where, create: { ...key, ...values }, update: values });
      await this.audit(tx, id, user, 'TRIP_COST_ESTIMATED', {
        planVersion: dto.planVersion, amountVnd: estimate.amountVnd.toFixed(4), previousAmountVnd: current?.amountVnd.toFixed(4) ?? null,
      });
      return estimate;
    });
  }

  record(id: string, dto: RecordTripCostDto, user: Principal) {
    const amount = new Prisma.Decimal(dto.amountVnd);
    const occurredAt = new Date(dto.occurredAt);
    if (!amount.gt(0) || !Number.isFinite(occurredAt.getTime()) || occurredAt > new Date()) {
      throw new BadRequestException('Chi phí thực tế cần số tiền dương và thời điểm phát sinh đã qua.');
    }
    return this.prisma.$transaction(async tx => {
      const trip = await this.lockTrip(tx, id, user, 'trips.publish');
      const sourceReference = dto.sourceReference.trim();
      const previous = await tx.costEntry.findFirst({ where: { id: dto.commandId, tripId: id, basis: 'ACTUAL' }, select: entryFields });
      if (previous) {
        if (previous.category !== dto.category || !previous.amount.equals(amount) ||
            previous.occurredAt.getTime() !== occurredAt.getTime() || previous.sourceReference !== sourceReference) {
          throw new ConflictException('Mã lệnh đã được dùng với nội dung khác.');
        }
        return previous;
      }
      if (!['DISPATCHED', 'IN_PROGRESS', 'COMPLETED'].includes(trip.status) && !trip.actualStartTime) {
        throw new ConflictException('Chuyến chưa phát hành hoặc chưa thực hiện.');
      }
      const entry = await tx.costEntry.create({
        data: {
          id: dto.commandId, tripId: id, amount, occurredAt, sourceReference,
          category: dto.category, basis: 'ACTUAL', currency: 'VND', approvalStatus: 'PENDING',
        },
        select: entryFields,
      }).catch(error => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException('Mã lệnh chi phí đã được sử dụng.');
        }
        throw error;
      });
      await this.audit(tx, id, user, 'TRIP_ACTUAL_COST_RECORDED', { costEntryId: entry.id, amountVnd: entry.amount.toFixed(4) });
      return entry;
    });
  }

  review(id: string, entryId: string, dto: ReviewTripCostDto, user: Principal) {
    const reason = dto.reason?.trim() || null;
    if (dto.decision === 'REJECTED' && !reason) throw new BadRequestException('Cần nhập lý do trả lại khoản chi.');
    return this.prisma.$transaction(async tx => {
      await this.lockTrip(tx, id, user, 'trips.approve');
      const entry = await tx.costEntry.findFirst({
        where: { id: entryId, tripId: id, basis: 'ACTUAL' }, select: entryFields,
      });
      if (!entry) throw new NotFoundException('Không tìm thấy khoản chi của chuyến.');
      if (entry.approvalStatus === dto.decision && entry.reviewReason === reason) return entry;
      if (entry.approvalStatus !== 'PENDING') throw new ConflictException('Khoản chi đã được xử lý.');
      const updated = await tx.costEntry.update({
        where: { id: entryId }, data: { approvalStatus: dto.decision, reviewReason: reason }, select: entryFields,
      });
      await this.audit(tx, id, user, 'TRIP_ACTUAL_COST_REVIEWED', { costEntryId: entryId, decision: dto.decision, reason });
      return updated;
    });
  }

  private async lockTrip(tx: Prisma.TransactionClient, id: string, user: Principal, permission: 'trips.publish' | 'trips.approve') {
    const where = { id, AND: [tripFilter(user, permission)] };
    await tx.$queryRaw`SELECT id FROM trips WHERE id = ${id} FOR UPDATE`;
    const trip = await tx.trip.findFirst({
      where, select: tripCostFields,
    });
    if (!trip?.managingBranchId) throw new NotFoundException('Không tìm thấy chuyến trong phạm vi được cấp.');
    return trip;
  }

  private audit(tx: Prisma.TransactionClient, id: string, user: Principal, action: string, changeSummary: Prisma.InputJsonObject) {
    return tx.auditLog.create({
      data: { entityType: 'Trip', entityId: id, performedBy: user.id, actorUserId: user.id, action, changeSummary },
    });
  }
}
