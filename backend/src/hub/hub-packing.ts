import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Placement = { packageId: string; effectiveLengthMm: number; effectiveWidthMm: number; effectiveHeightMm: number };
type Cargo = { id: string; lengthMm: number; widthMm: number; heightMm: number; weightG: bigint };

export function assertHubPackingState(placements: Placement[], cargo: Cargo[], validation: Prisma.JsonValue | undefined) {
  if (placements.length !== cargo.length || new Set(placements.map(p => p.packageId)).size !== placements.length) throw new ConflictException({ code: 'HUB_CARGO_STATE_CHANGED', message: 'Hàng thực tế không khớp trạng thái bố trí đã duyệt.' });
  if (!placements.length) return;
  if (!validation || Array.isArray(validation) || typeof validation !== 'object' || !Array.isArray(validation.placed_items)) throw new ConflictException('Thiếu bằng chứng kiểm tra bố trí.');
  for (const placement of placements) {
    const pkg = cargo.find(p => p.id === placement.packageId);
    const proof = validation.placed_items.find(value => value && typeof value === 'object' && !Array.isArray(value) && value.item_id === placement.packageId);
    if (!pkg || !proof || typeof proof !== 'object' || Array.isArray(proof) || typeof proof.weight_kg !== 'number' || !Number.isFinite(proof.weight_kg)
      || BigInt(Math.round(proof.weight_kg * 1000)) !== pkg.weightG || pkg.heightMm !== placement.effectiveHeightMm
      || !((pkg.lengthMm === placement.effectiveLengthMm && pkg.widthMm === placement.effectiveWidthMm)
        || (pkg.widthMm === placement.effectiveLengthMm && pkg.lengthMm === placement.effectiveWidthMm))) {
      throw new ConflictException({ code: 'HUB_PACKING_INPUT_CHANGED', message: 'Số đo hoặc khối lượng đã khác phương án xếp dỡ.' });
    }
  }
}

export async function approvedHubPackingSteps(tx: Prisma.TransactionClient, trip: { id: string; approvedPlanVersion: number | null }) {
  const plan = await tx.loadPlan.findFirst({ where: { tripId: trip.id }, orderBy: { revision: 'desc' }, include: {
    steps: { orderBy: { stepNumber: 'asc' }, include: { tasks: { select: { id: true } }, placements: true } },
  } });
  if (!plan || plan.validationStatus !== 'VALID' || plan.sourceTripVersion == null || plan.sourceTripVersion !== trip.approvedPlanVersion) throw new ConflictException({ code: 'HUB_VALIDATED_PLAN_REQUIRED', message: 'Cần phương án bố trí hợp lệ gắn với phiên bản đã duyệt.' });
  return plan.steps;
}

export function hubPackingAtStop(steps: Awaited<ReturnType<typeof approvedHubPackingSteps>>,
  tasks: { id: string; action: string; actualQuantity: number | null; packageId: string | null; allocation: { packageId: string | null } | null }[],
  cargo: Cargo[]) {
  const ids = new Set(tasks.map(t => t.id));
  const matching = steps.filter(s => s.tasks.some(t => ids.has(t.id)));
  if (matching.length !== 1 || matching[0].tasks.length !== tasks.length || matching[0].tasks.some(t => !ids.has(t.id))) throw new ConflictException('Bố trí chưa gắn đầy đủ nhiệm vụ của điểm dừng.');
  const step = matching[0];
  const before = steps[steps.indexOf(step) - 1];
  const unloaded = new Set(tasks.filter(t => t.action === 'UNLOAD' && t.actualQuantity === 1).map(t => t.packageId ?? t.allocation?.packageId));
  const loaded = new Set(tasks.filter(t => t.action === 'LOAD' && t.actualQuantity === 1).map(t => t.packageId ?? t.allocation?.packageId));
  const remaining = (before?.placements ?? []).filter(p => !unloaded.has(p.packageId));
  const added = step.placements.filter(p => loaded.has(p.packageId));
  assertHubPackingState(remaining, cargo.filter(p => !loaded.has(p.id)), before?.validationResult);
  assertHubPackingState(added, cargo.filter(p => loaded.has(p.id)), step.validationResult);
  return step;
}

export async function hubStopPlan(tx: Prisma.TransactionClient, trip: { id: string; approvedPlanVersion: number | null }, stopId: string) {
  const steps = await approvedHubPackingSteps(tx, trip);
  const tasks = await tx.stopTask.findMany({ where: { tripStopId: stopId, cancelledAt: null }, include: { allocation: true } });
  const cargo = await tx.package.findMany({ where: { currentTripId: trip.id } });
  return { step: hubPackingAtStop(steps, tasks, cargo), tasks, cargo };
}
