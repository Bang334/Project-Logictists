import type {
  ScheduleDemoHandoff,
  ScheduleDemoOrder,
  ScheduleDemoResult,
  ScheduleDemoShift,
} from '../types/scheduleDemo';

export type MultiTripOrderKind = 'TRANSFER' | 'SPLIT' | 'REASSIGNED';

export interface SplitVehicleLeg {
  shiftId: string;
  driverId: string;
  driverName: string;
  vehiclePlate?: string;
  packageCount: number;
  pickupSec?: number;
  deliveryAtSec: number;
  deliveryFinishedSec: number;
}

export interface ReassignmentTransition {
  fromDay: number;
  toDay: number;
  isPreview: boolean;
  fromDriversLabel: string;
  toDriversLabel: string;
  fromDriverIds: string[];
  toDriverIds: string[];
  fromDeliverySec: number;
  toDeliverySec: number;
}

export type TransferredOrderEntry =
  | {
      kind: 'TRANSFER';
      orderId: string;
      orderCode: string;
      destination: string;
      packageCount: number;
      isNewOrder: boolean;
      involvedDriverIds: string[];
      handoff: ScheduleDemoHandoff;
      inboundDriverName: string;
      outboundDriverName: string;
      inboundPlate?: string;
      outboundPlate?: string;
      originLocationName?: string;
      originPickupSec?: number;
      waitSeconds: number;
      sortTimeSec: number;
    }
  | {
      kind: 'SPLIT';
      orderId: string;
      orderCode: string;
      destination: string;
      packageCount: number;
      isNewOrder: boolean;
      involvedDriverIds: string[];
      legs: SplitVehicleLeg[];
      firstPickupSec?: number;
      finalDeliverySec: number;
      sortTimeSec: number;
    }
  | {
      kind: 'REASSIGNED';
      orderId: string;
      orderCode: string;
      destination: string;
      packageCount: number;
      isNewOrder: boolean;
      involvedDriverIds: string[];
      transitions: ReassignmentTransition[];
      latestTransition: ReassignmentTransition;
      sortTimeSec: number;
    };

export interface TransferHubSummary {
  warehouseId: string;
  warehouseName: string;
  orderCount: number;
  packageCount: number;
  totalFeeVnd: number;
}

export interface TransferredOrdersSummary {
  entries: TransferredOrderEntry[];
  counts: {
    all: number;
    transfer: number;
    split: number;
    reassigned: number;
  };
  hubSummaries: TransferHubSummary[];
  transferPackageCount: number;
  transferDriverIds: string[];
}

interface OrderDayAssignment {
  driverIds: string[];
  crewSignature: string;
  driversLabel: string;
  deliverySec: number;
}

function formatShiftCrew(
  driverId: string,
  vehiclePlate: string | undefined,
  driverNames: ReadonlyMap<string, string>,
): string {
  const name = driverNames.get(driverId) ?? driverId;
  return vehiclePlate ? `${name} (${vehiclePlate})` : name;
}

function indexDayAssignments(
  result: ScheduleDemoResult,
  driverNames: ReadonlyMap<string, string>,
): Map<string, OrderDayAssignment> {
  const raw = new Map<
    string,
    { driverId: string; vehiclePlate: string; crewLabel: string; finishedSec: number }[]
  >();
  for (const shift of result.plan.shifts) {
    const crewLabel = formatShiftCrew(shift.driver_id, shift.vehicle_plate, driverNames);
    for (const delivery of shift.deliveries) {
      const list = raw.get(delivery.order_id) ?? [];
      list.push({
        driverId: shift.driver_id,
        vehiclePlate: shift.vehicle_plate ?? '',
        crewLabel,
        finishedSec: delivery.finished_sec,
      });
      raw.set(delivery.order_id, list);
    }
  }
  const indexed = new Map<string, OrderDayAssignment>();
  for (const [orderId, items] of raw) {
    const sorted = [...items].sort(
      (a, b) =>
        a.driverId.localeCompare(b.driverId) ||
        a.vehiclePlate.localeCompare(b.vehiclePlate) ||
        a.finishedSec - b.finishedSec,
    );
    const uniqueDrivers = [...new Set(sorted.map(item => item.driverId))];
    const uniqueCrewKeys = [...new Set(sorted.map(item => `${item.driverId}::${item.vehiclePlate}`))];
    const uniqueLabels = [...new Set(sorted.map(item => item.crewLabel))];
    indexed.set(orderId, {
      driverIds: uniqueDrivers,
      crewSignature: uniqueCrewKeys.join('|'),
      driversLabel: uniqueLabels.join(', '),
      deliverySec: Math.max(...sorted.map(item => item.finishedSec)),
    });
  }
  return indexed;
}

