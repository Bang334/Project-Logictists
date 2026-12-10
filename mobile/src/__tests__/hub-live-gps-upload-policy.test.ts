import { batchUploadAllowed, gpsRetryAt, temporaryGpsError } from "../features/hub-live/gps-sequence";
import { HubHttpError } from "../features/hub-live/transport";

describe("product GPS transport policy", () => {
  it("allows Launcher upload only when product background collection is enabled", () => {
    expect(batchUploadAllowed("background", "BACKGROUND", true)).toBe(true);
    expect(batchUploadAllowed("background", "BACKGROUND", false)).toBe(false);
    expect(batchUploadAllowed("background", "FOREGROUND", true)).toBe(false);
    expect(batchUploadAllowed("inactive", "BACKGROUND", true)).toBe(false);
    expect(batchUploadAllowed(null, "BACKGROUND", true, true)).toBe(true);
    expect(batchUploadAllowed(null, "BACKGROUND", false, true)).toBe(false);
    expect(batchUploadAllowed(null, "FOREGROUND", true, true)).toBe(false);
    expect(batchUploadAllowed("active", "FOREGROUND", false)).toBe(true);
    expect(batchUploadAllowed("active", "OFF", true)).toBe(false);
  });

  it("retries transient transport failures and keeps auth and sequence rejects on their own paths", () => {
    expect(temporaryGpsError(new TypeError("network"))).toBe(true);
    expect(temporaryGpsError(new Error("fetch failed: Failed to connect"))).toBe(true);
    expect(temporaryGpsError(new Error("fetch failed: Redirect is not allowed when redirect mode is 'error'"))).toBe(false);
    expect(temporaryGpsError(new Error("WRONG_GPS_EXECUTION"))).toBe(false);
    expect(temporaryGpsError(new HubHttpError(503, "RETRY_LATER"))).toBe(true);
    expect(temporaryGpsError(new HubHttpError(403, "TRACKING_SCOPE_DENIED"))).toBe(false);
    expect(temporaryGpsError(new HubHttpError(409, "GPS_SEQUENCE_CONFLICT"))).toBe(false);
  });

  it("allows a later native wake after transient disconnect and exhausts the retry budget", () => {
    const failedAt = 1_000;
    expect([1, 2, 3, 4, 5, 6].map(count => gpsRetryAt(count, failedAt)))
      .toEqual([3_000, 5_000, 9_000, 16_000, 31_000, Infinity]);
  });
});
