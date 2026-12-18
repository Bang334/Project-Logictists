import { readGpsHealth } from "./gps-gap";
import { readRights, type Purpose } from "./evidence-rights";
import { readReadiness, visitCommand, type Readiness } from "./visit-readiness";
import { choices, ensure, finite, integer, list, nullable, object, page, text, time, tripStatuses, unique } from "./checks";
import type { HubSession, HubTransport, Wire } from "./transport";

const readTrip = (value: unknown) => {
  const t = object(value);
  return { id: text(t.id), tripNumber: text(t.tripNumber), status: choices(t.status, tripStatuses),
    version: integer(t.version, 1), actualStartTime: nullable(t.actualStartTime, time), actualEndTime: nullable(t.actualEndTime, time),
    plannedStartTime: time(t.plannedStartTime), plannedEndTime: time(t.plannedEndTime),
    ...(t.vehicle === undefined ? {} : { vehicle: (() => {
      const row = object(t.vehicle);
      return { id: text(row.id), plateNumber: text(row.plateNumber), model: text(row.model) };
    })() }) };
};

function readAssignment(value: unknown, driverId: string) {
  const a = object(value);
  ensure(a.role === "PRIMARY" && a.driverId === driverId, "WRONG_DRIVER_SCOPE");
  return { id: text(a.id), driverId, status: choices(a.status, ["ASSIGNED", "ACCEPTED", "REJECTED", "COMPLETED"]),
    version: integer(a.version, 1), offeredAt: time(a.offeredAt), respondedAt: nullable(a.respondedAt, time),
    actualEndTime: nullable(a.actualEndTime, time), completionEventId: nullable(a.completionEventId, text),
    startTime: a.startTime === undefined ? undefined : time(a.startTime),
    endTime: a.endTime === undefined ? undefined : time(a.endTime),
    rejectionReason: a.rejectionReason === undefined ? null : nullable(a.rejectionReason, text) };
}

function readExecution(value: unknown, tripId: string, assignmentId: string) {
  const e = object(value);
  const startedAt = time(e.startedAt), expiresAt = time(e.expiresAt);
  ensure(e.tripId === tripId && e.assignmentId === assignmentId && Date.parse(expiresAt) > Date.parse(startedAt), "WRONG_EXECUTION_SCOPE");
  return { id: text(e.id), tripId, assignmentId, tripVersion: integer(e.tripVersion, 1), startedAt, expiresAt };
}

export type LiveExecution = ReturnType<typeof readExecution>;
export type LiveTarget = { stopId: string; taskId: string; packageId: string; allocationId: string };
export type LiveVersions = { expectedTripVersion: number; expectedAssignmentVersion: number };

const assignmentPath = (id: string) => "/hub/driver/assignments/" + encodeURIComponent(id);
const executionPath = (e: LiveExecution) => assignmentPath(e.tripId) + "/executions/" + encodeURIComponent(e.id);

export function driverLifecycle(state: { assignment: string; tripStatus: string; authorizedTracking: boolean;
  warehouseAcceptancePending: boolean; finishPending: boolean; authoritativeCompletion: boolean }) {
  if (state.authoritativeCompletion && state.tripStatus === "COMPLETED") return "COMPLETE_CONFIRMED";
  if (state.finishPending) return "FINISH_PENDING";
  if (state.tripStatus === "CANCELLED") return "CANCELLED";
  if (state.assignment === "REJECTED") return "ASSIGNMENT_REJECTED";
  if (state.assignment === "ASSIGNED") return "AWAITING_ASSIGNMENT_RESPONSE";
  if (state.assignment !== "ACCEPTED") return "UNKNOWN";
  if (state.warehouseAcceptancePending && state.tripStatus === "IN_PROGRESS") return "AWAITING_WAREHOUSE_ACCEPTANCE";
  if (state.tripStatus === "IN_PROGRESS") return "IN_PROGRESS";
  if (state.tripStatus === "DISPATCHED") return state.authorizedTracking ? "AWAITING_WAREHOUSE_DEPART" : "ACCEPTED_NOT_STARTED";
  return "UNKNOWN";
}

