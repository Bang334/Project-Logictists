"""Cross-seed CP-SAT route recombination over already-audited 3D worker plans."""

from __future__ import annotations

from collections import defaultdict
import copy
from dataclasses import dataclass
from typing import Callable, Dict, FrozenSet, List, Optional, Sequence, Set, Tuple

from ortools.sat.python import cp_model

from .driver_matcher import DriverMatcher
from .interprovincial import (
    FleetRegionContext,
    build_fleet_region_context,
    is_driver_compatible_with_vehicle,
    is_driver_eligible_for_route_end,
    is_order_compatible_with_vehicle_and_warehouses,
    out_of_region_order_metrics,
)
from .models import (
    materialize_road_matrix,
    DriverOption,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    OptimizedRoute,
    PlanningObjectiveBreakdown,
    can_driver_drive_vehicle,
)
from .planning_objective import (
    apply_planning_objective,
    calendar_salary_for_span,
    has_daily_resource_slots_for_fleet,
    route_operational_late_penalty,
)


def _normalize_recombined_split_routes(routes: Sequence[OptimizedRoute]) -> bool:
    """Ensure split orders recombined across seeds get sequential unique ::split:k IDs."""
    groups_by_source: Dict[str, List[Tuple[int, str]]] = defaultdict(list)
    seen_pairs: Dict[str, Set[Tuple[int, str]]] = defaultdict(set)
    for r_idx, route in enumerate(routes):
        for stop in route.stops:
            if stop.stop_type not in ("PICKUP", "DELIVERY"):
                continue
            raw_oid = stop.allocation_id or stop.order_id or ""
            src_id = (stop.order_id or raw_oid).split("::split:", 1)[0]
            if not src_id:
                continue
            pair = (r_idx, raw_oid or src_id)
            if pair not in seen_pairs[src_id]:
                seen_pairs[src_id].add(pair)
                groups_by_source[src_id].append(pair)

    alloc_map: Dict[Tuple[int, str, str], Optional[str]] = {}
    has_splits = False
    for src_id, pairs in groups_by_source.items():
        if len(pairs) <= 1:
            for r_idx, raw_oid in pairs:
                if "::split:" in raw_oid:
                    alloc_map[(r_idx, src_id, raw_oid)] = None
        else:
            has_splits = True
            for part_idx, (r_idx, raw_oid) in enumerate(pairs, start=1):
                alloc_map[(r_idx, src_id, raw_oid)] = f"{src_id}::split:{part_idx}"

    for r_idx, route in enumerate(routes):
        for stop in route.stops:
            if stop.stop_type not in ("PICKUP", "DELIVERY"):
                continue
            raw_oid = stop.allocation_id or stop.order_id or ""
            src_id = (stop.order_id or raw_oid).split("::split:", 1)[0]
            if not src_id:
                continue
            key = (r_idx, src_id, raw_oid or src_id)
            if key in alloc_map:
                stop.order_id = src_id
                stop.allocation_id = alloc_map[key]
    return has_splits


@dataclass(frozen=True)
class _PoolRouteEntry:
    route: OptimizedRoute
    served_orders: FrozenSet[str]
    day_index: int
    slot_id: str
    physical_vehicle_id: str
    plate_number: str
    start_sec: int
    end_sec: int
    linear_score_vnd: int
    payload_limit_kg: float
    vehicle_type: str
    is_stub: bool = False
    split_items_by_source: Tuple[Tuple[str, FrozenSet[str]], ...] = ()


def _extract_route_coverage(
    route: OptimizedRoute,
    expected_items: Dict[str, Set[str]],
    *,
    allow_unaudited_stub: bool = False,
    allow_split_item_cover: bool = False,
) -> Optional[Tuple[FrozenSet[str], Tuple[Tuple[str, FrozenSet[str]], ...]]]:
    """Return full order IDs and any partial ::split: item slices safely covered by a route."""
    if not route.stops:
        return None
    if not allow_unaudited_stub and not (route.spatial_validation and route.spatial_validation.is_valid):
        return None
    if route.cost is None:
        return None

    picked_by_source: Dict[str, Set[str]] = defaultdict(set)
    delivered_by_source: Dict[str, Set[str]] = defaultdict(set)
    saw_split_by_source: Dict[str, bool] = defaultdict(bool)
    for stop in route.stops:
        raw_oid = stop.allocation_id or stop.order_id
        if not raw_oid or "::transfer:" in raw_oid:
            return None
        if allow_split_item_cover:
            src_id = (stop.order_id or raw_oid).split("::split:", 1)[0]
            if not src_id or src_id not in expected_items:
                return None
            if "::split:" in raw_oid:
                saw_split_by_source[src_id] = True
            key_oid = src_id
        else:
            if raw_oid not in expected_items:
                return None
            key_oid = raw_oid
        if stop.stop_type == "PICKUP":
            if any(item_id in picked_by_source[key_oid] for item_id in stop.items_loaded):
                return None
            picked_by_source[key_oid].update(stop.items_loaded)
        elif stop.stop_type == "DELIVERY":
            if any(item_id in delivered_by_source[key_oid] for item_id in stop.items_unloaded):
                return None
            delivered_by_source[key_oid].update(stop.items_unloaded)

    if not picked_by_source or picked_by_source != delivered_by_source:
        return None
    full_orders: Set[str] = set()
    split_slices: List[Tuple[str, FrozenSet[str]]] = []
    for key_oid, items_set in picked_by_source.items():
        expected = expected_items[key_oid]
        if items_set == expected:
            full_orders.add(key_oid)
        elif allow_split_item_cover and saw_split_by_source.get(key_oid) and items_set and items_set.issubset(expected):
            split_slices.append((key_oid, frozenset(items_set)))
        else:
            return None
    return frozenset(full_orders), tuple(split_slices)


