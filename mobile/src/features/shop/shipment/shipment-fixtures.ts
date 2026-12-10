import type { ShipmentSnapshot } from "./shipment-model";
import type { EtaInput } from "./eta-core";

const minute = 60_000;
const time = (value: string) => Date.parse("2026-12-02T" + value + "+07:00");
const asOfMs = time("10:00:00");
const scope = { orderId: "REQ-001", packageId: "PKG-03", tripId: "TRP-02", stopId: "QA-TRP-02-DESTINATION" };
const route: NonNullable<EtaInput["route"]> = {
  tripId: scope.tripId, version: 3, stops: [
    { stopId: "QA-TRP-02-INTERMEDIATE", sequence: 1, completed: false, travelMs: 10 * minute, remainingServiceMs: 5 * minute },
    { stopId: scope.stopId, sequence: 2, completed: false, travelMs: 12 * minute },
  ],
};
const gps: NonNullable<EtaInput["gps"]> = {
  tripId: scope.tripId, tripVersion: 7, latitude: 10.9, longitude: 106.7,
  measuredAtMs: time("09:59:30"), receivedAtMs: time("09:59:31"),
};

export const shipmentScenarios = [
  "shop.tracking-error", "shop.gps-stale", "shop.gps-missing", "shop.route-missing", "shop.route-mismatch",
] as const;

export function shipmentFixture(orderId: string, scenario = "shop.qa"): ShipmentSnapshot | undefined {
  if (orderId === "REQ-001") {
    return {
      asOfMs,
      events: [
        { id: "QA-E-PUBLISH-01", kind: "PUBLISHED", tripId: "TRP-01", at: "2026-12-01T10:00:00+07:00" },
        { id: "QA-E-PUBLISH-02", kind: "PUBLISHED", tripId: "TRP-02", at: "2026-12-01T11:00:00+07:00" },
        { id: "QA-E-START-01", kind: "STARTED", tripId: "TRP-01", at: "2026-12-01T10:30:00+07:00" },
        { id: "QA-E-START-02", kind: "STARTED", tripId: "TRP-02", at: "2026-12-01T11:30:00+07:00" },
      ],
      tracking: [
        { tripId: "TRP-01", input: {
          scope: { ...scope, packageId: "PKG-01", tripId: "TRP-01", stopId: "QA-TRP-01-DESTINATION" },
          milestone: "ARRIVAL", tripState: "COMPLETED", publishedVersion: 2, tripVersion: 5,
          plannedAtMs: time("08:40:00"), actuals: [],
        } },
        { tripId: scope.tripId, input: {
          scope, milestone: "ARRIVAL", tripState: "RUNNING", publishedVersion: 3, tripVersion: 7,
          plannedAtMs: time("18:00:00"), actuals: [],
          route: scenario === "shop.route-missing" ? undefined :
            scenario === "shop.route-mismatch" ? { ...route, version: 2 } : route,
          gps: scenario === "shop.gps-missing" ? undefined :
            scenario === "shop.gps-stale" ? { ...gps, measuredAtMs: time("09:54:00") } : gps,
        }, deadline: { scope, milestone: "ARRIVAL", atMs: time("10:25:00"), commitmentRef: "QA-ARRIVAL-001" } },
      ],
    };
  }
  if (orderId === "REQ-009") return {
    asOfMs,
    evidence: [{
      id: "QA-POD-009-PHOTO", type: "PHOTO", handoverId: "QA-HANDOVER-009",
      tripId: "REQ-009-TRIP", packageId: "REQ-009-PKG-01", at: "2026-12-01T12:00:00+07:00",
      availability: "UNAVAILABLE",
    }, {
      id: "QA-POD-009-RESTRICTED", type: "SIGNATURE", handoverId: "QA-HANDOVER-009",
      tripId: "REQ-009-TRIP", packageId: "REQ-009-PKG-01", at: "2026-12-01T12:00:00+07:00",
      availability: "RESTRICTED",
    }],
    exceptions: [{
      packageId: "REQ-009-PKG-02", kind: "MISSING", description: "Thiếu kiện tại kho đích",
      custody: "UNKNOWN", outcome: "UNCONFIRMED", state: "OPEN",
    }],
  };
}
