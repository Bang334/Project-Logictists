// Port from the checkpointed TV3 Loading Plan Geometry Core.
export type Vector = readonly [number, number, number];
export type Camera = "iso" | "top" | "side" | "rear";
type Orientation = "ALIGNED_0" | "ROTATED_90";

export interface Placement {
  readonly packageId: string;
  readonly originMm: Vector;
  readonly originalMm: Vector;
  readonly effectiveMm: Vector;
  readonly orientation: Orientation;
}
export interface Step {
  readonly id: string;
  readonly placements: readonly Placement[];
}
export interface Revision {
  readonly tripId: string;
  readonly tripVersion: number;
  readonly revision: number;
}
export interface Plan extends Revision {
  readonly vehicleMm: Vector;
  readonly steps: readonly Step[];
}

interface Box {
  readonly packageId: string;
  readonly orientation: Orientation;
  readonly originCm: Vector;
  readonly originalCm: Vector;
  readonly effectiveCm: Vector;
  readonly endCm: Vector;
}
interface Scene {
  readonly vehicleCm: Vector;
  readonly boxes: readonly Box[];
}
interface Selection {
  readonly stepId: string;
  readonly packageId: string;
}

export const AXES = { x: "CABIN_TO_REAR", y: "ACROSS_WIDTH", z: "FLOOR_TO_CEILING" } as const;
const validDimensions = (vector: Vector) => vector.every(value => Number.isSafeInteger(value) && value > 0);
const validRevision = (n: number) => Number.isSafeInteger(n) && n > 0;
const cm = ([x, y, z]: Vector): Vector => [x / 10, y / 10, z / 10];

export function validatePlan(plan: Plan, expected: Revision): void {
  if (!plan.tripId.trim() || !validRevision(plan.tripVersion) || !validRevision(plan.revision)
      || plan.tripId !== expected.tripId || plan.tripVersion !== expected.tripVersion
      || plan.revision !== expected.revision) throw new Error("PLAN_REVISION_MISMATCH");
  if (!validDimensions(plan.vehicleMm)) throw new Error("INVALID_VEHICLE");
  const stepIds = new Set<string>();
  for (const step of plan.steps) {
    if (!step.id.trim() || stepIds.has(step.id)) throw new Error("INVALID_STEP_ID");
    stepIds.add(step.id);
    const ids = new Set<string>();
    for (const box of step.placements) {
      if (!box.packageId.trim() || ids.has(box.packageId)) throw new Error("INVALID_PACKAGE_ID");
      ids.add(box.packageId);
      if (!validDimensions(box.originalMm) || !validDimensions(box.effectiveMm)) {
        throw new Error("INVALID_DIMENSIONS");
      }
      const [length, width, height] = box.originalMm;
      const [effectiveLength, effectiveWidth, effectiveHeight] = box.effectiveMm;
      const aligned = box.orientation === "ALIGNED_0" && length === effectiveLength && width === effectiveWidth;
      const rotated = box.orientation === "ROTATED_90" && width === effectiveLength && length === effectiveWidth;
      if (height !== effectiveHeight || (!aligned && !rotated)) throw new Error("INVALID_ORIENTATION");
      if (box.originMm.some((value, axis) => !Number.isSafeInteger(value)
        || value < 0 || value > plan.vehicleMm[axis] - box.effectiveMm[axis])) {
        throw new Error("OUT_OF_BOUNDS");
      }
    }
    for (const [index, left] of step.placements.entries()) {
      for (let next = index + 1; next < step.placements.length; next++) {
        const right = step.placements[next];
        if (left.originMm.every((value, axis) =>
          value < right.originMm[axis] + right.effectiveMm[axis] &&
          right.originMm[axis] < value + left.effectiveMm[axis])) throw new Error("OVERLAPPING_PLACEMENTS");
      }
    }
  }
}

export function resolveStep(plan: Plan, expected: Revision, stepId: string): Scene | undefined {
  validatePlan(plan, expected);
  const step = plan.steps.find(candidate => candidate.id === stepId);
  if (!step) return undefined;
  return {
    vehicleCm: cm(plan.vehicleMm),
    boxes: step.placements.map(box => {
      const [x, y, z] = box.originMm;
      const [length, width, height] = box.effectiveMm;
      return {
        packageId: box.packageId,
        orientation: box.orientation,
        originCm: cm(box.originMm),
        originalCm: cm(box.originalMm),
        effectiveCm: cm(box.effectiveMm),
        endCm: cm([x + length, y + width, z + height]),
      };
    }),
  };
}

export function selectPackage(plan: Plan, expected: Revision, selection: Selection) {
  const scene = resolveStep(plan, expected, selection.stepId);
  return scene?.boxes.find(box => box.packageId === selection.packageId);
}

const isoAzimuth = -36 * Math.PI / 180;
const isoElevation = 25 * Math.PI / 180;
export function projectPoint([x, y, z]: Vector, camera: Camera) {
  switch (camera) {
    case "top": return { x, y, depth: z };
    case "side": return { x, y: -z, depth: y };
    case "rear": return { x: -y, y: -z, depth: x };
    case "iso": {
      const horizontal = x * Math.cos(isoAzimuth) + y * Math.sin(isoAzimuth);
      const distance = -x * Math.sin(isoAzimuth) + y * Math.cos(isoAzimuth);
      return {
        x: horizontal,
        y: -z * Math.cos(isoElevation) + distance * Math.sin(isoElevation),
        depth: z * Math.sin(isoElevation) + distance * Math.cos(isoElevation),
      };
    }
  }
}

export function visibleFaces(box: Box, camera: Camera) {
  const [x, y, z] = box.originCm;
  const [endX, endY, endZ] = box.endCm;
  const polygons: Record<"side" | "rear" | "top", Vector[]> = {
    side: [[x, endY, z], [endX, endY, z], [endX, endY, endZ], [x, endY, endZ]],
    rear: [[endX, y, z], [endX, endY, z], [endX, endY, endZ], [endX, y, endZ]],
    top: [[x, y, endZ], [endX, y, endZ], [endX, endY, endZ], [x, endY, endZ]],
  };
  const faces = camera === "iso" ? ["side", "rear", "top"] as const : [camera];
  return faces.map(face => ({
    face,
    points: polygons[face].map(point => projectPoint(point, camera)),
  }));
}

export function orderByDepth(scene: Scene, camera: Camera): Box[] {
  const depth = (box: Box) => {
    const [x, y, z] = box.originCm;
    const [length, width, height] = box.effectiveCm;
    return projectPoint([x + length / 2, y + width / 2, z + height / 2], camera).depth;
  };
  return scene.boxes.map(box => ({ box, depth: depth(box) }))
    .sort((a, b) => a.depth - b.depth || (a.box.packageId < b.box.packageId ? -1 : 1))
    .map(item => item.box);
}
