import { choices, ensure, integer, list, nullable, object, text, time, tripStatuses, unique } from "./checks";
import type { HubSession, HubTransport, Wire } from "./transport";

const readTrip = (value: unknown) => {
  const t = object(value);
  return { id: text(t.id), tripNumber: text(t.tripNumber), status: choices(t.status, tripStatuses),
    version: integer(t.version, 1), actualStartTime: nullable(t.actualStartTime, time), actualEndTime: nullable(t.actualEndTime, time),
    plannedStartTime: time(t.plannedStartTime), plannedEndTime: time(t.plannedEndTime) };
};

function readAssignment(value: unknown, driverId: string) {
  const a = object(value);
  ensure(a.role === "PRIMARY" && a.driverId === driverId, "WRONG_DRIVER_SCOPE");
  return { id: text(a.id), driverId, status: choices(a.status, ["ASSIGNED", "ACCEPTED", "REJECTED"]),
    version: integer(a.version, 1), offeredAt: time(a.offeredAt), respondedAt: nullable(a.respondedAt, time),
    actualEndTime: nullable(a.actualEndTime, time), completionEventId: nullable(a.completionEventId, text) };
}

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
    async list(session: HubSession, offset = 0) {
      requireDriver(session);
      const dto = object(await transport.get(session, "/hub/driver/assignments?offset=" + integer(offset, 0, 100000)));
      const driver = object(dto.driver), driverId = text(driver.id);
      return { driver: { id: driverId, fullName: text(driver.fullName) }, nextOffset: nullable(dto.nextOffset, integer),
        items: unique(list(dto.items, row => {
          const item = object(row);
          return { trip: readTrip(item.trip), assignment: readAssignment(item.assignment, driverId) };
        }), item => item.trip.id) };
    },
    async detail(session: HubSession, tripId: string, driverId: string) {
      requireDriver(session);
      const dto = object(await transport.get(session, "/hub/driver/assignments/" + encodeURIComponent(tripId)));
      const trip = readTrip(dto.trip);
      ensure(trip.id === tripId && object(dto.driver).id === driverId, "WRONG_DRIVER_SCOPE");
      const tracking = object(dto.tracking);
      ensure(tracking.availability === "BLOCKED_BY_SCHEMA" && tracking.session === null, "UNKNOWN_TRACKING_AUTHORITY");
      return { trip, assignment: readAssignment(dto.assignment, driverId),
        stops: unique(list(dto.stops, raw => {
          const stop = object(raw);
          return { id: text(stop.id), sequence: integer(stop.sequence, 1), stopType: text(stop.stopType), status: text(stop.status),
            locationId: nullable(stop.locationId, text), departedAt: nullable(stop.actualDepartureTime, time),
            tasks: unique(list(stop.tasks, rawTask => {
              const t = object(rawTask);
              return { id: text(t.id), action: choices(t.action, ["LOAD", "UNLOAD"]), plannedQuantity: integer(t.plannedQuantity),
                actualQuantity: nullable(t.actualQuantity, integer), package: nullable(t.package, value => {
                  const pkg = object(value);
                  return { id: text(pkg.id), code: text(pkg.packageCode), status: text(pkg.status) };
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
        }), stop => stop.id), tracking: null, publishedPlan: null };
    },
    async respond(session: HubSession, wire: ScopedAssignmentWire) {
      requireDriver(session);
      ensure(session.user.id === wire.ownerId, "WRONG_OWNER");
      return confirmAssignment(await transport.command(session, wire), wire);
    },
    async explicitStart(session: HubSession, tripId: string, assignmentId: string, expectedTripVersion: number, expectedAssignmentVersion: number, key: string) {
      requireDriver(session);
      await transport.command(session, { method: "POST", path: "/hub/driver/assignments/" +
        encodeURIComponent(tripId) + "/" + encodeURIComponent(assignmentId) + "/explicit-start",
        key, body: JSON.stringify({ expectedTripVersion, expectedAssignmentVersion }) });
      // The current endpoint has no durable execution authorization response.
      throw new Error("EXECUTION_UNVERIFIED");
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
