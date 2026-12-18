import type {
  DemoTransferHandoffUI,
  OptimizedRouteUI,
  OptimizedStopUI,
} from '../types';

const SECONDS_PER_DAY = 86_400;

export interface SplitOrderPackageMeta {
  id: string;
  packageCode?: string;
  weightG?: string | number | null;
  weightKg?: number;
}

export interface SplitOrderMetaInput {
  id: string;
  orderNumber: string;
  totalPackages?: number;
  totalWeightKg?: number;
  orderedAt?: string;
  packages?: readonly SplitOrderPackageMeta[];
  stops?: readonly {
    type: 'PICKUP' | 'DELIVERY';
    address?: string;
    warehouseName?: string;
    windowEnd?: string | null;
  }[];
}

export interface SplitOrderPart {
  key: string;
  partIndex: number;
  partTotal: number;
  allocationId?: string;
  route: OptimizedRouteUI;
  routeKey: string;
  plateNumber: string;
  driverName?: string;
  serviceDayIndex: number;
  pickupRoute: OptimizedRouteUI;
  pickupRouteKey: string;
  pickupStop?: OptimizedStopUI;
  pickupStopIndex?: number;
  deliveryStop: OptimizedStopUI;
  deliveryStopIndex: number;
  pickupLocationName: string;
  deliveryLocationName: string;
  pickupTimeSec?: number;
  deliveryArrivalSec: number;
  deliveryDepartureSec: number;
  packageIds: string[];
  packageCodes: string[];
  packageCount: number;
  packageSharePercent: number | null;
  weightKg: number | null;
  weightEstimated: boolean;
  viaHubWarehouseName?: string;
  isFinalDelivery: boolean;
}

export interface SplitOrderSummary {
  orderId: string;
  orderNumber: string;
  originName: string;
  destinationName: string;
  totalPackagesPlanned: number;
  orderTotalPackages?: number;
  totalWeightKg: number | null;
  weightEstimated: boolean;
  distinctVehicleCount: number;
  distinctRouteCount: number;
  partCount: number;
  firstPickupSec?: number;
  finalDeliverySec: number;
  deadlineSec?: number;
  lateSeconds: number;
  parts: SplitOrderPart[];
}

export interface SplitStopLookupEntry {
  summary: SplitOrderSummary;
  part: SplitOrderPart;
  role: 'PICKUP' | 'DELIVERY';
  otherParts: SplitOrderPart[];
}

export interface BuildSplitOrderSummariesOptions {
  planningEpochIso?: string | null;
  deliveryGraceDays?: number | null;
}

interface RawPartCandidate {
  allocationId?: string;
  deliveryRoute: OptimizedRouteUI;
  deliveryRouteKey: string;
  deliveryStop: OptimizedStopUI;
  deliveryStopIndex: number;
  pickupRoute: OptimizedRouteUI;
  pickupRouteKey: string;
  pickupStop?: OptimizedStopUI;
  pickupStopIndex?: number;
  viaHubWarehouseName?: string;
  packageIds: string[];
}

function parsePackageWeightKg(pkg: SplitOrderPackageMeta): number | null {
  if (typeof pkg.weightKg === 'number' && Number.isFinite(pkg.weightKg) && pkg.weightKg > 0) {
    return pkg.weightKg;
  }
  if (pkg.weightG !== undefined && pkg.weightG !== null && pkg.weightG !== '') {
    const grams = Number(pkg.weightG);
    if (Number.isFinite(grams) && grams > 0) {
      return grams / 1000;
    }
  }
  return null;
}

function resolveOrderDeadlineSec(
  meta: SplitOrderMetaInput | undefined,
  options: BuildSplitOrderSummariesOptions,
): number | undefined {
  if (!meta) return undefined;
  const epochMs = Date.parse(options.planningEpochIso ?? '');
  if (!Number.isFinite(epochMs)) return undefined;

  const graceDays =
    typeof options.deliveryGraceDays === 'number' &&
    Number.isFinite(options.deliveryGraceDays) &&
    options.deliveryGraceDays >= 0
      ? options.deliveryGraceDays
      : undefined;

  if (meta.orderedAt && graceDays !== undefined) {
    const orderedMs = Date.parse(meta.orderedAt);
    if (Number.isFinite(orderedMs)) {
      return Math.round((orderedMs - epochMs) / 1000) + Math.round(graceDays * SECONDS_PER_DAY);
    }
  }

  const deliveryWindowEnd = meta.stops?.find((stop) => stop.type === 'DELIVERY')?.windowEnd;
  if (deliveryWindowEnd) {
    const endMs = Date.parse(deliveryWindowEnd);
    if (Number.isFinite(endMs)) {
      return Math.round((endMs - epochMs) / 1000);
    }
  }

  return undefined;
}

