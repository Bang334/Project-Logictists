import { driverRestEventTypes } from '../trips/trip-timeline';
import { driverGpsFreshnessMs } from '../hub-driver/gps.boundary';
import { Prisma } from '@prisma/client';
import { groupWarehouseVisits } from '../hub/warehouse-visits';
import { executableHubStop } from '../hub/hub-order-cancellation';

type Stop = { status: string; sequence: number; locationId: string | null; stopType: string;
  actualDepartureTime: Date | null; actualArrivalTime: Date | null };
type Owner = { id: string; role: string; status: string; actualEndTime: Date | null;
  respondedAt: Date | null; offeredAt: Date; driver: { id: string } };
type Trip = { id: string; status: string; assignments: Owner[]; vehicle: { id: string } };
type Reading = { tripId: string; measuredAt: Date | null; receivedAt: Date | null;
  active: boolean | null; revoked: boolean | null; validSampleSession: boolean | null };

export function legStart(stops: Stop[], accepted: Date | null, now: Date) {
  const visits = groupWarehouseVisits(stops.filter(s => s.status !== 'SKIPPED').sort((a,b) => a.sequence-b.sequence));
  if (!visits.length || !accepted || accepted > now) return 'UNKNOWN';
  const next = visits.findIndex(group => !group[0].actualDepartureTime);
  if (next < 0) return 'INACTIVE';
  if (visits.slice(next+1).flat().some(s => s.actualDepartureTime || s.actualArrivalTime)) return 'UNKNOWN';
  if (!next || visits[next].some(s => s.actualArrivalTime)) return 'INACTIVE';
  const previous = visits[next-1][0];
  const dest = visits[next][0];
  const departed = previous.actualDepartureTime;
  if (!departed) return 'UNKNOWN';
  if (!previous.locationId || !dest.locationId || departed > now || !previous.actualArrivalTime ||
      previous.actualArrivalTime > departed || previous.locationId === dest.locationId) return 'UNKNOWN';
  return new Date(Math.max(+departed, +accepted));
}

export function health(now: Date, start: Date, row: Reading) {
  const measured = row.measuredAt && row.measuredAt >= start && row.measuredAt <= now ? row.measuredAt : null;
  const elapsed = +now - +(measured ?? start);
  const sessionState = row.active ? 'ACTIVE' : row.revoked ? 'REVOKED' : row.active === false ? 'EXPIRED' : 'NONE';
  const level = elapsed >= 600000 ? 'HIGH' : elapsed >= 300000 ? 'WARNING' :
    measured && row.validSampleSession && row.active && elapsed <= driverGpsFreshnessMs ? 'OK' : 'WATCH';
  return { asOf: now, legStartedAt: start, lastMeasuredAt: measured, lastReceivedAt: measured ? row.receivedAt : null,
    ageSec: Math.floor(elapsed/1000), level, sessionState, reason: !row.active ?
      (sessionState === 'NONE' ? 'NO_SESSION' : 'SESSION_' + sessionState) :
      !measured ? 'NO_SAMPLE' : elapsed > driverGpsFreshnessMs ? 'NO_RECENT_SAMPLE' : null };
}

