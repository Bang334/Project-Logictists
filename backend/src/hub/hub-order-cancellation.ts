import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { createHash } from 'node:crypto';
import { OutboxService } from '../common/services/outbox.service';
import { packagesToCargoUnits } from '../trips/optimizer-payload';
import { assertHubPackingState } from './hub-packing';
import { hubJson } from './hub-command.service';
import { hubVehicleGeometry } from './hub-planning';

export const activeHubTask = { cancelledAt: null } satisfies Prisma.StopTaskWhereInput;
export const executableHubStop = { NOT: { status: 'SKIPPED', tasks: { none: activeHubTask } } } satisfies Prisma.TripStopWhereInput;
const activeTrip = { status: { in: ['DRAFT', 'PLANNED', 'DISPATCHED', 'IN_PROGRESS'] } } satisfies Prisma.TripWhereInput;
const cancellationConflict = (code: string, message: string) => new ConflictException({ code, message });
const jsonRecord = (value: unknown): value is Prisma.JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);

export function cancellationInstructions(value: Prisma.JsonValue | null) {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (!jsonRecord(entry) || typeof entry.tripId !== 'string' || typeof entry.stopId !== 'string' || !Array.isArray(entry.packageIds)) return [];
    const packageIds = entry.packageIds.filter((id): id is string => typeof id === 'string');
    return packageIds.length === entry.packageIds.length ? [{ tripId: entry.tripId, stopId: entry.stopId, packageIds }] : [];
  });
}

async function relatedTripIds(tx: Prisma.TransactionClient, orderId: string) {
  const trips = await tx.trip.findMany({ where: { ...activeTrip, OR: [
    { stops: { some: { tasks: { some: { ...activeHubTask, orderId } } } } },
    { allocations: { some: { orderItem: { orderId }, releasedAt: null } } },
    { currentPackages: { some: { orderId } } },
  ] }, select: { id: true }, orderBy: { id: 'asc' } });
  return trips.map(trip => trip.id);
}