function shiftMatchesOrderRole(
  shift: ScheduleDemoShift,
  orderId: string,
  expectedRole?: 'HANDOFF_OUT' | 'HANDOFF_IN',
): boolean {
  if (expectedRole) {
    return Boolean(
      shift.stops?.some(
        stop => stop.order_id === orderId && stop.transfer_role === expectedRole,
      ),
    );
  }
  return Boolean(
    shift.stops?.some(stop => stop.order_id === orderId) ||
      shift.deliveries.some(delivery => delivery.order_id === orderId),
  );
}

export function findMatchingShift(
  shifts: readonly ScheduleDemoShift[],
  routeId: string,
  driverId: string,
  orderId: string,
  expectedRole?: 'HANDOFF_OUT' | 'HANDOFF_IN',
): ScheduleDemoShift | undefined {
  return (
    shifts.find(
      shift =>
        shift.id.startsWith(`${routeId}-`) &&
        shift.driver_id === driverId &&
        shiftMatchesOrderRole(shift, orderId, expectedRole),
    ) ??
    shifts.find(
      shift =>
        shift.id.startsWith(`${routeId}-`) &&
        shift.driver_id === driverId &&
        shiftMatchesOrderRole(shift, orderId),
    ) ??
    shifts.find(
      shift =>
        shift.driver_id === driverId &&
        shiftMatchesOrderRole(shift, orderId, expectedRole),
    ) ??
    shifts.find(shift => shift.id.startsWith(`${routeId}-`) && shift.driver_id === driverId) ??
    shifts.find(shift => shift.driver_id === driverId && shiftMatchesOrderRole(shift, orderId))
  );
}