// Call only after the existing role and trip scope checks. No coordinates, no writes.
export async function gpsReadings(db: Prisma.TransactionClient, trips: Trip[]) {
  const now = new Date();
  const result = new Map<string, ReturnType<typeof health> | { level: 'UNKNOWN'|'INACTIVE'; asOf: Date; resting?: boolean }>();
  const moving = trips.filter(t => t.status === 'IN_PROGRESS');
  if (!moving.length) return result;
  const stops = await db.tripStop.findMany({ where: { ...executableHubStop, tripId: { in: moving.map(t=>t.id) } },
    select: { tripId:true, locationId:true, status:true, sequence:true, stopType:true, actualDepartureTime:true, actualArrivalTime:true } });
  const rests = await db.executionEvent.findMany({
    where: { tripId: { in: moving.map(t => t.id) }, eventType: { in: [...driverRestEventTypes] } },
    orderBy: [{ occurredAt: 'desc' }, { receivedAt: 'desc' }, { id: 'desc' }],
    select: { tripId: true, occurredAt: true, eventType: true, payload: true },
  });
  const starts = new Map<string, Date>();
  const values: Prisma.Sql[] = [];
  for (const t of moving) {
    const owner = activeOwner(t);
    if (!owner) { result.set(t.id, {level:'UNKNOWN',asOf:now}); continue; }
    const start = legStart(stops.filter(s => s.tripId === t.id), owner.respondedAt ?? owner.offeredAt, now);
    if (typeof start === 'string') { result.set(t.id, { level: start, asOf: now }); continue; }
    const rest = rests.find(e => e.tripId === t.id && e.payload && typeof e.payload === 'object' &&
      !Array.isArray(e.payload) && e.payload.assignmentId === owner.id);
    if (rest?.eventType === driverRestEventTypes[0]) {
      result.set(t.id, { level: 'INACTIVE', asOf: now, resting: true });
      continue;
    }
    const since = rest && rest.occurredAt > start ? rest.occurredAt : start;
    starts.set(t.id,since);
    values.push(Prisma.sql`(${t.id}::text,${owner.id}::text,${owner.driver.id}::text,${t.vehicle.id}::text,${since}::timestamptz)`);
  }
  if (!values.length) return result;
  // One parameterized batch for the authorized page. A renewal never resets the measurement clock.
  const readings = await db.$queryRaw<Reading[]>(Prisma.sql`
    SELECT x.trip AS "tripId", p.*, current_session.*
    FROM (VALUES ${Prisma.join(values)}) AS x(trip,assignment,driver,vehicle,since)
    LEFT JOIN LATERAL (
      SELECT g."measuredAt", g."receivedAt", (s."revokedAt" IS NULL AND s."expiresAt" > ${now}) AS "validSampleSession"
      FROM gps_events g JOIN driver_execution_sessions s ON s.id=g."executionSessionId"
      WHERE g."tripId"=x.trip AND g."driverId"=x.driver AND g."vehicleId"=x.vehicle
        AND s."assignmentId"=x.assignment AND s."tripId"=x.trip AND g."measuredAt" BETWEEN x.since AND ${now}
      ORDER BY g."measuredAt" DESC, g."receivedAt" DESC, g.id DESC LIMIT 1
    ) p ON true
    LEFT JOIN LATERAL (
      SELECT ("revokedAt" IS NULL AND "expiresAt" > ${now}) AS active, ("revokedAt" IS NOT NULL) AS revoked
      FROM driver_execution_sessions WHERE "assignmentId"=x.assignment AND "tripId"=x.trip
      ORDER BY active DESC, "startedAt" DESC, id DESC LIMIT 1
    ) current_session ON true`);
  for (const r of readings) {
    const start = starts.get(r.tripId);
    if (start) result.set(r.tripId,health(now,start,r));
  }
  return result;
}

export function activeOwner(t: Trip) {
  const owners = t.assignments.filter(a => a.role === 'PRIMARY' && a.status === 'ACCEPTED' && !a.actualEndTime);
  return owners.length === 1 ? owners[0] : undefined;
}

export type ReadingState = Awaited<ReturnType<typeof gpsReadings>> extends Map<string,infer T> ? T : never;
export function closeReason(t: Trip, state: ReadingState | undefined, alert: import('@prisma/client').GpsAlert) {
  if (t.status !== 'IN_PROGRESS') return t.status;
  if (alert.vehicleId !== t.vehicle.id) return 'VEHICLE_CHANGED';
  if (alert.assignmentId !== activeOwner(t)?.id) return 'ASSIGNMENT_CHANGED';
  if (!state || state.level === 'UNKNOWN') return 'SCOPE_UNKNOWN';
  if (!('legStartedAt' in state)) return state.resting ? 'REST' : 'ARRIVED';
  if (+alert.legStartedAt !== +state.legStartedAt) return 'LEG_CHANGED';
  return state.level === 'OK' ? 'RECOVERED' : null;
}

export async function gpsHealthFor(db: Prisma.TransactionClient, trips: Trip[]) {
  const states = await gpsReadings(db,trips);
  const active = trips.filter(t => states.has(t.id));
  const alerts = active.length ? await db.gpsAlert.findMany({where:{tripId:{in:active.map(t=>t.id)},closedAt:null}}) : [];
  const entries = active.map(t => {
    const state = states.get(t.id);
    const alert = alerts.find(a => a.tripId === t.id && !closeReason(t,state,a));
    if (!state || !('ageSec' in state)) return [t.id, state && {level: state.level, asOf: state.asOf}] as const;
    return [t.id, { ...state, level: alert && state.level !== 'HIGH' ? alert.level : state.level,
      reason: state.reason ?? alert?.reason ?? null,
      alertId: alert?.id ?? null, version: alert?.version ?? null,
      driverSeenAt: alert?.driverSeenAt ?? null, dispatcherAckAt: alert?.dispatcherAckAt ?? null,
      lastReminderAt: alert?.lastReminderAt ?? null }] as const;
  });
  return new Map<string,typeof entries[number][1]>(entries);
}
