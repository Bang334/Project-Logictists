import { gpsHealthFor } from '../trip-monitoring/gps-health';
import { EventsGateway } from '../events/events.gateway';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, Optional, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { DriverExecutionSession, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { assertPermission, hasPermission, Principal } from '../auth/access';
import { AuthService } from '../auth/auth.service';
import { OutboxService } from '../common/services/outbox.service';
import { HubCommandService, hubJson } from '../hub/hub-command.service';
import { publishHubTripUpdate } from '../hub/hub-trip-updates';
import { HubExecutionService } from '../hub/hub-execution.service';
import { checkTripFinish } from '../hub/trip-finish-readiness';
import { gpsWarehouseDepartureEnabled, recordWarehouseDepartureReady } from '../hub/warehouse-departure';
import { PrismaService } from '../prisma/prisma.service';
import { AssignmentResponseDto, ConfirmDriverPresenceDto, DriverPackageIncidentDto, DriverPackagePhotoDto, DriverPackageTargetDto, DriverPageDto, DriverPresenceQueryDto, DriverRestDto, DriverVersionDto, maxDriverPhotoBytes } from './driver.dto';
import { assignmentSelect, projectStop, stopSelect, tripSelect } from './driver.projection';
import { driverIdentity, hubTripWhere, primary, singleOwner } from './driver.scope';

import { releaseRejectedDriverReservation } from './driver-reservation';
import { assignmentResponseTime } from './assignment-expiry';
import { driverGpsFreshnessMs, driverTimestampFutureToleranceMs, GpsBatchDto, GpsSample, normalizeGpsBatch } from './gps.boundary';
import { incidentPage, IncidentPage, incidentTime, ReportTripIncident } from './trip-incidents';
import { checkProofAction, proofPermissions } from './package-proof-policy';
import { verifyPhoto } from './photo-validation';
import { PrivateDriverProofStorage } from './private-proof-storage';
import { readDriverPublishedPlan } from './published-plan';
import { driverPresenceWarehouseScope, presenceConfirmation, presenceWarehouse, readDriverPresence } from '../fleet/driver-presence';
import { lockResourceProfile } from '../vehicles/resource-profile';
import { driverRestEventTypes } from '../trips/trip-timeline';

const responseCommand = 'HUB_DRIVER_ASSIGNMENT_RESPONSE';
const startCommand = 'HUB_DRIVER_EXPLICIT_START';
const leaseMs = 300_000;
const snapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } as const;

function executionView(row: DriverExecutionSession) {
  return { id: row.id, tripId: row.tripId, assignmentId: row.assignmentId, tripVersion: row.tripVersion,
    startedAt: row.startedAt, expiresAt: row.expiresAt };
}

const gpsData = (sample: GpsSample) => ({
  sequence: sample.sequence, measuredAt: sample.measuredAt, latitude: sample.latitude, longitude: sample.longitude,
  accuracyM: sample.accuracyM ?? null, speedKph: sample.speedKph ?? null, headingDegrees: sample.headingDegrees ?? null,
});

export function validateAssignmentResponse(body: AssignmentResponseDto): string | null {
  const reason = body.reason?.trim();
  if ((body.decision === 'REJECT' && !reason) || (body.decision === 'ACCEPT' && body.reason !== undefined)) {
    throw new BadRequestException({ code: 'INVALID_ASSIGNMENT_RESPONSE_REASON' });
  }
  return reason ?? null;
}

@Injectable()
export class HubDriverService {
  private readonly logger = new Logger(HubDriverService.name);

  constructor(private readonly prisma: PrismaService, private readonly commands: HubCommandService,
    private readonly auth: AuthService, private readonly storage: PrivateDriverProofStorage, private readonly outbox: OutboxService,
    private readonly hubExecution: HubExecutionService, @Optional() private readonly events?: EventsGateway) {}

  private async presenceDriver(tx: Prisma.TransactionClient, actor: Principal) {
    const driver = await driverIdentity(tx, actor, 'driver.profile.read');
    assertPermission(actor, 'driver.profile.read', driver.homeBranch.id);
    return driver;
  }

