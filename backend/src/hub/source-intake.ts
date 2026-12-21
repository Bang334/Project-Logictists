import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { packageTotals } from '../orders/package-measurements';

export const intakeHold = 'INTAKE_REVIEW';
export type IntakeState = 'AWAITING_QUOTE' | 'AWAITING_CUSTOMER' | 'AWAITING_SUPPLEMENT' | 'AWAITING_FINAL_QUOTE' | 'AWAITING_FINAL_CUSTOMER' | 'ACCEPTED' | 'CANCELLED';

export interface IntakeReview {
  state: IntakeState;
  declaredCount: number;
  priorAmountVnd: string;
  missingPackageIds: string[];
  extraPackageIds: string[];
  receivedCount: number;
  damagedCount: number;
  amountVnd: number | null;
  receiptId: string;
  damage?: { locationId: string; packageIds: string[]; shippableCount: number };
}

export function readIntake(value: Prisma.JsonValue | null): IntakeReview | null {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value) || typeof value.state !== 'string' ||
      typeof value.declaredCount !== 'number' || typeof value.priorAmountVnd !== 'string' ||
      typeof value.receivedCount !== 'number' || typeof value.damagedCount !== 'number' || typeof value.receiptId !== 'string' ||
      !(value.amountVnd === null || typeof value.amountVnd === 'number') ||
      ![value.missingPackageIds, value.extraPackageIds].every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string')) ||
      (value.damage !== undefined && (!value.damage || typeof value.damage !== 'object' || Array.isArray(value.damage) ||
        typeof value.damage.locationId !== 'string' || typeof value.damage.shippableCount !== 'number' ||
        !Array.isArray(value.damage.packageIds) || !value.damage.packageIds.every(id => typeof id === 'string'))) ||
      !['AWAITING_QUOTE', 'AWAITING_CUSTOMER', 'AWAITING_SUPPLEMENT', 'AWAITING_FINAL_QUOTE', 'AWAITING_FINAL_CUSTOMER', 'ACCEPTED', 'CANCELLED'].includes(value.state)) {
    throw new ConflictException('Hồ sơ đối soát kiện không hợp lệ.');
  }
  // The shape and every field read by the workflow were checked above.
  return value as unknown as IntakeReview;
}

export function intakeJson(review: IntakeReview): Prisma.InputJsonObject {
  return { ...review };
}

export function isSourceDamageReturn(value: Prisma.JsonValue, locationId: string, packageId: string) {
  const review = readIntake(value);
  return review?.state === 'ACCEPTED' && review.damage?.locationId === locationId &&
    review.damage.packageIds.includes(packageId);
}

export function updateIntakeAfterReceipt(previous: IntakeReview | null, input: {
  declaredCount: number; priorAmountVnd: string; receiptId: string;
  hasDiscrepancy: boolean; extraIds: string[];
  packages: { id: string; status: string; currentLocationId: string | null }[];
}): IntakeReview | null {
  if (!previous && !input.hasDiscrepancy) return null;
  if (previous && previous.state !== 'AWAITING_SUPPLEMENT') throw new ConflictException('Đơn đang chờ xử lý chênh lệch.');
  const received = input.packages.filter(p => p.currentLocationId);
  const missingPackageIds = input.packages.filter(p => !p.currentLocationId).map(p => p.id);
  return {
    state: previous ? missingPackageIds.length ? 'AWAITING_SUPPLEMENT' : 'AWAITING_FINAL_QUOTE'
      : missingPackageIds.length ? 'AWAITING_CUSTOMER' : 'AWAITING_QUOTE',
    declaredCount: previous?.declaredCount ?? input.declaredCount,
    priorAmountVnd: previous?.priorAmountVnd ?? input.priorAmountVnd,
    receiptId: input.receiptId,
    receivedCount: received.length,
    damagedCount: received.filter(p => p.status === 'DAMAGED').length,
    extraPackageIds: input.extraIds,
    missingPackageIds,
    amountVnd: null,
  };
}

export async function registerExtras(tx: Prisma.TransactionClient, receipt: { id: string; locationId: string }, extras: readonly {
  orderId: string; description: string; lengthMm: number; widthMm: number; heightMm: number; weightG: string; condition: 'GOOD' | 'DAMAGED';
  cargoKind: 'STANDARD' | 'FRAGILE' | 'FROZEN';
}[], actorId: string, commandId: string, at: Date) {
  const ids: string[] = [];
  for (const extra of extras) {
    const { orderId, description, weightG, condition, cargoKind, ...size } = extra;
    const weight = BigInt(weightG);
    const totals = packageTotals([{ ...size, weightG: weight }]);
    const item = await tx.orderItem.create({ data: {
      orderId, description, quantity: 1, weightKg: Number(weight) / 1000, volumeM3: Number(totals.volumeMm3) / 1e9,
    } });
    const pkg = await tx.package.create({ data: { ...size, orderId, orderItemId: item.id, packageCode: 'PKG-' + randomUUID().toUpperCase(),
      weightG: weight, cargoKind, status: condition === 'GOOD' ? 'READY' : 'DAMAGED', currentLocationId: receipt.locationId,
      measurementSource: 'WAREHOUSE_MEASURED', measuredByUserId: actorId, measuredAt: at, positionObservedAt: at } });
    const line = await tx.warehouseReceiptItem.create({ data: { receiptId: receipt.id, packageId: pkg.id, result: 'RECEIVED', condition,
      measuredLengthMm: size.lengthMm, measuredWidthMm: size.widthMm, measuredHeightMm: size.heightMm, measuredWeightG: weight,
      discrepancyReason: 'Kiện thực nhận ngoài bản khai' } });
    await tx.packageEvent.create({ data: { packageId: pkg.id, locationId: receipt.locationId, actorUserId: actorId,
      warehouseReceiptItemId: line.id, eventType: condition === 'GOOD' ? 'WAREHOUSE_RECEIVED' : 'WAREHOUSE_DISCREPANCY', occurredAt: at,
      metadata: { commandId, extra: true, condition } } });
    ids.push(pkg.id);
  }
  return ids;
}
