import type {
  DemoTransferHandoffUI,
  FleetOptimizationResultUI,
  OptimizedRouteUI,
  OptimizedStopUI,
  Order,
  OrderStop,
} from '../types';

export const deliveryActions = {
  PICKUP: 'Lấy hàng',
  TRANSFER_OUT: 'Bàn giao vào kho',
  TRANSFER_IN: 'Nhận hàng tại kho',
  DELIVERY: 'Giao cho khách',
};

export type DeliveryAction = keyof typeof deliveryActions;

export type TransferStop = {
  action: 'TRANSFER_OUT' | 'TRANSFER_IN';
  handoff: DemoTransferHandoffUI;
};

export function getTransferStop(
  stop: OptimizedStopUI,
  handoffsByAllocation: ReadonlyMap<string, TransferStop>,
): TransferStop | undefined {
  const event = stop.allocation_id ? handoffsByAllocation.get(stop.allocation_id) : undefined;
  const stopWarehouseId = stop.hub_location_id ?? stop.location_id;
  if (!event || event.handoff.warehouse_id !== stopWarehouseId || event.handoff.order_id !== stop.order_id) return;
  const expectedType = event.action === 'TRANSFER_OUT' ? 'DELIVERY' : 'PICKUP';
  return stop.stop_type === expectedType ? event : undefined;
}

export function indexTransferStops(handoffs: readonly DemoTransferHandoffUI[]) {
  const index = new Map<string, TransferStop>();
  for (const handoff of handoffs) {
    index.set(handoff.inbound_allocation_id, { action: 'TRANSFER_OUT', handoff });
    index.set(handoff.outbound_allocation_id, { action: 'TRANSFER_IN', handoff });
  }
  return index;
}

export type OrderScheduleInput = Pick<Order, 'id' | 'orderNumber'> &
  Partial<Pick<Order, 'orderedAt' | 'totalPackages' | 'totalWeightKg'>> & {
    stops?: readonly (Pick<OrderStop, 'type' | 'address' | 'latitude' | 'longitude'> &
      Partial<Pick<OrderStop, 'windowEnd'>>)[];
  };

export type DeliveryEvent = {
  key: string;
  route: OptimizedRouteUI;
  stop: OptimizedStopUI;
  stopIndex: number;
  action: DeliveryAction;
  handoff?: DemoTransferHandoffUI;
};

export type OrderSegmentType =
  | 'PICKUP'
  | 'TRANSIT'
  | 'TRANSFER_OUT'
  | 'TRANSFER_WAIT'
  | 'TRANSFER_IN'
  | 'DELIVERY';

export type OrderTimelineSegment = {
  key: string;
  type: OrderSegmentType;
  startTimeSec: number;
  endTimeSec: number;
  title: string;
  locationName?: string;
  fromLocationName?: string;
  toLocationName?: string;
  route?: OptimizedRouteUI;
  fromStopIndex?: number;
  toStopIndex?: number;
  packageCount?: number;
  handoff?: DemoTransferHandoffUI;
  notes?: string;
};

export type OrderTimelineTrack = {
  end: number;
  segments: OrderTimelineSegment[];
};

export type OrderJourneyPoint = {
  name: string;
  coordinate?: [number, number];
  kind: 'PICKUP' | 'TRANSFER' | 'DELIVERY';
};

export type OrderJourneyLeg = {
  key: string;
  label: string;
  plateNumber?: string;
  driverName?: string;
  from: OrderJourneyPoint;
  to: OrderJourneyPoint;
  waypoints: [number, number][];
  coordinates?: [number, number][];
  routeIndex: number;
};

export type DeliveryKind = 'DIRECT' | 'TRANSFER' | 'SPLIT' | 'DEFERRED' | 'UNASSIGNED';

export type OrderLateStatus =
  | 'ON_TIME'
  | 'LATE'
  | 'OVERDUE_UNASSIGNED'
  | 'PENDING_BEFORE_DEADLINE'
  | 'UNKNOWN';

export type OrderDelivery = {
  id: string;
  number: string;
  kind: DeliveryKind;
  events: DeliveryEvent[];
  segments: OrderTimelineSegment[];
  tracks: OrderTimelineTrack[];
  firstPickup?: number;
  finalDelivery?: number;
  orderedAtIso?: string;
  orderedAtSec?: number;
  deadlineSec?: number;
  deadlineBasis?: 'GRACE_DAYS' | 'WINDOW_END';
  graceDaysUsed?: number;
  lateStatus: OrderLateStatus;
  lateSeconds: number;
  earlySeconds?: number;
  remainingToDeadlineSec?: number;
  unassignedReason?: string;
  pickupAddress?: string;
  deliveryAddress?: string;
  pickupCoord?: [number, number];
  deliveryCoord?: [number, number];
  totalPackages?: number;
  totalWeightKg?: number;
};

