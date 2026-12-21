import type { AssignmentDetail, Profile } from "../../contracts";
import type { Assignment, Trip } from "./policy";
import { fixtureDimensions, planFixtureIds, planManifest } from "./loading-plan/fixture";
import { isExecutionFixture, stopFixtureIds } from "./stop-execution/fixture";

const minute = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

export function driverFixture(now: number) {
  const trips: Trip[] = [];
  const assignments: Assignment[] = [];

  function add(label: string, suffix: string, options: {
    owner?: string; role?: string; accepted?: boolean; active?: boolean; startOffset?: number;
    eligibility?: Trip["eligibility"]; duplicate?: boolean; published?: boolean; occupied?: boolean;
  } = {}) {
    const start = now + (options.startOffset ?? 10) * minute;
    const end = start + 8 * 60 * minute;
    const id = "DV1-TRIP-" + suffix;
    const trip: Trip = { id, status: "DISPATCHED", version: 1, published: options.published ?? true,
      actualStart: null, executionAssignmentId: options.occupied ? id + "-OTHER-ACTOR" : null,
      startWindow: { opensAt: start - 30 * minute, closesAt: end }, eligibility: options.eligibility ?? "VERIFIED" };
    const stops: AssignmentDetail["trip"]["stops"] = [
      { id: id + "-SOURCE", sequence: 1, stopType: "PICKUP", status: "PENDING",
        address: "Hub Cổ Nhuế · Kho nguồn QA", latitude: 21.07, longitude: 105.78,
        contactName: null, contactPhone: null, plannedArrivalTime: iso(start), plannedDepartureTime: null, tasks: [] },
      { id: id + "-DEST", sequence: 2, stopType: "DELIVERY", status: "PENDING",
        address: "Hub Sóng Thần · Kho đích QA", latitude: 10.9, longitude: 106.7,
        contactName: null, contactPhone: null, plannedArrivalTime: iso(end), plannedDepartureTime: null, tasks: [] },
    ];
    stops[0].tasks = ["01", "02"].map(n => ({
      id: id + "-TASK-" + n, action: "LOAD", plannedQuantity: 1, retainedOnVehicle: false,
      allocationId: id + "-ALLOC-" + n, description: "Kiện mẫu " + n, order: null,
      package: { id: id + "-PKG-" + n, packageCode: "DV1-KIEN-" + n,
        lengthMm: 500, widthMm: 300, heightMm: 250, weightG: "12000" },
      windowStart: null, windowEnd: null, windowBasis: null,
    }));
    const detail: AssignmentDetail = { id: "dv1-asgn-" + suffix, role: options.role ?? "PRIMARY",
      status: options.accepted ? "ACCEPTED" : "ASSIGNED", version: 1, offeredAt: iso(now),
      respondedAt: options.accepted ? iso(now) : null, rejectionReason: null, startTime: iso(start), endTime: iso(end),
      trip: { id, tripNumber: label, status: trip.status, version: trip.version, plannedStartTime: iso(start),
        plannedEndTime: iso(end), vehicle: { id: id + "-VEH", plateNumber: "QA-DV1", model: "Xe tải mẫu" }, stops } };
    if (isExecutionFixture(suffix)) {
      const destination = detail.trip.stops[1];
      detail.trip.stops[1] = { ...destination, address: "Hub trung gian QA" };
      detail.trip.stops.push({ ...destination, id: id + "-FINAL", sequence: 3 });
    }
    if (planFixtureIds.includes(suffix) || isExecutionFixture(suffix)) {
      const manifest = planManifest(suffix, id);
      for (const stop of detail.trip.stops) {
        stop.tasks = manifest.tasks.filter(task => task.stopId === stop.id).map(task => {
          const parcel = manifest.parcels.find(row => row.id === task.packageId);
          const dims = fixtureDimensions(task.packageId, suffix);
          if (!parcel || !dims) throw new Error("Missing DV2 fixture parcel");
          const [lengthMm, widthMm, heightMm] = dims;
          return {
            id: task.id, action: task.action, plannedQuantity: 1, retainedOnVehicle: false,
            allocationId: id + "-ALLOC-" + parcel.id, description: null,
            order: null, package: { id: parcel.id, packageCode: parcel.id, lengthMm, widthMm, heightMm,
              weightG: String(parcel.weightG) },
            windowStart: null, windowEnd: null, windowBasis: null,
          };
        });
      }
    }
    trips.push(trip);
    assignments.push({ ownerId: options.owner ?? "driver-a", active: options.active ?? true, detail });
    if (options.duplicate) assignments.push({ ownerId: "driver-b", active: true,
      detail: { ...detail, id: detail.id + "-other" } });
  }

  add("DV1 · Chuyến QA", "main");
  add("DV1 · Phân công để từ chối", "reject");
  add("DV1 · Khởi hành sớm", "early", { accepted: true, startOffset: 180 });
  add("DV1 · Trễ giờ còn hiệu lực", "late", { accepted: true, startOffset: -90 });
  add("DV1 · Thiếu dữ liệu đủ điều kiện", "unknown", { accepted: true, eligibility: "UNKNOWN" });
  add("DV1 · Phân công đã thu hồi", "revoked", { accepted: true, active: false });
  add("DV1 · Trùng PRIMARY", "conflict", { duplicate: true });
  const localMidnight = Math.floor((now + 7 * 60 * minute) / (24 * 60 * minute)) * 24 * 60 * minute - 7 * 60 * minute;
  add("DV1 · Chuyến qua đêm", "overnight", { startOffset: (localMidnight + 21 * 60 * minute - now) / minute });
  add("DV1 · Xung đột thực thi", "occupied", { accepted: true, occupied: true });

  add("DV1 · Chuyến tài xế khác", "other", { owner: "driver-b" });
  for (const suffix of planFixtureIds) {
    if (suffix !== "plan-relief") add("DV2 ? " + suffix, suffix);
  }
  for (const suffix of stopFixtureIds) add("DV3 · " + suffix, suffix);
  // Deliberately invalid assignments for permission checks, outside the demo journey.
  add("QA negative", "relief", { owner: "driver-relief", role: "RELIEF" });
  add("QA negative", "plan-relief", { owner: "driver-relief", role: "RELIEF" });
  add("QA negative", "secondary", { owner: "driver-secondary", role: "SECONDARY" });
  add("QA negative", "unknown-role", { owner: "driver-unknown", role: "UNKNOWN_ROLE" });
  return { assignments, trips };
}

export const fixtureProfile = (id: string): Profile => ({
  id, fullName: id === "driver-a" ? "Tài xế DV1 · QA" : "Tài khoản fixture QA",
  phone: "", homeBranchId: "dv1-branch", homeBranch: { id: "dv1-branch", code: "QA", name: "Chi nhánh fixture DV1" },
});