def _validate_and_extract_orders(
    route: OptimizedRoute,
    expected_items: Dict[str, Set[str]],
    *,
    allow_unaudited_stub: bool = False,
) -> Optional[FrozenSet[str]]:
    """Return served allocation IDs only when a route covers complete orders safely."""
    extracted = _extract_route_coverage(
        route,
        expected_items,
        allow_unaudited_stub=allow_unaudited_stub,
        allow_split_item_cover=False,
    )
    return extracted[0] if extracted is not None else None


def route_pool_signature(route: OptimizedRoute) -> Tuple:
    return (
        route.service_day_index,
        route.route_id or route.vehicle_id,
        route.vehicle_id,
        tuple(
            (
                stop.stop_type,
                stop.allocation_id or stop.order_id or "",
                tuple(stop.items_loaded),
                tuple(stop.items_unloaded),
            )
            for stop in route.stops
        ),
    )


_route_pool_signature = route_pool_signature


def _physical_vehicle_overlap_free(
    routes: Sequence[OptimizedRoute],
    min_inter_trip_rest_sec: int = 0,
) -> bool:
    """Verify physical trucks do not run twice in a day, overlap across days, or violate inter-trip rest."""
    intervals_by_vehicle: Dict[str, List[Tuple[int, int, int, str]]] = defaultdict(list)
    rest_gap = max(0, int(min_inter_trip_rest_sec or 0))
    for route in routes:
        phys_id = route.vehicle_id or route.plate_number
        if not phys_id:
            continue
        start_s = int(route.start_time_sec)
        end_s = int(route.end_time_sec)
        day_idx = int(route.service_day_index)
        plate = route.plate_number
        for prev_day, prev_start, prev_end, prev_plate in intervals_by_vehicle[phys_id]:
            if day_idx == prev_day:
                return False
            if start_s < prev_end + rest_gap and prev_start < end_s + rest_gap:
                return False
            if plate and prev_plate and plate == prev_plate and start_s < prev_end + rest_gap and prev_start < end_s + rest_gap:
                return False
        intervals_by_vehicle[phys_id].append((day_idx, start_s, end_s, plate))
    return True


def _build_interchangeable_vehicle_groups(
    request: FleetOptimizationRequest,
) -> Tuple[Dict[str, Tuple], Dict[Tuple, List[int]]]:
    """Group same-day vehicles with identical geometry, cost, shift window, and matrix rows."""
    nv = len(request.vehicles)
    if nv < 2:
        return {}, {}

    dist_m = materialize_road_matrix(request.distance_matrix_meters)
    dur_s = materialize_road_matrix(request.duration_matrix_seconds)

    phys_intervals: Dict[str, List[Tuple[int, int, int]]] = defaultdict(list)
    day_plate_counts: Dict[Tuple[int, str], int] = defaultdict(int)
    day_phys_counts: Dict[Tuple[int, str], int] = defaultdict(int)
    for v in request.vehicles:
        phys_id = v.source_vehicle_id or v.id
        phys_intervals[phys_id].append((v.service_day_index, v.available_start_sec, v.available_end_sec))
        if v.plate_number:
            day_plate_counts[(v.service_day_index, v.plate_number)] += 1
        day_phys_counts[(v.service_day_index, phys_id)] += 1

    rest_policy = getattr(request.policy, "driving_rest_policy", None)
    rest_gap = max(0, int(getattr(rest_policy, "min_inter_trip_rest_sec", 0) or 0))
    cross_day_overlap_phys: Set[str] = set()
    for phys_id, slots in phys_intervals.items():
        if len(slots) <= 1:
            continue
        for i in range(len(slots)):
            d1, s1, e1 = slots[i]
            for j in range(i + 1, len(slots)):
                d2, s2, e2 = slots[j]
                if d1 != d2 and s1 < e2 + rest_gap and s2 < e1 + rest_gap:
                    cross_day_overlap_phys.add(phys_id)
                    break
            if phys_id in cross_day_overlap_phys:
                break

    toll_m = getattr(request, "toll_matrix_vnd", None)
    raw_groups: Dict[Tuple, List[int]] = defaultdict(list)
    for v_idx, v in enumerate(request.vehicles):
        phys_id = v.source_vehicle_id or v.id
        if phys_id in cross_day_overlap_phys:
            continue
        if v.plate_number and day_plate_counts[(v.service_day_index, v.plate_number)] > 1:
            continue
        if day_phys_counts[(v.service_day_index, phys_id)] > 1:
            continue
        profile = (
            v.service_day_index,
            getattr(v, "crew_branch_id", None),
            v.available_start_sec,
            v.available_end_sec,
            float(v.length_cm),
            float(v.width_cm),
            float(v.height_cm),
            float(v.payload_limit_kg),
            v.door_position,
            float(v.door_width_cm) if v.door_width_cm is not None else None,
            v.vehicle_type or "",
            v.model or "",
            v.temperature_mode,
            v.allows_hazmat,
            bool(getattr(v, "has_tail_lift", False)),
            float(getattr(v, "toll_factor", 1.0)),
            int(v.fixed_operating_cost_vnd),
            float(v.fuel_consumption_liters_per_100_km),
            float(v.load_fuel_surcharge_percent_at_full_payload),
            round(float(v.depot.latitude), 6),
            round(float(v.depot.longitude), 6),
            bool(getattr(v, "return_to_depot", True)),
            round(float(v.end_depot.latitude), 6) if v.end_depot is not None else None,
            round(float(v.end_depot.longitude), 6) if v.end_depot is not None else None,
            getattr(v.depot, "province_code", None),
            v.depot.source_location_id or v.depot.id,
            tuple(dist_m[v_idx][nv:]),
            tuple(row[v_idx] for row in dist_m[nv:]),
            tuple(dur_s[v_idx][nv:]),
            tuple(row[v_idx] for row in dur_s[nv:]),
            tuple(toll_m[v_idx][nv:]) if toll_m is not None and len(toll_m) > v_idx else (),
            tuple(row[v_idx] for row in toll_m[nv:]) if toll_m is not None else (),
        )
        raw_groups[profile].append(v_idx)

    group_slots: Dict[Tuple, List[int]] = {
        profile: indices for profile, indices in raw_groups.items() if len(indices) >= 2
    }
    slot_to_group: Dict[str, Tuple] = {
        request.vehicles[v_idx].id: profile
        for profile, indices in group_slots.items()
        for v_idx in indices
    }
    return slot_to_group, group_slots