export async function lockHubCancellation(tx: Prisma.TransactionClient, orderId: string) {
  const tripIds = await relatedTripIds(tx, orderId);
  // Load, depart and warehouse receipts lock the trip before locking orders or packages.
  if (tripIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM trips WHERE id IN (${Prisma.join(tripIds)}) ORDER BY id FOR UPDATE`);
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${orderId} FOR UPDATE`;
  if ((await relatedTripIds(tx, orderId)).some(id => !tripIds.includes(id))) {
    throw cancellationConflict('HUB_CANCEL_ASSIGNMENT_CHANGED', 'Đơn vừa được phân chuyến. Hãy tải lại trước khi hủy.');
  }
  await tx.$queryRaw`SELECT id FROM packages WHERE "orderId"=${orderId} ORDER BY id FOR UPDATE`;
  // A depot departure can precede the pickup task at the same warehouse.
  const uncollectedPickups = tripIds.length ? await tx.tripStop.findMany({
    where: { tripId: { in: tripIds }, stopType: 'PICKUP', locationId: { not: null },
      tasks: { some: { ...activeHubTask, orderId, action: 'LOAD', OR: [{ actualQuantity: null }, { actualQuantity: 0 }] } } },
    select: { tripId: true, locationId: true, sequence: true },
  }) : [];
  if (await tx.packageEvent.findFirst({ where: { package: { orderId }, eventType: 'DEPARTED' }, select: { id: true } })
    || await tx.tripStop.findFirst({
      where: {
        actualDepartureTime: { not: null },
        OR: [
          { tasks: { some: { orderId, action: 'LOAD', ...activeHubTask } } },
          ...uncollectedPickups.map(({ tripId, locationId, sequence }) => ({ tripId, locationId, sequence: { lt: sequence } })),
        ],
      },
      select: { id: true },
    })) {
    throw cancellationConflict('HUB_ORDER_ALREADY_DEPARTED', 'Xe đã rời kho xuất hàng của đơn. Yêu cầu hoàn hàng cần được xử lý riêng.');
  }
  return tripIds;
}

function loadPlan(tx: Prisma.TransactionClient, tripId: string) {
  return tx.loadPlan.findFirst({ where: { tripId }, orderBy: { revision: 'desc' }, include: {
    steps: { orderBy: { stepNumber: 'asc' }, include: { placements: true, tasks: { select: { id: true } } } },
  } });
}

function assertProjection(plan: Awaited<ReturnType<typeof loadPlan>>, removed: Set<string>) {
  if (!plan) return;
  const geometry = jsonRecord(plan.geometrySnapshot) ? plan.geometrySnapshot : {};
  const policy = jsonRecord(geometry.demoStackingPolicy) ? geometry.demoStackingPolicy : {};
  const snapshot = jsonRecord(geometry.spatialValidation) ? geometry.spatialValidation : {};
  const spatialPolicy = jsonRecord(snapshot.demo_stacking) ? snapshot.demo_stacking : {};
  for (const step of plan.steps) {
    const kept = step.placements.filter(p => !removed.has(p.packageId));
    if (kept.some(p => p.supportPackageId && removed.has(p.supportPackageId))
      || (kept.length > 0 && kept.length < step.placements.length
        && (policy.enforceWeightBalance === true || policy.enforce_weight_balance === true || spatialPolicy.enforce_weight_balance === true))) {
      throw cancellationConflict('HUB_CANCEL_REPLAN_REQUIRED', 'Cần lập lại phương án xếp dỡ vì kiện của đơn đang đỡ hàng khác hoặc ảnh hưởng cân bằng tải.');
    }
  }
}

export async function checkCancellationLayouts(tx: Prisma.TransactionClient, tripIds: string[], packageIds: string[]) {
  const removed = new Set(packageIds);
  for (const id of tripIds) assertProjection(await loadPlan(tx, id), removed);
}

export async function prepareWarehouseUnload(tx: Prisma.TransactionClient, tripId: string, orderId: string, sourceId: string | null) {
  const stop = await tx.tripStop.findFirst({ where: { tripId, locationId: sourceId, actualArrivalTime: { not: null },
    actualDepartureTime: null, tasks: { some: { ...activeHubTask, orderId, action: 'LOAD', actualQuantity: { gt: 0 } } } },
    include: { tasks: { where: activeHubTask, select: { id: true } }, trip: { include: { vehicle: { include: { vehicleTypeRecord: true } } } } },
  });
  const plan = await loadPlan(tx, tripId);
  const step = stop && plan?.steps.find(s => s.tasks.some(t => stop.tasks.some(task => task.id === t.id)));
  if (!stop || !step || plan?.validationStatus !== 'VALID' || plan.sourceTripVersion !== stop.trip.approvedPlanVersion
    || !['DISPATCHED', 'IN_PROGRESS'].includes(stop.trip.status)) {
    throw cancellationConflict('HUB_CANCEL_UNLOAD_LOCATION', 'Xe phải còn tại kho xuất và có bố trí xếp dỡ đã kiểm chứng.');
  }
  const cargo = await tx.package.findMany({ where: { currentTripId: tripId }, include: { order: { select: { customerId: true } } } });
  const targetIds = cargo.filter(p => p.orderId === orderId && p.status === 'LOADED').map(p => p.id);
  if (!targetIds.length) throw cancellationConflict('HUB_CANCEL_NO_CARGO', 'Chuyến không còn kiện chờ dỡ của đơn.');
  assertHubPackingState(step.placements, cargo, step.validationResult);
  const type = stop.trip.vehicle.vehicleTypeRecord;
  const validation = jsonRecord(step.validationResult) ? step.validationResult : {};
  const geometry = jsonRecord(plan.geometrySnapshot) ? plan.geometrySnapshot : {};
  const savedSpatial = jsonRecord(geometry.spatialValidation) ? geometry.spatialValidation : {};
  const policy = 'demo_stacking' in savedSpatial ? savedSpatial.demo_stacking : validation.demo_stacking;
  const onboard = step.placements.map(p => {
    const pkg = cargo.find(item => item.id === p.packageId);
    if (!pkg?.orderItemId || !pkg.orderId) throw cancellationConflict('HUB_CARGO_STATE_CHANGED', 'Kiện trên xe đã thay đổi.');
    const [item] = packagesToCargoUnits([{ id: pkg.orderItemId, orderId: pkg.orderId, quantity: 1, description: '', packages: [pkg] }], pkg.order?.customerId);
    return {
      item,
      retained: !targetIds.includes(pkg.id), unload_stop_id: targetIds.includes(pkg.id) ? stop.id : null,
      x: p.xMm / 10, y: p.yMm / 10, z: p.zMm / 10, placed_length_cm: p.effectiveLengthMm / 10,
      placed_width_cm: p.effectiveWidthMm / 10, placed_height_cm: p.effectiveHeightMm / 10, support_item_id: p.supportPackageId,
    };
  });
  let result: unknown;
  try {
    const { data } = await axios.post<unknown>(`${process.env.OPTIMIZER_URL || 'http://localhost:8000'}/evaluate-inprogress-trip`, {
      trip_id: tripId,
      vehicle: { id: stop.trip.vehicleId, plate_number: stop.trip.vehicle.plateNumber,
        length_cm: type.lengthCm, width_cm: type.widthCm, ...hubVehicleGeometry(type),
        door_position: 'REAR', payload_limit_kg: Number(type.payloadCapacityKg) },
      ...(policy !== undefined ? { demo_stacking: policy } : {}),
      onboard_items: onboard,
      remaining_stops: [{ stop_id: stop.id, sequence: 1, stop_type: 'DELIVERY', order_id: orderId, item_ids: targetIds }],
    }, { timeout: 3000 });
    result = data;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    throw new ServiceUnavailableException('Chưa xác minh được đường dỡ kiện. Hãy thử lại khi dịch vụ kiểm tra bố trí sẵn sàng.');
  }
  const decision = jsonRecord(result) && result.trip_id === tripId && result.used_exact_placements === true && Array.isArray(result.stop_decisions)
    ? result.stop_decisions.find(item => jsonRecord(item) && item.stop_id === stop.id) : undefined;
  const packageIds = jsonRecord(decision) && decision.decision === 'KEEP_DELIVER' && Array.isArray(decision.unload_sequence)
    ? decision.unload_sequence.filter((id): id is string => typeof id === 'string') : [];
  if (packageIds.length !== targetIds.length || new Set(packageIds).size !== targetIds.length || packageIds.some(id => !targetIds.includes(id))) {
    throw cancellationConflict('HUB_CANCEL_UNLOAD_BLOCKED', 'Không thể dỡ đủ kiện của đơn theo bố trí hiện tại mà vẫn giữ an toàn cho hàng còn lại.');
  }
  return { tripId, stopId: stop.id, packageIds };
}

export async function releaseCancelledHubOrder(tx: Prisma.TransactionClient, outbox: OutboxService,
  tripIds: string[], orderId: string, packageIds: string[], at: Date) {
  const removed = new Set(packageIds);
  for (const tripId of tripIds) {
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    if (trip.status === 'CANCELLED') continue;
    const tasks = await tx.stopTask.findMany({ where: { ...activeHubTask, tripStop: { tripId } }, select: { id: true, orderId: true } });
    const ids = tasks.filter(task => task.orderId === orderId).map(task => task.id);
    const remaining = new Set(tasks.filter(task => task.orderId !== orderId).map(task => task.id));
    const published = trip.status === 'DISPATCHED' || trip.status === 'IN_PROGRESS';
    const closeEmpty = !remaining.size && !trip.actualStartTime
      && !await tx.package.count({ where: { currentTripId: tripId } });
    const plan = await loadPlan(tx, tripId);
    assertProjection(plan, removed);
    if (ids.length) await tx.stopTask.updateMany({ where: { id: { in: ids } }, data: { cancelledAt: at } });
    await tx.allocation.updateMany({ where: { tripId, orderItem: { orderId }, releasedAt: null }, data: { releasedAt: at, status: 'RELEASED' } });
    await tx.tripStop.updateMany({ where: { tripId, stopType: { in: ['PICKUP', 'DELIVERY'] }, status: 'PENDING',
      actualArrivalTime: null, actualDepartureTime: null,
      tasks: { some: { id: { in: ids } }, none: activeHubTask } },
      data: { status: 'SKIPPED', skipReason: 'Không còn nhiệm vụ sau khi hủy đơn tại kho xuất.' } });
    const version = trip.version + 1;
    if (plan && !closeEmpty) {
      const geometry = jsonRecord(plan.geometrySnapshot) ? plan.geometrySnapshot : {};
      const oldSpatial = jsonRecord(geometry.spatialValidation) ? geometry.spatialValidation : undefined;
      const project = (value: Prisma.JsonValue) => {
        if (!jsonRecord(value)) return hubJson(value);
        const relevant = (entry: unknown) => typeof entry === 'string' ? !removed.has(entry)
          : !jsonRecord(entry) || typeof entry.item_id !== 'string' || !removed.has(entry.item_id);
        const kept = Array.isArray(value.placed_items) ? value.placed_items.filter(relevant) : [];
        const weight = kept.reduce<number>((total, item) => total + (jsonRecord(item) && typeof item.weight_kg === 'number' ? item.weight_kg : 0), 0);
        const area = kept.reduce<number>((total, item) => total + (jsonRecord(item) && (item.z ?? 0) === 0
          && typeof item.length_cm === 'number' && typeof item.width_cm === 'number' ? item.length_cm * item.width_cm : 0), 0);
        const changed = Array.isArray(value.placed_items) && kept.length !== value.placed_items.length;
        return hubJson({ ...value, ...Object.fromEntries(['placed_items', 'unload_sequence', 'package_access_paths'].flatMap(key =>
          Array.isArray(value[key]) ? [[key, value[key].filter(relevant)]] : [])),
          ...(changed ? { current_weight_kg: weight, current_occupied_area_cm2: area, weight_balance: null,
            ...(typeof value.current_weight_kg === 'number' && value.current_weight_kg > 0 && typeof value.weight_utilization_percent === 'number'
              ? { weight_utilization_percent: weight / value.current_weight_kg * value.weight_utilization_percent } : {}),
            ...(typeof value.floor_area_cm2 === 'number' && value.floor_area_cm2 > 0
              ? { area_utilization_percent: area / value.floor_area_cm2 * 100 } : {}),
          } : {}),
        });
      };
      const newGeometry = { ...geometry, ...(oldSpatial && Array.isArray(oldSpatial.step_states) ? {
        spatialValidation: { ...oldSpatial, step_states: oldSpatial.step_states.map(project) },
      } : {}) };
      const revision = await tx.loadPlan.create({ data: { tripId, revision: plan.revision + 1,
        sourceTripVersion: published ? trip.approvedPlanVersion : version,
        geometrySnapshot: hubJson(newGeometry), initialStateSnapshot: hubJson(plan.initialStateSnapshot),
        validationStatus: plan.validationStatus, validatorVersion: plan.validatorVersion,
        inputHash: createHash('sha256').update(JSON.stringify([plan.inputHash, packageIds])).digest('hex'),
      } });
      for (const step of plan.steps) {
        const taskIds = step.tasks.filter(t => remaining.has(t.id));
        const placements = step.placements.filter(p => !removed.has(p.packageId));
        const saved = await tx.loadPlanStep.create({ data: { loadPlanId: revision.id, stepNumber: step.stepNumber,
          operationType: step.operationType, stopTaskId: step.stopTaskId && remaining.has(step.stopTaskId) ? step.stopTaskId : null,
          packageId: step.packageId && !removed.has(step.packageId) ? step.packageId : null,
          validationResult: project(step.validationResult), tasks: { connect: taskIds },
          placements: { create: placements.map(({ packageId, xMm, yMm, zMm, orientation, effectiveLengthMm, effectiveWidthMm, effectiveHeightMm }) =>
            ({ packageId, xMm, yMm, zMm, orientation, effectiveLengthMm, effectiveWidthMm, effectiveHeightMm })) },
        } });
        for (const placement of placements) if (placement.supportPackageId) await tx.loadPlacement.update({
          where: { loadPlanStepId_packageId: { loadPlanStepId: saved.id, packageId: placement.packageId } },
          data: { supportPackageId: placement.supportPackageId },
        });
      }
    }
    if (closeEmpty) await tx.resourceReservation.updateMany({ where: { tripId, status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] } }, data: { status: 'RELEASED' } });
    if (published && !closeEmpty) await tx.tripStop.updateMany({ where: { tripId, actualArrivalTime: { not: null }, actualDepartureTime: null,
      tasks: { none: { ...activeHubTask, OR: [{ actualQuantity: null }, { actualQuantity: 0 }] } } }, data: { status: 'COMPLETED' } });
    const snapshot = jsonRecord(trip.planningSnapshot) ? trip.planningSnapshot : undefined;
    await tx.trip.update({ where: { id: tripId }, data: { version,
      ...(closeEmpty ? { status: 'CANCELLED' } : {}),
      ...(!published ? { approvedPlanVersion: null, approvedPlanById: null, approvedPlanAt: null,
        ...(snapshot && Array.isArray(snapshot.orders) ? { planningSnapshot: hubJson({ ...snapshot,
          orders: snapshot.orders.filter(row => !jsonRecord(row) || row.id !== orderId) }) } : {}),
      } : {}),
    } });
    await outbox.enqueue({ aggregateType: 'Trip', aggregateId: tripId, aggregateVersion: version,
      eventType: 'HUB_TRIP_UPDATED', payload: { tripId } }, tx);
  }
}