export function buildTransferredOrdersSummary(params: {
  activeResult: ScheduleDemoResult;
  versionTimeline: readonly ScheduleDemoResult[];
  isProposalPreview: boolean;
  driverNames: ReadonlyMap<string, string>;
  ordersById: ReadonlyMap<string, ScheduleDemoOrder>;
}): TransferredOrdersSummary {
  const { activeResult, versionTimeline, isProposalPreview, driverNames, ordersById } = params;
  const entries: TransferredOrderEntry[] = [];
  const shifts = activeResult.plan.shifts;
  const handoffs = activeResult.plan.handoffs ?? [];
  const transferOrderIds = new Set<string>();

  // 1. Warehouse transfers (Vehicle 1 -> Hub -> Vehicle 2)
  for (const handoff of handoffs) {
    transferOrderIds.add(handoff.order_id);
    const order = ordersById.get(handoff.order_id);
    const inboundShift = findMatchingShift(
      shifts,
      handoff.inbound_route_id,
      handoff.inbound_driver_id,
      handoff.order_id,
      'HANDOFF_OUT',
    );
    const outboundShift = findMatchingShift(
      shifts,
      handoff.outbound_route_id,
      handoff.outbound_driver_id,
      handoff.order_id,
      'HANDOFF_IN',
    );
    const originPickup = inboundShift?.stops?.find(
      stop => stop.order_id === handoff.order_id && stop.stop_type === 'PICKUP' && stop.transfer_role !== 'HANDOFF_IN',
    );
    const inboundDriverName = driverNames.get(handoff.inbound_driver_id) ?? handoff.inbound_driver_id;
    const outboundDriverName = driverNames.get(handoff.outbound_driver_id) ?? handoff.outbound_driver_id;
    entries.push({
      kind: 'TRANSFER',
      orderId: handoff.order_id,
      orderCode: order?.code ?? handoff.order_id,
      destination: order?.destination ?? handoff.warehouse_name,
      packageCount: handoff.package_count,
      isNewOrder: Boolean(order?.is_new),
      involvedDriverIds: [...new Set([handoff.inbound_driver_id, handoff.outbound_driver_id])],
      handoff,
      inboundDriverName,
      outboundDriverName,
      inboundPlate: handoff.inbound_vehicle_plate ?? inboundShift?.vehicle_plate,
      outboundPlate: handoff.outbound_vehicle_plate ?? outboundShift?.vehicle_plate,
      originLocationName: originPickup?.location_name,
      originPickupSec: originPickup?.at_sec,
      waitSeconds: Math.max(0, handoff.outbound_pickup_sec - handoff.received_sec),
      sortTimeSec: handoff.received_sec,
    });
  }

  // 2. Parallel multi-vehicle split orders (1 order split across >= 2 shifts)
  const deliveriesByOrder = new Map<string, SplitVehicleLeg[]>();
  for (const shift of shifts) {
    for (const delivery of shift.deliveries) {
      if (transferOrderIds.has(delivery.order_id)) continue;
      const pickupStop = shift.stops?.find(
        stop => stop.order_id === delivery.order_id && stop.stop_type === 'PICKUP',
      );
      const list = deliveriesByOrder.get(delivery.order_id) ?? [];
      list.push({
        shiftId: shift.id,
        driverId: shift.driver_id,
        driverName: driverNames.get(shift.driver_id) ?? shift.driver_id,
        vehiclePlate: shift.vehicle_plate,
        packageCount: delivery.package_count,
        pickupSec: pickupStop?.at_sec,
        deliveryAtSec: delivery.at_sec,
        deliveryFinishedSec: delivery.finished_sec,
      });
      deliveriesByOrder.set(delivery.order_id, list);
    }
  }

  for (const [orderId, rawLegs] of deliveriesByOrder) {
    const distinctShiftIds = new Set(rawLegs.map(leg => leg.shiftId));
    if (distinctShiftIds.size < 2) continue;
    const order = ordersById.get(orderId);
    const orderedLegs = [...rawLegs].sort(
      (a, b) => a.deliveryAtSec - b.deliveryAtSec || a.driverName.localeCompare(b.driverName, 'vi'),
    );
    const pickupTimes = orderedLegs.map(leg => leg.pickupSec).filter((val): val is number => val !== undefined);
    const firstPickupSec = pickupTimes.length > 0 ? Math.min(...pickupTimes) : undefined;
    const finalDeliverySec = Math.max(...orderedLegs.map(leg => leg.deliveryFinishedSec));
    entries.push({
      kind: 'SPLIT',
      orderId,
      orderCode: order?.code ?? orderId,
      destination: order?.destination ?? orderId,
      packageCount: order?.package_count ?? orderedLegs.reduce((sum, leg) => sum + leg.packageCount, 0),
      isNewOrder: Boolean(order?.is_new),
      involvedDriverIds: [...new Set(orderedLegs.map(leg => leg.driverId))],
      legs: orderedLegs,
      firstPickupSec,
      finalDeliverySec,
      sortTimeSec: firstPickupSec ?? orderedLegs[0].deliveryAtSec,
    });
  }

  // 3. Cross-day rolling trip reassignments (order moved to a different driver/vehicle on a later day)
  if (versionTimeline.length >= 2) {
    const transitionsByOrder = new Map<string, ReassignmentTransition[]>();
    let previousVersion = versionTimeline[0];
    let previousMap = indexDayAssignments(previousVersion, driverNames);

    for (let idx = 1; idx < versionTimeline.length; idx += 1) {
      const nextVersion = versionTimeline[idx];
      const nextMap = indexDayAssignments(nextVersion, driverNames);
      const isLastStepPreview = isProposalPreview && idx === versionTimeline.length - 1;

      for (const [orderId, nextSlot] of nextMap) {
        if (transferOrderIds.has(orderId)) continue;
        const prevSlot = previousMap.get(orderId);
        if (!prevSlot) continue;
        if (prevSlot.crewSignature === nextSlot.crewSignature) continue;
        const history = transitionsByOrder.get(orderId) ?? [];
        history.push({
          fromDay: previousVersion.day,
          toDay: nextVersion.day,
          isPreview: isLastStepPreview,
          fromDriversLabel: prevSlot.driversLabel,
          toDriversLabel: nextSlot.driversLabel,
          fromDriverIds: prevSlot.driverIds,
          toDriverIds: nextSlot.driverIds,
          fromDeliverySec: prevSlot.deliverySec,
          toDeliverySec: nextSlot.deliverySec,
        });
        transitionsByOrder.set(orderId, history);
      }

      previousVersion = nextVersion;
      previousMap = nextMap;
    }

    for (const [orderId, transitions] of transitionsByOrder) {
      const order = ordersById.get(orderId);
      const latestTransition = transitions[transitions.length - 1];
      const involved = new Set<string>();
      for (const tr of transitions) {
        for (const id of tr.fromDriverIds) involved.add(id);
        for (const id of tr.toDriverIds) involved.add(id);
      }
      entries.push({
        kind: 'REASSIGNED',
        orderId,
        orderCode: order?.code ?? orderId,
        destination: order?.destination ?? orderId,
        packageCount: order?.package_count ?? 1,
        isNewOrder: Boolean(order?.is_new),
        involvedDriverIds: [...involved],
        transitions,
        latestTransition,
        sortTimeSec: latestTransition.toDeliverySec,
      });
    }
  }

  const kindPriority: Record<MultiTripOrderKind, number> = {
    TRANSFER: 0,
    SPLIT: 1,
    REASSIGNED: 2,
  };
  entries.sort(
    (a, b) =>
      kindPriority[a.kind] - kindPriority[b.kind] ||
      a.sortTimeSec - b.sortTimeSec ||
      a.orderCode.localeCompare(b.orderCode, 'vi', { numeric: true }),
  );

  const transferEntries = entries.filter(
    (item): item is Extract<TransferredOrderEntry, { kind: 'TRANSFER' }> => item.kind === 'TRANSFER',
  );
  const hubMap = new Map<string, TransferHubSummary>();
  const transferDriverSet = new Set<string>();
  let transferPackageCount = 0;

  for (const entry of transferEntries) {
    transferPackageCount += entry.packageCount;
    for (const driverId of entry.involvedDriverIds) {
      transferDriverSet.add(driverId);
    }
    const existing = hubMap.get(entry.handoff.warehouse_id);
    if (existing) {
      existing.orderCount += 1;
      existing.packageCount += entry.packageCount;
      existing.totalFeeVnd += entry.handoff.fee_vnd ?? 0;
    } else {
      hubMap.set(entry.handoff.warehouse_id, {
        warehouseId: entry.handoff.warehouse_id,
        warehouseName: entry.handoff.warehouse_name,
        orderCount: 1,
        packageCount: entry.packageCount,
        totalFeeVnd: entry.handoff.fee_vnd ?? 0,
      });
    }
  }

  const hubSummaries = [...hubMap.values()].sort(
    (a, b) =>
      b.orderCount - a.orderCount ||
      b.packageCount - a.packageCount ||
      a.warehouseName.localeCompare(b.warehouseName, 'vi'),
  );

  return {
    entries,
    counts: {
      all: entries.length,
      transfer: transferEntries.length,
      split: entries.filter(item => item.kind === 'SPLIT').length,
      reassigned: entries.filter(item => item.kind === 'REASSIGNED').length,
    },
    hubSummaries,
    transferPackageCount,
    transferDriverIds: [...transferDriverSet],
  };
}
