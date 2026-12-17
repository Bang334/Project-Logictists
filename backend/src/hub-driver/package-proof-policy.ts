import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { executableHubStop } from '../hub/hub-order-cancellation';
import { groupWarehouseVisits } from '../hub/warehouse-visits';
import type { DriverPackageTargetDto } from './driver.dto';

export async function proofPermissions(tx: Prisma.TransactionClient, tripId: string, userId: string,
  assignmentId: string, locked: string | null, allocationId?: string) {
  const stops = await tx.tripStop.findMany({
    where: { tripId, ...executableHubStop }, orderBy: { sequence: 'asc' },
    select: {
      id: true, locationId: true, stopType: true, actualArrivalTime: true, actualDepartureTime: true,
      tasks: {
        where: { cancelledAt: null, allocation: { id: allocationId, tripId, releasedAt: null } },
        select: {
          id: true, packageId: true, action: true, actualQuantity: true,
          allocation: { select: { id: true, package: { select: {
            id: true, status: true, currentTripId: true, currentLocationId: true,
          } } } },
          driverPackageProofs: { where: { purpose: 'HANDOVER', uploadStatus: 'UPLOADED', replacement: null },
            select: { id: true, executionSession: { select: { assignmentId: true, authSession: { select: { userId: true } } } } } },
        },
      },
      warehouseReceipts: { where: { receiptType: 'FROM_TRIP', status: 'CONFIRMED' },
        select: { items: { select: { packageId: true } } } },
    },
  });
  const current = groupWarehouseVisits(stops).find(group => !group[0].actualDepartureTime);
  const arrived = new Set(current?.filter(s => s.actualArrivalTime).map(s => s.id));
  const received = new Set(stops.flatMap(s => s.warehouseReceipts.flatMap(r => r.items.map(i => i.packageId))));
  const unloading = new Set(stops.filter(s => arrived.has(s.id))
    .flatMap(s => s.tasks.filter(t => t.action === 'UNLOAD').map(t => t.allocation?.id)));
  return stops.flatMap(stop => stop.tasks.flatMap(task => {
    const allocation = task.allocation;
    const pkg = allocation?.package;
    if (!allocation || !pkg || (task.packageId && task.packageId !== pkg.id)) return [];
    const load = task.action === 'LOAD';
    const onTruck = pkg.currentTripId === tripId && pkg.status === 'LOADED';
    const atSource = load && task.actualQuantity === null && pkg.status === 'ALLOCATED' &&
      !pkg.currentTripId && !!stop.locationId && pkg.currentLocationId === stop.locationId;
    const closed = received.has(pkg.id) || (!load && task.actualQuantity !== null);
    const reason = locked ?? (closed || stop.actualDepartureTime ? 'PACKAGE_HANDOVER_ALREADY_RECORDED'
      : !arrived.has(stop.id) ? 'HUB_VISIT_ARRIVAL_REQUIRED'
      : !atSource && !onTruck ? 'PACKAGE_OUTSIDE_CUSTODY' : null);
    const inTransit = load && !!stop.actualDepartureTime && task.actualQuantity === 1 &&
      !!stop.actualArrivalTime && onTruck && !closed && !unloading.has(allocation.id);
    const damageReason = locked ?? (inTransit ? null : reason);
    const [active] = task.driverPackageProofs;
    const owned = active?.executionSession.assignmentId === assignmentId && active.executionSession.authSession.userId === userId;
    const handoverLockedReason = reason ?? (task.driverPackageProofs.length > 1 ? 'ACTIVE_PROOF_CHANGED'
      : active && !owned ? 'DRIVER_PROOF_NOT_FOUND' : null);
    return [{
      arrivedAt: stop.actualArrivalTime, stopId: stop.id, taskId: task.id, allocationId: allocation.id, packageId: pkg.id, action: task.action,
      canUploadHandoverPhoto: !handoverLockedReason && !active,
      canReplaceHandoverPhoto: !handoverLockedReason && owned,
      handoverProofId: owned ? active.id : null, handoverLockedReason,
      canUploadIncidentPhoto: !damageReason, canReportDamage: !damageReason, damageLockedReason: damageReason,
    }];
  }));
}

export async function checkProofAction(tx: Prisma.TransactionClient, tripId: string, userId: string,
  assignmentId: string, dto: DriverPackageTargetDto, incident: boolean) {
  const rows = await proofPermissions(tx, tripId, userId, assignmentId, null, dto.allocationId);
  const row = rows.find(r => r.taskId === dto.taskId && r.packageId === dto.packageId && r.stopId === dto.stopId);
  if (!row) throw new NotFoundException({ code: 'PACKAGE_TARGET_NOT_FOUND' });
  const code = incident ? row.damageLockedReason : row.handoverLockedReason;
  if (code) throw new ConflictException({ code });
  return row;
}
