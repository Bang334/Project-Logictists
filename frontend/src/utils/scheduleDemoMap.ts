import { useEffect, useMemo, useState } from 'react';
import { mapboxApi } from '../api/client';
import type { OptimizedRouteUI } from '../types';
import type {
  ScheduleDemoHandoff,
  ScheduleDemoOrder,
  ScheduleDemoPlan,
  ScheduleDemoShift,
  ScheduleDemoStop,
} from '../types/scheduleDemo';
import {
  dayNumber,
  formatDayClock,
  formatDuration,
  shortLocation,
  sortScheduleDemoStops,
  stopActionLabel,
  stopLookupKey,
} from './scheduleDemoFormat';
import type { MapMarker } from '../components/MapboxMap';

const MAX_CHUNK_WAYPOINTS = 24;

export type Coordinate = [number, number];

export interface FetchedRoad {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  coordinates: Coordinate[] | null;
  distanceMeters?: number;
}

export type ShiftRoadCache = Map<string, { coordinates: Coordinate[]; distanceMeters: number }>;

export interface FallbackShiftCoords {
  byOrderStop: Map<string, Coordinate>;
  byLocationName: Map<string, Coordinate>;
}

export function sameCoord(a: Coordinate, b: Coordinate): boolean {
  return Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
}

export function isDepotEndpoint(shift: ScheduleDemoShift): boolean {
  const endpoint = shift.end_location;
  return (
    endpoint !== undefined &&
    shift.depot_longitude !== undefined &&
    shift.depot_latitude !== undefined &&
    sameCoord([endpoint.longitude, endpoint.latitude], [shift.depot_longitude, shift.depot_latitude])
  );
}

export function buildFallbackCoords(
  plans: readonly (ScheduleDemoPlan | null | undefined)[],
): FallbackShiftCoords {
  const byOrderStop = new Map<string, Coordinate>();
  const byLocationName = new Map<string, Coordinate>();
  for (const plan of plans) {
    if (!plan) continue;
    for (const handoff of plan.handoffs ?? []) {
      const hubCoord: Coordinate = [handoff.warehouse_longitude, handoff.warehouse_latitude];
      byOrderStop.set(`${handoff.order_id}:DELIVERY:HANDOFF_OUT`, hubCoord);
      byOrderStop.set(`${handoff.order_id}:PICKUP:HANDOFF_IN`, hubCoord);
      byLocationName.set(handoff.warehouse_name, hubCoord);
    }
    for (const shift of plan.shifts) {
      if (shift.depot_name && shift.depot_longitude !== undefined && shift.depot_latitude !== undefined) {
        byLocationName.set(shift.depot_name, [shift.depot_longitude, shift.depot_latitude]);
      }
      for (const stop of shift.stops ?? []) {
        if (stop.longitude !== undefined && stop.latitude !== undefined) {
          byOrderStop.set(stopLookupKey(stop), [stop.longitude, stop.latitude]);
          byLocationName.set(stop.location_name, [stop.longitude, stop.latitude]);
        }
      }
    }
  }
  return { byOrderStop, byLocationName };
}

export function hydrateShiftCoords(
  shift: ScheduleDemoShift | undefined,
  peerShift?: ScheduleDemoShift,
  fallbackCoords?: FallbackShiftCoords,
): ScheduleDemoShift | undefined {
  if (!shift) return undefined;
  let depotLat = shift.depot_latitude;
  let depotLng = shift.depot_longitude;
  let depotName = shift.depot_name;
  let vehiclePlate = shift.vehicle_plate;
  if ((depotLat === undefined || depotLng === undefined) && peerShift) {
    depotLat = peerShift.depot_latitude;
    depotLng = peerShift.depot_longitude;
    depotName = depotName ?? peerShift.depot_name;
    vehiclePlate = vehiclePlate ?? peerShift.vehicle_plate;
  }
  if ((depotLat === undefined || depotLng === undefined) && depotName) {
    const hubFallback = fallbackCoords?.byLocationName.get(depotName);
    if (hubFallback) {
      depotLng = hubFallback[0];
      depotLat = hubFallback[1];
    }
  }
  const stops = sortScheduleDemoStops(shift.stops ?? []).map(stop => {
    if (stop.longitude !== undefined && stop.latitude !== undefined) return stop;
    const hit =
      fallbackCoords?.byOrderStop.get(stopLookupKey(stop)) ??
      fallbackCoords?.byLocationName.get(stop.location_name);
    return hit ? { ...stop, longitude: hit[0], latitude: hit[1] } : stop;
  });
  return {
    ...shift,
    depot_latitude: depotLat,
    depot_longitude: depotLng,
    depot_name: depotName,
    vehicle_plate: vehiclePlate,
    stops,
  };
}

