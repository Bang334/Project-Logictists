import type { Scope } from "../gps/lifecycle";
import { sameScope } from "../gps/lifecycle";
import { trackingEligibility } from "../gps/scope";
import type { Row } from "../gps/telemetry";
import { FixtureError, type DriverV2Repository, type Session } from "../repository";
import { projectGps } from "./model";

export async function readDriverMap(repository: DriverV2Repository, session: Session, assignmentId: string,
  isCurrent: (session: Session) => boolean, readTelemetry: (scope: Scope) => Promise<readonly Row[]>, now = Date.now) {
  const read = () => {
    if (!isCurrent(session)) throw new FixtureError("SESSION_EXPIRED");
    return repository.readMap(session, assignmentId);
  };
  const before = read();
  const getScope = () => {
    const eligibility = trackingEligibility(repository, session, assignmentId);
    return eligibility?.start === "CONFIRMED" ? eligibility.scope : undefined;
  };
  const scope = getScope();
  const rows = scope ? await readTelemetry(scope) : [];
  const current = read();
  const currentScope = getScope();
  const visibleRows = scope && currentScope && sameScope(scope, currentScope) ? rows : [];
  if (before.tripId !== current.tripId || before.assignmentId !== current.assignmentId) {
    throw new FixtureError("NOT_FOUND");
  }
  return { ...current, gps: projectGps(currentScope, visibleRows, now()) };
}