export interface BuildOrderScheduleOptions {
  planningEpochIso?: string | null;
  deliveryGraceDays?: number | null;
}

const SECONDS_PER_DAY = 86_400;

function validCoordinate(longitude?: number | null, latitude?: number | null): [number, number] | undefined {
  if (typeof longitude === 'number' && typeof latitude === 'number' && Number.isFinite(longitude) && Number.isFinite(latitude)) {
    return [longitude, latitude];
  }
  return undefined;
}

export function extractRouteStopSpanCoordinates(
  route: OptimizedRouteUI,
  fromStopIndex: number,
  toStopIndex: number,
): [number, number][] | undefined {
  const geometry = route.route_geometry;
  if (!geometry || !Array.isArray(geometry.coordinates) || !Array.isArray(geometry.waypoint_indices)) {
    return undefined;
  }
  // waypoint_indices[0] is depot, stops[i] is at waypoint_indices[i + 1]
  const start = geometry.waypoint_indices[fromStopIndex + 1];
  const end = geometry.waypoint_indices[toStopIndex + 1];
  if (
    start !== undefined &&
    end !== undefined &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end < geometry.coordinates.length
  ) {
    return geometry.coordinates.slice(start, end + 1);
  }
  return undefined;
}

export function getOrderJourneyLegs(order: OrderDelivery): OrderJourneyLeg[] {
  const legs: OrderJourneyLeg[] = [];
  const routeOrder = new Map<string, number>();

  for (const segment of order.segments) {
    if (segment.type !== 'TRANSIT' || !segment.route || segment.fromStopIndex === undefined || segment.toStopIndex === undefined) {
      continue;
    }
    const route = segment.route;
    if (!routeOrder.has(route.route_id)) {
      routeOrder.set(route.route_id, routeOrder.size);
    }
    const fromStop = route.stops[segment.fromStopIndex];
    const toStop = route.stops[segment.toStopIndex];
    if (!fromStop || !toStop) continue;

    const coordinates = extractRouteStopSpanCoordinates(route, segment.fromStopIndex, segment.toStopIndex);
    const waypoints: [number, number][] = [];
    for (let idx = segment.fromStopIndex; idx <= segment.toStopIndex; idx += 1) {
      const pt = validCoordinate(route.stops[idx]?.longitude, route.stops[idx]?.latitude);
      if (pt) waypoints.push(pt);
    }

    const fromEvent = order.events.find(ev => ev.route === route && ev.stopIndex === segment.fromStopIndex);
    const toEvent = order.events.find(ev => ev.route === route && ev.stopIndex === segment.toStopIndex);
    legs.push({
      key: segment.key,
      label: `${fromStop.location_name} → ${toStop.location_name}`,
      plateNumber: route.plate_number,
      driverName: route.driver_name,
      from: {
        name: fromStop.location_name,
        coordinate: validCoordinate(fromStop.longitude, fromStop.latitude),
        kind: fromEvent?.action === 'TRANSFER_IN' ? 'TRANSFER' : 'PICKUP',
      },
      to: {
        name: toStop.location_name,
        coordinate: validCoordinate(toStop.longitude, toStop.latitude),
        kind: toEvent?.action === 'TRANSFER_OUT' ? 'TRANSFER' : 'DELIVERY',
      },
      waypoints,
      coordinates,
      routeIndex: routeOrder.get(route.route_id) ?? 0,
    });
  }

  if (legs.length === 0 && (order.pickupCoord || order.deliveryCoord)) {
    const waypoints: [number, number][] = [];
    if (order.pickupCoord) waypoints.push(order.pickupCoord);
    if (order.deliveryCoord) waypoints.push(order.deliveryCoord);
    legs.push({
      key: `unassigned:${order.id}`,
      label: `${order.pickupAddress || 'Điểm lấy hàng'} → ${order.deliveryAddress || 'Điểm giao hàng'}`,
      from: {
        name: order.pickupAddress || 'Điểm lấy hàng',
        coordinate: order.pickupCoord,
        kind: 'PICKUP',
      },
      to: {
        name: order.deliveryAddress || 'Điểm giao hàng',
        coordinate: order.deliveryCoord,
        kind: 'DELIVERY',
      },
      waypoints,
      routeIndex: 0,
    });
  }

  return legs;
}