def _is_entry_flexible_in_group(
    entry: _PoolRouteEntry,
    group_key: Optional[Tuple],
    group_slots: Dict[Tuple, List[int]],
    request: FleetOptimizationRequest,
    order_by_id: dict,
    vehicle_by_id: Dict[str, FleetVehicle],
) -> bool:
    if group_key is None:
        return False
    orig_veh = vehicle_by_id.get(entry.slot_id)
    if orig_veh is None:
        return False
    if entry.start_sec < orig_veh.available_start_sec or entry.end_sec > orig_veh.available_end_sec:
        return False

    group_vehicles = [request.vehicles[idx] for idx in group_slots[group_key]]
    entry_order_ids = (*entry.served_orders, *(src_id for src_id, _ in entry.split_items_by_source))
    for oid in entry_order_ids:
        order = order_by_id.get(oid) or order_by_id.get(oid.split("::split:", 1)[0])
        if order is None:
            return False
        if not all(
            is_order_compatible_with_vehicle_and_warehouses(order, v)
            for v in group_vehicles
        ):
            return False
    return True


def _materialize_selected_routes(
    selected_entries: Sequence[_PoolRouteEntry],
    entry_groups: Sequence[Optional[Tuple]],
    entry_flexible: Sequence[bool],
    group_slots: Dict[Tuple, List[int]],
    request: FleetOptimizationRequest,
    vehicle_by_id: Dict[str, FleetVehicle],
) -> Optional[List[OptimizedRoute]]:
    """Assign pinned routes to exact slots and map flexible routes onto free identical slots."""
    used_slots: Set[str] = set()
    used_day_plates: Set[Tuple[int, str]] = set()
    used_day_phys: Set[Tuple[int, str]] = set()
    intervals_by_phys: Dict[str, List[Tuple[int, int]]] = defaultdict(list)
    rest_policy = getattr(request.policy, "driving_rest_policy", None)
    rest_gap = max(0, int(getattr(rest_policy, "min_inter_trip_rest_sec", 0) or 0))
    materialized: List[Optional[OptimizedRoute]] = [None] * len(selected_entries)

    def _claim(slot_id: str, day_idx: int, plate: str, phys_id: str, start_s: int, end_s: int) -> bool:
        if slot_id in used_slots:
            return False
        if plate and (day_idx, plate) in used_day_plates:
            return False
        if phys_id and (day_idx, phys_id) in used_day_phys:
            return False
        if phys_id:
            for prev_start, prev_end in intervals_by_phys[phys_id]:
                if start_s < prev_end + rest_gap and prev_start < end_s + rest_gap:
                    return False
        used_slots.add(slot_id)
        if plate:
            used_day_plates.add((day_idx, plate))
        if phys_id:
            used_day_phys.add((day_idx, phys_id))
            intervals_by_phys[phys_id].append((start_s, end_s))
        return True

    # 1. Place all pinned routes on their original vehicle slots first.
    flexible_indices: List[int] = []
    for pos, entry in enumerate(selected_entries):
        if not entry_flexible[pos]:
            if not _claim(
                entry.slot_id,
                entry.day_index,
                entry.plate_number,
                entry.physical_vehicle_id,
                entry.start_sec,
                entry.end_sec,
            ):
                return None
            materialized[pos] = copy.deepcopy(entry.route)
        else:
            flexible_indices.append(pos)

    # 2. Keep original slots for flexible routes when available; reassign collisions within group.
    deferred_indices: List[int] = []
    for pos in flexible_indices:
        entry = selected_entries[pos]
        if _claim(
            entry.slot_id,
            entry.day_index,
            entry.plate_number,
            entry.physical_vehicle_id,
            entry.start_sec,
            entry.end_sec,
        ):
            materialized[pos] = copy.deepcopy(entry.route)
        else:
            deferred_indices.append(pos)

    for pos in deferred_indices:
        entry = selected_entries[pos]
        group_key = entry_groups[pos]
        if group_key is None:
            return None
        orig_veh = vehicle_by_id.get(entry.slot_id)
        assigned_route: Optional[OptimizedRoute] = None
        for v_idx in group_slots[group_key]:
            cand_veh = request.vehicles[v_idx]
            cand_phys = cand_veh.source_vehicle_id or cand_veh.id
            if not _claim(
                cand_veh.id,
                cand_veh.service_day_index,
                cand_veh.plate_number,
                cand_phys,
                entry.start_sec,
                entry.end_sec,
            ):
                continue
            cloned = copy.deepcopy(entry.route)
            cloned.route_id = cand_veh.id
            cloned.vehicle_id = cand_phys
            cloned.plate_number = cand_veh.plate_number
            if cloned.depot is not None:
                cloned.depot = cand_veh.depot.model_copy()
            if cloned.end_location is not None:
                if cand_veh.end_depot is not None:
                    cloned.end_location = cand_veh.end_depot.model_copy()
                elif (
                    (orig_veh is not None and cloned.end_location.id == orig_veh.depot.id)
                    or cloned.end_location.id == entry.slot_id
                ):
                    cloned.end_location = cand_veh.depot.model_copy()
            assigned_route = cloned
            break
        if assigned_route is None:
            return None
        materialized[pos] = assigned_route

    return [r for r in materialized if r is not None]


