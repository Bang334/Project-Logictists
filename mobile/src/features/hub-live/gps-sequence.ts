import type { Scope } from "../driver-v2/gps/lifecycle";
import type { Row } from "../driver-v2/gps/telemetry";
import type { GpsRejection } from "../driver-v2/gps/sqlite";
import { ensure } from "./checks";
import { HubHttpError } from "./transport";

// Project only rows already committed to the DV5 store. This helper does not
// allocate sequence IDs, change the native collector or send HTTP requests.
export function persistedGpsSample(row: Row, expected: Scope) {
  const { sample, sequence } = row;
  const scope = sample.scope;
  ensure(scope.ownerId === expected.ownerId && scope.assignmentId === expected.assignmentId &&
    scope.tripId === expected.tripId && scope.executionId === expected.executionId &&
    scope.generation === expected.generation, "WRONG_GPS_EXECUTION");
  ensure(Number.isSafeInteger(sequence) && sequence > 0, "UNSAFE_PERSISTED_SEQUENCE");
  return Object.freeze({ sequence: String(sequence), sampleId: sample.id,
    measuredAt: new Date(sample.measuredAt).toISOString(), capturedAt: new Date(sample.capturedAt).toISOString(),
    receivedAt: row.receivedAt === undefined ? null : new Date(row.receivedAt).toISOString(),
    latitude: sample.latitude, longitude: sample.longitude, accuracyM: sample.accuracy,
  });
}

export function dueGpsRows(rows: readonly Row[], now: number, minAgeMs = 5_000) {
  // Future fixes wait for device time to catch up, including on a native upload trigger.
  return rows.filter(row => Math.max(row.sample.capturedAt, row.sample.measuredAt) <= now - minAgeMs).slice(0, 20);
}

export async function sendGpsRows(rows: readonly Row[], send: (batch: readonly Row[]) => Promise<void>,
  quarantine: (row: Row, reason: GpsRejection) => Promise<void>, current: () => boolean) {
  if (!rows.length || !current()) return;
  try {
    await send(rows);
  } catch (error) {
    if (!(error instanceof HubHttpError)) throw error;
    const { status, code } = error;
    const invalid = status === 400 && (code === "INVALID_GPS_SAMPLE" || code === "VALIDATION_ERROR");
    const conflict = status === 409 && code === "GPS_SEQUENCE_CONFLICT";
    if (!invalid && !conflict) throw error;
    if (!current()) return;
    // The live API rejects these batches atomically. Resend smaller subsets with identical samples.
    if (rows.length === 1) {
      await quarantine(rows[0], code);
      return;
    }
    const middle = Math.floor(rows.length / 2);
    await sendGpsRows(rows.slice(0, middle), send, quarantine, current);
    await sendGpsRows(rows.slice(middle), send, quarantine, current);
  }
}

export const gpsUploadInFlight = new Set<string>();

const retryDelaysMs = [2_000, 4_000, 8_000, 15_000, 30_000];

// Re-evaluated on a native GPS wake, even while Android defers JS timers.
export function gpsRetryAt(failures: number, now: number) {
  const delay = retryDelaysMs[failures - 1];
  return delay === undefined ? Infinity : now + delay;
}

export function batchUploadAllowed(app: string | null, mode: "OFF" | "FOREGROUND" | "BACKGROUND", allowBackground: boolean, nativeSample = false) {
  return mode !== "OFF" && (app === "active" || (mode === "BACKGROUND" && allowBackground &&
    (app === "background" || nativeSample)));
}

export function temporaryGpsError(error: unknown) {
  // Expo's Android fetch wraps native I/O errors in an Error subclass rather than a TypeError.
  return error instanceof TypeError || (error instanceof Error && (error.name === "AbortError" ||
    (error.message.startsWith("fetch failed: ") && !error.message.includes("Redirect is not allowed")))) ||
    (error instanceof HubHttpError && ([408, 429].includes(error.status) || error.status >= 500));
}
