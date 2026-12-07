import type { Placement, Vector } from "./geometry";
import type { LoadingPlan, ManifestTask, Parcel, Scope } from "./model";
import { isExecutionFixture } from "../stop-execution/fixture";

export const vehicleMm: Vector = [6000, 2400, 2400];
const a: Placement = {
  packageId: "P-A", originMm: [500, 200, 0], originalMm: [1600, 1000, 800],
  effectiveMm: [1600, 1000, 800], orientation: "ALIGNED_0",
};
const b: Placement = {
  packageId: "P-B", originMm: [700, 350, 800], originalMm: [600, 1000, 500],
  effectiveMm: [1000, 600, 500], orientation: "ROTATED_90",
};
const c: Placement = {
  packageId: "P-C", originMm: [3900, 1450, 0], originalMm: [1400, 800, 800],
  effectiveMm: [1400, 800, 800], orientation: "ALIGNED_0",
};

function density(count: number) {
  const id = (index: number) => "QA-" + String(index + 1).padStart(3, "0");
  return Array.from({ length: count }, (_, index): Placement & { supportedBy?: string } => {
    const cell = Math.floor(index / 2);
    const upper = index % 2 === 1;
    const x = 200 + (cell % 10) * 550;
    const y = 100 + Math.floor(cell / 10) * 440;
    const height = 400 + (cell % 3) * 80;
    const size: Vector = upper ? [330, 240, 250 + (cell % 4) * 60] : [470, 380, height];
    return {
      packageId: id(index), originMm: upper ? [x + 40, y + 45, height] : [x, y, 0],
      orientation: upper ? "ROTATED_90" : "ALIGNED_0", supportedBy: upper ? id(index - 1) : undefined,
      originalMm: upper ? [size[1], size[0], size[2]] : size, effectiveMm: size,
    };
  });
}
const scenarios: Record<string, { count?: number; invalid?: boolean; stale?: boolean; unpublished?: boolean; noSequence?: boolean }> = {
  "plan": {}, "plan-invalid": { invalid: true }, "plan-replan": { stale: true },
  "plan-10": { count: 10 }, "plan-50": { count: 50 }, "plan-100": { count: 100 },
  "plan-unpublished": { unpublished: true }, "plan-no-sequence": { noSequence: true },
  "plan-relief": {},
};
export const planFixtureIds = Object.keys(scenarios);
const weights: Record<string, number> = { "P-A": 120000, "P-B": 50000, "P-C": 80000 };
export const fixtureDimensions = (packageId: string, suffix: string) =>
  getPlacements(suffix).find(box => box.packageId === packageId)?.originalMm;
export const weightFor = (packageId: string) => weights[packageId] ?? 5000;

function getPlacements(suffix: string): (Placement & { supportedBy?: string })[] {
  const count = scenarios[suffix]?.count;
  return count ? density(count) : [a, { ...b, supportedBy: a.packageId }, c];
}

export function planManifest(suffix: string, tripId: string) {
  const geometry = getPlacements(suffix);
  const parcels: Parcel[] = geometry.map(box => ({ id: box.packageId, weightG: weightFor(box.packageId),
    orderId: tripId + "-ORDER-" + (box.packageId === "P-C" ? "2" : "1") }));
  const dv3 = isExecutionFixture(suffix);
  const task = (packageId: string, action: ManifestTask["action"]): ManifestTask => {
    const stop = action === "LOAD" ? ["-SOURCE", "Hub Cổ Nhuế · Kho nguồn QA"] :
      dv3 && packageId !== "P-C" ? ["-FINAL", "Hub Sóng Thần · Kho đích QA"] :
        dv3 ? ["-DEST", "Hub trung gian QA"] : ["-DEST", "Hub Sóng Thần · Kho đích QA"];
    return { id: tripId + "-" + action + "-" + packageId, packageId, action,
      stopId: tripId + stop[0], stop: stop[1] };
  };
  const unload = dv3 ? parcels : parcels.slice(-1);
  const tasks = [...parcels.map(parcel => task(parcel.id, "LOAD")), ...unload.map(parcel => task(parcel.id, "UNLOAD"))];
  return { parcels, tasks };
}

export function loadingFixture(suffix: string, scope: Scope, refresh: boolean) {
  const dv3 = isExecutionFixture(suffix);
  const spec = scenarios[suffix] ?? (dv3 ? { stale: suffix === "plan-dv3-stale" } : undefined);
  if (!spec || spec.unpublished) return undefined;
  const revision = spec.stale && refresh ? 2 : 1;
  const publishedRevision = spec.stale ? 2 : 1;
  const { parcels, tasks } = planManifest(suffix, scope.tripId);
  const original = getPlacements(suffix);
  const first = original.map(box => {
    if (spec.invalid && box.packageId === "P-C") return { ...box, originMm: [4900, 1450, 0] as Vector };
    if (revision === 2 && box.packageId === "P-C") return { ...box, originMm: [4200, 1400, 0] as Vector };
    return box;
  });
  const placements = (stepId: string, boxes: typeof first) =>
    boxes.map(box => ({ ...box, id: scope.tripId + "/" + revision + "/" + stepId + "/" + box.packageId }));
  const plan: LoadingPlan = {
    id: scope.tripId + "-LOAD", scope, tripId: scope.tripId, tripVersion: scope.tripVersion,
    revision, publishedRevision, publishedVersion: publishedRevision, vehicleMm, parcels, tasks,
    steps: [
      { id: "S1", placements: placements("S1", first), taskIds: spec.noSequence ? [] :
        tasks.filter(task => task.action === "LOAD").map(task => task.id) },
      { id: "S2", placements: placements("S2", first.slice(0, -1)), taskIds: spec.noSequence ? [] :
        tasks.filter(task => task.action === "UNLOAD" && (!dv3 || task.packageId === "P-C")).map(task => task.id) },
      ...(dv3 ? [{ id: "S3", placements: [], taskIds: tasks.filter(task =>
        task.action === "UNLOAD" && task.packageId !== "P-C").map(task => task.id) }] : []),
    ],
  };
  return { plan, publishedRevision };
}
