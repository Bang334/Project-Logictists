import { hubOrderWhere } from '../orders/hub-order-mode';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hubStopTimings } from './hub-stop-timing';

export async function isHubTrip(db: Prisma.TransactionClient, tripId: string) {
  const hub = await db.stopTask.count({ where: { tripStop: { tripId }, order: hubOrderWhere } });
  if (!hub) return false;
  const all = await db.stopTask.count({ where: { tripStop: { tripId } } });
  if (all !== hub) throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Chuyến trộn nhiệm vụ liên kho với nhiệm vụ cũ; cần đối soát.' });
  return true;
}

export async function hubDeliveredPackages(db: Prisma.TransactionClient, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.warehouseReceiptItem.findMany({ where: { result: 'RECEIVED', condition: 'GOOD', receipt: { status: 'CONFIRMED', receiptType: 'FROM_TRIP',
    tripStop: { tripId: { in: ids }, trip: { OR: [{ hubRelayLeg: null }, { hubRelayLeg: 'OUTBOUND' }] } } } },
    select: { packageId: true, receipt: { select: { locationId: true, tripStop: { select: { tripId: true, locationId: true, tasks: { select: { action: true, packageId: true, allocation: { select: { packageId: true } } } } } } } } } });
  return rows.map(row => {
    const stop = row.receipt.tripStop;
    if (!stop || stop.locationId !== row.receipt.locationId || !stop.tasks.some(t => t.action === 'UNLOAD' && (t.packageId ?? t.allocation?.packageId) === row.packageId)) {
      throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Phiếu nhận không khớp nhiệm vụ giao tại kho.' });
    }
    return { packageId: row.packageId, tripId: stop.tripId };
  });
}

export async function hubMonitoringDetail(db: Prisma.TransactionClient, tripId: string, status: string, now: Date) {
  const stops = await db.tripStop.findMany({ where: { tripId }, orderBy: { sequence: 'asc' }, select: {
    id: true, locationId: true, sequence: true, stopType: true, address: true, status: true,
    plannedArrivalTime: true, plannedDepartureTime: true, actualArrivalTime: true, actualDepartureTime: true,
    tasks: { orderBy: { operationSequence: 'asc' }, select: { id: true, action: true, plannedQuantity: true, actualQuantity: true, cancelledAt: true,
      package: { select: { id: true, packageCode: true } }, order: { select: { id: true, orderNumber: true } },
      allocation: { select: { tripId: true, packageId: true, orderItem: { select: { orderId: true } } } },
      orderStop: { select: { windowStart: true, windowEnd: true, windowBasis: true, serviceDurationMinutes: true } },
    } },
  } });
  for (const stop of stops) for (const task of stop.tasks) {
    if (!task.package || !task.order || !stop.locationId || (task.allocation && (task.allocation.tripId !== tripId || task.allocation.packageId !== task.package.id || task.allocation.orderItem.orderId !== task.order.id))) {
      throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Nhiệm vụ liên kho không khớp chuyến, đơn hoặc kiện.' });
    }
  }
  const warehouseReceipts = await db.warehouseReceipt.findMany({ where: { tripStop: { tripId }, receiptType: 'FROM_TRIP' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, receiptNumber: true, status: true, receivedAt: true, tripStopId: true, locationId: true,
      podFiles: { select: { id: true, uploadStatus: true, mediaType: true, sizeBytes: true, capturedAt: true, uploadedAt: true, discardedAt: true } },
      items: { select: { id: true, packageId: true, result: true, condition: true, discrepancyReason: true } },
    } });
  for (const receipt of warehouseReceipts) {
    const stop = stops.find(s => s.id === receipt.tripStopId);
    if (!stop || stop.locationId !== receipt.locationId || receipt.items.some(item => !stop.tasks.some(t => t.action === 'UNLOAD' && t.package?.id === item.packageId))) {
      throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Phiếu nhận kho tham chiếu ngoài nhiệm vụ của chuyến.' });
    }
  }
  const loadPlan = await db.loadPlan.findFirst({ where: { tripId }, orderBy: { revision: 'desc' }, select: {
    id: true, revision: true, validationStatus: true, validatorVersion: true,
    steps: { orderBy: { stepNumber: 'asc' }, select: { id: true, stepNumber: true, operationType: true, tasks: { select: { id: true } },
      placements: { select: { packageId: true, xMm: true, yMm: true, zMm: true, orientation: true, effectiveLengthMm: true, effectiveWidthMm: true, effectiveHeightMm: true } } } },
  } });
  const tasks = new Set(stops.flatMap(s => s.tasks.map(t => t.id))), packages = new Set(stops.flatMap(s => s.tasks.flatMap(t => t.package ? [t.package.id] : [])));
  if (loadPlan?.steps.some(s => s.tasks.some(t => !tasks.has(t.id)) || s.placements.some(p => !packages.has(p.packageId)))) {
    throw new ConflictException({ code: 'MONITORING_LINK_CONFLICT', message: 'Bố trí hàng tham chiếu ngoài chuyến.' });
  }
  const route = await db.trip.findUniqueOrThrow({ where: { id: tripId }, select: { routeGeometry: true, planningSnapshot: true, version: true } });
  const snap = route.planningSnapshot && !Array.isArray(route.planningSnapshot) && typeof route.planningSnapshot === 'object'
    ? route.planningSnapshot as Record<string, unknown>
    : null;
  const rawBreaks = Array.isArray(snap?.restBreaks) ? snap.restBreaks : [];
  const restBreaks = rawBreaks
    .filter((b): b is { startAt: string; endAt: string; durationSec: number } =>
      Boolean(b && typeof b === 'object' && typeof (b as Record<string, unknown>).startAt === 'string' && typeof (b as Record<string, unknown>).endAt === 'string'))
    .map(b => ({ startAt: new Date(b.startAt), endAt: new Date(b.endAt), durationSec: Number(b.durationSec ?? 0) }));
  const timings = hubStopTimings(stops, status, now, restBreaks);
  // Null legacy fields mean this workflow has no mobile pickup/delivery record.
  // Warehouse receipt evidence is returned explicitly, never fabricated as delivery results.
  return {
    executionSource: 'HUB_WAREHOUSE' as const,
    routeGeometry: route.routeGeometry,
    warehouseReceipts,
    loadPlan,
    snapshot: null,
    timelineRevision: typeof snap?.timelineRevision === 'number' ? snap.timelineRevision : route.version,
    restBreaks: rawBreaks,
    timeline: Array.isArray(snap?.timeline) ? snap.timeline : [],
    stops: stops.map((s, index) => ({ ...s, timing: timings[index], tasks: s.tasks.map(({ allocation: _allocation, ...t }) => ({ ...t, pickupResult: null, deliveryState: null, deliveryResults: [] })) })),
  };
}
