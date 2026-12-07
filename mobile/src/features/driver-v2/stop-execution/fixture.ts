import type { AssignmentDetail } from "../../../contracts";
import type { AssignedTask, ExecutionPlan, WarehouseOutcome } from "./policy";

const normal = { "P-A": "ACCEPTED", "P-B": "ACCEPTED", "P-C": "ACCEPTED" } satisfies Record<string, WarehouseOutcome>;
const variants: Record<string, { missingReceipt?: boolean; proofRequired?: boolean; dv7?: boolean; outcomes?: ExecutionPlan["outcomes"] }> = {
  "plan-dv3": {}, "plan-dv3-no-receipt": { missingReceipt: true }, "plan-dv3-proof": { proofRequired: true },
  "plan-dv3-wait": { outcomes: {} }, "plan-dv3-partial": { outcomes: { "P-C": "ACCEPTED", "P-A": "ACCEPTED" } },
  "plan-dv3-wrong-hub": { outcomes: { ...normal, "P-C": "WRONG_HUB" } },
  "plan-dv3-missing": { outcomes: { ...normal, "P-C": "MISSING" } },
  "plan-dv3-damage": { outcomes: { ...normal, "P-C": "DAMAGED_ACCEPTED" } },
  "plan-dv3-held": { outcomes: { ...normal, "P-C": "DAMAGED_HELD" } },
  "plan-dv3-rejected": { outcomes: { ...normal, "P-C": "REJECTED" } },
  "plan-dv3-unknown": { outcomes: { ...normal, "P-C": "UNKNOWN" } },
  "plan-dv3-stale": {},
  "plan-dv3-evidence": { dv7: true },
  "plan-dv3-evidence-damage": { dv7: true, outcomes: { ...normal, "P-C": "DAMAGED_ACCEPTED" } },
  "plan-dv3-evidence-held": { dv7: true, outcomes: { ...normal, "P-C": "DAMAGED_HELD" } },
  "plan-dv3-evidence-wrong-hub": { dv7: true, outcomes: { ...normal, "P-C": "WRONG_HUB" } },
};
export const stopFixtureIds = Object.keys(variants);
export const isExecutionFixture = (suffix: string) => Object.prototype.hasOwnProperty.call(variants, suffix);

export function executionFixture(detail: AssignmentDetail, suffix: string, now: number): ExecutionPlan | undefined {
  if (!isExecutionFixture(suffix)) return undefined;
  const variant = variants[suffix];
  const stops: ExecutionPlan["stops"] = detail.trip.stops.map((stop, index, all) => ({
    id: stop.id, address: stop.address, sequence: stop.sequence,
    kind: index === 0 ? "ORIGIN" : index === all.length - 1 ? "DESTINATION" : "INTERMEDIATE",
  }));
  const tasks = detail.trip.stops.flatMap(stop => stop.tasks.flatMap((task): AssignedTask[] =>
    task.package && task.allocationId && (task.action === "LOAD" || task.action === "UNLOAD") ?
      [{ id: task.id, action: task.action, stopId: stop.id, packageId: task.package.id, allocationId: task.allocationId }] : []));
  return {
    stops, tasks,
    receipts: tasks.filter(task => task.action === "LOAD" && (!variant.missingReceipt || task.packageId !== "P-B"))
      .map(task => ({ packageId: task.packageId, hubId: task.stopId, actor: "Nhân viên kho nguồn QA", receivedAt: now - 60_000 })),
    outcomes: variant.outcomes ?? normal,
    evidencePolicy: variant.dv7 ? "DV7_PHOTO_REQUIRED" : variant.proofRequired ? "PHOTO_REQUIRED" : "WAREHOUSE_RECEIPT_FIXTURE",
  };
}
