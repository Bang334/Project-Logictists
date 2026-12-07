import type { Scope } from "../driver-v2/gps/lifecycle";
import type { Row } from "../driver-v2/gps/telemetry";
import { ensure } from "./checks";

// Project only rows already committed to the DV5 store. This helper does not
// allocate sequence IDs, change the native collector or send HTTP requests.
export function persistedGpsSample(row: Row, expected: Scope) {
  const { sample, sequence } = row;
  const scope = sample.scope;
  ensure(scope.ownerId === expected.ownerId && scope.assignmentId === expected.assignmentId &&
    scope.tripId === expected.tripId && scope.executionId === expected.executionId &&
    scope.generation === expected.generation, "WRONG_GPS_EXECUTION");
  ensure(Number.isSafeInteger(sequence) && sequence > 0, "UNSAFE_PERSISTED_SEQUENCE");
  return Object.freeze({ sequence: BigInt(sequence).toString(), sampleId: sample.id,
    measuredAt: new Date(sample.measuredAt).toISOString(), capturedAt: new Date(sample.capturedAt).toISOString(),
    receivedAt: row.receivedAt === undefined ? null : new Date(row.receivedAt).toISOString(),
    latitude: sample.latitude, longitude: sample.longitude, accuracyM: sample.accuracy,
  });
}
