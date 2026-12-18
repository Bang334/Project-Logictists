"""Corridor-clustered fleet sharding and spillover consolidation for large fleets.

Decomposes large multi-hundred-vehicle / multi-thousand-order optimization snapshots
into disjoint regional corridor shards (keeping split-order groups, outbound + return
backhaul lanes, and all service-day slots of each physical vehicle/driver atomic),
solves shards in parallel within the caller's wall-clock ceiling, runs a bounded
spillover pass on remaining capacity, and re-audits the merged global plans.
"""

from __future__ import annotations

from collections import Counter, defaultdict
import concurrent.futures
from dataclasses import dataclass
import math
import os
import time
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .interprovincial import (
    build_vehicle_end_node_indices,
    is_driver_compatible_with_vehicle,
    is_item_hazmat,
    is_order_compatible_with_vehicle_and_warehouses,
    location_identity,
    resolve_rest_policy_limits,
    vehicle_allows_hazmat,
)
from .models import (
    DriverOption,
    FleetOptimizationBatchResponse,
    FleetOptimizationCandidate,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    OptimizedRoute,
    OrderPair,
    UnassignedOrder,
    materialize_road_matrix,
)
from .planning_objective import apply_planning_objective
from .residual_order_split import (
    assign_residual_orders_dynamically,
    build_expanded_request_for_plan,
)
from .demo_workload import annotate_batch_candidates, keep_balanced_demo_plan
from .rolling_candidate_selector import DEFAULT_HUB_RADIUS_SEC, group_locations_into_hubs
from .search_policy import derive_search_seconds_from_ceiling, effective_safety_limit_seconds
from .search_strategies import DEFAULT_SEARCH_STRATEGY, SearchStrategy

TARGET_SHARD_ORDERS = 180
TARGET_SHARD_PACKAGES = 1_800
MIN_CREWS_PER_SHARD = 6
MAX_CORRIDOR_SHARDS = 16
SHARD_TRIGGER_CREWS = 55
SHARD_TRIGGER_ORDERS_WITH_LARGE_FLEET = 320
SHARD_TRIGGER_PACKAGES_WITH_LARGE_FLEET = 2_600
HARD_SINGLE_SHARD_ORDERS = 500
HARD_SINGLE_SHARD_PACKAGES = 4_000
MAX_SPILLOVER_ORDERS = 240


@dataclass(frozen=True)
class _OrderUnit:
    source_key: str
    order_indices: Tuple[int, ...]
    pickup_hub: str
    delivery_hub: str
    pickup_node: int
    pickup_lat: float
    pickup_lon: float
    package_count: int
    total_weight_kg: float
    ordered_at_sec: int
    is_required: bool
    needs_hazmat: bool
    needs_lift: bool
    required_temperatures: Tuple[str, ...]
    direct_duration_sec: float


def _interleave_bidirectional_units(
    dir_a: Sequence[_OrderUnit],
    dir_b: Sequence[_OrderUnit],
) -> List[_OrderUnit]:
    """Proportionally interleave outbound & return orders so every chunk keeps balanced backhauls."""
    if not dir_a:
        return list(dir_b)
    if not dir_b:
        return list(dir_a)
    n_a, n_b = len(dir_a), len(dir_b)
    i_a = 0
    i_b = 0
    merged: List[_OrderUnit] = []
    while i_a < n_a or i_b < n_b:
        if i_a >= n_a:
            merged.append(dir_b[i_b])
            i_b += 1
        elif i_b >= n_b:
            merged.append(dir_a[i_a])
            i_a += 1
        elif (i_a + 0.5) / n_a <= (i_b + 0.5) / n_b:
            merged.append(dir_a[i_a])
            i_a += 1
        else:
            merged.append(dir_b[i_b])
            i_b += 1
    return merged


def _physical_vehicle_id(vehicle: FleetVehicle) -> str:
    return vehicle.source_vehicle_id or vehicle.id


def _physical_driver_id(driver: DriverOption) -> str:
    return driver.source_driver_id or driver.id


def _order_group_key(order: OrderPair) -> str:
    return order.source_order_id or order.split_group_id or order.id


def should_shard_fleet_request(request: FleetOptimizationRequest) -> bool:
    """Return True when fleet & demand exceed single-shard solver sweet spot."""
    phys_vehicles = {_physical_vehicle_id(v) for v in request.vehicles}
    phys_drivers = {_physical_driver_id(d) for d in request.drivers}
    usable_crews = min(len(phys_vehicles), len(phys_drivers))
    order_groups = {_order_group_key(o) for o in request.orders}
    group_count = len(order_groups)
    if usable_crews < 12 or group_count < 40:
        return False
    total_packages = sum(len(o.items) for o in request.orders)
    if usable_crews > SHARD_TRIGGER_CREWS and (
        group_count > SHARD_TRIGGER_ORDERS_WITH_LARGE_FLEET
        or total_packages > SHARD_TRIGGER_PACKAGES_WITH_LARGE_FLEET
    ):
        return True
    return group_count > HARD_SINGLE_SHARD_ORDERS or total_packages > HARD_SINGLE_SHARD_PACKAGES