export function extractWaypoints(shift?: ScheduleDemoShift): Coordinate[] {
  if (!shift) return [];
  const raw: Coordinate[] = [];
  if (shift.depot_longitude !== undefined && shift.depot_latitude !== undefined) {
    raw.push([shift.depot_longitude, shift.depot_latitude]);
  }
  for (const stop of shift.stops ?? []) {
    if (stop.longitude !== undefined && stop.latitude !== undefined) {
      raw.push([stop.longitude, stop.latitude]);
    }
  }
  if (shift.end_location) {
    raw.push([shift.end_location.longitude, shift.end_location.latitude]);
  }
  const deduped: Coordinate[] = [];
  for (const pt of raw) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    if (!deduped.length || !sameCoord(deduped[deduped.length - 1], pt)) {
      deduped.push(pt);
    }
  }
  return deduped;
}

export async function fetchRealRoad(
  waypoints: Coordinate[],
  signal: AbortSignal,
): Promise<{ coordinates: Coordinate[]; distanceMeters: number } | null> {
  if (waypoints.length < 2) return null;
  if (waypoints.length <= MAX_CHUNK_WAYPOINTS) {
    const res = await mapboxApi.getDrivingRouteThrough(waypoints, signal);
    return res ? { coordinates: res.coordinates, distanceMeters: res.distanceMeters } : null;
  }
  const chunks: Coordinate[][] = [];
  for (let start = 0; start < waypoints.length - 1; start += MAX_CHUNK_WAYPOINTS - 1) {
    const chunk = waypoints.slice(start, start + MAX_CHUNK_WAYPOINTS);
    if (chunk.length >= 2) chunks.push(chunk);
  }
  const parts = await Promise.all(
    chunks.map((chunk) => mapboxApi.getDrivingRouteThrough(chunk, signal)),
  );
  if (signal.aborted || parts.some((res) => !res)) return null;
  const merged: Coordinate[] = [];
  let totalMeters = 0;
  for (const res of parts) {
    if (!res) return null;
    totalMeters += res.distanceMeters;
    if (merged.length > 0) merged.push(...res.coordinates.slice(1));
    else merged.push(...res.coordinates);
  }
  return merged.length >= 2 ? { coordinates: merged, distanceMeters: totalMeters } : null;
}

export function useShiftRoad(
  enabled: boolean,
  shift?: ScheduleDemoShift,
  retryAttempt = 0,
  roadCache?: ShiftRoadCache,
): FetchedRoad {
  const waypoints = useMemo(() => extractWaypoints(shift), [shift]);
  const key = useMemo(
    () => waypoints.map(pt => `${pt[0].toFixed(5)},${pt[1].toFixed(5)}`).join(';'),
    [waypoints],
  );
  const [resolved, setResolved] = useState<{
    key: string;
    retryAttempt: number;
    road: FetchedRoad;
  }>({
    key: '',
    retryAttempt: 0,
    road: { status: 'idle', coordinates: null },
  });

  const [localRoadCache] = useState<ShiftRoadCache>(() => new Map());
  const activeCache = roadCache ?? localRoadCache;
  const cachedHit = enabled && waypoints.length >= 2 && retryAttempt === 0 ? activeCache.get(key) : undefined;

  useEffect(() => {
    if (!enabled || waypoints.length < 2 || cachedHit) {
      return;
    }
    const controller = new AbortController();
    void fetchRealRoad(waypoints, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        if (result) {
          activeCache.set(key, result);
        }
        setResolved({
          key,
          retryAttempt,
          road: result
            ? { status: 'ready', coordinates: result.coordinates, distanceMeters: result.distanceMeters }
            : { status: 'failed', coordinates: null },
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResolved({
            key,
            retryAttempt,
            road: { status: 'failed', coordinates: null },
          });
        }
      });
    return () => controller.abort();
  }, [enabled, key, waypoints, retryAttempt, cachedHit, activeCache]);

  if (!enabled || waypoints.length < 2) {
    return { status: 'idle', coordinates: null };
  }
  if (cachedHit) {
    return { status: 'ready', coordinates: cachedHit.coordinates, distanceMeters: cachedHit.distanceMeters };
  }
  if (resolved.key !== key || resolved.retryAttempt !== retryAttempt) {
    return { status: 'loading', coordinates: null };
  }
  return resolved.road;
}