def _eligible_driver_overlap_free(
    request: FleetOptimizationRequest,
    routes: Sequence[OptimizedRoute],
) -> bool:
    """Verify physical drivers do not overlap across day boundaries."""
    driver_by_id: Dict[str, DriverOption] = {d.id: d for d in request.drivers}
    intervals_by_driver: Dict[str, List[Tuple[int, int]]] = defaultdict(list)
    rest_policy = getattr(request.policy, "driving_rest_policy", None)
    rest_gap = max(0, int(getattr(rest_policy, "min_inter_trip_rest_sec", 0) or 0))
    for route in routes:
        if not route.driver_id:
            continue
        drv = driver_by_id.get(route.driver_id)
        phys_id = (drv.source_driver_id or drv.id) if drv is not None else route.driver_id
        start_s = int(route.start_time_sec)
        end_s = int(route.end_time_sec)
        for prev_start, prev_end in intervals_by_driver[phys_id]:
            if start_s < prev_end + rest_gap and prev_start < end_s + rest_gap:
                return False
        intervals_by_driver[phys_id].append((start_s, end_s))
    return True


def _stop_order_signature(route: OptimizedRoute) -> Tuple:
    return tuple(
        (
            stop.stop_type,
            stop.allocation_id or stop.order_id or "",
            tuple(stop.items_loaded),
            tuple(stop.items_unloaded),
        )
        for stop in route.stops
    )


def _route_box_geometry(
    entry: _PoolRouteEntry,
    vehicle_by_id: Dict[str, FleetVehicle],
) -> Tuple:
    veh = vehicle_by_id.get(entry.slot_id)
    if veh is None:
        return (
            float(entry.route.vehicle_length_cm),
            float(entry.route.vehicle_width_cm),
            float(entry.route.vehicle_height_cm),
            float(entry.payload_limit_kg),
            "REAR",
            None,
        )
    return (
        float(veh.length_cm),
        float(veh.width_cm),
        float(veh.height_cm),
        float(veh.payload_limit_kg),
        veh.door_position,
        float(veh.door_width_cm) if veh.door_width_cm is not None else None,
    )