def slice_fleet_subrequest(
    request: FleetOptimizationRequest,
    retained_vehicle_indices: Sequence[int],
    retained_driver_indices: Sequence[int],
    retained_order_indices: Sequence[int],
    *,
    job_id: str,
    max_time_seconds: int,
    search_time_seconds: Optional[int],
    rolling_next_dispatch_sec: Optional[int],
    max_routes_per_day_override: Optional[int] = None,
) -> Optional[FleetOptimizationRequest]:
    """Build a valid self-contained FleetOptimizationRequest for a subset of resources & orders."""
    if not retained_vehicle_indices or not retained_driver_indices or not retained_order_indices:
        return None
    veh_idx_list = sorted(set(retained_vehicle_indices))
    drv_idx_list = sorted(set(retained_driver_indices))
    ord_idx_list = sorted(set(retained_order_indices))

    retained_vehicles = [request.vehicles[i] for i in veh_idx_list]
    retained_days = {v.service_day_index for v in retained_vehicles}
    retained_drivers = [
        request.drivers[i]
        for i in drv_idx_list
        if request.drivers[i].service_day_index in retained_days
    ]
    if not retained_drivers:
        return None
    retained_orders = [request.orders[i] for i in ord_idx_list]

    old_nv = len(request.vehicles)
    retained_nodes: List[int] = list(veh_idx_list)
    for o_idx in ord_idx_list:
        retained_nodes.append(old_nv + 2 * o_idx)
        retained_nodes.append(old_nv + 2 * o_idx + 1)

    new_base = len(retained_nodes)
    new_end_indices = build_vehicle_end_node_indices(retained_vehicles, retained_orders)
    old_end_indices = build_vehicle_end_node_indices(request.vehicles, request.orders)
    old_matrix_len = len(request.distance_matrix_meters)
    end_nodes: Dict[int, int] = {}
    for new_idx, (old_idx, vehicle) in enumerate(zip(veh_idx_list, retained_vehicles)):
        if vehicle.end_depot is None:
            continue
        new_end = new_end_indices[new_idx]
        if new_end is not None and new_end >= new_base:
            old_end = old_end_indices[old_idx]
            if old_end is None or old_end >= old_matrix_len:
                return None
            end_nodes.setdefault(new_end, old_end)
    retained_nodes.extend(end_nodes[idx] for idx in sorted(end_nodes))

    present_sources = {o.source_order_id or o.id for o in retained_orders}
    shard_required = [
        req_id for req_id in request.rolling_required_order_ids if req_id in present_sources
    ]
    policy = request.policy
    if max_routes_per_day_override is not None and policy.max_routes_per_day is not None:
        policy = policy.model_copy(update={"max_routes_per_day": max(1, max_routes_per_day_override)})

    safe_max_time = max(1, int(max_time_seconds)) if max_time_seconds is not None else None
    safe_search_time = (
        min(safe_max_time, max(1, int(search_time_seconds)))
        if (search_time_seconds is not None and safe_max_time is not None)
        else (max(1, int(search_time_seconds)) if search_time_seconds is not None else None)
    )
    return FleetOptimizationRequest.model_validate({
        "job_id": job_id,
        "vehicles": retained_vehicles,
        "drivers": retained_drivers,
        "orders": retained_orders,
        "demo_stacking": request.demo_stacking,
        "policy": policy,
        "max_time_seconds": safe_max_time,
        "search_time_seconds": safe_search_time,
        "rolling_next_dispatch_sec": rolling_next_dispatch_sec,
        "rolling_required_order_ids": shard_required,
        "early_stop_patience": request.early_stop_patience,
        "hybrid_seed_count": 1,
        "calendar_work_minutes_by_day": request.calendar_work_minutes_by_day,
        **request.matrix_payload_for_nodes(retained_nodes),
    })