export function getSegmentJourneyLeg(segment: OrderTimelineSegment, order: OrderDelivery): OrderJourneyLeg | undefined {
  if (segment.type === 'TRANSIT') {
    return getOrderJourneyLegs(order).find(leg => leg.key === segment.key);
  }
  return undefined;
}

function packSegmentsIntoTracks(segments: readonly OrderTimelineSegment[]): OrderTimelineTrack[] {
  const sorted = [...segments].sort((a, b) => a.startTimeSec - b.startTimeSec || a.endTimeSec - b.endTimeSec);
  const tracks: OrderTimelineTrack[] = [];
  for (const segment of sorted) {
    let track = tracks.find(candidate => candidate.end <= segment.startTimeSec);
    if (!track) {
      track = { end: segment.startTimeSec, segments: [] };
      tracks.push(track);
    }
    track.end = Math.max(track.end, segment.endTimeSec);
    track.segments.push(segment);
  }
  return tracks;
}

function buildOrderSegments(order: OrderDelivery): OrderTimelineSegment[] {
  const segments: OrderTimelineSegment[] = [];
  const byRoute = new Map<OptimizedRouteUI, DeliveryEvent[]>();

  for (const event of order.events) {
    const list = byRoute.get(event.route) ?? [];
    list.push(event);
    byRoute.set(event.route, list);

    const start = event.stop.arrival_time_sec;
    const end = Math.max(start, event.stop.departure_time_sec);
    const packageCount = event.stop.stop_type === 'PICKUP'
      ? event.stop.items_loaded.length
      : event.stop.items_unloaded.length;
    segments.push({
      key: `ev:${event.key}`,
      type: event.action,
      startTimeSec: start,
      endTimeSec: end,
      title: `${deliveryActions[event.action]} · ${event.stop.location_name}`,
      locationName: event.stop.location_name,
      route: event.route,
      fromStopIndex: event.stopIndex,
      toStopIndex: event.stopIndex,
      packageCount,
      handoff: event.handoff,
    });
  }

  // Pair PICKUP/TRANSFER_IN with matching DELIVERY/TRANSFER_OUT on the same route to form TRANSIT segments
  for (const [route, routeEvents] of byRoute.entries()) {
    const orderedEvents = [...routeEvents].sort((a, b) => a.stopIndex - b.stopIndex);
    const openPickups: DeliveryEvent[] = [];

    for (const ev of orderedEvents) {
      if (ev.stop.stop_type === 'PICKUP') {
        openPickups.push(ev);
        continue;
      }
      const matchIndex = openPickups.findIndex(
        candidate =>
          (ev.stop.allocation_id && candidate.stop.allocation_id === ev.stop.allocation_id) ||
          (!ev.stop.allocation_id && candidate.stop.order_id === ev.stop.order_id),
      );
      const pickupEvent = matchIndex >= 0 ? openPickups.splice(matchIndex, 1)[0] : openPickups.shift();
      if (!pickupEvent) continue;

      const transitStart = pickupEvent.stop.departure_time_sec;
      const transitEnd = ev.stop.arrival_time_sec;
      if (transitEnd > transitStart) {
        segments.push({
          key: `transit:${pickupEvent.key}->${ev.key}`,
          type: 'TRANSIT',
          startTimeSec: transitStart,
          endTimeSec: transitEnd,
          title: `Vận chuyển · ${pickupEvent.stop.location_name} → ${ev.stop.location_name}`,
          fromLocationName: pickupEvent.stop.location_name,
          toLocationName: ev.stop.location_name,
          route,
          fromStopIndex: pickupEvent.stopIndex,
          toStopIndex: ev.stopIndex,
          packageCount: pickupEvent.stop.items_loaded.length || ev.stop.items_unloaded.length,
        });
      }
    }
  }

  // Add TRANSFER_WAIT segments for warehouse handoffs
  const seenHandoffs = new Set<string>();
  for (const event of order.events) {
    if (!event.handoff) continue;
    const handoffKey = `${event.handoff.inbound_allocation_id}:${event.handoff.outbound_allocation_id}`;
    if (seenHandoffs.has(handoffKey)) continue;
    seenHandoffs.add(handoffKey);

    if (event.handoff.outbound_pickup_sec > event.handoff.received_sec) {
      segments.push({
        key: `transfer-wait:${handoffKey}`,
        type: 'TRANSFER_WAIT',
        startTimeSec: event.handoff.received_sec,
        endTimeSec: event.handoff.outbound_pickup_sec,
        title: `Chờ trung chuyển tại kho · ${event.stop.location_name}`,
        locationName: event.stop.location_name,
        packageCount: event.handoff.package_ids.length,
        handoff: event.handoff,
      });
    }
  }

  return segments.sort((a, b) => a.startTimeSec - b.startTimeSec || a.endTimeSec - b.endTimeSec);
}

