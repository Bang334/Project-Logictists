import { ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OutboxService } from '../common/services/outbox.service';
import { hubExecutionTripFilter } from '../hub/hub-access';
import { publishHubTripUpdate } from '../hub/hub-trip-updates';
import { PrismaService } from '../prisma/prisma.service';
import { releaseRejectedDriverReservation } from './driver-reservation';

const responseWindowMs = 30 * 60 * 1000;
const reason = 'Tự động từ chối do tài xế không phản hồi trong 30 phút.';

export function responseExpired(offeredAt: Date, now: Date) {
  return now.getTime() >= offeredAt.getTime() + responseWindowMs;
}

async function databaseTime(db: Prisma.TransactionClient) {
  const [row] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return row.now;
}

// Call after locking the trip and checking replay/version, including the legacy accept route.
export async function assignmentResponseTime(db: Prisma.TransactionClient, offeredAt: Date) {
  const now = await databaseTime(db);
  if (responseExpired(offeredAt, now)) {
    throw new ConflictException({ code: 'ASSIGNMENT_RESPONSE_NOT_ALLOWED', message: reason });
  }
  return now;
}

const pending = {
  role: 'PRIMARY', status: 'ASSIGNED', respondedAt: null, actualEndTime: null,
  executionSessions: { none: {} },
  trip: { ...hubExecutionTripFilter, status: 'DISPATCHED', actualStartTime: null, actualEndTime: null },
} satisfies Prisma.DriverAssignmentWhereInput;

@Injectable()
export class AssignmentExpiry implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AssignmentExpiry.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly prisma: PrismaService, private readonly outbox: OutboxService) {}

  onModuleInit() {
    const flag = process.env.TMS_ASSIGNMENT_EXPIRY_WORKER ?? 'false';
    if (!['true', 'false'].includes(flag)) throw new Error('Invalid TMS_ASSIGNMENT_EXPIRY_WORKER');
    if (flag === 'true') void this.tick();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async tick() {
    try {
      await this.scan();
    } catch (error) {
      this.logger.error('Assignment expiry scan failed: ' + (error instanceof Error ? error.name : 'unknown'));
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.tick(), 30000);
  }

  async scan() {
    const cutoff = new Date(+(await databaseTime(this.prisma)) - responseWindowMs);
    let after: string | undefined;
    let expired = 0;
    do {
      const batch = await this.prisma.driverAssignment.findMany({
        where: { ...pending, offeredAt: { lte: cutoff }, id: { gt: after } },
        select: { id: true, tripId: true }, take: 40, orderBy: { id: 'asc' },
      });
      for (const item of batch) {
        if (this.stopped) return expired;
        try {
          if (await this.expire(item.id, item.tripId)) expired++;
        } catch (error) {
          this.logger.error(`Assignment ${item.id} expiry failed: ${error instanceof Error ? error.name : 'unknown'}`);
        }
      }
      after = batch.length === 40 ? batch[batch.length - 1].id : undefined;
    } while (after);
    return expired;
  }

  private expire(id: string, tripId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL idle_in_transaction_session_timeout = '5s'`;
      await tx.$executeRaw`SET LOCAL lock_timeout = '750ms'`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
      // Same order as Driver response. A busy trip is retried on the next scan.
      const trips = await tx.$queryRaw<{id:string}[]>`SELECT id FROM trips WHERE id=${tripId} FOR UPDATE SKIP LOCKED`;
      if (!trips.length) return false;
      const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM driver_assignments WHERE id=${id} FOR UPDATE SKIP LOCKED`;
      if (!rows.length) return false;
      const assignment = await tx.driverAssignment.findFirst({
        where: { ...pending, id, tripId },
        select: { driverId:true, offeredAt:true, startTime:true, endTime:true, version:true,
          trip: { select: { id:true, version:true } } },
      });
      if (!assignment) return false;
      const now = await databaseTime(tx);
      if (!responseExpired(assignment.offeredAt, now)) return false;
      await releaseRejectedDriverReservation(tx, { tripId, driverId: assignment.driverId,
        startTime: assignment.startTime, endTime: assignment.endTime });
      await tx.driverAssignment.update({
        where: { id, version: assignment.version, status: 'ASSIGNED', respondedAt: null },
        data: { status:'REJECTED', respondedAt: now, rejectionReason: reason, version:{increment:1} },
      });
      await tx.auditLog.create({ data: {
        entityType:'DriverAssignment', entityId:id, action:'DRIVER_ASSIGNMENT_EXPIRED',
        performedBy:'system:assignment-expiry', changeSummary: {
          tripId, offeredAt:assignment.offeredAt.toISOString(), expiredAt:now.toISOString(), reason,
        },
      } });
      await publishHubTripUpdate(this.outbox, tx, assignment.trip, true);
      return true;
    }, { timeout: 10000 });
  }
}