export function formatTransferPartnerNote(
  stop: ScheduleDemoStop,
  handoff: ScheduleDemoHandoff | undefined,
  order: ScheduleDemoOrder | undefined,
  driverNames?: ReadonlyMap<string, string>,
): string | null {
  if (!stop.transfer_role || !handoff) return null;
  if (stop.transfer_role === 'HANDOFF_OUT') {
    const outName = driverNames?.get(handoff.outbound_driver_id) ?? handoff.outbound_driver_id;
    const plate = handoff.outbound_vehicle_plate ? ` (${handoff.outbound_vehicle_plate})` : '';
    const dest = order ? ` → Đích ${shortLocation(order.destination)}` : '';
    return `Bàn giao cho ${outName}${plate} · Nhận lúc ${formatDayClock(handoff.outbound_pickup_sec)}${dest}`;
  }
  const inName = driverNames?.get(handoff.inbound_driver_id) ?? handoff.inbound_driver_id;
  const plate = handoff.inbound_vehicle_plate ? ` (${handoff.inbound_vehicle_plate})` : '';
  const waitSec = Math.max(0, handoff.outbound_pickup_sec - handoff.received_sec);
  return `Nhận từ ${inName}${plate} hạ kho lúc ${formatDayClock(handoff.received_sec)} · Chờ ${formatDuration(waitSec)}`;
}