def _ingest_pool_route(
    route: OptimizedRoute,
    *,
    expected_items: Dict[str, Set[str]],
    vehicle_by_id: Dict[str, FleetVehicle],
    order_by_id: dict,
    request: FleetOptimizationRequest,
    has_daily_resource_slots: bool,
    drivers_by_day: Optional[Dict[int, List[DriverOption]]] = None,
    pool_by_sig: Dict[Tuple, _PoolRouteEntry],
    allow_unaudited_stub: bool = False,
    allow_split_item_cover: bool = False,
    region_ctx: Optional[FleetRegionContext] = None,
    v_idx_by_slot: Optional[Dict[str, int]] = None,
) -> None:
    coverage = _extract_route_coverage(
        route,
        expected_items,
        allow_unaudited_stub=allow_unaudited_stub,
        allow_split_item_cover=allow_split_item_cover,
    )
    if coverage is None:
        return
    served, split_slices = coverage

    slot_id = route.route_id or route.vehicle_id
    veh = vehicle_by_id.get(slot_id)
    phys_veh_id = route.vehicle_id or (veh.source_vehicle_id or veh.id if veh else slot_id)
    plate = route.plate_number or (veh.plate_number if veh else phys_veh_id)
    payload_limit_kg = float(veh.payload_limit_kg) if veh else 0.0
    vehicle_type = (veh.vehicle_type or veh.model or "") if veh else ""

    op_cost = int(route.cost.total_cost_vnd) if route.cost else 0
    split_fee = (
        int(getattr(route.cost, "split_fee_vnd", 0) or 0)
        if allow_split_item_cover and route.cost is not None
        else 0
    )
    active_sal = int(route.cost.driver_fixed_salary_allocation_vnd) if route.cost else 0
    trip_pay = int(route.cost.driver_trip_pay_vnd) if route.cost else 0
    est_trip_pay = trip_pay
    if drivers_by_day is not None and route.cost is not None:
        eligible_drivers = [
            drv
            for drv in drivers_by_day.get(int(route.service_day_index), [])
            if (
                is_driver_compatible_with_vehicle(drv, veh)
                if veh is not None
                else can_driver_drive_vehicle(drv.license_class, payload_limit_kg, vehicle_type)
            )
            and is_driver_eligible_for_route_end(drv, int(getattr(route, "end_time_sec", 0) or 0))
        ]
        if eligible_drivers:
            est_trip_pay = min(
                int(drv.trip_base_pay_vnd + round(float(route.total_distance_km) * float(drv.per_km_pay_vnd)))
                for drv in eligible_drivers
            )
    late_pen = route_operational_late_penalty(request, route.stops, order_by_id=order_by_id)
    out_region_guidance = 0
    if region_ctx is not None and v_idx_by_slot is not None and slot_id in v_idx_by_slot:
        _, out_region_guidance = out_of_region_order_metrics(
            region_ctx,
            [(v_idx_by_slot[slot_id], route.stops)],
            order_by_id,
            int(getattr(request.policy, "out_of_region_order_penalty_vnd", 250_000) or 0),
        )
    linear_score = max(
        0,
        op_cost - split_fee - (active_sal if has_daily_resource_slots else 0) - trip_pay + est_trip_pay + late_pen + out_region_guidance,
    )
    is_stub = not bool(route.spatial_validation and route.spatial_validation.is_valid)

    entry = _PoolRouteEntry(
        route=route,
        served_orders=served,
        day_index=int(route.service_day_index),
        slot_id=slot_id,
        physical_vehicle_id=phys_veh_id,
        plate_number=plate,
        start_sec=int(route.start_time_sec),
        end_sec=int(route.end_time_sec),
        linear_score_vnd=linear_score,
        payload_limit_kg=payload_limit_kg,
        vehicle_type=vehicle_type,
        is_stub=is_stub,
        split_items_by_source=split_slices,
    )
    sig = _route_pool_signature(route)
    existing = pool_by_sig.get(sig)
    if (
        existing is None
        or entry.linear_score_vnd < existing.linear_score_vnd
        or (
            entry.linear_score_vnd == existing.linear_score_vnd
            and existing.is_stub
            and not entry.is_stub
        )
    ):
        pool_by_sig[sig] = entry