def partition_fleet_into_corridor_shards(
    request: FleetOptimizationRequest,
    *,
    per_shard_max_time: int,
    per_shard_search_time: Optional[int],
) -> List[FleetOptimizationRequest]:
    """Partition orders, physical vehicles, and physical drivers into balanced corridor shards."""
    durations = materialize_road_matrix(request.duration_matrix_seconds)
    nv = len(request.vehicles)
    loc_rep_node: Dict[str, int] = {}
    loc_weights: Counter[str] = Counter()
    for v_idx, vehicle in enumerate(request.vehicles):
        d_key = location_identity(vehicle.depot)
        loc_rep_node.setdefault(d_key, v_idx)
        loc_weights[d_key] += 3
    for o_idx, order in enumerate(request.orders):
        p_node = nv + 2 * o_idx
        p_key = location_identity(order.pickup_location)
        d_key = location_identity(order.delivery_location)
        loc_rep_node.setdefault(p_key, p_node)
        loc_rep_node.setdefault(d_key, p_node + 1)
        loc_weights[p_key] += 2
        loc_weights[d_key] += 1

    hub_of = group_locations_into_hubs(
        loc_rep_node,
        durations,
        DEFAULT_HUB_RADIUS_SEC,
        loc_weights=dict(loc_weights),
    )
    required_set = set(request.rolling_required_order_ids)

    grouped_orders: Dict[str, List[int]] = defaultdict(list)
    for idx, order in enumerate(request.orders):
        grouped_orders[_order_group_key(order)].append(idx)

    units: List[_OrderUnit] = []
    for source_key, indices in grouped_orders.items():
        first = request.orders[indices[0]]
        p_node = nv + 2 * indices[0]
        p_hub = hub_of[location_identity(first.pickup_location)]
        d_hub = hub_of[location_identity(first.delivery_location)]
        pkgs = sum(len(request.orders[i].items) for i in indices)
        weight = sum(request.orders[i].total_weight_kg for i in indices)
        ordered_at = min(request.orders[i].ordered_at_sec for i in indices)
        is_req = source_key in required_set or any(request.orders[i].id in required_set for i in indices)
        hazmat = any(is_item_hazmat(it) for i in indices for it in request.orders[i].items)
        lift = any(it.requires_lift_equipment for i in indices for it in request.orders[i].items)
        temps = tuple(sorted({
            it.required_temperature
            for i in indices
            for it in request.orders[i].items
            if it.required_temperature and it.required_temperature != "DRY"
        }))
        direct_dur = max(
            (
                float(durations[nv + 2 * i][nv + 2 * i + 1])
                for i in indices
                if math.isfinite(durations[nv + 2 * i][nv + 2 * i + 1])
            ),
            default=0.0,
        )
        units.append(_OrderUnit(
            source_key=source_key,
            order_indices=tuple(indices),
            pickup_hub=p_hub,
            delivery_hub=d_hub,
            pickup_node=p_node,
            pickup_lat=float(first.pickup_location.latitude),
            pickup_lon=float(first.pickup_location.longitude),
            package_count=pkgs,
            total_weight_kg=weight,
            ordered_at_sec=ordered_at,
            is_required=is_req,
            needs_hazmat=hazmat,
            needs_lift=lift,
            required_temperatures=temps,
            direct_duration_sec=direct_dur,
        ))

    phys_veh_slots: Dict[str, List[int]] = defaultdict(list)
    for idx, vehicle in enumerate(request.vehicles):
        phys_veh_slots[_physical_vehicle_id(vehicle)].append(idx)

    phys_drv_slots: Dict[str, List[int]] = defaultdict(list)
    for idx, driver in enumerate(request.drivers):
        phys_drv_slots[_physical_driver_id(driver)].append(idx)

    usable_crews = min(len(phys_veh_slots), len(phys_drv_slots))
    total_units = len(units)
    total_pkgs = sum(u.package_count for u in units)
    shard_count = max(
        2,
        math.ceil(total_units / TARGET_SHARD_ORDERS),
        math.ceil(total_pkgs / TARGET_SHARD_PACKAGES),
    )
    shard_count = min(shard_count, max(2, usable_crews // MIN_CREWS_PER_SHARD), MAX_CORRIDOR_SHARDS)
    if shard_count < 2 or len(phys_veh_slots) < shard_count or len(phys_drv_slots) < shard_count:
        return []

    # Group mutual O-D backhaul corridors together, splitting giant single corridors evenly.
    corridors: Dict[Tuple[str, str], List[_OrderUnit]] = defaultdict(list)
    for unit in units:
        corridor_key = (
            (unit.pickup_hub, unit.delivery_hub)
            if unit.pickup_hub <= unit.delivery_hub
            else (unit.delivery_hub, unit.pickup_hub)
        )
        corridors[corridor_key].append(unit)

    max_chunk_units = max(25, math.ceil(total_units / shard_count * 1.15))
    max_chunk_pkgs = max(300, math.ceil(total_pkgs / shard_count * 1.15))
    chunks: List[List[_OrderUnit]] = []
    for corridor_key, corridor_units in corridors.items():
        if corridor_key[0] == corridor_key[1]:
            # Giant intra-hub metro corridor: angular sweep around centroid keeps nearby stops together.
            c_lat = sum(u.pickup_lat for u in corridor_units) / max(1, len(corridor_units))
            c_lon = sum(u.pickup_lon for u in corridor_units) / max(1, len(corridor_units))
            ordered_units = sorted(
                corridor_units,
                key=lambda u: (
                    math.atan2(u.pickup_lat - c_lat, u.pickup_lon - c_lon),
                    (u.pickup_lat - c_lat) ** 2 + (u.pickup_lon - c_lon) ** 2,
                    u.ordered_at_sec,
                    u.source_key,
                ),
            )
        else:
            # Bidirectional inter-hub corridor: interleave outbound & return proportionally so
            # slicing an oversized corridor keeps paired backhaul cargo inside every chunk.
            dir_a = sorted(
                (u for u in corridor_units if u.pickup_hub == corridor_key[0]),
                key=lambda u: (not u.is_required, u.ordered_at_sec, u.source_key),
            )
            dir_b = sorted(
                (u for u in corridor_units if u.pickup_hub != corridor_key[0]),
                key=lambda u: (not u.is_required, u.ordered_at_sec, u.source_key),
            )
            ordered_units = _interleave_bidirectional_units(dir_a, dir_b)
        cur_chunk: List[_OrderUnit] = []
        cur_pkgs = 0
        for unit in ordered_units:
            if cur_chunk and (len(cur_chunk) >= max_chunk_units or cur_pkgs + unit.package_count > max_chunk_pkgs):
                chunks.append(cur_chunk)
                cur_chunk = []
                cur_pkgs = 0
            cur_chunk.append(unit)
            cur_pkgs += unit.package_count
        if cur_chunk:
            chunks.append(cur_chunk)

    chunks.sort(key=lambda ch: (sum(u.package_count for u in ch), len(ch)), reverse=True)
    shard_units: List[List[_OrderUnit]] = [[] for _ in range(shard_count)]
    shard_pkg_totals = [0] * shard_count
    shard_unit_totals = [0] * shard_count

    for chunk in chunks:
        best_s = min(
            range(shard_count),
            key=lambda s: (
                shard_pkg_totals[s] / max(1, total_pkgs)
                + shard_unit_totals[s] / max(1, total_units),
                shard_unit_totals[s],
            ),
        )
        shard_units[best_s].extend(chunk)
        shard_pkg_totals[best_s] += sum(u.package_count for u in chunk)
        shard_unit_totals[best_s] += len(chunk)

    non_empty = [s_list for s_list in shard_units if s_list]
    if len(non_empty) < 2:
        return []
    shard_units = non_empty
    k = len(shard_units)
    if len(phys_veh_slots) < k or len(phys_drv_slots) < k:
        return []

    # Target vehicle quotas proportional to workload (order count + package/weight share).
    total_weight = max(1.0, sum(u.total_weight_kg for u in units))
    shard_weights = [
        0.45 * (len(s_list) / max(1, total_units))
        + 0.35 * (sum(u.package_count for u in s_list) / max(1, total_pkgs))
        + 0.20 * (sum(u.total_weight_kg for u in s_list) / total_weight)
        for s_list in shard_units
    ]
    weight_sum = max(1e-9, sum(shard_weights))
    total_phys_veh = len(phys_veh_slots)
    veh_quotas = [1] * k
    remaining_veh_quota = total_phys_veh - k
    raw_extra = [remaining_veh_quota * (w / weight_sum) for w in shard_weights]
    for s in range(k):
        add = int(math.floor(raw_extra[s]))
        veh_quotas[s] += add
    leftover_q = total_phys_veh - sum(veh_quotas)
    for s in sorted(range(k), key=lambda i: raw_extra[i] - math.floor(raw_extra[i]), reverse=True)[:leftover_q]:
        veh_quotas[s] += 1

    shard_pickup_hubs = [Counter(u.pickup_hub for u in s_list) for s_list in shard_units]
    shard_rep_nodes = [[u.pickup_node for u in s_list[:12]] for s_list in shard_units]
    shard_needs_hazmat = [any(u.needs_hazmat for u in s_list) for s_list in shard_units]
    shard_needs_lift = [any(u.needs_lift for u in s_list) for s_list in shard_units]
    shard_temps = [{t for u in s_list for t in u.required_temperatures} for s_list in shard_units]
    shard_long_haul = [any(u.direct_duration_sec > 14_400 for u in s_list) for s_list in shard_units]

    shard_phys_vehs: List[List[str]] = [[] for _ in range(k)]

    def _veh_shard_cost(phys_vid: str, s: int) -> Tuple[int, int, float]:
        rep_idx = phys_veh_slots[phys_vid][0]
        veh = request.vehicles[rep_idx]
        v_hub = hub_of[location_identity(veh.depot)]
        in_hub = 0 if shard_pickup_hubs[s][v_hub] > 0 else 1
        compat_any = 0 if any(
            is_order_compatible_with_vehicle_and_warehouses(request.orders[u.order_indices[0]], veh)
            for u in shard_units[s][:16]
        ) else 1
        min_deadhead = min(
            (
                float(durations[rep_idx][p_node])
                for p_node in shard_rep_nodes[s]
                if math.isfinite(durations[rep_idx][p_node])
            ),
            default=1e9,
        )
        return (compat_any, in_hub, min_deadhead)

    # Sort specialist vehicles (hazmat, temperature, tail-lift, heavy payload) first so specialist shards are covered.
    ordered_phys_vehs = sorted(
        phys_veh_slots.keys(),
        key=lambda vid: (
            not vehicle_allows_hazmat(request.vehicles[phys_veh_slots[vid][0]]),
            getattr(request.vehicles[phys_veh_slots[vid][0]], "temperature_mode", "DRY") == "DRY",
            not getattr(request.vehicles[phys_veh_slots[vid][0]], "has_tail_lift", False),
            -float(request.vehicles[phys_veh_slots[vid][0]].payload_limit_kg),
            vid,
        ),
    )

    shard_has_hazmat_veh = [False] * k
    shard_has_lift_veh = [False] * k
    shard_covered_temps: List[Set[str]] = [set() for _ in range(k)]

    for vid in ordered_phys_vehs:
        veh = request.vehicles[phys_veh_slots[vid][0]]
        v_haz = vehicle_allows_hazmat(veh)
        v_lift = bool(getattr(veh, "has_tail_lift", False))
        v_temp = getattr(veh, "temperature_mode", "DRY") or "DRY"
        candidates_s = [s for s in range(k) if len(shard_phys_vehs[s]) < veh_quotas[s]] or list(range(k))

        def _priority_key(s: int) -> Tuple[int, float, Tuple[int, int, float]]:
            needs_spec = 0
            if v_haz and shard_needs_hazmat[s] and not shard_has_hazmat_veh[s]:
                needs_spec -= 4
            if v_temp != "DRY" and v_temp in shard_temps[s] and v_temp not in shard_covered_temps[s]:
                needs_spec -= 4
            if v_lift and shard_needs_lift[s] and not shard_has_lift_veh[s]:
                needs_spec -= 2
            fill_ratio = len(shard_phys_vehs[s]) / max(1, veh_quotas[s])
            return (needs_spec, round(fill_ratio, 2), _veh_shard_cost(vid, s))

        chosen_s = min(candidates_s, key=_priority_key)
        shard_phys_vehs[chosen_s].append(vid)
        if v_haz:
            shard_has_hazmat_veh[chosen_s] = True
        if v_lift:
            shard_has_lift_veh[chosen_s] = True
        if v_temp != "DRY":
            shard_covered_temps[chosen_s].add(v_temp)

    if any(not v_list for v_list in shard_phys_vehs):
        return []

    # Allocate physical drivers proportional to assigned physical vehicles & license/branch compatibility.
    total_phys_drv = len(phys_drv_slots)
    drv_quotas = [1] * k
    rem_drv = total_phys_drv - k
    raw_drv_extra = [rem_drv * (len(shard_phys_vehs[s]) / max(1, total_phys_veh)) for s in range(k)]
    for s in range(k):
        drv_quotas[s] += int(math.floor(raw_drv_extra[s]))
    left_drv = total_phys_drv - sum(drv_quotas)
    for s in sorted(range(k), key=lambda i: raw_drv_extra[i] - math.floor(raw_drv_extra[i]), reverse=True)[:left_drv]:
        drv_quotas[s] += 1

    shard_veh_objs = [
        [request.vehicles[idx] for vid in shard_phys_vehs[s] for idx in phys_veh_slots[vid]]
        for s in range(k)
    ]
    shard_phys_drvs: List[List[str]] = [[] for _ in range(k)]
    ordered_phys_drvs = sorted(
        phys_drv_slots.keys(),
        key=lambda did: (
            not bool(getattr(request.drivers[phys_drv_slots[did][0]], "allows_overnight", False)),
            not bool(getattr(request.drivers[phys_drv_slots[did][0]], "strict_home_location", False)),
            getattr(request.drivers[phys_drv_slots[did][0]], "license_class", "C"),
            did,
        ),
    )
    for did in ordered_phys_drvs:
        drv_slots = [request.drivers[idx] for idx in phys_drv_slots[did]]
        rep_drv = drv_slots[0]
        candidates_s = [s for s in range(k) if len(shard_phys_drvs[s]) < drv_quotas[s]] or list(range(k))

        def _drv_key(s: int) -> Tuple[int, int, float]:
            compat = any(
                is_driver_compatible_with_vehicle(d_slot, v_slot)
                for d_slot in drv_slots
                for v_slot in shard_veh_objs[s]
            )
            overnight_bonus = (
                -1
                if getattr(rep_drv, "allows_overnight", False) and shard_long_haul[s]
                else 0
            )
            fill_ratio = len(shard_phys_drvs[s]) / max(1, drv_quotas[s])
            return (0 if compat else 1, overnight_bonus, fill_ratio)

        chosen_s = min(candidates_s, key=_drv_key)
        shard_phys_drvs[chosen_s].append(did)

    if any(not d_list for d_list in shard_phys_drvs):
        return []

    parent_route_cap = request.policy.max_routes_per_day
    subrequests: List[FleetOptimizationRequest] = []
    for s in range(k):
        v_indices = [idx for vid in shard_phys_vehs[s] for idx in phys_veh_slots[vid]]
        d_indices = [idx for did in shard_phys_drvs[s] for idx in phys_drv_slots[did]]
        o_indices = [idx for u in shard_units[s] for idx in u.order_indices]
        shard_route_cap = (
            max(1, round(parent_route_cap * (len(shard_phys_vehs[s]) / max(1, total_phys_veh))))
            if parent_route_cap is not None
            else None
        )
        sub = slice_fleet_subrequest(
            request,
            v_indices,
            d_indices,
            o_indices,
            job_id=f"{request.job_id}::shard:{s + 1}",
            max_time_seconds=per_shard_max_time,
            search_time_seconds=per_shard_search_time,
            rolling_next_dispatch_sec=request.rolling_next_dispatch_sec,
            max_routes_per_day_override=shard_route_cap,
        )
        if sub is None:
            return []
        subrequests.append(sub)
    return subrequests


def _solve_shard_worker(request_dict: dict, max_candidates: int) -> Tuple[Optional[dict], Optional[str]]:
    """Top-level worker function compatible with Windows multiprocessing spawn."""
    try:
        from .multi_start import MultiStartFleetOptimizer
        from .spatial_cache import scoped_spatial_cache

        with scoped_spatial_cache():
            sub_req = FleetOptimizationRequest.model_validate(request_dict)
            opt = MultiStartFleetOptimizer(
                sub_req,
                _allow_sharding=False,
                _allow_process_pool=False,
                _skip_preprocessing=True,
                _include_benchmarks=False,
            )
            batch = opt.solve(max_candidates=max_candidates)
            return batch.model_dump(), None
    except Exception as exc:
        return None, str(exc)


def _build_merged_response(
    job_id: str,
    routes: List[OptimizedRoute],
    all_orders: Sequence[OrderPair],
) -> FleetOptimizationResponse:
    served_ids = {
        stop.allocation_id or stop.order_id
        for route in routes
        for stop in route.stops
        if stop.stop_type == "DELIVERY"
    }
    unassigned_by_src: Dict[str, UnassignedOrder] = {}
    for order in all_orders:
        if order.id in served_ids:
            continue
        src = order.source_order_id or order.id
        unassigned_by_src.setdefault(
            src,
            UnassignedOrder(
                order_id=src,
                order_number=order.source_order_number or order.order_number,
                reason_code="CAPACITY_OR_TIME_WINDOW",
                reason_message="Chưa xếp được chuyến khả thi trong ngân sách phân mảnh hiện tại.",
            ),
        )
    total_dist = round(sum(r.total_distance_km for r in routes), 3)
    total_dur = round(sum(r.total_duration_minutes for r in routes), 2)
    total_cost = int(sum((r.cost.total_cost_vnd if r.cost is not None else 0) for r in routes))
    status = "SUCCESS" if not unassigned_by_src and routes else ("PARTIAL" if routes else "INFEASIBLE")
    return FleetOptimizationResponse(
        job_id=job_id,
        status=status,
        routes=routes,
        unassigned_orders=list(unassigned_by_src.values()),
        total_distance_km=total_dist,
        total_duration_minutes=total_dur,
        total_cost_vnd=total_cost,
        package_contract_version="1",
    )


def solve_sharded_fleet(
    optimizer: Any,
    *,
    max_candidates: int = 3,
) -> Optional[FleetOptimizationBatchResponse]:
    """Execute corridor-sharded fleet solve + spillover pass. Returns None if not shardable."""
    from .multi_start import (
        MultiStartFleetOptimizer,
        _plan_signature,
        _rolling_key,
        _rolling_plan,
        select_ranked_candidates,
    )

    request: FleetOptimizationRequest = optimizer.request
    started_at = getattr(optimizer, "_created_at", time.perf_counter())
    explicit_safety = effective_safety_limit_seconds(request)
    is_unbounded_conv = (explicit_safety is None)
    ceiling_deadline: Optional[float] = (started_at + float(explicit_safety)) if explicit_safety is not None else None
    remaining_total = max(2.0, ceiling_deadline - time.perf_counter()) if ceiling_deadline is not None else 180.0

    spillover_reserve = (
        min(24.0, max(5.0, remaining_total * 0.18))
        if remaining_total >= 20.0
        else 0.0
    )
    primary_wall_budget = max(2.0, remaining_total - spillover_reserve - 1.0)

    cpu_count = os.cpu_count() or 1
    est_shards = min(
        MAX_CORRIDOR_SHARDS,
        max(
            2,
            math.ceil(len(request.orders) / TARGET_SHARD_ORDERS),
            math.ceil(sum(len(o.items) for o in request.orders) / TARGET_SHARD_PACKAGES),
        ),
    )
    pool_mocked = getattr(concurrent.futures.ProcessPoolExecutor, "__name__", "") != "ProcessPoolExecutor"
    use_pool = (
        getattr(optimizer, "_allow_process_pool", True)
        and cpu_count >= 2
        and (os.name != "nt" or pool_mocked or is_unbounded_conv or primary_wall_budget >= 14.0)
    )
    parallel_workers = min(est_shards, max(1, min(8, cpu_count - 1))) if use_pool else 1
    waves = math.ceil(est_shards / max(1, parallel_workers))
    spawn_reserve = 3.0 if (use_pool and os.name == "nt" and not pool_mocked) else 0.0
    per_shard_max_time: Optional[int] = (
        None
        if is_unbounded_conv
        else max(2, int((primary_wall_budget - spawn_reserve) / max(1, waves)))
    )
    explicit_ceiling_request = (
        request.search_time_seconds is not None
        and getattr(request, "convergence_patience", None) is None
        and getattr(request, "convergence_min_cycles", None) is None
        and not getattr(request, "early_stop_patience", 0)
    )
    is_convergence = (
        getattr(request, "stop_mode", "CONVERGENCE") == "CONVERGENCE"
        and not explicit_ceiling_request
    )
    requested_search_ratio = (
        float(request.search_time_seconds) / max(1.0, float(request.max_time_seconds or explicit_safety or 3600))
        if (not is_convergence and request.search_time_seconds is not None)
        else None
    )
    per_shard_search_time = (
        None
        if (is_convergence or per_shard_max_time is None)
        else (
            max(1, min(per_shard_max_time, round(per_shard_max_time * requested_search_ratio)))
            if requested_search_ratio is not None
            else derive_search_seconds_from_ceiling(per_shard_max_time)
        )
    )

    shards = partition_fleet_into_corridor_shards(
        request,
        per_shard_max_time=per_shard_max_time,
        per_shard_search_time=per_shard_search_time,
    )
    if len(shards) < 2:
        return None
    if is_convergence:
        shards = [
            s.model_copy(
                update={
                    "stop_mode": "CONVERGENCE",
                    "safety_limit_seconds": per_shard_max_time,
                    "convergence_min_explore_seconds": request.convergence_min_explore_seconds,
                    "convergence_patience_seconds": request.convergence_patience_seconds,
                }
            )
            for s in shards
        ]

    shard_batches: List[Optional[FleetOptimizationBatchResponse]] = [None] * len(shards)
    shard_errors: List[str] = []
    if hasattr(optimizer, "_emit_progress"):
        optimizer._emit_progress({
            "phase": "EXPLORING",
            "elapsed_sec": round(max(0.0, time.perf_counter() - started_at), 2),
            "cycle": 0,
            "min_cycles": 1,
            "stagnant_cycles": 0,
            "patience": 1,
            "restart_count": 0,
            "max_restarts": 0,
            "has_verified_solution": False,
        })

    if use_pool:
        actual_workers = min(len(shards), max(1, min(8, cpu_count - 1)))
        with concurrent.futures.ProcessPoolExecutor(max_workers=actual_workers) as executor:
            future_to_idx = {
                executor.submit(_solve_shard_worker, shard.model_dump(), max_candidates): idx
                for idx, shard in enumerate(shards)
            }
            for future, idx in future_to_idx.items():
                if optimizer._is_cancelled():
                    return optimizer._cancelled_response(len(shards))
                while not future.done():
                    if optimizer._is_cancelled():
                        return optimizer._cancelled_response(len(shards))
                    if ceiling_deadline is not None:
                        rem_t = ceiling_deadline - time.perf_counter()
                        if rem_t <= 0.0:
                            break
                        wait_t = min(0.4, rem_t)
                    else:
                        wait_t = 0.4
                    try:
                        batch_dict, err = future.result(timeout=wait_t)
                        if batch_dict is not None:
                            shard_batches[idx] = FleetOptimizationBatchResponse.model_validate(batch_dict)
                        elif err:
                            shard_errors.append(err)
                        break
                    except concurrent.futures.TimeoutError:
                        continue
                    except Exception as exc:
                        shard_errors.append(str(exc))
                        break
                else:
                    try:
                        batch_dict, err = future.result()
                        if batch_dict is not None:
                            shard_batches[idx] = FleetOptimizationBatchResponse.model_validate(batch_dict)
                        elif err:
                            shard_errors.append(err)
                    except Exception as exc:
                        shard_errors.append(str(exc))
    else:
        for idx, shard in enumerate(shards):
            if optimizer._is_cancelled():
                return optimizer._cancelled_response(idx + 1)
            if getattr(optimizer, "_is_stop_requested", lambda: False)():
                break
            if ceiling_deadline is not None:
                rem = int(max(1.0, ceiling_deadline - spillover_reserve - time.perf_counter()))
                capped_shard = shard.model_copy(update={
                    "max_time_seconds": min(shard.max_time_seconds, rem) if shard.max_time_seconds is not None else rem,
                    "safety_limit_seconds": (
                        min(shard.safety_limit_seconds or shard.max_time_seconds, rem)
                        if (shard.safety_limit_seconds is not None or shard.max_time_seconds is not None)
                        else rem
                    ),
                    "search_time_seconds": (
                        min(shard.search_time_seconds, rem)
                        if shard.search_time_seconds is not None
                        else None
                    ),
                })
            else:
                capped_shard = shard
            sub_opt = MultiStartFleetOptimizer(
                capped_shard,
                cancel_event=optimizer.cancel_event,
                stop_event=getattr(optimizer, "stop_event", None),
                _allow_sharding=False,
                _allow_process_pool=False,
                _skip_preprocessing=True,
                _include_benchmarks=False,
            )
            shard_batches[idx] = sub_opt.solve(max_candidates=max_candidates)

    if not any(b is not None and b.candidates for b in shard_batches):
        timed_out = ceiling_deadline is not None and time.perf_counter() >= ceiling_deadline - 0.5
        return FleetOptimizationBatchResponse(
            job_id=request.job_id,
            solver_run_count=len(shards),
            fully_served_candidate_count=0,
            candidates=[],
            no_plan_status="TIMEOUT" if timed_out else "NO_COMPLETE_PLAN",
            diagnostics=[
                f"Phân mảnh hành lang ({len(shards)} cụm) chưa tìm được tuyến khả thi.",
                *shard_errors[:2],
            ],
        )

    # Assemble up to max_candidates merged route sets across shards
    merged_route_sets: List[List[OptimizedRoute]] = []
    for rank_idx in range(max_candidates):
        combined: List[OptimizedRoute] = []
        for b in shard_batches:
            if b is None or not b.candidates:
                continue
            pick = b.candidates[min(rank_idx, len(b.candidates) - 1)]
            combined.extend(pick.result.routes)
        if combined:
            merged_route_sets.append(combined)

    # Bounded Spillover Consolidation Pass on unused physical vehicles/drivers & unserved orders
    spillover_added_orders = 0
    rem_spillover = ceiling_deadline - time.perf_counter() - 1.2
    if merged_route_sets and rem_spillover >= 4.0 and not optimizer._is_cancelled() and not getattr(optimizer, "_is_stop_requested", lambda: False)():
        primary_routes = merged_route_sets[0]
        served_ids = {
            stop.allocation_id or stop.order_id
            for r in primary_routes
            for stop in r.stops
            if stop.stop_type == "DELIVERY"
        }
        veh_by_id = {v.id: v for v in request.vehicles}
        drv_by_id = {d.id: d for d in request.drivers}
        used_phys_vehs = {
            _physical_vehicle_id(veh_by_id[r.vehicle_id])
            for r in primary_routes
            if r.vehicle_id in veh_by_id
        }
        used_phys_drvs = {
            _physical_driver_id(drv_by_id[r.driver_id])
            for r in primary_routes
            if r.driver_id and r.driver_id in drv_by_id
        }
        unserved_by_group: Dict[str, List[int]] = defaultdict(list)
        for idx, order in enumerate(request.orders):
            if order.id not in served_ids:
                unserved_by_group[_order_group_key(order)].append(idx)

        if unserved_by_group:
            req_set = set(request.rolling_required_order_ids)
            ordered_groups = sorted(
                unserved_by_group.items(),
                key=lambda item: (
                    item[0] not in req_set,
                    min(request.orders[i].ordered_at_sec for i in item[1]),
                    item[0],
                ),
            )[:MAX_SPILLOVER_ORDERS]
            spill_order_indices = [i for _, idxs in ordered_groups for i in idxs]
            spill_veh_indices = [
                i for i, v in enumerate(request.vehicles) if _physical_vehicle_id(v) not in used_phys_vehs
            ]
            spill_drv_indices = [
                i for i, d in enumerate(request.drivers) if _physical_driver_id(d) not in used_phys_drvs
            ]
            route_cap_rem = None
            if request.policy.max_routes_per_day is not None:
                routes_per_day = Counter(r.service_day_index for r in primary_routes)
                max_used_day = max(routes_per_day.values(), default=0)
                route_cap_rem = max(0, request.policy.max_routes_per_day - max_used_day)
            if spill_veh_indices and spill_drv_indices and (route_cap_rem is None or route_cap_rem > 0):
                spill_budget = max(3, int(rem_spillover))
                spill_req = slice_fleet_subrequest(
                    request,
                    spill_veh_indices,
                    spill_drv_indices,
                    spill_order_indices,
                    job_id=f"{request.job_id}::spillover",
                    max_time_seconds=spill_budget,
                    search_time_seconds=derive_search_seconds_from_ceiling(spill_budget),
                    rolling_next_dispatch_sec=request.rolling_next_dispatch_sec or 86_400,
                    max_routes_per_day_override=route_cap_rem,
                )
                if spill_req is not None:
                    spill_opt = MultiStartFleetOptimizer(
                        spill_req,
                        cancel_event=optimizer.cancel_event,
                        _allow_sharding=False,
                        _allow_process_pool=False,
                        _skip_preprocessing=True,
                        _include_benchmarks=False,
                    )
                    spill_batch = spill_opt.solve(max_candidates=1)
                    if spill_batch.candidates and spill_batch.candidates[0].result.routes:
                        extra_routes = spill_batch.candidates[0].result.routes
                        spillover_added_orders = len({
                            stop.allocation_id or stop.order_id
                            for r in extra_routes
                            for stop in r.stops
                            if stop.stop_type == "DELIVERY"
                        })
                        merged_route_sets[0] = [*primary_routes, *extra_routes]

    shard_diag = (
        f"Phân mảnh hành lang: đã chia bài toán lớn ({len(request.orders)} đơn, "
        f"{sum(len(o.items) for o in request.orders)} kiện) thành {len(shards)} cụm hành lang độc lập"
        + (f", lượt gom vét xếp thêm {spillover_added_orders} đơn." if spillover_added_orders else ".")
    )
    sharded_strategy = SearchStrategy(
        "corridor-sharded-hybrid-alns",
        f"Phân mảnh {len(shards)} cụm hành lang Hybrid ALNS",
        DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
        DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
    )

    base_req = getattr(optimizer, "raw_pruned_request", request)
    holdouts: Set[str] = set(getattr(optimizer, "holdout_order_ids", ()))

    if request.rolling_next_dispatch_sec is not None:
        checked_plans: List[FleetOptimizationResponse] = []
        seen_sigs: Set[Tuple] = set()
        for routes in merged_route_sets:
            raw = _build_merged_response(request.job_id, routes, request.orders)
            valid = _rolling_plan(base_req, raw)
            if valid is not None:
                sig = _plan_signature(valid)
                if sig not in seen_sigs:
                    seen_sigs.add(sig)
                    checked_plans.append(valid)

        p2_deadline = (
            min(ceiling_deadline - 0.5, time.perf_counter() + 18.0)
            if ceiling_deadline is not None
            else (time.perf_counter() + 18.0)
        )
        if not optimizer._is_cancelled() and (p2_deadline - time.perf_counter()) >= 0.8:
            needs_p2_roll = bool(holdouts) or any(
                any(
                    len(o.items) > 1
                    and (o.source_order_id or o.id) not in {
                        st.order_id or (st.allocation_id or "").split("::split:", 1)[0]
                        for r in p.routes
                        for st in r.stops
                        if st.stop_type == "DELIVERY"
                    }
                    for o in base_req.orders
                )
                for p in checked_plans[:1]
            )
            if needs_p2_roll:
                base_roll_list = checked_plans[:2] if checked_plans else [
                    FleetOptimizationResponse(job_id=request.job_id, status="PARTIAL", routes=[])
                ]
                for base_p in base_roll_list:
                    if time.perf_counter() >= p2_deadline:
                        break
                    dyn_plan, dyn_req, _ = assign_residual_orders_dynamically(
                        base_req,
                        base_p,
                        holdout_order_ids=holdouts,
                        allow_non_oversized_unassigned=True,
                        deadline=p2_deadline,
                        rolling=True,
                    )
                    valid_dyn = _rolling_plan(dyn_req, dyn_plan)
                    if valid_dyn is not None:
                        sig = _plan_signature(valid_dyn)
                        if sig not in seen_sigs:
                            seen_sigs.add(sig)
                            checked_plans.append(valid_dyn)

        for plan in checked_plans:
            apply_planning_objective(build_expanded_request_for_plan(base_req, plan), plan)
        checked_plans.sort(key=_rolling_key)
        if not checked_plans:
            return FleetOptimizationBatchResponse(
                job_id=request.job_id,
                solver_run_count=len(shards),
                fully_served_candidate_count=0,
                candidates=[],
                no_plan_status="TIMEOUT" if (ceiling_deadline is not None and time.perf_counter() >= ceiling_deadline - 0.5) else "NO_COMPLETE_PLAN",
                diagnostics=[shard_diag, *shard_errors[:2]],
            )
        candidates: List[FleetOptimizationCandidate] = []
        indexes = (
            keep_balanced_demo_plan(base_req, checked_plans, max_candidates)
            if optimizer.preserve_demo_balance else range(min(len(checked_plans), max_candidates))
        )
        for rank, index in enumerate(indexes, start=1):
            plan = checked_plans[index]
            obj = apply_planning_objective(build_expanded_request_for_plan(base_req, plan), plan)
            plan.diagnostics = [shard_diag, *plan.diagnostics]
            candidates.append(FleetOptimizationCandidate(
                rank=rank,
                search_strategy=sharded_strategy.label,
                is_best_found=(rank == 1),
                solver_objective=obj.selection_score_vnd,
                result=plan,
            ))
        candidates = annotate_batch_candidates(base_req, candidates)
        shard_stop_reason = (
            "USER_STOP" if getattr(optimizer, "_is_stop_requested", lambda: False)()
            else ("SAFETY_LIMIT" if (ceiling_deadline is not None and time.perf_counter() >= ceiling_deadline - 0.5) else "CONVERGED")
        )
        return FleetOptimizationBatchResponse(
            job_id=request.job_id,
            solver_run_count=len(shards),
            fully_served_candidate_count=sum(p.status == "SUCCESS" for p in checked_plans),
            stop_reason=shard_stop_reason,
            candidates=candidates,
            diagnostics=[shard_diag],
        )

    # Non-rolling mode: require full service across all orders & items
    all_order_ids = {o.id for o in base_req.orders}
    expected_items = {o.id: {it.id for it in o.items} for o in base_req.orders}
    veh_map = {v.id: v for v in request.vehicles}
    drv_map = {d.id: d for d in request.drivers}
    rest_gap, max_weekly = resolve_rest_policy_limits(
        getattr(request.policy, "driving_rest_policy", None)
    )
    compare_horizons = len({v.service_day_index for v in request.vehicles}) > 1
    evaluated_runs: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]] = []
    for routes in merged_route_sets:
        raw = _build_merged_response(request.job_id, routes, request.orders)
        obj = apply_planning_objective(optimizer.objective_request, raw)
        raw.diagnostics = [shard_diag, *raw.diagnostics]
        evaluated_runs.append((sharded_strategy, raw, obj.selection_score_vnd))

    p2_deadline = (
        min(ceiling_deadline - 0.5, time.perf_counter() + 18.0)
        if ceiling_deadline is not None
        else (time.perf_counter() + 18.0)
    )
    if not optimizer._is_cancelled() and (p2_deadline - time.perf_counter()) >= 0.8:
        for _, base_p, _ in evaluated_runs[:2]:
            if time.perf_counter() >= p2_deadline:
                break
            if not holdouts and not base_p.unassigned_orders:
                continue
            dyn_plan, _, _ = assign_residual_orders_dynamically(
                base_req,
                base_p,
                holdout_order_ids=holdouts,
                allow_non_oversized_unassigned=True,
                deadline=p2_deadline,
                rolling=False,
            )
            dyn_score = (
                int(dyn_plan.planning_objective.selection_score_vnd)
                if dyn_plan.planning_objective is not None
                else int(dyn_plan.total_cost_vnd)
            )
            evaluated_runs.append((sharded_strategy, dyn_plan, dyn_score))

    candidates, fully_served_count, rank_diags = select_ranked_candidates(
        evaluated_runs,
        all_order_ids,
        max_candidates=max_candidates,
        max_routes_per_day=request.policy.max_routes_per_day,
        compare_horizons=compare_horizons,
        expected_items=expected_items,
        vehicle_by_id=veh_map,
        min_inter_trip_rest_sec=rest_gap,
        max_weekly_driving_sec=max_weekly,
        driver_by_id=drv_map,
        base_request=base_req if (holdouts or any("::split:" in (st.allocation_id or "") for _, p, _ in evaluated_runs for r in p.routes for st in r.stops)) else None,
    )
    if candidates:
        candidates = annotate_batch_candidates(base_req, candidates)
    if candidates and getattr(optimizer, "_include_benchmarks", True):
        optimizer._solve_ceiling_deadline = ceiling_deadline
        bench_req = build_expanded_request_for_plan(base_req, candidates[0].result)
        calculator, direct_metric = optimizer._direct_benchmark_for(bench_req)
        if calculator is not None and direct_metric is not None:
            for cand in candidates:
                plan = cand.result
                plan.benchmarks = calculator.build_comparison(
                    plan.routes,
                    plan.total_cost_vnd,
                    plan.total_distance_km,
                    plan.total_duration_minutes,
                    ortools_is_feasible=(plan.status == "SUCCESS"),
                    direct_metric=direct_metric,
                )
    timed_out = not candidates and (ceiling_deadline is not None and time.perf_counter() >= ceiling_deadline - 0.5)
    shard_stop_reason = (
        "USER_STOP" if getattr(optimizer, "_is_stop_requested", lambda: False)()
        else ("SAFETY_LIMIT" if timed_out else ("CONVERGED" if candidates else "INFEASIBLE"))
    )
    return FleetOptimizationBatchResponse(
        job_id=request.job_id,
        solver_run_count=len(shards),
        fully_served_candidate_count=fully_served_count,
        rank_by_objective_first=True,
        no_plan_status=None if candidates else ("TIMEOUT" if timed_out else "NO_COMPLETE_PLAN"),
        stop_reason=shard_stop_reason,
        candidates=candidates,
        diagnostics=[shard_diag, *rank_diags, *shard_errors[:2]],
    )