function findMatchingPickup(
  pickups: Array<{ stop: OptimizedStopUI; stopIndex: number; consumed: boolean }>,
  deliveryStop: OptimizedStopUI,
  deliveryStopIndex: number,
): { stop: OptimizedStopUI; stopIndex: number } | undefined {
  const candidates = pickups.filter((entry) => entry.stopIndex < deliveryStopIndex);
  if (candidates.length === 0) return undefined;

  if (deliveryStop.allocation_id) {
    const byAllocation = candidates.find(
      (entry) => !entry.consumed && entry.stop.allocation_id === deliveryStop.allocation_id,
    );
    if (byAllocation) {
      byAllocation.consumed = true;
      return byAllocation;
    }
  }

  if (deliveryStop.items_unloaded?.length) {
    const deliveredSet = new Set(deliveryStop.items_unloaded);
    const byPackages = candidates.find(
      (entry) =>
        !entry.consumed && entry.stop.items_loaded?.some((pkgId) => deliveredSet.has(pkgId)),
    );
    if (byPackages) {
      byPackages.consumed = true;
      return byPackages;
    }
  }

  const firstUnconsumed = candidates.find((entry) => !entry.consumed);
  if (firstUnconsumed) {
    firstUnconsumed.consumed = true;
    return firstUnconsumed;
  }

  return candidates[0];
}