export type ScopedAssignmentWire = Readonly<Wire & {
  ownerId: string; driverId: string; tripId: string; assignmentId: string;
  expectedAssignmentVersion: number; expectedTripVersion: number; decision: "ACCEPT" | "REJECT";
}>;

export function assignmentWire(input: Omit<ScopedAssignmentWire, keyof Wire> & { key: string; reason?: string }): ScopedAssignmentWire {
  const { reason, key, ...scope } = input;
  const { tripId, assignmentId, expectedAssignmentVersion, expectedTripVersion, decision } = scope;
  return Object.freeze({ ...scope, key, method: "POST", path: "/hub/driver/assignments/" + encodeURIComponent(tripId) + "/" +
    encodeURIComponent(assignmentId) + "/response", body: JSON.stringify({ expectedAssignmentVersion, expectedTripVersion, decision,
      ...(reason !== undefined ? { reason } : {}) }) });
}

export function confirmAssignment(value: unknown, wire: ScopedAssignmentWire) {
  const receipt = object(value);
  const trip = readTrip(receipt.trip);
  const assignment = readAssignment(receipt.assignment, wire.driverId);
  ensure(trip.id === wire.tripId && assignment.id === wire.assignmentId &&
    assignment.version === wire.expectedAssignmentVersion + 1 && trip.version === wire.expectedTripVersion &&
    assignment.status === (wire.decision === "ACCEPT" ? "ACCEPTED" : "REJECTED") && assignment.respondedAt, "BAD_ASSIGNMENT_RECEIPT");
  return { commandId: text(receipt.commandId), trip, assignment };
}