export function buildShiftMarkers(
  shift: ScheduleDemoShift | undefined,
  orders: Map<string, ScheduleDemoOrder>,
  routeIndex: number,
  prefix: string,
  highlightOrderIds: Set<string>,
  highlightColor: string,
  a1Stop?: ScheduleDemoStop,
  handoffByOrder?: ReadonlyMap<string, ScheduleDemoHandoff>,
  driverNames?: ReadonlyMap<string, string>,
  stopCoordinatesOverride?: readonly Coordinate[],
  stopLabels?: readonly string[],
  includeDepot = true,
  includeVehicleInTitle = false,
): MapMarker[] {
  if (!shift) return [];
  const markers: MapMarker[] = [];
  const endpoint = shift.end_location;
  const returnsToDepot = isDepotEndpoint(shift);
  if (includeDepot && shift.depot_longitude !== undefined && shift.depot_latitude !== undefined) {
    markers.push({
      id: `${prefix}-depot`,
      longitude: shift.depot_longitude,
      latitude: shift.depot_latitude,
      title: `${returnsToDepot ? 'Kho xuất phát và kết thúc' : 'Kho xuất phát'} · ${shortLocation(shift.depot_name ?? 'Kho chính')}`,
      subtitle: shift.vehicle_plate ? `Xe ${shift.vehicle_plate}` : undefined,
      type: 'DEPOT',
      routeIndex,
      plateNumber: shift.vehicle_plate,
      driverName: driverNames?.get(shift.driver_id),
    });
  }
  if (includeDepot && endpoint && !returnsToDepot) {
    markers.push({
      id: `${prefix}-end`,
      longitude: endpoint.longitude,
      latitude: endpoint.latitude,
      title: `Kết thúc chuyến · ${shortLocation(endpoint.name)}`,
      subtitle: formatDayClock(shift.end_sec),
      type: 'DEPOT',
      routeIndex,
      plateNumber: shift.vehicle_plate,
      driverName: driverNames?.get(shift.driver_id),
    });
  }
  (shift.stops ?? []).forEach((stop, index) => {
    const roadCoord = stopCoordinatesOverride?.[index];
    const longitude = roadCoord?.[0] ?? stop.longitude;
    const latitude = roadCoord?.[1] ?? stop.latitude;
    if (longitude === undefined || latitude === undefined) return;
    const order = orders.get(stop.order_id);
    const code = order?.code ?? stop.order_id;
    const isHighlighted = highlightOrderIds.has(stop.order_id);
    const isA1 =
      a1Stop !== undefined &&
      stop.order_id === a1Stop.order_id &&
      stop.stop_type === a1Stop.stop_type &&
      stop.at_sec === a1Stop.at_sec;
    const transferNote = formatTransferPartnerNote(stop, handoffByOrder?.get(stop.order_id), order, driverNames);
    const transferColor =
      stop.transfer_role === 'HANDOFF_OUT'
        ? '#ea580c'
        : stop.transfer_role === 'HANDOFF_IN'
          ? '#db2777'
          : undefined;
    const driverName = driverNames?.get(shift.driver_id);
    const platePrefix = includeVehicleInTitle && shift.vehicle_plate
      ? `${shift.vehicle_plate}${driverName ? ` (${driverName})` : ''} · `
      : '';
    const labelSuffix = stop.splitPart ? ` · Đơn tách · Phần ${stop.splitPart.index}/${stop.splitPart.total}` : stopLabels?.[index] ? ` ${stopLabels[index]}` : '';
    markers.push({
      id: `${prefix}-stop-${index}-${stop.order_id}-${stop.stop_type}`,
      longitude,
      latitude,
      title: `${platePrefix}${stopActionLabel(stop, true)} ${code}${labelSuffix}`,
      subtitle: `${formatDayClock(stop.at_sec)} · ${shortLocation(stop.location_name)} (${stop.package_count} kiện)${transferNote ? ` · ${transferNote}` : ''}${isA1 ? ' · Điểm A1 giữ nguyên' : isHighlighted ? ' · Khác biệt' : ''}`,
      type: stop.stop_type,
      sequence: index + 1,
      stopLabel: stop.splitPart ? `T${stop.splitPart.index}/${stop.splitPart.total}` : stopLabels?.[index],
      routeIndex,
      color: isHighlighted ? highlightColor : stop.splitPart ? '#7c3aed' : transferColor,
      plateNumber: shift.vehicle_plate,
      driverName,
    });
  });
  return markers;
}

