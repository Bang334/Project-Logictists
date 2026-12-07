import { BadRequestException, ConflictException, Injectable, NotFoundException, NotImplementedException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Principal } from '../auth/access';
import { HubCommandService, hubJson } from '../hub/hub-command.service';
import { PrismaService } from '../prisma/prisma.service';
import { AssignmentResponseDto, DriverPageDto, DriverVersionDto } from './driver.dto';
import { assignmentSelect, projectStop, stopSelect, tripSelect } from './driver.projection';
import { driverIdentity, hubTripWhere, primary, singleOwner } from './driver.scope';

import { releaseRejectedDriverReservation } from './driver-reservation';

const responseCommand = 'HUB_DRIVER_ASSIGNMENT_RESPONSE';
const snapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } as const;

export function validateAssignmentResponse(body: AssignmentResponseDto): string | null {
  const reason = body.reason?.trim();
  if ((body.decision === 'REJECT' && !reason) || (body.decision === 'ACCEPT' && body.reason !== undefined)) {
    throw new BadRequestException({ code: 'INVALID_ASSIGNMENT_RESPONSE_REASON' });
  }
  return reason ?? null;
}

@Injectable()
export class HubDriverService {
  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService) {}

  private async scope(db: Prisma.TransactionClient, actor: Principal, tripId: string) {
    const driver = await driverIdentity(db, actor);
    const trip = await db.trip.findFirst({
      where: hubTripWhere(actor, tripId),
      select: { ...tripSelect, assignments: { where: primary, select: assignmentSelect } },
    });
    if (!trip) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
    const { assignments, ...projection } = trip;
    return { driver, trip: projection, assignment: singleOwner(assignments, driver.id) };
  }

  async list(actor: Principal, query: DriverPageDto) {
    return this.prisma.$transaction(async tx => {
      const driver = await driverIdentity(tx, actor);
      const rows = await tx.trip.findMany({
        where: { AND: [hubTripWhere(actor), { assignments: { some: { ...primary, driverId: driver.id } } }] },
        skip: query.offset, take: query.limit + 1, orderBy: [{ plannedStartTime: 'asc' }, { id: 'asc' }],
        select: { ...tripSelect, assignments: { where: primary, select: assignmentSelect } },
      });
      const items = rows.slice(0, query.limit).flatMap(({ assignments, ...trip }) => {
        try { return [{ trip, assignment: singleOwner(assignments, driver.id) }]; }
        catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
          return [];
        }
      });
      return { driver, items, nextOffset: rows.length > query.limit ? query.offset + query.limit : null };
    }, snapshot);
  }

  async detail(actor: Principal, tripId: string) {
    return this.prisma.$transaction(async tx => {
      const scoped = await this.scope(tx, actor, tripId);
      const stops = await tx.tripStop.findMany({
        where: { tripId }, orderBy: { sequence: 'asc' }, select: stopSelect,
      });
      return {
        ...scoped, stops: stops.map(stop => projectStop(stop, tripId)),
        tracking: { availability: 'BLOCKED_BY_SCHEMA' as const, session: null },
      };
    }, snapshot);
  }

  private async lockScope(tx: Prisma.TransactionClient, actor: Principal, tripId: string) {
    const sessions = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM auth_sessions
      WHERE id = ${actor.sessionId} AND "userId" = ${actor.id} AND "revokedAt" IS NULL
        AND "expiresAt" > clock_timestamp() FOR SHARE`;
    if (!sessions.length) throw new UnauthorizedException({ code: 'SESSION_INVALID' });
    await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM driver_assignments WHERE "tripId" = ${tripId} ORDER BY id FOR UPDATE`;
    return this.scope(tx, actor, tripId);
  }

  private verifyVersions(data: Awaited<ReturnType<HubDriverService['scope']>>, assignmentId: string, dto: DriverVersionDto) {
    if (data.assignment.id !== assignmentId) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
    if (data.assignment.version !== dto.expectedAssignmentVersion || data.trip.version !== dto.expectedTripVersion) {
      throw new ConflictException({ code: 'VERSION_CONFLICT' });
    }
  }

  async respond(actor: Principal, tripId: string, assignmentId: string, dto: AssignmentResponseDto, key?: string) {
    const rejectionReason = validateAssignmentResponse(dto);
    const payload = { ...dto, tripId, assignmentId };
    const result = await this.commands.run(actor, responseCommand, key, payload, async (tx, current) => {
      const data = await this.lockScope(tx, current, tripId);
      if (data.assignment.id !== assignmentId) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
    }, async (tx, commandId, current) => {
      const data = await this.scope(tx, current, tripId);
      this.verifyVersions(data, assignmentId, dto);
      if (data.assignment.status !== 'ASSIGNED' || data.assignment.respondedAt !== null ||
          data.trip.status !== 'DISPATCHED' || data.trip.actualStartTime !== null) {
        throw new ConflictException({ code: 'ASSIGNMENT_RESPONSE_NOT_ALLOWED' });
      }
      const write = await tx.driverAssignment.updateMany({
        where: { id: assignmentId, driverId: data.driver.id, role: 'PRIMARY', status: 'ASSIGNED', version: dto.expectedAssignmentVersion },
        data: {
          status: dto.decision === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED',
          respondedAt: new Date(), rejectionReason, version: { increment: 1 },
        },
      });
      if (write.count !== 1) throw new ConflictException({ code: 'VERSION_CONFLICT' });
      if (dto.decision === 'REJECT') {
        await releaseRejectedDriverReservation(tx, { tripId, driverId: data.driver.id,
          startTime: data.assignment.startTime, endTime: data.assignment.endTime });
      }
      const assignment = await tx.driverAssignment.findUniqueOrThrow({ where: { id: assignmentId }, select: assignmentSelect });
      return hubJson({ commandId, trip: data.trip, assignment });
    });
    // Read the durable command receipt outside the interactive transaction before returning success.
    const commandId = result && typeof result === 'object' && 'commandId' in result ? result.commandId : null;
    if (typeof commandId !== 'string') throw new ServiceUnavailableException({ code: 'COMMIT_NOT_CONFIRMED' });
    const stored = await this.prisma.processedCommand.findFirst({
      where: { id: commandId, actorUserId: actor.id, commandType: responseCommand, idempotencyKey: key, status: 'COMPLETED' },
      select: { result: true },
    });
    if (stored?.result == null) throw new ServiceUnavailableException({ code: 'COMMIT_NOT_CONFIRMED' });
    return stored.result;
  }

  async start(actor: Principal, tripId: string, assignmentId: string, dto: DriverVersionDto) {
    const data = await this.scope(this.prisma, actor, tripId);
    this.verifyVersions(data, assignmentId, dto);
    if (data.assignment.status !== 'ACCEPTED' || !['DISPATCHED', 'IN_PROGRESS'].includes(data.trip.status)) {
      throw new ConflictException({ code: 'EXPLICIT_START_NOT_ALLOWED' });
    }
    throw new NotImplementedException({ code: 'TRACKING_SESSION_STORAGE_REQUIRED' });
  }

  async incidents(actor: Principal, tripId: string) {
    return this.prisma.$transaction(async tx => {
      await this.scope(tx, actor, tripId);
      const tasks = await tx.stopTask.findMany({
        where: { cancelledAt: null, tripStop: { tripId }, OR: [{ packageId: { not: null } }, { allocation: { tripId, packageId: { not: null } } }] },
        select: { tripStopId: true, packageId: true, allocation: { select: { tripId: true, packageId: true } } },
      });
      const targets = new Set(tasks.flatMap(task => {
        const packageId = task.packageId ?? (task.allocation?.tripId === tripId ? task.allocation.packageId : null);
        return packageId ? [JSON.stringify([task.tripStopId, packageId])] : [];
      }));
      const rows = await tx.hubIncident.findMany({
        where: { stop: { tripId } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, stopId: true, packageId: true, kind: true, status: true, version: true, createdAt: true },
      });
      return rows.filter(row => targets.has(JSON.stringify([row.stopId, row.packageId])));
    }, snapshot);
  }
}