  async presence(actor: Principal, query: DriverPresenceQueryDto) {
    return this.prisma.$transaction(async tx => {
      const driver = await this.presenceDriver(tx, actor);
      const presence = await readDriverPresence(tx, driver.id);
      const search = query.search?.trim();
      const warehouses = presence.status === 'AVAILABLE' ? await tx.location.findMany({
        where: { ...driverPresenceWarehouseScope(driver.homeBranch.id), ...(search ? { OR: [
          { code: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } },
        ] } : {}) }, select: presenceWarehouse, orderBy: [{ code: 'asc' }, { id: 'asc' }], take: 20,
      }) : [];
      return { ...presence, warehouses };
    }, snapshot);
  }

  async confirmPresence(actor: Principal, dto: ConfirmDriverPresenceDto, key?: string) {
    return this.commands.run(actor, 'HUB_DRIVER_WAREHOUSE_PRESENCE', key, dto,
      async (tx, current) => { await this.presenceDriver(tx, current); }, async (tx, _commandId, current) => {
        const identity = await this.presenceDriver(tx, current);
        await lockResourceProfile(tx, 'driver', identity.id);
        const driver = await this.presenceDriver(tx, current);
        await tx.$queryRaw`SELECT id FROM driver_shifts WHERE id=${dto.shiftId} AND "driverId"=${driver.id} FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM locations WHERE id=${dto.warehouseId} FOR SHARE`;
        const warehouse = await tx.location.findFirst({
          where: { id: dto.warehouseId, ...driverPresenceWarehouseScope(driver.homeBranch.id) }, select: { id: true },
        });
        if (!warehouse) throw new NotFoundException({ code: 'PRESENCE_WAREHOUSE_NOT_FOUND', message: 'Kho không hoạt động hoặc ngoài chi nhánh của tài xế.' });
        const now = new Date();
        const presence = await readDriverPresence(tx, driver.id, now);
        if (presence.shift?.id !== dto.shiftId) throw new ConflictException({ code: 'PRESENCE_SHIFT_CHANGED', message: 'Ca làm việc đã thay đổi. Tải lại để tiếp tục.' });
        if (presence.status !== 'AVAILABLE') throw new ConflictException({ code: 'PRESENCE_UNAVAILABLE', message: 'Tài xế cần đang rảnh trong ca để xác nhận có mặt.' });
        const confirmation = presence.confirmation?.warehouse.id === warehouse.id ? presence.confirmation
          : await tx.driverPresenceConfirmation.create({ data: { shiftId: dto.shiftId, warehouseId: warehouse.id, confirmedAt: now }, select: presenceConfirmation });
        return hubJson({ confirmation });
      });
  }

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
      // The current mobile contract cannot decode a withdrawn assignment.
      const visiblePrimary = { ...primary, status: { not: 'CANCELLED' } } satisfies Prisma.DriverAssignmentWhereInput;
      const rows = await tx.trip.findMany({
        where: { AND: [hubTripWhere(actor), { assignments: { some: { ...visiblePrimary, driverId: driver.id } } }] },
        skip: query.offset, take: query.limit + 1, orderBy: [{ plannedStartTime: 'asc' }, { id: 'asc' }],
        select: { ...tripSelect, assignments: { where: visiblePrimary, select: assignmentSelect } },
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
      if (scoped.assignment.status === 'CANCELLED') throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
      const stops = await tx.tripStop.findMany({
        where: { tripId }, orderBy: { sequence: 'asc' }, select: stopSelect,
      });
      const { readiness } = await checkTripFinish(tx, scoped.trip, {
        allowed: hasPermission(actor, 'driver.trips.execute'),
        acceptedPrimary: scoped.assignment.status === 'ACCEPTED' && scoped.assignment.actualEndTime === null,
      });
      const visitReadiness = await this.hubExecution.driverVisitReadiness(tx, { ...scoped.trip, vehicleId: scoped.trip.vehicle.id }, {
        allowed: hasPermission(actor, 'driver.trips.execute'),
        acceptedPrimary: scoped.assignment.status === 'ACCEPTED' && scoped.assignment.actualEndTime === null,
        driverId: scoped.driver.id,
      });
      return {
        gpsHealth: (await gpsHealthFor(tx, [{ ...scoped.trip, assignments: [{ ...scoped.assignment, driver: scoped.driver }] }])).get(tripId),
        ...scoped, stops: stops.map(stop => projectStop(stop, tripId, scoped.trip.version)),
        finishReadiness: readiness,
        ...visitReadiness,
        tracking: await this.tracking(tx, actor, scoped),
      };
    }, snapshot);
  }

  visitMilestone(actor: Principal, tripId: string, stopId: string, action: 'arrive' | 'depart', version: number, key?: string) {
    return this.hubExecution[action](actor, tripId, stopId, version, key);
  }

  async publishedPlan(actor: Principal, tripId: string) {
    return this.prisma.$transaction(async tx => {
      const data = await this.scope(tx, actor, tripId);
      if (data.assignment.status === 'REJECTED' || data.assignment.status === 'CANCELLED') throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
      const plan = await readDriverPublishedPlan(tx, tripId);
      const restEvents = plan?.schedule?.restBreaks.length ? await tx.executionEvent.findMany({
        where: { tripId, eventType: { in: [...driverRestEventTypes] },
          payload: { path: ['assignmentId'], equals: data.assignment.id } },
        orderBy: [{ occurredAt: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, eventType: true, occurredAt: true, payload: true },
      }) : [];
      return { tripId, plan, restEvents: restEvents.flatMap(event => {
        const payload = event.payload;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
            typeof payload.plannedStartAt !== 'string') return [];
        return [{ id: event.id, action: event.eventType === driverRestEventTypes[0] ? 'START' : 'END',
          plannedStartAt: payload.plannedStartAt, occurredAt: event.occurredAt }];
      }) };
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
      assertPermission(current, 'driver.assignments.respond');
      const data = await this.lockScope(tx, current, tripId);
      if (data.assignment.id !== assignmentId) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
    }, async (tx, commandId, current) => {
      const data = await this.scope(tx, current, tripId);
      this.verifyVersions(data, assignmentId, dto);
      if (data.assignment.status !== 'ASSIGNED' || data.assignment.respondedAt !== null ||
          data.trip.status !== 'DISPATCHED' || data.trip.actualStartTime !== null) {
        throw new ConflictException({ code: 'ASSIGNMENT_RESPONSE_NOT_ALLOWED' });
      }
      if (dto.decision === 'REJECT' && await tx.driverExecutionSession.count({ where: { assignmentId } })) {
        throw new ConflictException({ code: 'ASSIGNMENT_ALREADY_STARTED' });
      }
      const accepted = dto.decision === 'ACCEPT';
      const respondedAt = await assignmentResponseTime(tx, data.assignment.offeredAt);
      const write = await tx.driverAssignment.updateMany({
        where: { id: assignmentId, driverId: data.driver.id, role: 'PRIMARY', status: 'ASSIGNED', version: dto.expectedAssignmentVersion },
        data: {
          status: accepted ? 'ACCEPTED' : 'REJECTED',
          respondedAt, rejectionReason, version: { increment: 1 },
        },
      });
      if (write.count !== 1) throw new ConflictException({ code: 'VERSION_CONFLICT' });
      if (!accepted) {
        await releaseRejectedDriverReservation(tx, { tripId, driverId: data.driver.id,
          startTime: data.assignment.startTime, endTime: data.assignment.endTime });
      }
      await tx.executionEvent.create({ data: {
        tripId, eventType: accepted ? 'driver.assignment.accepted' : 'driver.assignment.rejected',
        occurredAt: respondedAt, actorUserId: current.id, commandId,
        payload: { assignmentId, version: data.trip.version },
      } });
      await publishHubTripUpdate(this.outbox, tx, data.trip, true);
      if (accepted) await recordWarehouseDepartureReady(tx, tripId, commandId, current.id, respondedAt);
      const assignment = await tx.driverAssignment.findUniqueOrThrow({ where: { id: assignmentId }, select: assignmentSelect });
      return hubJson({ commandId, trip: data.trip, assignment });
    });
    return this.durableReceipt(actor, responseCommand, key, result);
  }

  private executable(data: Awaited<ReturnType<HubDriverService['scope']>>) {
    return data.assignment.status === 'ACCEPTED' && !data.assignment.actualEndTime &&
      ['DISPATCHED', 'IN_PROGRESS'].includes(data.trip.status);
  }

  private async clock(tx: Prisma.TransactionClient) {
    const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
    return row.now;
  }

  private async tracking(tx: Prisma.TransactionClient, actor: Principal, data: Awaited<ReturnType<HubDriverService['scope']>>) {
    const now = await this.clock(tx);
    const row = this.executable(data) && hasPermission(actor, 'driver.trips.execute') ? await tx.driverExecutionSession.findFirst({ where: {
      tripId: data.trip.id, assignmentId: data.assignment.id, authSessionId: actor.sessionId, revokedAt: null,
      expiresAt: { gt: now },
      authSession: { revokedAt: null, expiresAt: { gt: now } },
    } }) : null;
    return row ? { availability: 'ACTIVE' as const, session: executionView(row) }
      : { availability: 'INACTIVE' as const, session: null };
  }

  async start(actor: Principal, tripId: string, assignmentId: string, dto: DriverVersionDto, key?: string) {
    const result = await this.commands.run(actor, startCommand, key, { ...dto, tripId, assignmentId, authSessionId: actor.sessionId },
      async (tx, current) => {
        assertPermission(current, 'driver.trips.execute');
        const data = await this.lockScope(tx, current, tripId);
        if (data.assignment.id !== assignmentId) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
      }, async (tx, commandId, current) => {
        const data = await this.scope(tx, current, tripId);
        this.verifyVersions(data, assignmentId, dto);
        if (!this.executable(data)) throw new ConflictException({ code: 'EXPLICIT_START_NOT_ALLOWED' });
        const now = await this.clock(tx);
        const auth = await tx.authSession.findUniqueOrThrow({ where: { id: current.sessionId }, select: { expiresAt: true } });
        const existing = await tx.driverExecutionSession.findFirst({ where: { tripId, revokedAt: null }, include: {
          authSession: { select: { revokedAt: true, expiresAt: true } },
        } });
        if (existing) {
          if (existing.assignmentId === assignmentId && existing.expiresAt > now &&
              !existing.authSession.revokedAt && existing.authSession.expiresAt > now) {
            throw new ConflictException({ code: 'EXECUTION_ALREADY_ACTIVE' });
          }
          await tx.driverExecutionSession.update({ where: { id: existing.id }, data: { revokedAt: now } });
        }
        const execution = await tx.driverExecutionSession.create({ data: {
          tripId, assignmentId, authSessionId: current.sessionId, tripVersion: data.trip.version,
          startedAt: now, expiresAt: new Date(Math.min(now.getTime() + leaseMs, auth.expiresAt.getTime())),
        } });
        return hubJson({ commandId, execution: executionView(execution) });
      });
    return this.durableReceipt(actor, startCommand, key, result);
  }

  private async durableReceipt(actor: Principal, kind: string, key: string | undefined, result: Prisma.JsonValue | Prisma.InputJsonValue) {
    const id = result && typeof result === 'object' && 'commandId' in result ? result.commandId : null;
    const stored = typeof id === 'string' ? await this.prisma.processedCommand.findFirst({
      where: { id, actorUserId: actor.id, commandType: kind, idempotencyKey: key, status: 'COMPLETED' }, select: { result: true },
    }) : null;
    if (stored?.result == null) throw new ServiceUnavailableException({ code: 'COMMIT_NOT_CONFIRMED' });
    return stored.result;
  }

  private async activeLease(tx: Prisma.TransactionClient, actor: Principal, tripId: string, executionId: string) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.id} FOR SHARE`;
    const current = { ...await this.auth.authenticatePayload({ sub: actor.id, sid: actor.sessionId }, tx), selectedBranchId: actor.selectedBranchId };
    assertPermission(current, 'driver.trips.execute');
    const data = await this.lockScope(tx, current, tripId);
    await tx.$queryRaw`SELECT id FROM driver_execution_sessions
      WHERE id = ${executionId} AND "tripId" = ${tripId} FOR UPDATE`;
    const now = await this.clock(tx);
    const lease = this.executable(data) ? await tx.driverExecutionSession.findFirst({ where: {
      id: executionId, tripId, assignmentId: data.assignment.id, authSessionId: actor.sessionId,
      revokedAt: null, expiresAt: { gt: now },
      authSession: { revokedAt: null, expiresAt: { gt: now } },
    } }) : null;
    if (!lease) throw new ForbiddenException({ code: 'TRACKING_SCOPE_DENIED' });
    return { data, lease, now };
  }

  async renew(actor: Principal, tripId: string, executionId: string) {
    return this.prisma.$transaction(async tx => {
      const { now } = await this.activeLease(tx, actor, tripId, executionId);
      const auth = await tx.authSession.findUniqueOrThrow({ where: { id: actor.sessionId }, select: { expiresAt: true } });
      return executionView(await tx.driverExecutionSession.update({ where: { id: executionId }, data: {
        expiresAt: new Date(Math.min(now.getTime() + leaseMs, auth.expiresAt.getTime())),
      } }));
    });
  }

  async recordRest(actor: Principal, tripId: string, executionId: string, dto: DriverRestDto, key?: string) {
    const kind = 'HUB_DRIVER_REST';
    const receipt = await this.commands.run(actor, kind, key, { ...dto, tripId, executionId },
      async (tx, current) => { await this.activeLease(tx, current, tripId, executionId); },
      async (tx, commandId, current) => {
        const { data, lease, now } = await this.activeLease(tx, current, tripId, executionId);
        this.verifyVersions(data, lease.assignmentId, dto);
        const plan = await readDriverPublishedPlan(tx, tripId);
        const plannedStartMs = Date.parse(dto.plannedStartAt);
        const rest = plan?.schedule?.restBreaks.find(item => Date.parse(item.startAt) === plannedStartMs);
        if (!rest) throw new ConflictException({ code: 'REST_PLAN_CHANGED' });
        const preceding = await tx.tripStop.findFirst({
          where: { tripId, actualDepartureTime: { lte: now } }, orderBy: { sequence: 'desc' },
          select: { sequence: true },
        });
        const target = await tx.tripStop.findFirst({
          where: { tripId, sequence: { gt: preceding?.sequence ?? 0 }, status: { not: 'SKIPPED' } },
          orderBy: { sequence: 'asc' }, select: { actualArrivalTime: true },
        });
        if ((preceding?.sequence ?? 0) !== rest.legAfterSequence || target?.actualArrivalTime) {
          throw new ConflictException({ code: 'REST_WRONG_LEG' });
        }
        const events = await tx.executionEvent.findMany({
          where: { tripId, eventType: { in: [...driverRestEventTypes] },
            payload: { path: ['assignmentId'], equals: lease.assignmentId } },
          orderBy: [{ occurredAt: 'desc' }, { receivedAt: 'desc' }, { id: 'desc' }],
          select: { eventType: true, payload: true },
        });
        const last = events[0];
        const matches = (event: typeof last) => event.payload && typeof event.payload === 'object' &&
          !Array.isArray(event.payload) && event.payload.plannedStartAt === rest.startAt;
        const open = last?.eventType === driverRestEventTypes[0];
        if ((dto.action === 'START' && (open || events.some(matches))) ||
            (dto.action === 'END' && (!open || !matches(last)))) {
          throw new ConflictException({ code: 'REST_STATE_CONFLICT' });
        }
        const event = await tx.executionEvent.create({
          data: { tripId, actorUserId: current.id, commandId, occurredAt: now,
            eventType: driverRestEventTypes[dto.action === 'START' ? 0 : 1],
            payload: { plannedStartAt: rest.startAt, assignmentId: lease.assignmentId } },
        });
        return hubJson({ commandId, eventId: event.id, action: dto.action, plannedStartAt: rest.startAt, occurredAt: now });
      });
    return this.durableReceipt(actor, kind, key, receipt);
  }

  async ingest(actor: Principal, tripId: string, executionId: string, batch: GpsBatchDto) {
    const result = await this.prisma.$transaction(async tx => {
      const { data, lease, now } = await this.activeLease(tx, actor, tripId, executionId);
      const { vehicleId } = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, select: { vehicleId: true } });
      const scope = { ownerId: actor.id, sessionId: actor.sessionId, assignmentId: data.assignment.id, tripId, executionId };
      const samples = normalizeGpsBatch(scope, { ...scope, ...lease }, batch, now);
      const old = await tx.gpsEvent.findMany({ where: { executionSessionId: executionId,
        sequence: { in: samples.map(sample => sample.sequence) } } });
      const bySequence = new Map(old.map(row => [row.sequence, row]));
      const newRows = samples.filter(sample => {
        const row = bySequence.get(sample.sequence);
        if (!row) return true;
        const expected = gpsData(sample);
        if (+row.measuredAt !== +expected.measuredAt || row.latitude.toNumber() !== expected.latitude ||
            row.longitude.toNumber() !== expected.longitude || (row.accuracyM?.toNumber() ?? null) !== expected.accuracyM ||
            (row.speedKph?.toNumber() ?? null) !== expected.speedKph || (row.headingDegrees?.toNumber() ?? null) !== expected.headingDegrees) {
          throw new ConflictException({ code: 'GPS_SEQUENCE_CONFLICT' });
        }
        return false;
      });
      await tx.gpsEvent.createMany({ data: newRows.map(sample => ({ ...gpsData(sample), receivedAt: now,
        driverId: data.driver.id, vehicleId, tripId, executionSessionId: executionId,
        deviceCode: 'hub-driver', deviceSessionId: executionId,
      })) });
      if (newRows.length) await this.hubExecution.observeGpsDeparture(tx, actor, tripId, executionId, now);
      const newest = newRows.reduce<GpsSample | undefined>((current, sample) =>
        !current || sample.measuredAt > current.measuredAt ? sample : current, undefined);
      if (newest && vehicleId) await tx.vehicle.updateMany({ where: { id: vehicleId,
        ...(gpsWarehouseDepartureEnabled() ? { warehousePresenceLocationId: null } : {}),
        OR: [{ lastLocationAt: null }, { lastLocationAt: { lt: newest.measuredAt } }],
      }, data: { currentLatitude: newest.latitude, currentLongitude: newest.longitude, lastLocationAt: newest.measuredAt } });
      return { executionId, samples: samples.map(sample => ({ sequence: sample.sequence.toString(),
        outcome: bySequence.has(sample.sequence) ? 'DUPLICATE' : 'STORED', receivedAt: bySequence.get(sample.sequence)?.receivedAt ?? now })) };
    });
    // Notify only after commit. Clients also refresh the scoped snapshot across servers.
    if (result.samples.some(sample => sample.outcome === 'STORED')) {
      void this.events?.emitTripUpdate({ id: tripId }, 'trip:gps')
        .catch(() => this.logger.warn('GPS notification failed'));
    }
    return result;
  }

  async latestPosition(actor: Principal, tripId: string, executionId: string) {
    return this.prisma.$transaction(async tx => {
      const { now } = await this.activeLease(tx, actor, tripId, executionId);
      const row = await tx.gpsEvent.findFirst({ where: { executionSessionId: executionId, tripId },
        orderBy: [{ measuredAt: 'desc' }, { sequence: 'desc' }] });
      return { executionId, position: row ? { sequence: row.sequence.toString(), measuredAt: row.measuredAt, receivedAt: row.receivedAt,
        latitude: row.latitude.toNumber(), longitude: row.longitude.toNumber(),
        freshness: now.getTime() - row.measuredAt.getTime() <= driverGpsFreshnessMs ? 'FRESH' : 'STALE',
      } : null };
    });
  }

  private async packageTarget(tx: Prisma.TransactionClient, tripId: string, dto: DriverPackageTargetDto) {
    await tx.$queryRaw`SELECT id FROM stop_tasks WHERE id = ${dto.taskId} FOR UPDATE`;
    const target = await tx.stopTask.findFirst({ where: { id: dto.taskId, tripStopId: dto.stopId,
      allocationId: dto.allocationId, cancelledAt: null, OR: [{ packageId: dto.packageId }, { packageId: null }],
      tripStop: { tripId }, allocation: { tripId, packageId: dto.packageId, releasedAt: null },
    }, select: { tripStop: { select: { actualDepartureTime: true } }, action: true } });
    if (!target) throw new NotFoundException({ code: 'PACKAGE_TARGET_NOT_FOUND' });
    return target;
  }

  async photo(actor: Principal, tripId: string, executionId: string, dto: DriverPackagePhotoDto, bytes: Buffer, key?: string) {
    const claim = verifyPhoto(bytes, dto, maxDriverPhotoBytes);
    const purpose = dto.purpose ?? 'HANDOVER';
    if (purpose === 'INCIDENT' && dto.replacesId) throw new BadRequestException({ code: 'INCIDENT_REPLACEMENT_FORBIDDEN' });
    const capturedAt = new Date(dto.capturedAt);
    const kind = 'HUB_DRIVER_PACKAGE_PHOTO';
    const proofId = randomUUID();
    const storageKey = proofId + '.photo';
    let writing = false;
    try {
      const receipt = await this.commands.run(actor, kind, key, { ...dto, tripId, executionId }, async (tx, current) => {
        await this.activeLease(tx, current, tripId, executionId);
        await this.packageTarget(tx, tripId, dto);
      }, async (tx, commandId, current) => {
        const { data, lease, now } = await this.activeLease(tx, current, tripId, executionId);
        this.verifyVersions(data, lease.assignmentId, dto);
        await this.packageTarget(tx, tripId, dto);
        if (capturedAt < lease.startedAt || capturedAt > now || !Number.isFinite(+capturedAt)) {
          throw new BadRequestException({ code: 'INVALID_PHOTO_TIME' });
        }
        const allowed = await checkProofAction(tx, tripId, current.id, lease.assignmentId, dto, purpose === 'INCIDENT');
        if (!allowed.arrivedAt || capturedAt < allowed.arrivedAt) throw new BadRequestException({ code: 'INVALID_PHOTO_TIME' });
        if (purpose === 'HANDOVER' && allowed.handoverProofId !== (dto.replacesId ?? null)) {
          throw new ConflictException({ code: 'ACTIVE_PROOF_CHANGED' });
        }
        const scopedProof = { stopTaskId: dto.taskId, packageId: dto.packageId, allocationId: dto.allocationId, purpose };
        await this.storage.write(storageKey, bytes);
        writing = true;
        if (lease.expiresAt <= await this.clock(tx)) throw new ForbiddenException({ code: 'TRACKING_SCOPE_DENIED' });
        const proof = await tx.driverPackageProof.create({ data: { id: proofId, ...scopedProof, executionSessionId: executionId,
          storageKey, sha256: claim.sha256, mediaType: claim.mime, sizeBytes: claim.size, capturedAt,
          uploadStatus: 'UPLOADED', uploadedAt: now, supersedesId: dto.replacesId ?? null,
        } });
        await publishHubTripUpdate(this.outbox,tx,data.trip,false);
        return hubJson({ commandId, evidenceId: proof.id, executionId, ...scopedProof, sha256: proof.sha256,
          size: proof.sizeBytes, mime: proof.mediaType, verifiedAt: proof.uploadedAt, replacesId: proof.supersedesId });
      });
      return await this.durableReceipt(actor, kind, key, receipt);
    } catch (error) {
      if (writing) {
        try {
          if (!await this.prisma.driverPackageProof.findUnique({ where: { id: proofId }, select: { id: true } })) {
            await this.storage.remove(storageKey);
          }
        } catch {
          this.logger.warn('Could not reconcile a private proof object after rollback');
        }
      }
      throw error;
    }
  }

  private async photoOwner(tx: Prisma.TransactionClient, actor: Principal, tripId: string) {
    const data = await this.scope(tx, actor, tripId);
    if (!['ACCEPTED', 'COMPLETED'].includes(data.assignment.status)) throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
    return data;
  }

  async proofReadiness(actor: Principal, tripId: string) {
    return this.prisma.$transaction(async tx => {
      const data = await this.photoOwner(tx, actor, tripId);
      const tracking = await this.tracking(tx, actor, data);
      const locked = data.trip.status === 'COMPLETED' ? 'TRIP_ALREADY_COMPLETED' : tracking.session ? null : 'TRACKING_SCOPE_DENIED';
      return { tripVersion: data.trip.version, assignmentVersion: data.assignment.version,
        items: await proofPermissions(tx, tripId, actor.id, data.assignment.id, locked) };
    }, snapshot);
  }

  async proofHistory(actor: Principal, tripId: string, page: DriverPageDto) {
    return this.prisma.$transaction(async tx => {
      const { assignment } = await this.photoOwner(tx, actor, tripId);
      const where = { uploadStatus: 'UPLOADED', executionSession: { tripId, assignmentId: assignment.id,
        authSession: { userId: actor.id } } } satisfies Prisma.DriverPackageProofWhereInput;
      const rows = await tx.driverPackageProof.findMany({ where, orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
        skip: page.offset, take: page.limit, select: { id: true, purpose: true, stopTaskId: true, packageId: true,
          allocationId: true, capturedAt: true, uploadedAt: true, supersedesId: true, replacement: { select: { id: true } },
          stopTask: { select: { tripStopId: true, action: true } },
          incidentEvents: { select: { id: true, incidentId: true, occurredAt: true }, orderBy: { occurredAt: 'asc' } },
        } });
      return { ...page, total: await tx.driverPackageProof.count({ where }),
        items: rows.map(({ replacement, stopTask, ...row }) => ({ ...row, stopId: stopTask.tripStopId,
          action: stopTask.action, isCurrent: !replacement })) };
    }, snapshot);
  }

  async readProof(actor: Principal, tripId: string, executionId: string | null, proofId: string) {
    const result = await this.prisma.$transaction(async tx => {
      const assignmentId = executionId ? (await this.activeLease(tx, actor, tripId, executionId)).lease.assignmentId
        : (await this.photoOwner(tx, actor, tripId)).assignment.id;
      const result = await tx.driverPackageProof.findFirst({ where: { id: proofId, uploadStatus: 'UPLOADED',
        executionSession: { tripId, assignmentId, authSession: { userId: actor.id } },
      } });
      if (!result) throw new NotFoundException({ code: 'DRIVER_PROOF_NOT_FOUND' });
      return result;
    }, snapshot);
    const bytes = await this.storage.read(result.storageKey);
    verifyPhoto(bytes, { size: result.sizeBytes, mime: result.mediaType, sha256: result.sha256 }, maxDriverPhotoBytes);
    return { bytes, mime: result.mediaType };
  }

  async listProofs(actor: Principal, tripId: string, executionId: string) {
    return this.prisma.$transaction(async tx => {
      const { lease } = await this.activeLease(tx, actor, tripId, executionId);
      return tx.driverPackageProof.findMany({ where: { purpose: 'HANDOVER', uploadStatus: 'UPLOADED', replacement: null,
        executionSession: { tripId, assignmentId: lease.assignmentId, authSession: { userId: actor.id } },
      }, orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, stopTaskId: true, packageId: true, allocationId: true, uploadedAt: true } });
    });
  }

  async reportIncident(actor: Principal, tripId: string, executionId: string, dto: DriverPackageIncidentDto, key?: string) {
    const note = dto.note.trim();
    if (!note) throw new BadRequestException({ code: 'INCIDENT_NOTE_REQUIRED' });
    const kind = 'HUB_DRIVER_PACKAGE_INCIDENT';
    const authorize = async (tx: Prisma.TransactionClient, current: Principal) => {
      const scope = await this.activeLease(tx, current, tripId, executionId);
      await this.packageTarget(tx, tripId, dto);
      return scope;
    };
    const receipt = await this.commands.run(actor, kind, key, { ...dto, note, tripId, executionId },
      async (tx, current) => { await authorize(tx, current); },
      async (tx, commandId, current) => {
        const { data, lease, now } = await authorize(tx, current);
        this.verifyVersions(data, lease.assignmentId, dto);
        const observedAt = new Date(dto.observedAt);
        if (!Number.isFinite(+observedAt) || observedAt < lease.startedAt ||
            observedAt.getTime() > now.getTime() + driverTimestampFutureToleranceMs) {
          throw new BadRequestException({ code: 'INVALID_INCIDENT_TIME' });
        }
        const allowed = await checkProofAction(tx, tripId, current.id, lease.assignmentId, dto, true);
        if (!allowed.arrivedAt || observedAt < allowed.arrivedAt) throw new BadRequestException({ code: 'INVALID_INCIDENT_TIME' });
        if (dto.proofId) {
          const proof = await tx.driverPackageProof.findFirst({ where: { id: dto.proofId, stopTaskId: dto.taskId,
            packageId: dto.packageId, allocationId: dto.allocationId, uploadStatus: 'UPLOADED',
            executionSession: { assignmentId: lease.assignmentId, tripId, authSession: { userId: current.id } },
          }, select: { purpose: true, executionSessionId: true, incidentEvents: { take: 1, select: { id: true } } } });
          // v23 may reference the current handover photo while the handover is still open.
          if (!proof || proof.executionSessionId !== executionId ||
            (proof.purpose === 'HANDOVER' && (allowed.handoverLockedReason || allowed.handoverProofId !== dto.proofId))) {
            throw new NotFoundException({ code: 'DRIVER_PROOF_NOT_FOUND' });
          }
          if (proof.purpose === 'INCIDENT' && proof.incidentEvents.length) {
            throw new ConflictException({ code: 'INCIDENT_PROOF_ALREADY_USED' });
          }
        }
        const identity = { stopId: dto.stopId, packageId: dto.packageId };
        const existing = await tx.hubIncident.findUnique({ where: { stopId_packageId: identity } });
        if ((existing?.version ?? 0) !== dto.expectedIncidentVersion) throw new ConflictException({ code: 'VERSION_CONFLICT' });
        const incident = existing
          ? await tx.hubIncident.update({ where: { id: existing.id, version: dto.expectedIncidentVersion }, data: { version: { increment: 1 } } })
          : await tx.hubIncident.create({ data: { ...identity, kind: dto.kind, createdAt: now } });
        const event = await tx.hubIncidentEvent.create({ data: { incidentId: incident.id, actorId: current.id,
          action: 'DRIVER_REPORTED', note, observedAt, occurredAt: now, driverProofId: dto.proofId,
          tripVersion: data.trip.version, incidentVersion: incident.version,
        } });
        await publishHubTripUpdate(this.outbox,tx,data.trip,false);
        return hubJson({ commandId, incidentId: incident.id, eventId: event.id, version: incident.version,
          stopId: dto.stopId, packageId: dto.packageId, occurredAt: now });
      });
    return this.durableReceipt(actor, kind, key, receipt);
  }

  async tripIncidents(actor: Principal, tripId: string, query: IncidentPage) {
    return this.prisma.$transaction(async tx => {
      const { assignment } = await this.scope(tx, actor, tripId);
      return incidentPage(tx, { tripId, assignmentId: assignment.id, reporterId: actor.id }, query);
    }, snapshot);
  }

  async reportTripIncident(actor: Principal, tripId: string, executionId: string, dto: ReportTripIncident, key?: string) {
    return this.commands.run(actor, 'DRIVER_TRIP_INCIDENT', key, { ...dto, tripId, executionId },
      async (tx, current) => { await this.activeLease(tx, current, tripId, executionId); },
      async (tx, commandId, current) => {
        const { data, lease, now } = await this.activeLease(tx, current, tripId, executionId);
        this.verifyVersions(data, lease.assignmentId, dto);
        const observedAt = incidentTime(dto.observedAt, lease.startedAt, now, driverTimestampFutureToleranceMs);
        const report = await tx.tripIncident.create({ data: {
          tripId, executionSessionId: executionId, assignmentId: lease.assignmentId, reporterId: current.id,
          vehicleId: data.trip.vehicle.id, kind: dto.kind, continuation: dto.continuation, note: dto.note.trim(),
          locationNote: dto.locationNote?.trim() || null, observedAt, receivedAt: now,
          events: { create: { actorId: current.id, commandId, action: 'REPORTED', version: 1, occurredAt: now } },
        }, select: { id:true, tripId:true, status:true, version:true, receivedAt:true, acknowledgedAt:true, resolvedAt:true } });
        await publishHubTripUpdate(this.outbox, tx, data.trip, false);
        return hubJson({ commandId, ...report });
      });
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