def solve_cross_seed_set_partitioning(
    request: FleetOptimizationRequest,
    complete_plans: Sequence[FleetOptimizationResponse],
    expected_items: Dict[str, Set[str]],
    *,
    compare_horizons: bool,
    extra_routes: Sequence[OptimizedRoute] = (),
    alns_pool_stubs: Sequence[OptimizedRoute] = (),
    route_auditor: Optional[Callable[[OptimizedRoute], Optional[OptimizedRoute]]] = None,
    allow_vehicle_profile_reassignment: bool = True,
    allow_split_item_cover: bool = False,
    time_limit_sec: float = 1.5,
    max_audit_retries: int = 3,
) -> Optional[Tuple[FleetOptimizationResponse, PlanningObjectiveBreakdown]]:
    """Combine routes across seeds using CP-SAT, auditing any selected pool stubs on demand."""
    use_stubs = bool(alns_pool_stubs and route_auditor is not None)
    if not complete_plans or (len(complete_plans) < 2 and not extra_routes and not use_stubs):
        return None
    if not expected_items or not request.drivers:
        return None

    import time

    started_at = time.perf_counter()
    deadline = started_at + max(0.3, float(time_limit_sec))

    vehicle_by_id: Dict[str, FleetVehicle] = {v.id: v for v in request.vehicles}
    order_by_id = {o.id: o for o in request.orders}
    all_order_ids = set(expected_items.keys())
    # Rolling dispatch schedules only departure-day vehicles, while team payroll uses
    # the full multi-day rolling benchmark roster just like apply_planning_objective.
    is_rolling = request.rolling_next_dispatch_sec is not None
    payroll_vehicles = (request.rolling_benchmark_vehicles or request.vehicles) if is_rolling else request.vehicles
    payroll_drivers = (request.rolling_benchmark_drivers or request.drivers) if is_rolling else request.drivers
    has_daily_resource_slots = has_daily_resource_slots_for_fleet(
        payroll_vehicles,
        payroll_drivers,
        getattr(request, "calendar_work_minutes_by_day", None),
    )

    drivers_by_day: Dict[int, List[DriverOption]] = defaultdict(list)
    for driver in request.drivers:
        drivers_by_day[driver.service_day_index].append(driver)

    region_ctx = build_fleet_region_context(request.vehicles, drivers=request.drivers)
    v_idx_by_slot: Dict[str, int] = {v.id: idx for idx, v in enumerate(request.vehicles)}

    pool_by_sig: Dict[Tuple, _PoolRouteEntry] = {}
    for plan in complete_plans:
        for route in plan.routes:
            _ingest_pool_route(
                route,
                expected_items=expected_items,
                vehicle_by_id=vehicle_by_id,
                order_by_id=order_by_id,
                request=request,
                has_daily_resource_slots=has_daily_resource_slots,
                drivers_by_day=drivers_by_day,
                pool_by_sig=pool_by_sig,
                allow_split_item_cover=allow_split_item_cover,
                region_ctx=region_ctx,
                v_idx_by_slot=v_idx_by_slot,
            )
    for route in extra_routes:
        _ingest_pool_route(
            route,
            expected_items=expected_items,
            vehicle_by_id=vehicle_by_id,
            order_by_id=order_by_id,
            request=request,
            has_daily_resource_slots=has_daily_resource_slots,
            drivers_by_day=drivers_by_day,
            pool_by_sig=pool_by_sig,
            allow_split_item_cover=allow_split_item_cover,
            region_ctx=region_ctx,
            v_idx_by_slot=v_idx_by_slot,
        )
    if use_stubs:
        for route in alns_pool_stubs:
            _ingest_pool_route(
                route,
                expected_items=expected_items,
                vehicle_by_id=vehicle_by_id,
                order_by_id=order_by_id,
                request=request,
                has_daily_resource_slots=has_daily_resource_slots,
                drivers_by_day=drivers_by_day,
                pool_by_sig=pool_by_sig,
                allow_unaudited_stub=True,
                allow_split_item_cover=allow_split_item_cover,
                region_ctx=region_ctx,
                v_idx_by_slot=v_idx_by_slot,
            )

    pool_entries: List[_PoolRouteEntry] = list(pool_by_sig.values())

    if len(pool_entries) <= 1:
        return None

    routes_by_order: Dict[str, List[int]] = {oid: [] for oid in all_order_ids}
    split_item_routes: Dict[Tuple[str, str], List[int]] = defaultdict(list)
    split_touching_routes: Dict[str, List[int]] = defaultdict(list)
    split_sources: Set[str] = set()
    for idx, entry in enumerate(pool_entries):
        for oid in entry.served_orders:
            routes_by_order[oid].append(idx)
            split_touching_routes[oid].append(idx)
            for item_id in expected_items.get(oid, ()):
                split_item_routes[(oid, item_id)].append(idx)
        for src_id, item_ids in entry.split_items_by_source:
            split_sources.add(src_id)
            split_touching_routes[src_id].append(idx)
            for item_id in item_ids:
                split_item_routes[(src_id, item_id)].append(idx)

    model = cp_model.CpModel()
    x = [model.NewBoolVar(f"x_{i}") for i in range(len(pool_entries))]

    for oid in all_order_ids:
        if oid in split_sources:
            for item_id in expected_items[oid]:
                item_indices = split_item_routes.get((oid, item_id), ())
                if not item_indices:
                    return None
                model.Add(sum(x[i] for i in item_indices) == 1)
        else:
            indices = routes_by_order[oid]
            if not indices:
                return None
            model.Add(sum(x[i] for i in indices) == 1)

    if allow_vehicle_profile_reassignment:
        slot_to_group, group_slots = _build_interchangeable_vehicle_groups(request)
    else:
        slot_to_group, group_slots = {}, {}
    entry_groups: List[Optional[Tuple]] = []
    entry_flexible: List[bool] = []
    for entry in pool_entries:
        g_key = slot_to_group.get(entry.slot_id)
        entry_groups.append(g_key)
        entry_flexible.append(
            _is_entry_flexible_in_group(
                entry, g_key, group_slots, request, order_by_id, vehicle_by_id,
            )
        )

    by_slot: Dict[str, List[int]] = defaultdict(list)
    by_day_plate: Dict[Tuple[int, str], List[int]] = defaultdict(list)
    by_day_phys_veh: Dict[Tuple[int, str], List[int]] = defaultdict(list)
    by_phys_veh: Dict[str, List[int]] = defaultdict(list)
    by_profile_group: Dict[Tuple, List[int]] = defaultdict(list)
    by_day: Dict[int, List[int]] = defaultdict(list)

    for idx, entry in enumerate(pool_entries):
        g_key = entry_groups[idx]
        if g_key is not None:
            by_profile_group[g_key].append(idx)
        if not entry_flexible[idx]:
            by_slot[entry.slot_id].append(idx)
            by_day_plate[(entry.day_index, entry.plate_number)].append(idx)
            by_day_phys_veh[(entry.day_index, entry.physical_vehicle_id)].append(idx)
            by_phys_veh[entry.physical_vehicle_id].append(idx)
        by_day[entry.day_index].append(idx)

    for group in (*by_slot.values(), *by_day_plate.values(), *by_day_phys_veh.values()):
        if len(group) > 1:
            model.Add(sum(x[i] for i in group) <= 1)

    for g_key, group_indices in by_profile_group.items():
        cap = len(group_slots[g_key])
        if len(group_indices) > cap:
            model.Add(sum(x[i] for i in group_indices) <= cap)

    # Prevent cross-day physical truck schedule overlaps (e.g. overnight routes).
    for indices in by_phys_veh.values():
        if len(indices) <= 1:
            continue
        for pos_a in range(len(indices)):
            i = indices[pos_a]
            ei = pool_entries[i]
            for pos_b in range(pos_a + 1, len(indices)):
                j = indices[pos_b]
                ej = pool_entries[j]
                if ei.day_index != ej.day_index and ei.start_sec < ej.end_sec and ej.start_sec < ei.end_sec:
                    model.Add(x[i] + x[j] <= 1)

    max_routes_per_day = request.policy.max_routes_per_day
    for day, indices in by_day.items():
        day_drivers = drivers_by_day.get(day, [])
        day_limit = len(day_drivers)
        if max_routes_per_day is not None:
            day_limit = min(day_limit, max_routes_per_day)
        model.Add(sum(x[i] for i in indices) <= day_limit)
        if day_limit == 0:
            continue
        # Enforce Hall license-tier capacity across cumulative eligible driver subsets on that day.
        route_driver_masks = {
            i: frozenset(
                d_idx
                for d_idx, drv in enumerate(day_drivers)
                if (
                    is_driver_compatible_with_vehicle(
                        drv, vehicle_by_id[pool_entries[i].slot_id]
                    )
                    if pool_entries[i].slot_id in vehicle_by_id
                    else can_driver_drive_vehicle(
                        drv.license_class,
                        pool_entries[i].payload_limit_kg,
                        pool_entries[i].vehicle_type,
                    )
                )
                and is_driver_eligible_for_route_end(drv, pool_entries[i].end_sec)
            )
            for i in indices
        }
        for allowed_mask in set(route_driver_masks.values()):
            constrained_routes = [i for i in indices if route_driver_masks[i].issubset(allowed_mask)]
            if len(allowed_mask) < len(constrained_routes):
                model.Add(sum(x[i] for i in constrained_routes) <= len(allowed_mask))

    max_span = max(
        (
            max(entry.day_index, max(0, entry.end_sec - 1) // 86_400) + 1
            for entry in pool_entries
        ),
        default=1,
    )
    span_ge: Dict[int, cp_model.IntVar] = {}
    if has_daily_resource_slots and max_span >= 2:
        for s in range(2, max_span + 1):
            span_ge[s] = model.NewBoolVar(f"span_ge_{s}")
            if s > 2:
                model.Add(span_ge[s - 1] >= span_ge[s])
        for idx, entry in enumerate(pool_entries):
            req_span = max(entry.day_index, max(0, entry.end_sec - 1) // 86_400) + 1
            if req_span >= 2:
                model.Add(span_ge[req_span] >= x[idx])

    linear_terms = [entry.linear_score_vnd * x[idx] for idx, entry in enumerate(pool_entries)]
    split_fee_terms = []
    split_fee_unit = int(getattr(request.policy, "order_split_fee_vnd", 50_000) or 0) if allow_split_item_cover else 0
    if split_fee_unit > 0 and split_sources:
        for src_id in sorted(split_sources):
            touching = split_touching_routes.get(src_id, ())
            if len(touching) >= 2:
                extra_parts = model.NewIntVar(0, len(touching) - 1, f"split_extra_{src_id}")
                model.Add(extra_parts >= sum(x[i] for i in touching) - 1)
                split_fee_terms.append(split_fee_unit * extra_parts)
    calendar_terms = []
    if has_daily_resource_slots and max_span >= 2:
        for s in range(2, max_span + 1):
            delta = max(0, calendar_salary_for_span(request, s) - calendar_salary_for_span(request, s - 1))
            if delta:
                calendar_terms.append(delta * span_ge[s])

    score_upper_bound = (
        sum(entry.linear_score_vnd for entry in pool_entries)
        + (calendar_salary_for_span(request, max_span) if has_daily_resource_slots else 0)
        + split_fee_unit * sum(max(0, len(split_touching_routes.get(s, ())) - 1) for s in split_sources)
    )
    route_tie_scale = len(pool_entries) + 1
    if score_upper_bound * route_tie_scale < 10**15:
        model.Minimize(
            route_tie_scale * (sum(linear_terms) + sum(calendar_terms) + sum(split_fee_terms)) + sum(x)
        )
    else:
        model.Minimize(sum(linear_terms) + sum(calendar_terms) + sum(split_fee_terms) + sum(x))

    solver = cp_model.CpSolver()
    solver.parameters.num_workers = 1

    max_attempts = max(1, int(max_audit_retries)) if use_stubs else 1
    attempt = 0
    audited_stub_cache: Dict[Tuple, Optional[OptimizedRoute]] = {}

    while attempt < max_attempts:
        rem_time = deadline - time.perf_counter()
        if attempt > 0 and rem_time < 0.15:
            return None
        attempt += 1
        solver.parameters.max_time_in_seconds = max(
            0.2, min(2.5 if compare_horizons else 1.5, rem_time)
        )
        status = solver.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return None

        selected_pos = [
            idx for idx in range(len(pool_entries)) if solver.Value(x[idx]) == 1
        ]
        if not selected_pos:
            return None

        selected_routes = _materialize_selected_routes(
            [pool_entries[idx] for idx in selected_pos],
            [entry_groups[idx] for idx in selected_pos],
            [entry_flexible[idx] for idx in selected_pos],
            group_slots,
            request,
            vehicle_by_id,
        )
        if not selected_routes or not _physical_vehicle_overlap_free(selected_routes):
            model.Add(sum(x[idx] for idx in selected_pos) <= len(selected_pos) - 1)
            continue

        used_stub_count = 0
        failed_audit = False
        if route_auditor is not None:
            for pos_in_sel, entry_idx in enumerate(selected_pos):
                entry = pool_entries[entry_idx]
                if not entry.is_stub:
                    continue
                if time.perf_counter() >= deadline:
                    return None
                cand_route = selected_routes[pos_in_sel]
                geom_key = _route_box_geometry(entry, vehicle_by_id)
                seq_key = _stop_order_signature(cand_route)
                cache_key = (cand_route.route_id or cand_route.vehicle_id, geom_key, seq_key)
                if cache_key in audited_stub_cache:
                    audited_route = copy.deepcopy(audited_stub_cache[cache_key])
                else:
                    audited_route = route_auditor(cand_route)
                    audited_stub_cache[cache_key] = (
                        copy.deepcopy(audited_route) if audited_route is not None else None
                    )
                if (
                    audited_route is None
                    or audited_route.spatial_validation is None
                    or not audited_route.spatial_validation.is_valid
                ):
                    for j, other in enumerate(pool_entries):
                        if (
                            other.is_stub
                            and _route_box_geometry(other, vehicle_by_id) == geom_key
                            and _stop_order_signature(other.route) == seq_key
                        ):
                            model.Add(x[j] == 0)
                    failed_audit = True
                else:
                    selected_routes[pos_in_sel] = audited_route
                    used_stub_count += 1
        if failed_audit:
            continue

        if any(r.spatial_validation is None or not r.spatial_validation.is_valid for r in selected_routes):
            return None

        if not _physical_vehicle_overlap_free(
            selected_routes,
            min_inter_trip_rest_sec=max(
                0,
                int(
                    getattr(
                        getattr(request.policy, "driving_rest_policy", None),
                        "min_inter_trip_rest_sec",
                        0,
                    )
                    or 0
                ),
            ),
        ):
            model.Add(sum(x[idx] for idx in selected_pos) <= len(selected_pos) - 1)
            continue

        selected_routes.sort(
            key=lambda r: (r.service_day_index, r.start_time_sec, r.route_id or r.vehicle_id)
        )
        try:
            DriverMatcher(request).assign_drivers_to_routes(selected_routes)
        except ValueError:
            model.Add(sum(x[idx] for idx in selected_pos) <= len(selected_pos) - 1)
            continue

        if not _eligible_driver_overlap_free(request, selected_routes):
            model.Add(sum(x[idx] for idx in selected_pos) <= len(selected_pos) - 1)
            continue

        total_distance_km = round(sum(r.total_distance_km for r in selected_routes), 2)
        total_duration_minutes = round(sum(r.total_duration_minutes for r in selected_routes), 2)
        total_cost_vnd = sum(r.cost.total_cost_vnd for r in selected_routes if r.cost is not None)
        if allow_split_item_cover:
            _normalize_recombined_split_routes(selected_routes)

        diag_msg = (
            f"Cross-seed CP-SAT (ALNS route pool): đã tổ hợp và kiểm chứng 3D {used_stub_count} tuyến từ bể tuyến đa seed."
            if used_stub_count > 0
            else "Cross-seed CP-SAT: đã tổ hợp các tuyến đã kiểm chứng 3D từ nhiều seed song song."
        )
        combined = FleetOptimizationResponse(
            job_id=request.job_id,
            status="SUCCESS",
            total_distance_km=total_distance_km,
            total_duration_minutes=total_duration_minutes,
            total_cost_vnd=total_cost_vnd,
            routes=selected_routes,
            unassigned_orders=[],
            diagnostics=[diag_msg],
        )
        objective_request = request
        if allow_split_item_cover and any(
            "::split:" in (stop.allocation_id or "") for r in selected_routes for stop in r.stops
        ):
            from .residual_order_split import build_expanded_request_for_plan

            objective_request = build_expanded_request_for_plan(request, combined)
        breakdown = apply_planning_objective(objective_request, combined)
        return combined, breakdown

    return None