export function shiftToOptimizedRoute(
  shift: ScheduleDemoShift,
  driverName: string,
  orders: Map<string, ScheduleDemoOrder>,
): OptimizedRouteUI {
  const stops = shift.stops ?? [];
  const durationMinutes = Math.max(0, Math.round((shift.end_sec - shift.start_sec) / 60));
  const returnsToDepot = isDepotEndpoint(shift);
  const lengthCm = shift.packing?.length_cm ?? 0;
  const widthCm = shift.packing?.width_cm ?? 0;
  const heightCm = shift.packing?.height_cm;
  const baseFuel = shift.cost_breakdown?.base_fuel_cost_vnd ?? 0;
  const loadFuel = shift.cost_breakdown?.load_fuel_surcharge_vnd ?? 0;
  return {
    route_id: shift.id,
    vehicle_id: shift.id,
    plate_number: shift.vehicle_plate ?? shift.id,
    vehicle_length_cm: lengthCm,
    vehicle_width_cm: widthCm,
    ...(heightCm !== undefined ? { vehicle_height_cm: heightCm } : {}),
    driver_id: shift.driver_id,
    driver_name: driverName,
    service_day_index: Math.max(0, dayNumber(shift.start_sec) - 1),
    start_time_sec: shift.start_sec,
    end_time_sec: shift.end_sec,
    total_distance_km: (shift.total_distance_meters ?? 0) / 1000,
    total_duration_minutes: durationMinutes,
    ...(shift.depot_longitude !== undefined && shift.depot_latitude !== undefined
      ? {
          depot: {
            id: `depot-${shift.id}`,
            name: shortLocation(shift.depot_name ?? 'Kho xuất phát'),
            latitude: shift.depot_latitude,
            longitude: shift.depot_longitude,
          },
        }
      : {}),
    ...(shift.end_location
      ? {
          end_location: {
            id: `end-${shift.id}`,
            name: shortLocation(shift.end_location.name),
            latitude: shift.end_location.latitude,
            longitude: shift.end_location.longitude,
          },
        }
      : {}),
    return_travel_time_sec: returnsToDepot ? 1 : 0,
    stops: stops.map((stop, idx) => ({
      sequence: idx + 1,
      stop_type: stop.stop_type,
      location_id: `${stop.order_id}-${idx}`,
      location_name: `${shortLocation(stop.location_name)} (${orders.get(stop.order_id)?.code ?? stop.order_id})`,
      order_id: stop.order_id,
      hub_location_id: stop.transfer_role ? 'transfer-hub' : null,
      latitude: stop.latitude ?? shift.depot_latitude ?? 0,
      longitude: stop.longitude ?? shift.depot_longitude ?? 0,
      arrival_time_sec: stop.at_sec,
      departure_time_sec: stop.finished_sec,
      service_time_sec: Math.max(0, stop.finished_sec - stop.at_sec),
      items_loaded: [],
      items_unloaded: [],
      current_weight_kg: shift.packing?.steps[idx]?.current_weight_kg ?? 0,
    })),
    cost: {
      base_fuel_cost_vnd: baseFuel,
      load_fuel_surcharge_vnd: loadFuel,
      fuel_cost_vnd: baseFuel + loadFuel,
      cargo_holding_cost_vnd: shift.cost_breakdown?.cargo_holding_cost_vnd ?? 0,
      late_delivery_penalty_vnd: shift.cost_breakdown?.late_delivery_penalty_vnd ?? 0,
      cargo_distance_ton_km: 0,
      cargo_time_ton_hours: 0,
      vehicle_fixed_cost_vnd: shift.cost_breakdown?.vehicle_fixed_cost_vnd ?? 0,
      driver_fixed_salary_allocation_vnd: shift.cost_breakdown?.driver_fixed_salary_allocation_vnd ?? 0,
      driver_trip_pay_vnd: shift.cost_breakdown?.driver_trip_pay_vnd ?? 0,
      total_cost_vnd: shift.cost_vnd ?? 0,
      ...(shift.cost_breakdown?.toll_cost_vnd !== undefined ? { toll_cost_vnd: shift.cost_breakdown.toll_cost_vnd } : {}),
      ...(shift.cost_breakdown?.overnight_allowance_vnd !== undefined ? { overnight_allowance_vnd: shift.cost_breakdown.overnight_allowance_vnd } : {}),
      ...(shift.cost_breakdown?.weight_balance_penalty_vnd !== undefined ? { weight_balance_penalty_vnd: shift.cost_breakdown.weight_balance_penalty_vnd } : {}),
      ...(shift.cost_breakdown?.transfer_fee_vnd !== undefined ? { transfer_fee_vnd: shift.cost_breakdown.transfer_fee_vnd } : {}),
      ...(shift.cost_breakdown?.split_fee_vnd !== undefined ? { split_fee_vnd: shift.cost_breakdown.split_fee_vnd } : {}),
    },
    spatial_validation: {
      is_valid: true,
      max_weight_kg: 0,
      max_area_cm2: lengthCm * widthCm,
      step_states: shift.packing?.steps ?? [],
      ...(shift.packing?.max_top_load_percent !== undefined && shift.packing.max_top_load_percent !== null
        ? {
            demo_stacking: {
              max_tiers: 3,
              lift_clearance_cm: 5,
              max_top_load_percent: shift.packing.max_top_load_percent,
            },
          }
        : {}),
    },
  };
}