export function createDriverHubAdapter(transport: HubTransport) {
  function requireDriver(session: HubSession) {
    ensure(session.user.role === "DRIVER", "WRONG_DRIVER_SCOPE");
  }
  return {
    async gpsAlert(session: HubSession, tripId: string, signal: AbortSignal) {
      requireDriver(session);
      const result = object(await transport.get(session, assignmentPath(text(tripId)) + "/gps-alert", signal));
      return nullable(result.alert, raw => {
        const r = object(raw);
        ensure(r.tripId === undefined || r.tripId === tripId, "WRONG_TRIP");
        const alertId = text(r.alertId);
        ensure(/^[a-zA-Z0-9_-]+$/.test(alertId), "INVALID_GPS_ALERT_ID");
        return { alertId, tripId, version: integer(r.version, 1), ageSec: integer(r.ageSec),
          level: choices(r.level, ["WARNING", "HIGH"]),
          reason: nullable(r.reason, value => choices(value, ["NO_SAMPLE", "NO_RECENT_SAMPLE", "SESSION_EXPIRED",
            "SESSION_REVOKED", "NO_SESSION", "SCOPE_UNKNOWN"])),
          lastReminderAt: nullable(r.lastReminderAt, time), driverSeenAt: nullable(r.driverSeenAt, time) };
      });
    },
    async seenGpsAlert(session: HubSession, tripId: string, alertId: string, version: number, key: string, signal: AbortSignal) {
      requireDriver(session);
      ensure(/^[a-zA-Z0-9_-]+$/.test(alertId), "INVALID_GPS_ALERT_ID");
      const receipt = object(await transport.command(session, {
        path: assignmentPath(text(tripId)) + "/gps-alerts/" + encodeURIComponent(alertId) + "/seen",
        key, method: "POST", body: JSON.stringify({ version: integer(version, 1) }),
      }, signal));
      ensure(receipt.alertId === alertId && receipt.action === "SEEN", "INVALID_SEEN_RECEIPT");
      return { version: integer(receipt.version, version), occurredAt: time(receipt.occurredAt) };
    },
    async tripReports(session: HubSession, tripId: string, number: number, signal?: AbortSignal) {
      requireDriver(session);
      const result = page(await transport.get(session, assignmentPath(tripId) +
        "/trip-incidents?page=" + integer(number,1,100000) + "&pageSize=20", signal), value => {
        const r = object(value);
        ensure(r.tripId === tripId, "WRONG_TRIP");
        return { id:text(r.id), kind:choices(r.kind,["VEHICLE_BREAKDOWN","ROAD_BLOCKED","ACCIDENT","DRIVER_ASSISTANCE","OTHER"]),
          continuation:choices(r.continuation,["CAN_CONTINUE","STOP_REQUIRED","UNKNOWN"]),
          status:choices(r.status,["OPEN","ACKNOWLEDGED","RESOLVED"]), note:text(r.note),
          locationNote:nullable(r.locationNote,text) ?? undefined, driverMessage:nullable(r.latestDriverMessage,text) ?? undefined,
          observedAt:time(r.observedAt), receivedAt:time(r.receivedAt),
          acknowledgedAt:nullable(r.acknowledgedAt,time), resolvedAt:nullable(r.resolvedAt,time) };
      });
      ensure(result.page === number && result.pageSize === 20,"WRONG_PAGE");
      return result;
    },
    async submitTripReport(session: HubSession, execution: LiveExecution, body: string, key: string) {
      requireDriver(session);
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20000);
      let r;
      try {
        r = object(await transport.command(session, { method:"POST", path:executionPath(execution)+"/trip-incidents", body, key }, abort.signal));
      } finally { clearTimeout(timer); }
      ensure(r.tripId === execution.tripId && r.status === "OPEN" && r.version === 1,"INVALID_INCIDENT_RECEIPT");
      return { id:text(r.id), commandId:text(r.commandId), receivedAt:time(r.receivedAt) };
    },
    async payrollSummary(session: HubSession, month: string, signal?: AbortSignal) {
      requireDriver(session);
      ensure(/^20\d{2}-(0[1-9]|1[0-2])$/.test(month), "PAYROLL_MONTH");
      return transport.get(session, "/hub/driver/payroll/summary?month=" + month, signal);
    },
    // The existing read endpoint is the only source of current shift and driver state.
    async shiftStatus(session: HubSession, signal?: AbortSignal) {
      requireDriver(session);
      const data = object(await transport.get(session, "/hub/driver/presence", signal));
      return { status: choices(data.status, ["AVAILABLE", "OUT_OF_SHIFT", "ON_TRIP", "UNAVAILABLE"]),
        shift: nullable(data.shift, value => { const row = object(value); return { startsAt: time(row.startsAt), endsAt: time(row.endsAt) }; }) };
    },
    async list(session: HubSession, offset = 0, limit = 25, signal?: AbortSignal) {
      requireDriver(session);
      const dto = object(await transport.get(session, "/hub/driver/assignments?offset=" + integer(offset, 0, 100000) +
        (limit === 25 ? "" : "&limit=" + integer(limit, 1, 100)), signal));
      const driver = object(dto.driver), driverId = text(driver.id);
      const branch = driver.homeBranch === undefined ? undefined : object(driver.homeBranch);
      return { driver: { id: driverId, fullName: text(driver.fullName),
        homeBranch: branch && { id: text(branch.id), code: text(branch.code), name: text(branch.name) } }, nextOffset: nullable(dto.nextOffset, integer),
        items: unique(list(dto.items, row => {
          const item = object(row);
          return { trip: readTrip(item.trip), assignment: readAssignment(item.assignment, driverId) };
        }), item => item.trip.id) };
    },
    async detail(session: HubSession, tripId: string, driverId: string, signal?: AbortSignal) {
      requireDriver(session);
      const dto = object(await transport.get(session, "/hub/driver/assignments/" + encodeURIComponent(tripId), signal));
      const trip = readTrip(dto.trip);
      ensure(trip.id === tripId && object(dto.driver).id === driverId, "WRONG_DRIVER_SCOPE");
      const assignment = readAssignment(dto.assignment, driverId);
      const tracking = object(dto.tracking);
      choices(tracking.availability, ["ACTIVE", "INACTIVE", "BLOCKED_BY_SCHEMA"]);
      ensure(tracking.availability === "ACTIVE" ? tracking.session !== null && assignment.status === "ACCEPTED" &&
        ["DISPATCHED", "IN_PROGRESS"].includes(trip.status) : tracking.session === null, "UNKNOWN_TRACKING_AUTHORITY");
      const execution = nullable(tracking.session, value => readExecution(value, tripId, assignment.id));
      const stops = unique(list(dto.stops, raw => {
          const stop = object(raw);
          return { id: text(stop.id), sequence: integer(stop.sequence, 1), stopType: text(stop.stopType), status: text(stop.status),
            address: stop.address === undefined ? undefined : text(stop.address),
            latitude: stop.latitude === undefined ? undefined : finite(stop.latitude, 90),
            longitude: stop.longitude === undefined ? undefined : finite(stop.longitude, 180),
            arrivedAt: stop.actualArrivalTime === undefined ? null : nullable(stop.actualArrivalTime, time),
            plannedArrivalTime: stop.plannedArrivalTime === undefined ? null : nullable(stop.plannedArrivalTime, time),
            plannedDepartureTime: stop.plannedDepartureTime === undefined ? null : nullable(stop.plannedDepartureTime, time),
            ...(stop.gpsDeparture === true ? { gpsDeparture: true,
              departureReadyAt: stop.departureReadyAt === undefined ? null : nullable(stop.departureReadyAt, time) } : {}),
            locationId: nullable(stop.locationId, text), departedAt: nullable(stop.actualDepartureTime, time),
            tasks: unique(list(stop.tasks, rawTask => {
              const t = object(rawTask);
              return { id: text(t.id), action: choices(t.action, ["LOAD", "UNLOAD"]), plannedQuantity: integer(t.plannedQuantity),
                actualQuantity: nullable(t.actualQuantity, integer), order: t.order === undefined ? null : nullable(t.order, raw => {
                  const item = object(raw);
                  return { id: text(item.id), orderNumber: text(item.orderNumber) };
                }), package: nullable(t.package, value => {
                  const pkg = object(value);
                  return { id: text(pkg.id), code: text(pkg.packageCode), status: text(pkg.status),
                    lengthMm: pkg.lengthMm === undefined ? null : nullable(pkg.lengthMm, integer),
                    widthMm: pkg.widthMm === undefined ? null : nullable(pkg.widthMm, integer),
                    heightMm: pkg.heightMm === undefined ? null : nullable(pkg.heightMm, integer),
                    weightG: pkg.weightG === undefined ? null : nullable(pkg.weightG, text) };
                }), allocation: nullable(t.allocation, value => {
                  const a = object(value);
                  return { id: text(a.id), packageId: nullable(a.packageId, text) };
                }) };
            }), t => t.id),
            warehouseReceipts: unique(list(stop.warehouseReceipts, rawReceipt => {
              const r = object(rawReceipt);
              return { id: text(r.id), version: integer(r.version, 1), receivedAt: time(r.receivedAt),
                items: list(r.items, rawItem => {
                  const item = object(rawItem);
                  return { packageId: text(item.packageId), result: text(item.result), condition: nullable(item.condition, text) };
                }) };
            }), r => r.id) };
        }), stop => stop.id);
      return { trip, assignment, stops, ...({ gpsHealth: readGpsHealth(dto.gpsHealth) } as { gpsHealth?: ReturnType<typeof readGpsHealth> }), tracking: execution, publishedPlan: null,
        ...({ readiness: readReadiness(dto, stops) } as { readiness?: Readiness }) };
    },
    async visit(session: HubSession, tripId: string, version: number, readiness: Readiness, key: string) {
      requireDriver(session);
      ensure(session.user.grants.some(g => g.permissions.includes("driver.trips.execute")), "NO_SCOPE");
      const result = object(await transport.command(session, visitCommand(tripId, version, readiness, key)));
      ensure(result.id === tripId && result.version === version + 1, "VISIT_UNCONFIRMED");
    },
    async respond(session: HubSession, wire: ScopedAssignmentWire) {
      requireDriver(session);
      ensure(session.user.id === wire.ownerId, "WRONG_OWNER");
      return confirmAssignment(await transport.command(session, wire), wire);
    },
    async explicitStart(session: HubSession, tripId: string, assignmentId: string, expectedTripVersion: number, expectedAssignmentVersion: number, key: string) {
      requireDriver(session);
      const result = object(await transport.command(session, { method: "POST", path: assignmentPath(tripId) +
        "/" + encodeURIComponent(assignmentId) + "/explicit-start", key,
        body: JSON.stringify({ expectedTripVersion, expectedAssignmentVersion }) }));
      text(result.commandId);
      return readExecution(result.execution, tripId, assignmentId);
    },
    async renew(session: HubSession, execution: LiveExecution, key: string, signal?: AbortSignal) {
      requireDriver(session);
      const next = readExecution(await transport.command(session, { method: "POST", path: executionPath(execution) + "/renew",
        body: "{}", key }, signal), execution.tripId, execution.assignmentId);
      ensure(next.id === execution.id && next.startedAt === execution.startedAt && next.tripVersion === execution.tripVersion, "WRONG_EXECUTION_SCOPE");
      return next;
    },
    async uploadGps(session: HubSession, execution: LiveExecution, samples: readonly { sequence: string }[], key: string, signal?: AbortSignal) {
      requireDriver(session);
      const result = object(await transport.command(session, { method: "POST", path: executionPath(execution) + "/gps",
        body: JSON.stringify({ samples }), key }, signal));
      ensure(result.executionId === execution.id, "WRONG_EXECUTION_SCOPE");
      const ack = unique(list(result.samples, raw => {
        const a = object(raw);
        choices(a.outcome, ["STORED", "DUPLICATE"]);
        return { sequence: text(a.sequence), receivedAt: time(a.receivedAt) };
      }), a => a.sequence);
      const sent = new Set(samples.map(s => s.sequence));
      ensure(sent.size === samples.length && ack.length === sent.size && ack.every(a => sent.has(a.sequence)), "BAD_GPS_RECEIPT");
      return ack;
    },
    async latestGps(session: HubSession, execution: LiveExecution) {
      requireDriver(session);
      const result = object(await transport.get(session, executionPath(execution) + "/gps/latest"));
      ensure(result.executionId === execution.id, "WRONG_EXECUTION_SCOPE");
      return nullable(result.position, raw => {
        const position = object(raw);
        return { latitude: finite(position.latitude, 90), longitude: finite(position.longitude, 180), measuredAt: time(position.measuredAt),
          receivedAt: position.receivedAt == null ? undefined : time(position.receivedAt),
          freshness: choices(position.freshness, ["FRESH", "STALE"]) };
      });
    },
    async proofReadiness(session: HubSession, tripId: string) {
      requireDriver(session);
      const dto = object(await transport.get(session, assignmentPath(tripId) + "/proof-readiness"));
      const items = unique(list(dto.items, raw => {
        const t = object(raw);
        const {rights} = readRights(t);
        const proofId = nullable(t.handoverProofId,text);
        ensure(rights && !(rights.canUploadHandoverPhoto && proofId) &&
          !(rights.canReplaceHandoverPhoto && !proofId), "INVALID_PHOTO_RIGHTS");
        return {stopId:text(t.stopId),taskId:text(t.taskId),packageId:text(t.packageId),allocationId:text(t.allocationId),
          action:choices(t.action,["LOAD","UNLOAD"]),rights};
      }), t => t.taskId);
      return {items, expectedTripVersion:integer(dto.tripVersion,1), expectedAssignmentVersion:integer(dto.assignmentVersion,1)};
    },
    async proofHistory(session:HubSession, tripId:string, offset=0) {
      requireDriver(session);
      const dto = object(await transport.get(session, assignmentPath(tripId) + "/proof-history?offset="+integer(offset)+"&limit=25"));
      ensure(dto.offset === offset && dto.limit === 25,"INVALID_PAGE");
      const items = unique(list(dto.items,raw=>{
        const t=object(raw);
        ensure(typeof t.isCurrent === "boolean","INVALID_PROOF_STATE");
        return {id:text(t.id),purpose:choices(t.purpose,["INCIDENT","HANDOVER"]),action:choices(t.action,["LOAD","UNLOAD"]),
          stopId:text(t.stopId),taskId:text(t.stopTaskId),packageId:text(t.packageId),allocationId:text(t.allocationId),
          capturedAt:time(t.capturedAt),uploadedAt:time(t.uploadedAt),isCurrent:t.isCurrent,supersedesId:nullable(t.supersedesId,text),
          events:list(t.incidentEvents,item=>{
            const e=object(item);
            return {id:text(e.id),incidentId:text(e.incidentId),occurredAt:time(e.occurredAt)};
          })};
      }), t=>t.id);
      ensure(items.length <= 25,"INVALID_PAGE");
      return {total:integer(dto.total),items};
    },
    proofContent(session:HubSession,tripId:string,id:string,signal:AbortSignal) {
      requireDriver(session);
      return transport.proofImage(session, assignmentPath(tripId)+"/proof-history/"+encodeURIComponent(id)+"/content",signal);
    },
    async photo(session: HubSession, execution: LiveExecution, target: LiveTarget, claim: { purpose?: Purpose; sha256: string; size: number; mime: string }, body: FormData, key: string) {
      requireDriver(session);
      const r = object(await transport.uploadPhoto(session, executionPath(execution) + "/proofs", body, key));
      ensure(r.executionId === execution.id && r.stopTaskId === target.taskId && r.packageId === target.packageId &&
        (r.purpose ?? "HANDOVER") === (claim.purpose ?? "HANDOVER") &&
        r.allocationId === target.allocationId && r.sha256 === claim.sha256 && r.size === claim.size && r.mime === claim.mime, "BAD_PROOF_RECEIPT");
      return { id: text(r.evidenceId), verifiedAt: time(r.verifiedAt), replacesId: nullable(r.replacesId, text) };
    },
    async proofs(session: HubSession, execution: LiveExecution) {
      requireDriver(session);
      return unique(list(await transport.get(session, executionPath(execution) + "/proofs"), value => {
        const r = object(value);
        return { purpose: choices(r.purpose === undefined ? "HANDOVER" : r.purpose, ["HANDOVER","INCIDENT"]),
          id: text(r.id), taskId: text(r.stopTaskId), packageId: text(r.packageId), allocationId: text(r.allocationId),
          verifiedAt: time(r.uploadedAt) };
      }), row => row.purpose === "INCIDENT" ? "incident:" + row.id : row.taskId + "/" + row.packageId + "/" + row.allocationId);
    },
    async reportIncident(session: HubSession, execution: LiveExecution, target: LiveTarget,
      body: LiveVersions & { observedAt: string; note: string; expectedIncidentVersion: number; proofId?: string }, key: string) {
      requireDriver(session);
      const r = object(await transport.command(session, { method: "POST", path: executionPath(execution) + "/package-incidents",
        body: JSON.stringify({ ...target, ...body, kind: "DAMAGED" }), key }));
      ensure(r.stopId === target.stopId && r.packageId === target.packageId && r.version === body.expectedIncidentVersion + 1, "BAD_INCIDENT_RECEIPT");
      return { incidentId: text(r.incidentId), eventId: text(r.eventId), occurredAt: time(r.occurredAt) };
    },
    async finish(session: HubSession, tripId: string, version: number, key: string) {
      requireDriver(session);
      const r = object(await transport.command(session, { method: "POST", path: "/hub/trips/" + encodeURIComponent(tripId) + "/finish",
        body: JSON.stringify({ version }), key }));
      ensure(r.id === tripId && r.status === "COMPLETED" && r.version === version + 1, "BAD_FINISH_RECEIPT");
    },
    async incidents(session: HubSession, tripId: string) {
      requireDriver(session);
      return list(await transport.get(session, "/hub/driver/assignments/" + encodeURIComponent(tripId) + "/package-incidents"), raw => {
        const i = object(raw);
        return { id: text(i.id), stopId: text(i.stopId), packageId: text(i.packageId),
          kind: text(i.kind), status: text(i.status), version: integer(i.version, 1), createdAt: time(i.createdAt) };
      });
    },
  };
}