export function buildOrderDeliverySchedule(
  result: FleetOptimizationResultUI,
  orders: readonly OrderScheduleInput[],
  handoffs: readonly DemoTransferHandoffUI[],
  options: BuildOrderScheduleOptions = {},
): OrderDelivery[] {
  const orderMeta = new Map(orders.map(order => [order.id, order]));
  const transfers = indexTransferStops(handoffs);
  const epochMs = Date.parse(options.planningEpochIso ?? '');
  const hasEpoch = Number.isFinite(epochMs);
  const graceDays =
    typeof options.deliveryGraceDays === 'number' && Number.isFinite(options.deliveryGraceDays) && options.deliveryGraceDays >= 0
      ? options.deliveryGraceDays
      : undefined;

  const byOrder = new Map<string, OrderDelivery>();
  const getOrder = (id: string, fallbackNumber?: string): OrderDelivery => {
    let order = byOrder.get(id);
    if (!order) {
      const meta = orderMeta.get(id);
      const pickupStop = meta?.stops?.find(stop => stop.type === 'PICKUP');
      const deliveryStop = meta?.stops?.find(stop => stop.type === 'DELIVERY');
      order = {
        id,
        number: meta?.orderNumber || fallbackNumber || id,
        kind: 'DIRECT',
        events: [],
        segments: [],
        tracks: [],
        orderedAtIso: meta?.orderedAt,
        lateStatus: 'UNKNOWN',
        lateSeconds: 0,
        pickupAddress: pickupStop?.address,
        deliveryAddress: deliveryStop?.address,
        pickupCoord: validCoordinate(pickupStop?.longitude, pickupStop?.latitude),
        deliveryCoord: validCoordinate(deliveryStop?.longitude, deliveryStop?.latitude),
        totalPackages: meta?.totalPackages,
        totalWeightKg: meta?.totalWeightKg,
      };
      byOrder.set(id, order);
    }
    return order;
  };

  result.routes.forEach((route, routeIndex) =>
    route.stops.forEach((stop, stopIndex) => {
      if (!stop.order_id) return;
      const order = getOrder(stop.order_id);
      const transfer = getTransferStop(stop, transfers);
      order.events.push({
        key: `${routeIndex}:${stopIndex}`,
        route,
        stop,
        stopIndex,
        action: transfer?.action ?? stop.stop_type,
        handoff: transfer?.handoff,
      });
    }),
  );

  for (const unassigned of result.unassigned_orders) {
    const order = getOrder(unassigned.order_id, unassigned.order_number);
    order.unassignedReason = unassigned.reason_message;
    order.kind = 'UNASSIGNED';
  }

  for (const deferred of result.rolling_dispatch?.deferredOrders ?? []) {
    const order = getOrder(deferred.order_id, deferred.order_number);
    if (order.events.length === 0) {
      order.unassignedReason = deferred.reason_message || 'Chờ đợt điều phối tiếp theo.';
      order.kind = 'DEFERRED';
    }
  }

  // Include remaining ready orders that were not scheduled (e.g., outside rolling candidate batch)
  for (const meta of orders) {
    if (byOrder.has(meta.id)) continue;
    const order = getOrder(meta.id, meta.orderNumber);
    order.kind = 'UNASSIGNED';
    order.unassignedReason = result.rolling_dispatch
      ? 'Đơn nằm ngoài tập ứng viên đợt này (chờ đợt điều phối tiếp theo).'
      : 'Đơn chưa được xếp vào phương án này.';
  }

  for (const order of byOrder.values()) {
    order.events.sort((a, b) => a.stop.arrival_time_sec - b.stop.arrival_time_sec || a.stopIndex - b.stopIndex);
    const pickups = order.events.filter(event => event.action === 'PICKUP');
    const deliveries = order.events.filter(event => event.action === 'DELIVERY');

    if (order.kind !== 'UNASSIGNED' && order.kind !== 'DEFERRED') {
      if (order.events.some(event => event.handoff)) order.kind = 'TRANSFER';
      else if (new Set(deliveries.map(event => event.route)).size > 1) order.kind = 'SPLIT';
      if (pickups.length > 0) {
        order.firstPickup = Math.min(...pickups.map(event => event.stop.arrival_time_sec));
      } else if (order.events.length > 0) {
        order.firstPickup = order.events[0].stop.arrival_time_sec;
      }
      if (deliveries.length > 0) {
        order.finalDelivery = Math.max(...deliveries.map(event => event.stop.departure_time_sec));
      }
    }

    order.segments = buildOrderSegments(order);
    order.tracks = packSegmentsIntoTracks(order.segments);

    // Derive pickup/delivery fallback labels from route stops if not present in metadata
    if (!order.pickupAddress && pickups[0]) order.pickupAddress = pickups[0].stop.location_name;
    if (!order.deliveryAddress && deliveries[deliveries.length - 1]) {
      order.deliveryAddress = deliveries[deliveries.length - 1].stop.location_name;
    }

    // Compute orderedAtSec, deadlineSec, and lateness
    const meta = orderMeta.get(order.id);
    if (hasEpoch && order.orderedAtIso) {
      const orderedMs = Date.parse(order.orderedAtIso);
      if (Number.isFinite(orderedMs)) {
        order.orderedAtSec = Math.round((orderedMs - epochMs) / 1000);
      }
    }

    if (order.orderedAtSec !== undefined && graceDays !== undefined) {
      order.deadlineSec = order.orderedAtSec + Math.round(graceDays * SECONDS_PER_DAY);
      order.deadlineBasis = 'GRACE_DAYS';
      order.graceDaysUsed = graceDays;
    } else if (hasEpoch && meta?.stops) {
      const deliveryWindowEnd = meta.stops.find(stop => stop.type === 'DELIVERY')?.windowEnd;
      const endMs = deliveryWindowEnd ? Date.parse(deliveryWindowEnd) : NaN;
      if (Number.isFinite(endMs)) {
        order.deadlineSec = Math.round((endMs - epochMs) / 1000);
        order.deadlineBasis = 'WINDOW_END';
      }
    }

    if (order.deadlineSec !== undefined) {
      if (order.finalDelivery !== undefined) {
        if (order.finalDelivery > order.deadlineSec) {
          order.lateStatus = 'LATE';
          order.lateSeconds = Math.round(order.finalDelivery - order.deadlineSec);
        } else {
          order.lateStatus = 'ON_TIME';
          order.lateSeconds = 0;
          order.earlySeconds = Math.round(order.deadlineSec - order.finalDelivery);
        }
      } else if (order.deadlineSec < 0) {
        order.lateStatus = 'OVERDUE_UNASSIGNED';
        order.lateSeconds = Math.round(-order.deadlineSec);
      } else {
        order.lateStatus = 'PENDING_BEFORE_DEADLINE';
        order.lateSeconds = 0;
        order.remainingToDeadlineSec = Math.round(order.deadlineSec);
      }
    }
  }

  return [...byOrder.values()].sort((a, b) => a.number.localeCompare(b.number, 'vi', { numeric: true }));
}

const localDateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'short',
  hourCycle: 'h23',
});

const localShortDate = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
});

export function formatOrderScheduleTime(seconds: number, epoch: number) {
  if (Number.isFinite(epoch)) return localDateTime.format(epoch + seconds * 1000);
  const day = Math.floor(seconds / SECONDS_PER_DAY);
  const elapsed = seconds - day * SECONDS_PER_DAY;
  const hour = String(Math.floor(elapsed / 3_600)).padStart(2, '0');
  const minute = String(Math.floor((elapsed % 3_600) / 60)).padStart(2, '0');
  return `Ngày ${day + 1} · ${hour}:${minute}`;
}

export function formatOrderShortDate(seconds: number, epoch: number) {
  if (Number.isFinite(epoch)) return localShortDate.format(epoch + seconds * 1000);
  return `Ngày ${Math.floor(seconds / SECONDS_PER_DAY) + 1}`;
}

export function formatDurationVi(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.round(totalSeconds));
  const totalMinutes = Math.round(safeSeconds / 60);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)} phút`;
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return hours > 0 ? `${days} ngày ${hours} giờ` : `${days} ngày`;
  }
  return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
}