export function buildSplitOrderSummaries(
  routes: readonly OptimizedRouteUI[],
  orders: readonly SplitOrderMetaInput[],
  transferHandoffs: readonly DemoTransferHandoffUI[] = [],
  options: BuildSplitOrderSummariesOptions = {},
): SplitOrderSummary[] {
  if (!routes.length) return [];

  const orderMetaById = new Map(orders.map((order) => [order.id, order]));
  const handoffByInboundAlloc = new Map<string, DemoTransferHandoffUI>();
  const handoffByOutboundAlloc = new Map<string, DemoTransferHandoffUI>();
  for (const handoff of transferHandoffs) {
    handoffByInboundAlloc.set(handoff.inbound_allocation_id, handoff);
    handoffByOutboundAlloc.set(handoff.outbound_allocation_id, handoff);
  }

  const pickupsByRouteOrder = new Map<
    string,
    Array<{ stop: OptimizedStopUI; stopIndex: number; consumed: boolean }>
  >();
  const inboundPickupByAlloc = new Map<
    string,
    { route: OptimizedRouteUI; routeKey: string; stop: OptimizedStopUI; stopIndex: number }
  >();

  for (const route of routes) {
    const routeKey = route.route_id;
    route.stops.forEach((stop, stopIndex) => {
      if (stop.stop_type !== 'PICKUP' || !stop.order_id) return;
      const key = `${routeKey}::${stop.order_id}`;
      const list = pickupsByRouteOrder.get(key) ?? [];
      list.push({ stop, stopIndex, consumed: false });
      pickupsByRouteOrder.set(key, list);

      if (stop.allocation_id && handoffByInboundAlloc.has(stop.allocation_id) && !stop.hub_location_id) {
        inboundPickupByAlloc.set(stop.allocation_id, { route, routeKey, stop, stopIndex });
      }
    });
  }

  const rawByOrder = new Map<string, RawPartCandidate[]>();

  for (const route of routes) {
    const routeKey = route.route_id;
    route.stops.forEach((stop, deliveryStopIndex) => {
      if (stop.stop_type !== 'DELIVERY' || !stop.order_id) return;

      // Skip intermediate hub drop-offs (inbound leg ending at warehouse) so single-part transfers
      // are not misclassified as multi-vehicle split deliveries.
      const inboundHandoff = stop.allocation_id
        ? handoffByInboundAlloc.get(stop.allocation_id)
        : undefined;
      if (
        inboundHandoff &&
        inboundHandoff.order_id === stop.order_id &&
        (stop.hub_location_id ?? stop.location_id) === inboundHandoff.warehouse_id
      ) {
        return;
      }

      const outboundHandoff = stop.allocation_id
        ? handoffByOutboundAlloc.get(stop.allocation_id)
        : undefined;

      let pickupRoute = route;
      let pickupRouteKey = routeKey;
      let pickupStop: OptimizedStopUI | undefined;
      let pickupStopIndex: number | undefined;
      let viaHubWarehouseName: string | undefined;

      if (outboundHandoff && outboundHandoff.order_id === stop.order_id) {
        viaHubWarehouseName = outboundHandoff.warehouse_name;
        const originPickup = inboundPickupByAlloc.get(outboundHandoff.inbound_allocation_id);
        if (originPickup) {
          pickupRoute = originPickup.route;
          pickupRouteKey = originPickup.routeKey;
          pickupStop = originPickup.stop;
          pickupStopIndex = originPickup.stopIndex;
        }
      }

      if (!pickupStop) {
        const sameRoutePickups = pickupsByRouteOrder.get(`${routeKey}::${stop.order_id}`) ?? [];
        const matched = findMatchingPickup(sameRoutePickups, stop, deliveryStopIndex);
        if (matched) {
          pickupStop = matched.stop;
          pickupStopIndex = matched.stopIndex;
        }
      }

      const packageIds =
        stop.items_unloaded && stop.items_unloaded.length > 0
          ? [...stop.items_unloaded]
          : [...(pickupStop?.items_loaded ?? [])];

      const list = rawByOrder.get(stop.order_id) ?? [];
      list.push({
        allocationId: stop.allocation_id,
        deliveryRoute: route,
        deliveryRouteKey: routeKey,
        deliveryStop: stop,
        deliveryStopIndex,
        pickupRoute,
        pickupRouteKey,
        pickupStop,
        pickupStopIndex,
        viaHubWarehouseName,
        packageIds,
      });
      rawByOrder.set(stop.order_id, list);
    });
  }

  const summaries: SplitOrderSummary[] = [];

  for (const [orderId, rawParts] of rawByOrder.entries()) {
    if (rawParts.length < 2) continue;

    const meta = orderMetaById.get(orderId);
    const pkgMetaById = new Map<string, SplitOrderPackageMeta>();
    for (const pkg of meta?.packages ?? []) {
      pkgMetaById.set(pkg.id, pkg);
    }

    const sortedRaw = [...rawParts].sort(
      (a, b) =>
        a.deliveryStop.departure_time_sec - b.deliveryStop.departure_time_sec ||
        a.deliveryStop.arrival_time_sec - b.deliveryStop.arrival_time_sec ||
        a.deliveryRoute.service_day_index - b.deliveryRoute.service_day_index ||
        (a.deliveryRoute.plate_number || '').localeCompare(b.deliveryRoute.plate_number || '', 'vi') ||
        (a.allocationId || '').localeCompare(b.allocationId || ''),
    );

    const totalPackagesPlanned = sortedRaw.reduce((sum, part) => sum + part.packageIds.length, 0);
    const denominatorPackages = totalPackagesPlanned || meta?.totalPackages || 0;

    let anyWeightEstimated = false;
    let totalWeightAccumulated = 0;
    let allPartsHaveWeight = true;

    const partTotal = sortedRaw.length;
    const parts: SplitOrderPart[] = sortedRaw.map((raw, idx) => {
      const packageCount = raw.packageIds.length;
      const packageCodes = raw.packageIds.map((pkgId) => pkgMetaById.get(pkgId)?.packageCode || pkgId);

      let partWeightKg: number | null = null;
      let weightEstimated = false;

      if (packageCount > 0 && pkgMetaById.size > 0) {
        let sumWeight = 0;
        let resolvedAll = true;
        for (const pkgId of raw.packageIds) {
          const pkg = pkgMetaById.get(pkgId);
          const weight = pkg ? parsePackageWeightKg(pkg) : null;
          if (weight === null) {
            resolvedAll = false;
            break;
          }
          sumWeight += weight;
        }
        if (resolvedAll) {
          partWeightKg = Math.round(sumWeight * 100) / 100;
        }
      }

      if (
        partWeightKg === null &&
        typeof meta?.totalWeightKg === 'number' &&
        Number.isFinite(meta.totalWeightKg) &&
        meta.totalWeightKg > 0 &&
        denominatorPackages > 0 &&
        packageCount > 0
      ) {
        partWeightKg = Math.round(((meta.totalWeightKg * packageCount) / denominatorPackages) * 100) / 100;
        weightEstimated = true;
      }

      if (partWeightKg !== null) {
        totalWeightAccumulated += partWeightKg;
        if (weightEstimated) anyWeightEstimated = true;
      } else {
        allPartsHaveWeight = false;
      }

      const packageSharePercent =
        denominatorPackages > 0 && packageCount > 0
          ? Math.round((packageCount / denominatorPackages) * 100)
          : null;

      return {
        key: `${raw.deliveryRouteKey}:${raw.allocationId || raw.deliveryStopIndex}:${raw.deliveryStopIndex}`,
        partIndex: idx + 1,
        partTotal,
        allocationId: raw.allocationId,
        route: raw.deliveryRoute,
        routeKey: raw.deliveryRouteKey,
        plateNumber: raw.deliveryRoute.plate_number || 'Chưa rõ xe',
        driverName: raw.deliveryRoute.driver_name,
        serviceDayIndex: raw.deliveryRoute.service_day_index ?? 0,
        pickupRoute: raw.pickupRoute,
        pickupRouteKey: raw.pickupRouteKey,
        pickupStop: raw.pickupStop,
        pickupStopIndex: raw.pickupStopIndex,
        deliveryStop: raw.deliveryStop,
        deliveryStopIndex: raw.deliveryStopIndex,
        pickupLocationName:
          raw.pickupStop?.location_name ||
          meta?.stops?.find((stop) => stop.type === 'PICKUP')?.warehouseName ||
          meta?.stops?.find((stop) => stop.type === 'PICKUP')?.address ||
          'Điểm lấy hàng',
        deliveryLocationName:
          raw.deliveryStop.location_name ||
          meta?.stops?.find((stop) => stop.type === 'DELIVERY')?.warehouseName ||
          meta?.stops?.find((stop) => stop.type === 'DELIVERY')?.address ||
          'Điểm giao hàng',
        pickupTimeSec: raw.pickupStop?.arrival_time_sec,
        deliveryArrivalSec: raw.deliveryStop.arrival_time_sec,
        deliveryDepartureSec: raw.deliveryStop.departure_time_sec,
        packageIds: raw.packageIds,
        packageCodes,
        packageCount,
        packageSharePercent,
        weightKg: partWeightKg,
        weightEstimated,
        viaHubWarehouseName: raw.viaHubWarehouseName,
        isFinalDelivery: idx === partTotal - 1,
      };
    });

    const pickupTimes = parts
      .map((part) => part.pickupTimeSec)
      .filter((sec): sec is number => sec !== undefined);
    const firstPickupSec = pickupTimes.length > 0 ? Math.min(...pickupTimes) : undefined;
    const finalDeliverySec = Math.max(...parts.map((part) => part.deliveryDepartureSec));
    const deadlineSec = resolveOrderDeadlineSec(meta, options);
    const lateSeconds =
      deadlineSec !== undefined && finalDeliverySec > deadlineSec
        ? Math.round(finalDeliverySec - deadlineSec)
        : 0;

    const distinctVehicles = new Set(parts.map((part) => part.route.vehicle_id || part.plateNumber));
    const distinctRoutes = new Set(parts.map((part) => part.routeKey));

    const totalWeightKg =
      allPartsHaveWeight && parts.some((part) => part.weightKg !== null)
        ? Math.round(totalWeightAccumulated * 100) / 100
        : typeof meta?.totalWeightKg === 'number' && meta.totalWeightKg > 0
          ? Math.round(meta.totalWeightKg * 100) / 100
          : null;

    summaries.push({
      orderId,
      orderNumber: meta?.orderNumber || orderId.slice(-6).toUpperCase(),
      originName: parts[0].pickupLocationName,
      destinationName: parts[parts.length - 1].deliveryLocationName,
      totalPackagesPlanned,
      orderTotalPackages: meta?.totalPackages,
      totalWeightKg,
      weightEstimated: anyWeightEstimated || (!allPartsHaveWeight && totalWeightKg !== null),
      distinctVehicleCount: distinctVehicles.size,
      distinctRouteCount: distinctRoutes.size,
      partCount: parts.length,
      firstPickupSec,
      finalDeliverySec,
      deadlineSec,
      lateSeconds,
      parts,
    });
  }

  return summaries.sort(
    (a, b) =>
      b.lateSeconds - a.lateSeconds ||
      a.orderNumber.localeCompare(b.orderNumber, 'vi', { numeric: true }),
  );
}

export function indexSplitStopsByRouteStop(
  summaries: readonly SplitOrderSummary[],
): Map<string, SplitStopLookupEntry> {
  const index = new Map<string, SplitStopLookupEntry>();
  for (const summary of summaries) {
    for (const part of summary.parts) {
      const otherParts = summary.parts.filter((candidate) => candidate.key !== part.key);
      if (part.pickupStopIndex !== undefined) {
        index.set(`${part.pickupRouteKey}:${part.pickupStopIndex}`, {
          summary,
          part,
          role: 'PICKUP',
          otherParts,
        });
      }
      index.set(`${part.routeKey}:${part.deliveryStopIndex}`, {
        summary,
        part,
        role: 'DELIVERY',
        otherParts,
      });
    }
  }
  return index;
}
