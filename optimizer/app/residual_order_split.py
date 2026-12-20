"""Phase 2 dynamic residual order splitting on real route slack and free vehicles."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Set, Tuple

from .alns_engine import ALNSFleetOptimizer
from .driver_matcher import DriverMatcher
from .interprovincial import (
    build_vehicle_end_node_indices,
    check_cross_day_resource_conflicts,
    is_driver_compatible_with_vehicle,
    is_order_compatible_with_vehicle_and_warehouses,
    resolve_rest_policy_limits,
)
from .models import (
    CargoItem,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    OptimizedRoute,
    OrderPair,
    ScheduledStop,
    TransferHandoffRecord,
    UnassignedOrder,
)
from .planning_objective import (
    apply_planning_objective,
    plan_objective_first_key,
)
from .request_preprocessor import (
    _quick_single_tier_shelf_fits,
    build_split_order_parts,
    cargo_fits_vehicle_spec,
    expand_request_for_split_orders,
)
from .route_costing import bind_request_grace_context, calculate_late_delivery_penalty


_EPS = 1e-6
_BEAM_WIDTH = 3
_MAX_INSERTIONS_PER_ROUTE = 4
_MAX_ROUTE_PROBES_PER_PART = 10
_MAX_IDLE_VEHICLES_TO_PROBE = 8
_MAX_ROLLING_OPTIONAL_RESCUE_ORDERS = 24
_SECONDS_PER_DAY = 86_400


@dataclass(frozen=True)
class ResidualSplitSummary:
    """Summary of dynamic splitting applied in Phase 2."""

    split_order_ids: Tuple[str, ...]
    whole_rescued_order_ids: Tuple[str, ...]
    rolled_back_order_ids: Tuple[str, ...]
    extra_split_parts: int

    @property
    def dynamic_split_count(self) -> int:
        return len(self.split_order_ids)


@dataclass
class _CommittedOrderParts:
    origin_idx: int
    parts: List[OrderPair]


def partition_phase1_request(
    request: FleetOptimizationRequest,
    holdout_order_ids: Set[str],
) -> Tuple[Optional[FleetOptimizationRequest], List[OrderPair]]:
    """Build Phase 1 request containing only non-holdout orders.

    Returns ``(None, holdout_orders)`` when every order was held out, because
    ``FleetOptimizationRequest.orders`` requires ``min_length=1``.
    """
    if not holdout_order_ids:
        return request, []

    normal_orders: List[OrderPair] = []
    normal_indices: List[int] = []
    holdout_orders: List[OrderPair] = []
    for idx, order in enumerate(request.orders):
        if order.id in holdout_order_ids:
            holdout_orders.append(order)
        else:
            normal_orders.append(order)
            normal_indices.append(idx)

    if not holdout_orders:
        return request, []
    if not normal_orders:
        return None, holdout_orders

    normal_sources = {o.source_order_id or o.id for o in normal_orders}
    vehicle_count = len(request.vehicles)
    base_expected = vehicle_count + 2 * len(request.orders)
    old_end_indices = build_vehicle_end_node_indices(request.vehicles, request.orders)
    new_end_indices = build_vehicle_end_node_indices(request.vehicles, normal_orders)

    node_indices: List[int] = list(range(vehicle_count))
    for origin_idx in normal_indices:
        node_indices.append(vehicle_count + 2 * origin_idx)
        node_indices.append(vehicle_count + 2 * origin_idx + 1)

    new_base = len(node_indices)
    end_nodes: Dict[int, int] = {}
    for v_idx, vehicle in enumerate(request.vehicles):
        if vehicle.end_depot is None:
            continue
        new_end = new_end_indices[v_idx]
        if new_end is not None and new_end >= new_base:
            old_end = old_end_indices[v_idx]
            if old_end is None or old_end >= len(request.distance_matrix_meters):
                old_end = v_idx
            end_nodes.setdefault(new_end, old_end)
    node_indices.extend(end_nodes[idx] for idx in sorted(end_nodes))

    payload = request.model_dump(
        exclude={
            "distance_matrix_meters",
            "duration_matrix_seconds",
            "toll_matrix_vnd",
            "matrix_node_indexes",
        }
    )
    payload.update(
        orders=[o.model_dump() for o in normal_orders],
        rolling_required_order_ids=[
            oid for oid in request.rolling_required_order_ids if oid in normal_sources
        ],
        **request.matrix_payload_for_nodes(node_indices),
    )
    return FleetOptimizationRequest(**payload), holdout_orders


def build_expanded_request_for_plan(
    base_request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
) -> FleetOptimizationRequest:
    """Expand ``base_request.orders`` so every dynamic ``::split:<n>`` allocation in ``plan`` exists."""
    existing_ids = {order.id for order in base_request.orders}
    transfer_allocs: Set[str] = {
        aid
        for handoff in plan.transfer_handoffs
        for aid in (handoff.inbound_allocation_id, handoff.outbound_allocation_id)
        if aid
    }
    route_alloc_items: Dict[str, List[str]] = {}
    route_alloc_source_hint: Dict[str, str] = {}

    for route in plan.routes:
        for stop in route.stops:
            alloc_id = stop.allocation_id or stop.order_id
            if (
                not alloc_id
                or alloc_id in existing_ids
                or alloc_id in transfer_allocs
                or "::transfer:" in alloc_id
            ):
                continue
            if stop.stop_type == "PICKUP" and stop.items_loaded:
                route_alloc_items.setdefault(alloc_id, list(stop.items_loaded))
            elif stop.stop_type == "DELIVERY" and stop.items_unloaded and alloc_id not in route_alloc_items:
                route_alloc_items.setdefault(alloc_id, list(stop.items_unloaded))
            if stop.order_id:
                route_alloc_source_hint.setdefault(alloc_id, stop.order_id)

    if not route_alloc_items:
        return base_request

    base_by_source: Dict[str, List[int]] = {}
    for idx, order in enumerate(base_request.orders):
        base_by_source.setdefault(order.id, []).append(idx)
        if order.source_order_id:
            base_by_source.setdefault(order.source_order_id, []).append(idx)

    allocs_by_origin: Dict[int, List[Tuple[str, List[str]]]] = {}
    for alloc_id, item_ids in route_alloc_items.items():
        source_hint = route_alloc_source_hint.get(alloc_id) or alloc_id.split("::split:", 1)[0]
        candidate_indices = base_by_source.get(source_hint) or base_by_source.get(alloc_id.split("::split:", 1)[0], [])
        if len(candidate_indices) == 1:
            origin_idx = candidate_indices[0]
        else:
            item_set = set(item_ids)
            origin_idx = next(
                (
                    i
                    for i in candidate_indices
                    if item_set.issubset({it.id for it in base_request.orders[i].items})
                ),
                candidate_indices[0] if candidate_indices else -1,
            )
        if origin_idx >= 0:
            allocs_by_origin.setdefault(origin_idx, []).append((alloc_id, item_ids))

    if not allocs_by_origin:
        return base_request

    def _split_sort_key(pair: Tuple[str, List[str]]) -> Tuple[int, str]:
        alloc_id = pair[0]
        if "::split:" in alloc_id:
            tail = alloc_id.rsplit("::split:", 1)[1]
            if tail.isdigit():
                return int(tail), alloc_id
        return 10**6, alloc_id

    new_orders: List[OrderPair] = []
    origin_indices: List[int] = []
    emitted_item_ids: Set[str] = set()
    for origin_idx, order in enumerate(base_request.orders):
        alloc_entries = allocs_by_origin.get(origin_idx)
        if not alloc_entries:
            new_orders.append(order)
            origin_indices.append(origin_idx)
            emitted_item_ids.update(it.id for it in order.items)
            continue

        item_by_id = {it.id: it for it in order.items}
        sorted_entries = sorted(alloc_entries, key=_split_sort_key)
        parts_items: List[Tuple[Optional[FleetVehicle], List[CargoItem]]] = []
        valid_partition = True
        seen_for_order: Set[str] = set()
        for _, item_ids in sorted_entries:
            part_cargo = [item_by_id[pid] for pid in item_ids if pid in item_by_id]
            if (
                len(part_cargo) != len(item_ids)
                or any(pid in seen_for_order or pid in emitted_item_ids for pid in item_ids)
            ):
                valid_partition = False
                break
            seen_for_order.update(item_ids)
            parts_items.append((None, part_cargo))

        if not valid_partition:
            new_orders.append(order)
            origin_indices.append(origin_idx)
            emitted_item_ids.update(it.id for it in order.items)
            continue

        covered_ids = {pid for _, item_ids in sorted_entries for pid in item_ids}
        missing_items = [it for it in order.items if it.id not in covered_ids]
        if missing_items:
            parts_items.append((None, missing_items))
        built = build_split_order_parts(
            order,
            parts_items,
            allowed_source_ids_per_part=[order.allowed_source_vehicle_ids] * len(parts_items),
        )
        # Preserve exact allocation_ids emitted in route stops if any non-standard suffix exists.
        adjusted: List[OrderPair] = []
        for idx_part, part_order in enumerate(built):
            if idx_part < len(sorted_entries):
                alloc_id = sorted_entries[idx_part][0]
                if part_order.id != alloc_id:
                    adjusted.append(part_order.model_copy(update={"id": alloc_id}))
                    continue
            else:
                adjusted.append(part_order.model_copy(update={"id": f"{order.id}::split:unserved"}))
                continue
            adjusted.append(part_order)
        new_orders.extend(adjusted)
        origin_indices.extend([origin_idx] * len(adjusted))
        emitted_item_ids.update(it.id for p in adjusted for it in p.items)

    return expand_request_for_split_orders(base_request, new_orders, origin_indices)


def _expand_request_with_committed(
    base_request: FleetOptimizationRequest,
    committed_by_origin: Mapping[int, _CommittedOrderParts],
) -> FleetOptimizationRequest:
    if not committed_by_origin:
        return base_request
    new_orders: List[OrderPair] = []
    origin_indices: List[int] = []
    for origin_idx, order in enumerate(base_request.orders):
        entry = committed_by_origin.get(origin_idx)
        if entry is None:
            new_orders.append(order)
            origin_indices.append(origin_idx)
        else:
            new_orders.extend(entry.parts)
            origin_indices.extend([origin_idx] * len(entry.parts))
    return expand_request_for_split_orders(base_request, new_orders, origin_indices)


def _build_single_route_subrequest(
    base_request: FleetOptimizationRequest,
    v_idx: int,
    route_orders: Sequence[OrderPair],
    origin_idx_by_order_id: Mapping[str, int],
) -> Tuple[FleetOptimizationRequest, Dict[str, int]]:
    """Build a 1-vehicle micro-request for fast exact 3D + timeline probing."""
    vehicle = base_request.vehicles[v_idx]
    order_count = len(base_request.orders)
    vehicle_count = len(base_request.vehicles)

    mini_orders = list(route_orders)
    if not mini_orders:
        raise ValueError("mini_orders must contain at least one order")

    node_indices: List[int] = [v_idx]
    for o in mini_orders:
        o_idx = origin_idx_by_order_id[o.id]
        node_indices.append(vehicle_count + 2 * o_idx)
        node_indices.append(vehicle_count + 2 * o_idx + 1)

    if vehicle.end_depot is not None:
        old_ends = build_vehicle_end_node_indices(base_request.vehicles, base_request.orders)
        new_ends = build_vehicle_end_node_indices([vehicle], mini_orders)
        new_end = new_ends[0]
        if new_end is not None and new_end >= len(node_indices):
            old_end = old_ends[v_idx]
            if old_end is None or old_end >= len(base_request.distance_matrix_meters):
                old_end = v_idx
            node_indices.append(old_end)

    compatible_drivers = [
        d
        for d in base_request.drivers
        if d.service_day_index == vehicle.service_day_index
        and is_driver_compatible_with_vehicle(d, vehicle)
    ] or [d for d in base_request.drivers if d.service_day_index == vehicle.service_day_index]

    mini_req = FleetOptimizationRequest(
        job_id=base_request.job_id,
        vehicles=[vehicle],
        drivers=compatible_drivers or base_request.drivers,
        orders=mini_orders,
        policy=base_request.policy,
        rolling_next_dispatch_sec=base_request.rolling_next_dispatch_sec,
        demo_stacking=base_request.demo_stacking,
        calendar_work_minutes_by_day=base_request.calendar_work_minutes_by_day,
        planning_mode=base_request.planning_mode,
        **base_request.matrix_payload_for_nodes(node_indices),
    )
    return mini_req, {o.id: idx for idx, o in enumerate(mini_orders)}


def _sort_items_for_packing(items: Sequence[CargoItem]) -> List[CargoItem]:
    """Place heavy, rigid, base-capable packages before lighter/fragile top-layer items."""
    return sorted(
        items,
        key=lambda it: (
            1 if (it.no_top_load_requested or it.cargo_kind == "FRAGILE" or it.allow_upper_tier is False) else 0,
            -float(it.weight_kg),
            -float(it.length_cm * it.width_cm),
            -float(it.height_cm),
            it.id,
        ),
    )


def _volume(item: CargoItem) -> float:
    return item.length_cm * item.width_cm * item.height_cm


def _capacity(vehicle: FleetVehicle) -> float:
    return vehicle.length_cm * vehicle.width_cm * vehicle.height_cm


def _onboard_profile(
    route: OptimizedRoute,
    size_by_alloc: Mapping[str, float],
) -> List[float]:
    """Return onboard load (kg or cm³) at every gap ``0..len(route.stops)``."""
    profile: List[float] = [0.0]
    curr = 0.0
    for stop in route.stops:
        alloc = stop.allocation_id or stop.order_id or ""
        delta = size_by_alloc.get(alloc, 0.0)
        if stop.stop_type == "PICKUP":
            curr += delta
        elif stop.stop_type == "DELIVERY":
            curr = max(0.0, curr - delta)
        profile.append(curr)
    return profile


def _make_probe_stops(
    part_order: OrderPair,
    items: Sequence[CargoItem],
) -> Tuple[ScheduledStop, ScheduledStop]:
    p_stop = ScheduledStop(
        sequence=0,
        stop_type="PICKUP",
        location_id=part_order.pickup_location.id,
        location_name=part_order.pickup_location.name,
        order_id=part_order.source_order_id or part_order.id,
        allocation_id=part_order.id,
        latitude=part_order.pickup_location.latitude,
        longitude=part_order.pickup_location.longitude,
        arrival_time_sec=0,
        departure_time_sec=0,
        service_time_sec=part_order.service_seconds("PICKUP"),
        items_loaded=[it.id for it in items],
        items_unloaded=[],
    )
    d_stop = ScheduledStop(
        sequence=0,
        stop_type="DELIVERY",
        location_id=part_order.delivery_location.id,
        location_name=part_order.delivery_location.name,
        order_id=part_order.source_order_id or part_order.id,
        allocation_id=part_order.id,
        latitude=part_order.delivery_location.latitude,
        longitude=part_order.delivery_location.longitude,
        arrival_time_sec=0,
        departure_time_sec=0,
        service_time_sec=part_order.service_seconds("DELIVERY"),
        items_loaded=[],
        items_unloaded=[it.id for it in items],
    )
    return p_stop, d_stop


def _subset_probe(
    base_request: FleetOptimizationRequest,
    v_idx: int,
    existing_stops: Sequence[ScheduledStop],
    route_orders: Sequence[OrderPair],
    origin_idx_by_order_id: Mapping[str, int],
    base_order: OrderPair,
    origin_idx: int,
    part_id: str,
    subset_items: Sequence[CargoItem],
    p_pos: int,
    d_pos_after_pickup: int,
) -> Tuple[ALNSFleetOptimizer, List[ScheduledStop]]:
    part_order = build_split_order_parts(
        base_order,
        [(base_request.vehicles[v_idx], list(subset_items))],
        allowed_source_ids_per_part=[base_order.allowed_source_vehicle_ids],
    )[0].model_copy(update={"id": part_id})

    combined_orders = [*route_orders, part_order]
    mini_origin_map = dict(origin_idx_by_order_id)
    mini_origin_map[part_order.id] = origin_idx

    mini_req, _ = _build_single_route_subrequest(
        base_request,
        v_idx,
        combined_orders,
        mini_origin_map,
    )
    p_stop, d_stop = _make_probe_stops(part_order, subset_items)
    base_stops = list(existing_stops)
    candidate_stops = (
        base_stops[:p_pos]
        + [p_stop]
        + base_stops[p_pos : d_pos_after_pickup - 1]
        + [d_stop]
        + base_stops[d_pos_after_pickup - 1 :]
    )
    return ALNSFleetOptimizer(mini_req, should_split_orders=False), candidate_stops


def _find_maximal_3d_subset(
    base_request: FleetOptimizationRequest,
    v_idx: int,
    existing_stops: Sequence[ScheduledStop],
    route_orders: Sequence[OrderPair],
    origin_idx_by_order_id: Mapping[str, int],
    base_order: OrderPair,
    origin_idx: int,
    part_id: str,
    remaining_items: Sequence[CargoItem],
    p_pos: int,
    d_pos_after_pickup: int,
    free_kg: float,
    *,
    free_volume: float = math.inf,
    deadline: Optional[float] = None,
) -> Optional[Tuple[List[CargoItem], OptimizedRoute]]:
    """Find largest weight- and 3D-feasible subset of ``remaining_items`` at ``(p_pos, d_pos_after_pickup)``."""
    vehicle = base_request.vehicles[v_idx]
    eligible = [
        it
        for it in _sort_items_for_packing(remaining_items)
        if it.weight_kg <= free_kg + _EPS and cargo_fits_vehicle_spec(it, vehicle, base_request.demo_stacking)
    ]
    if not eligible:
        return None

    # Greedy cumulative weight prefix.
    weight_prefix: List[CargoItem] = []
    acc_kg = acc_volume = 0.0
    for it in eligible:
        if acc_kg + it.weight_kg <= free_kg + _EPS and acc_volume + _volume(it) <= free_volume + _EPS:
            acc_volume += _volume(it)
            weight_prefix.append(it)
            acc_kg += it.weight_kg
    if not weight_prefix:
        return None

    def prepare(items: Sequence[CargoItem]) -> Tuple[ALNSFleetOptimizer, List[ScheduledStop]]:
        return _subset_probe(
            base_request, v_idx, existing_stops, route_orders, origin_idx_by_order_id,
            base_order, origin_idx, part_id, items, p_pos, d_pos_after_pickup,
        )

    def audit(items: Sequence[CargoItem]) -> Optional[OptimizedRoute]:
        engine, stops = prepare(items)
        limit = 1.2 if len(existing_stops) >= 20 else 0.8
        remaining = min(limit, deadline - time.perf_counter()) if deadline is not None else limit
        if remaining <= 0:
            return None
        return engine.audit_pool_route_stub(0, stops, max_time_seconds=remaining)

    # The same pickup and delivery times apply to all prefix lengths.
    if existing_stops and len(weight_prefix) > 1:
        engine, stops = prepare(weight_prefix[:1])
        if engine.audit_route_timeline_with_reason(0, stops)[0] is None:
            return None
    audited_full = audit(weight_prefix)
    if audited_full is not None:
        return list(weight_prefix), audited_full

    # Binary search largest passing prefix length 1..len(weight_prefix)-1.
    lo, hi = 1, len(weight_prefix) - 1
    best_items: Optional[List[CargoItem]] = None
    best_route: Optional[OptimizedRoute] = None
    while lo <= hi:
        if deadline is not None and time.perf_counter() >= deadline:
            break
        mid = (lo + hi) // 2
        trial_slice = weight_prefix[:mid]
        audited = audit(trial_slice)
        if audited is not None:
            best_items = list(trial_slice)
            best_route = audited
            lo = mid + 1
        else:
            hi = mid - 1

    # If prefix binary search hit 0 (e.g. bulky first item blocked 3D even alone), rescue first individually feasible shapes.
    seen_shapes: Set[Tuple[object, ...]] = set()
    chosen_ids: Set[str] = {it.id for it in best_items} if best_items else set()
    best_items = best_items or []
    probe_budget = 6
    used_kg = sum(it.weight_kg for it in best_items)
    used_volume = sum(_volume(it) for it in best_items)

    for cand in eligible[len(best_items) :]:
        if probe_budget <= 0 or (deadline is not None and time.perf_counter() >= deadline):
            break
        if (cand.id in chosen_ids or used_kg + cand.weight_kg > free_kg + _EPS
                or used_volume + _volume(cand) > free_volume + _EPS):
            continue
        shape_sig = (
            round(cand.length_cm, 1),
            round(cand.width_cm, 1),
            round(cand.height_cm, 1),
            cand.can_rotate, tuple(cand.allowed_orientations or ()),
            cand.max_top_load_g, cand.required_temperature, cand.cargo_group,
            tuple(cand.incompatible_cargo_groups), cand.is_hazmat, cand.requires_lift_equipment,
            cand.cargo_kind,
            cand.allow_upper_tier,
            cand.no_top_load_requested,
        )
        if best_route is None and shape_sig in seen_shapes:
            continue
        seen_shapes.add(shape_sig)
        probe_budget -= 1
        trial = [*best_items, cand]
        audited = audit(trial)
        if audited is not None:
            best_items = trial
            best_route = audited
            chosen_ids.add(cand.id)
            used_kg += cand.weight_kg
            used_volume += _volume(cand)

    if best_route is None or not best_items:
        return None
    return best_items, best_route


def _node_for_stop(
    stop: ScheduledStop,
    origin_idx_by_order_id: Mapping[str, int],
    vehicle_count: int,
) -> Optional[int]:
    alloc = stop.allocation_id or stop.order_id or ""
    o_idx = origin_idx_by_order_id.get(alloc)
    if o_idx is None:
        return None
    base_node = vehicle_count + 2 * o_idx
    return base_node if stop.stop_type == "PICKUP" else base_node + 1


def _insertion_detour_meters(
    base_request: FleetOptimizationRequest,
    v_idx: int,
    stops: Sequence[ScheduledStop],
    p_pos: int,
    d_pos_after_pickup: int,
    p_node: int,
    d_node: int,
    origin_idx_by_order_id: Mapping[str, int],
) -> float:
    dist = base_request.distance_matrix_meters
    v_count = len(base_request.vehicles)
    seq_nodes: List[int] = []
    for st in stops:
        nd = _node_for_stop(st, origin_idx_by_order_id, v_count)
        if nd is None:
            return math.inf
        seq_nodes.append(nd)

    end_node = v_idx
    if base_request.vehicles[v_idx].end_depot is not None:
        end_indices = build_vehicle_end_node_indices(base_request.vehicles, base_request.orders)
        if end_indices[v_idx] is not None and end_indices[v_idx] < len(dist):
            end_node = end_indices[v_idx]

    augmented = (
        seq_nodes[:p_pos]
        + [p_node]
        + seq_nodes[p_pos : d_pos_after_pickup - 1]
        + [d_node]
        + seq_nodes[d_pos_after_pickup - 1 :]
    )

    def _path_len(nodes_seq: Sequence[int]) -> float:
        total = 0.0
        prev = v_idx
        for nxt in nodes_seq:
            d_val = dist[prev][nxt]
            if not math.isfinite(d_val) or d_val < 0:
                return math.inf
            total += float(d_val)
            prev = nxt
        ret = dist[prev][end_node]
        if not math.isfinite(ret) or ret < 0:
            return math.inf
        return total + float(ret)

    after = _path_len(augmented)
    if not math.isfinite(after):
        return math.inf
    before = _path_len(seq_nodes) if seq_nodes else 0.0
    if not math.isfinite(before):
        before = 0.0
    return after - before


def _part_delivery_arrival(route: OptimizedRoute, alloc_id: str) -> int:
    for st in route.stops:
        if st.stop_type == "DELIVERY" and (st.allocation_id or st.order_id) == alloc_id:
            return int(st.arrival_time_sec)
    return int(route.end_time_sec)


def repair_split_legs(
    request: FleetOptimizationRequest, seed: FleetOptimizationResponse, deadline: float,
    should_stop: Optional[Callable[[], bool]],
) -> Optional[FleetOptimizationResponse]:
    """Try short pickup/delivery insertions, preferring empty cargo legs."""
    slots = {v.id: i for i, v in enumerate(request.vehicles)}
    if any(r.route_id not in slots for r in seed.routes):
        return None
    routes = {slots[r.route_id]: r for r in seed.routes}
    positions = {o.id: i for i, o in enumerate(request.orders)}
    placed = {s.allocation_id or s.order_id for r in seed.routes for s in r.stops}
    if not placed.issubset(positions):
        return None
    engine = ALNSFleetOptimizer(request, should_split_orders=False)
    missing = [o for o in request.orders if o.id not in placed]
    eligible = {
        o.id: [i for i in routes if is_order_compatible_with_vehicle_and_warehouses(o, request.vehicles[i])
               and o.total_weight_kg <= request.vehicles[i].payload_limit_kg + _EPS
               and _quick_single_tier_shelf_fits(o.items, request.vehicles[i], request.demo_stacking)]
        for o in missing
    }
    weights = {o.id: o.total_weight_kg for o in request.orders}
    volumes = {o.id: sum(map(_volume, o.items)) for o in request.orders}
    for order in sorted(missing, key=lambda o: (len(eligible[o.id]), -volumes[o.id])):
        if time.perf_counter() >= deadline or (should_stop and should_stop()):
            return None
        pickup, delivery = _make_probe_stops(order, order.items)
        p_node = len(slots) + 2 * positions[order.id]
        options = []
        for vi in eligible[order.id]:
            stops = routes[vi].stops
            if any(s.order_id == (order.source_order_id or order.id) for s in stops):
                continue
            vehicle = request.vehicles[vi]
            weight = volume = 0.0
            for pos in range(len(stops) + 1):
                if pos:
                    stop = stops[pos - 1]
                    oid = stop.allocation_id or stop.order_id
                    sign = 1 if stop.stop_type == "PICKUP" else -1
                    weight += sign * weights[oid]
                    volume += sign * volumes[oid]
                if (weight + weights[order.id] <= vehicle.payload_limit_kg + _EPS
                        and volume + volumes[order.id] <= _capacity(vehicle) + _EPS):
                    detour = _insertion_detour_meters(request, vi, stops, pos, pos + 1,
                                                      p_node, p_node + 1, positions)
                    options.append((volume > _EPS, detour, vi, pos))
        for _, _, vi, pos in sorted(options):
            left = deadline - time.perf_counter()
            if left <= 0 or (should_stop and should_stop()):
                return None
            stops = routes[vi].stops
            trial = engine.audit_pool_route_stub(
                vi, [*stops[:pos], pickup, delivery, *stops[pos:]], max_time_seconds=min(left, 0.8),
            )
            if trial is not None:
                routes[vi] = trial
                break
        else:
            return None
    if time.perf_counter() >= deadline or (should_stop and should_stop()):
        return None
    try:
        assigned = DriverMatcher(request).assign_drivers_to_routes([
            r.model_copy(update={"cost": r.cost.model_copy() if r.cost else None}) for r in routes.values()
        ])
    except ValueError:
        return None
    return FleetOptimizationResponse(
        job_id=request.job_id, status="SUCCESS", routes=assigned,
        total_distance_km=sum(r.total_distance_km for r in assigned),
        total_duration_minutes=sum(r.total_duration_minutes for r in assigned),
        total_cost_vnd=sum(r.cost.total_cost_vnd for r in assigned if r.cost),
    )


def remove_split_source(
    expanded: FleetOptimizationRequest, incumbent: FleetOptimizationResponse, source: str,
    deadline: float,
) -> Optional[FleetOptimizationResponse]:
    """Release every part atomically and re-audit the remaining stops on changed routes."""
    engine = ALNSFleetOptimizer(expanded, should_split_orders=False)
    slots = {v.id: i for i, v in enumerate(expanded.vehicles)}
    routes: List[OptimizedRoute] = []
    for route in incumbent.routes:
        stops = [s for s in route.stops if s.order_id != source]
        if len(stops) == len(route.stops):
            routes.append(route)
        elif stops:
            remaining = deadline - time.perf_counter()
            if remaining <= 0 or route.route_id not in slots:
                return None
            checked = engine.audit_pool_route_stub(
                slots[route.route_id], stops, max_time_seconds=min(1.2, remaining),
            )
            if checked is None:
                return None
            routes.append(checked)
    return incumbent.model_copy(update={"routes": routes, "benchmarks": None, "planning_objective": None})


def assign_residual_orders_dynamically(
    base_request: FleetOptimizationRequest,
    base_plan: FleetOptimizationResponse,
    *,
    holdout_order_ids: Optional[Set[str]] = None,
    allow_non_oversized_unassigned: bool = True,
    partition_variant: int = 0,
    should_stop: Optional[Callable[[], bool]] = None,
    deadline: Optional[float] = None,
    rolling: bool = False,
) -> Tuple[FleetOptimizationResponse, FleetOptimizationRequest, ResidualSplitSummary]:
    """Phase 2: assign unserved multi-package orders dynamically across residual & spare capacity.

    Key guarantees:
    - Enforces full 3D stacking & LIFO validation via ``ALNSFleetOptimizer.audit_pool_route_stub``.
    - Charges late penalties once per ``source_order_id`` using the **last delivered part**.
    - Strictly all-or-nothing per order: rolls back any order whose remaining packages cannot be placed.
    """
    bind_request_grace_context(base_request)
    holdout_set = set(holdout_order_ids or ())
    expanded_base_req = build_expanded_request_for_plan(base_request, base_plan)

    hub_routes = {rid for h in base_plan.transfer_handoffs for rid in (h.inbound_route_id, h.outbound_route_id)}
    hub_routes.update(r.route_id for r in base_plan.routes
                      if any("::transfer:" in (s.allocation_id or "") for s in r.stops))

    def synchronized_handoffs(routes: Sequence[OptimizedRoute]) -> list[TransferHandoffRecord]:
        by_id = {r.route_id: r for r in routes}
        return [
            h.model_copy(
                update={
                    "inbound_driver_id": (
                        by_id[h.inbound_route_id].driver_id
                        if h.inbound_route_id in by_id
                        else None
                    )
                    or h.inbound_driver_id,
                    "outbound_driver_id": (
                        by_id[h.outbound_route_id].driver_id
                        if h.outbound_route_id in by_id
                        else None
                    )
                    or h.outbound_driver_id,
                }
            )
            for h in base_plan.transfer_handoffs
        ]

    work_routes: List[OptimizedRoute] = [r.model_copy(deep=True) for r in base_plan.routes]
    vehicle_by_id: Dict[str, FleetVehicle] = {v.id: v for v in base_request.vehicles}
    v_idx_by_id: Dict[str, int] = {v.id: idx for idx, v in enumerate(base_request.vehicles)}
    driver_by_id: Dict[str, object] = {d.id: d for d in base_request.drivers}
    rest_gap, max_weekly = resolve_rest_policy_limits(base_request.policy.driving_rest_policy)
    departure_day = min((v.service_day_index for v in base_request.vehicles), default=0)

    # Track origin order indices and already-served sources.
    origin_idx_by_source: Dict[str, int] = {
        (o.source_order_id or o.id): idx for idx, o in enumerate(base_request.orders)
    }
    served_sources: Set[str] = set()
    for r in work_routes:
        for st in r.stops:
            if st.stop_type == "DELIVERY":
                src = st.order_id or (st.allocation_id or "").split("::split:", 1)[0]
                if src:
                    served_sources.add(src)

    # Map existing order objects (supporting base plan that might already have split parts).
    committed_by_origin: Dict[int, _CommittedOrderParts] = {}
    existing_orders_by_id: Dict[str, OrderPair] = {o.id: o for o in expanded_base_req.orders}
    for origin_idx, base_order in enumerate(base_request.orders):
        if "::split:" in base_order.id:
            continue
        src = base_order.source_order_id or base_order.id
        matched_parts = [
            o for o in expanded_base_req.orders if (o.source_order_id or o.id) == src and "::split:" in o.id
        ]
        if matched_parts:
            committed_by_origin[origin_idx] = _CommittedOrderParts(origin_idx, matched_parts)

    # Determine candidate unserved orders in priority order.
    required_sources = set(base_request.rolling_required_order_ids)
    candidates: List[Tuple[int, OrderPair]] = []
    for origin_idx, order in enumerate(base_request.orders):
        if "::split:" in order.id:
            continue
        src = order.source_order_id or order.id
        if src in served_sources:
            continue
        is_holdout = order.id in holdout_set
        is_required = src in required_sources
        if not is_holdout and not is_required and not allow_non_oversized_unassigned:
            continue
        if not is_holdout and len(order.items) <= 1:
            # Single-item unsplit orders cannot be further split; still skip unless oversized rescue needed.
            continue
        candidates.append((origin_idx, order))

    # Vary the first claim on free space across seeds. Weight alone leaves bulky,
    # light orders until the largest trucks are already occupied.
    volume_first = rolling and partition_variant in (1, 3)
    candidates.sort(
        key=lambda pair: (
            0 if (pair[1].source_order_id or pair[1].id) in required_sources else 1,
            0 if pair[1].id in holdout_set else 1,
            -sum(it.length_cm * it.width_cm * it.height_cm for it in pair[1].items)
            if volume_first and pair[1].id in holdout_set else 0,
            int(pair[1].ordered_at_sec),
            int(pair[1].delivery_window_end_sec),
            -sum(it.weight_kg for it in pair[1].items),
        )
    )
    if rolling:
        must = [c for c in candidates if (c[1].source_order_id or c[1].id) in required_sources or c[1].id in holdout_set]
        optional = [c for c in candidates if c not in must][:_MAX_ROLLING_OPTIONAL_RESCUE_ORDERS]
        candidates = [*must, *optional]

    split_order_ids: List[str] = []
    whole_rescued_ids: List[str] = []
    rolled_back_ids: List[str] = []
    extra_split_parts = 0

    def _route_orders_and_map(
        routes_seq: Sequence[OptimizedRoute],
        order_map: Mapping[str, OrderPair],
    ) -> Tuple[Dict[str, OrderPair], Dict[str, int]]:
        merged = dict(order_map)
        origin_map: Dict[str, int] = {
            o.id: origin_idx_by_source.get(o.source_order_id or o.id, i)
            for i, o in enumerate(base_request.orders)
        }
        for oid, ord_obj in merged.items():
            src = ord_obj.source_order_id or ord_obj.id
            if src in origin_idx_by_source:
                origin_map[oid] = origin_idx_by_source[src]
        return merged, origin_map

    def _validate_fleet_routes(
        trial_routes: List[OptimizedRoute],
        trial_committed: Mapping[int, _CommittedOrderParts],
        extra_order_parts: Sequence[Tuple[int, OrderPair]] = (),
    ) -> Optional[Tuple[List[OptimizedRoute], FleetOptimizationResponse, FleetOptimizationRequest]]:
        if not trial_routes:
            return None
        # Enforce max_routes_per_day if configured.
        max_rpd = base_request.policy.max_routes_per_day
        if max_rpd is not None:
            per_day: Dict[int, int] = {}
            for r in trial_routes:
                per_day[r.service_day_index] = per_day.get(r.service_day_index, 0) + 1
                if per_day[r.service_day_index] > max_rpd:
                    return None
        # Ensure physical vehicle slot ids are distinct.
        slot_ids = [r.route_id for r in trial_routes]
        if len(slot_ids) != len(set(slot_ids)):
            return None

        temp_committed = {k: _CommittedOrderParts(v.origin_idx, list(v.parts)) for k, v in trial_committed.items()}
        for o_idx, extra_p in extra_order_parts:
            if o_idx in temp_committed:
                temp_committed[o_idx].parts.append(extra_p)
            else:
                temp_committed[o_idx] = _CommittedOrderParts(o_idx, [extra_p])
        trial_req = _expand_request_with_committed(base_request, temp_committed)
        try:
            # Matching and fee allocation mutate driver fields and cost only.
            # Keep those branch-local without cloning every audited 3D step.
            assigned_routes = DriverMatcher(trial_req).assign_drivers_to_routes([
                r.model_copy(update={"cost": r.cost.model_copy() if r.cost else None})
                for r in trial_routes
            ])
        except ValueError:
            return None

        if check_cross_day_resource_conflicts(
            assigned_routes,
            vehicle_by_id,
            min_inter_trip_rest_sec=rest_gap,
            max_weekly_driving_sec=max_weekly,
            driver_by_id=driver_by_id,
        ):
            return None

        trial_plan = FleetOptimizationResponse(
            job_id=base_request.job_id,
            status="PARTIAL",
            routes=assigned_routes,
            transfer_handoffs=synchronized_handoffs(assigned_routes),
            unassigned_orders=[],
            total_distance_km=round(sum(r.total_distance_km for r in assigned_routes), 2),
            total_duration_minutes=round(sum(r.total_duration_minutes for r in assigned_routes), 1),
            total_cost_vnd=sum(r.cost.total_cost_vnd for r in assigned_routes if r.cost is not None),
        )
        apply_planning_objective(trial_req, trial_plan)
        return assigned_routes, trial_plan, trial_req

    timed_out: Set[str] = set()
    large_batch = len(base_request.orders) > 100 and deadline is not None
    for index, (origin_idx, base_order) in enumerate(candidates):
        if should_stop and should_stop():
            break
        now = time.perf_counter()
        src_order_id = base_order.source_order_id or base_order.id
        # Reuse savings from earlier orders, but leave time for later ones.
        order_deadline = None if deadline is None else now + (deadline - now) / (len(candidates) - index)
        if deadline is not None and now >= deadline:
            timed_out.add(src_order_id)
            rolled_back_ids.append(src_order_id)
            continue

        v_count = len(base_request.vehicles)
        p_node = v_count + 2 * origin_idx
        d_node = p_node + 1

        # Beam search state:
        # (routes_snapshot, order_map_snapshot, committed_parts_for_this_order,
        #  remaining_items, used_route_ids_for_this_order, max_part_arrival_sec, approx_score)
        init_order_map, _ = _route_orders_and_map(work_routes, existing_orders_by_id)
        beam_states: List[
            Tuple[
                List[OptimizedRoute],
                Dict[str, OrderPair],
                List[Tuple[int, OrderPair]],  # (v_idx_for_part, temp_part_order)
                List[CargoItem],
                Set[str],
                int,
                Tuple[int, float, int],
            ]
        ] = [
            (
                list(work_routes),
                init_order_map,
                [],
                list(base_order.items),
                set(),
                0,
                (0, 0.0, 0),
            )
        ]

        completed_states: List[
            Tuple[
                List[OptimizedRoute],
                Dict[str, OrderPair],
                List[Tuple[int, OrderPair]],
                int,
            ]
        ] = []

        max_depth = min(len(base_order.items), max(2, len(base_request.vehicles)))
        for depth in range(max_depth):
            if not beam_states or (order_deadline is not None and time.perf_counter() >= order_deadline):
                break
            next_beam: List[
                Tuple[
                    List[OptimizedRoute],
                    Dict[str, OrderPair],
                    List[Tuple[int, OrderPair]],
                    List[CargoItem],
                    Set[str],
                    int,
                    Tuple[int, float, int],
                ]
            ] = []

            for (
                state_routes,
                state_order_map,
                state_parts,
                rem_items,
                used_rids,
                prev_max_arr,
                _,
            ) in beam_states:
                if large_batch and completed_states:
                    break
                if not rem_items:
                    completed_states.append((state_routes, state_order_map, state_parts, prev_max_arr))
                    continue

                part_seq = len(state_parts) + 1
                temp_part_id = f"{base_order.id}::split:{part_seq}"
                if order_deadline is not None and time.perf_counter() >= order_deadline:
                    break
                if should_stop and should_stop():
                    break
                min_rem_kg = min(it.weight_kg for it in rem_items)
                rem_kg = sum(it.weight_kg for it in rem_items)
                _, origin_map = _route_orders_and_map(state_routes, state_order_map)
                weight_by_alloc = {
                    oid: sum(it.weight_kg for it in ord_obj.items)
                    for oid, ord_obj in state_order_map.items()
                }
                volume_by_alloc = {
                    oid: sum(_volume(it) for it in obj.items) for oid, obj in state_order_map.items()
                }
                min_volume = min(_volume(it) for it in rem_items)
                rem_volume = sum(_volume(it) for it in rem_items)
                bulky = rem_volume > max((_capacity(v) for v in base_request.vehicles), default=0)
                target_items = rem_items
                if not state_parts and base_order.id in holdout_set and len(rem_items) > 2:
                    # Different ALNS starts compete with balanced and asymmetric partitions.
                    if partition_variant % 3 == 1 or (large_batch and bulky and not partition_variant):
                        target_items = rem_items[:(len(rem_items) + 1) // 2]
                    elif partition_variant % 3 == 2:
                        target_items = rem_items[:math.ceil(2 * len(rem_items) / 3)]
                free_space: Dict[Tuple[int, int, int], float] = {}
                slot_rank: Dict[Tuple[int, int, int], int] = {}
                base_state_validated = _validate_fleet_routes(
                    state_routes,
                    committed_by_origin,
                    extra_order_parts=[(origin_idx, p) for _, p in state_parts],
                )
                base_state_score = (
                    int(base_state_validated[1].planning_objective.selection_score_vnd)
                    if base_state_validated is not None and base_state_validated[1].planning_objective is not None
                    else sum(r.cost.total_cost_vnd for r in state_routes if r.cost is not None)
                )

                probe_proposals: List[Tuple[float, str, int, int, int, int, float]] = []
                # (priority_detour, kind ("active"|"idle"), route_pos_or_minus1, v_idx, p_pos, d_pos_after, free_kg)

                # 1. Existing active routes with residual capacity.
                for r_pos, route in enumerate(state_routes):
                    if route.route_id in used_rids or route.route_id in hub_routes:
                        continue
                    v_idx = v_idx_by_id.get(route.route_id)
                    if v_idx is None:
                        continue
                    veh = base_request.vehicles[v_idx]
                    if rolling and veh.service_day_index != departure_day:
                        continue
                    if veh.available_end_sec < base_order.pickup_window_start_sec:
                        continue
                    if not is_order_compatible_with_vehicle_and_warehouses(base_order, veh):
                        continue
                    if not any(cargo_fits_vehicle_spec(it, veh, base_request.demo_stacking) for it in rem_items):
                        continue

                    profile = _onboard_profile(route, weight_by_alloc)
                    volume_profile = _onboard_profile(route, volume_by_alloc)
                    capacity = _capacity(veh)
                    stop_count = len(route.stops)
                    ins_candidates: List[Tuple[float, int, int, float]] = []
                    for p_pos in range(stop_count + 1):
                        if order_deadline is not None and time.perf_counter() >= order_deadline:
                            break
                        max_onboard = profile[p_pos]
                        peak_volume = volume_profile[p_pos]
                        for d_pos_after in range(p_pos + 1, stop_count + 2):
                            max_onboard = max(max_onboard, profile[d_pos_after - 1])
                            free_kg = veh.payload_limit_kg - max_onboard
                            peak_volume = max(peak_volume, volume_profile[d_pos_after - 1])
                            space = capacity - peak_volume
                            if free_kg + _EPS < min_rem_kg or space + _EPS < min_volume:
                                break
                            detour = _insertion_detour_meters(
                                base_request,
                                v_idx,
                                route.stops,
                                p_pos,
                                d_pos_after,
                                p_node,
                                d_node,
                                origin_map,
                            )
                            if math.isfinite(detour):
                                free_space[v_idx, p_pos, d_pos_after] = space
                                ins_candidates.append((detour, p_pos, d_pos_after, free_kg))
                    # Include a pickup/delivery at an empty gap, even when
                    # several cheaper detours would need difficult repacking.
                    ins_candidates.sort(key=lambda x: (
                        x[3] + _EPS < rem_kg or free_space[v_idx, x[1], x[2]] + _EPS < rem_volume,
                        not (x[2] == x[1] + 1 and profile[x[1]] == 0),
                        x[0], -x[3],
                    ))
                    for rank, (detour, p_pos, d_pos_after, free_kg) in enumerate(ins_candidates[:_MAX_INSERTIONS_PER_ROUTE]):
                        slot_rank[v_idx, p_pos, d_pos_after] = rank
                        probe_proposals.append((detour, "active", r_pos, v_idx, p_pos, d_pos_after, free_kg))

                # 2. Idle compatible vehicle slots.
                used_slot_ids = {r.route_id for r in state_routes}
                day_route_counts: Dict[int, int] = {}
                for r in state_routes:
                    day_route_counts[r.service_day_index] = day_route_counts.get(r.service_day_index, 0) + 1
                max_rpd = base_request.policy.max_routes_per_day

                idle_proposals: List[Tuple[float, int]] = []
                seen_idle_groups: Set[Tuple[object, ...]] = set()
                dist = base_request.distance_matrix_meters
                for v_idx, veh in enumerate(base_request.vehicles):
                    if veh.id in used_slot_ids:
                        continue
                    if rolling and veh.service_day_index != departure_day:
                        continue
                    if max_rpd is not None and day_route_counts.get(veh.service_day_index, 0) + 1 > max_rpd:
                        continue
                    if veh.available_end_sec < base_order.pickup_window_start_sec:
                        continue
                    if not is_order_compatible_with_vehicle_and_warehouses(base_order, veh):
                        continue
                    if not any(cargo_fits_vehicle_spec(it, veh, base_request.demo_stacking) for it in rem_items):
                        continue
                    if not (
                        math.isfinite(dist[v_idx][p_node])
                        and dist[v_idx][p_node] >= 0
                        and math.isfinite(dist[p_node][d_node])
                        and dist[p_node][d_node] >= 0
                    ):
                        continue
                    # Group identical free slots by depot, day, and body/weight to avoid redundant probes.
                    group_sig = (
                        veh.service_day_index,
                        veh.depot.id,
                        veh.end_depot.id if veh.end_depot else None,
                        round(veh.payload_limit_kg, 2),
                        round(veh.length_cm, 1),
                        round(veh.width_cm, 1),
                        round(veh.height_cm, 1),
                        round(veh.fixed_operating_cost_vnd, 0),
                    )
                    if group_sig in seen_idle_groups:
                        continue
                    seen_idle_groups.add(group_sig)
                    est_dist = float(dist[v_idx][p_node] + dist[p_node][d_node])
                    idle_proposals.append((veh.fixed_operating_cost_vnd * 0.001 + est_dist, v_idx))

                for est_score, v_idx in idle_proposals:
                    probe_proposals.append(
                        (
                            est_score + 50_000.0,
                            "idle",
                            -1,
                            v_idx,
                            0,
                            1,
                            float(base_request.vehicles[v_idx].payload_limit_kg),
                        )
                    )

                def probe_priority(probe: Tuple[float, str, int, int, int, int, float]) -> tuple:
                    detour, kind, _, vi, pickup, delivery, free = probe
                    truck = base_request.vehicles[vi]
                    empty_gap = delivery == pickup + 1 and free >= truck.payload_limit_kg - _EPS
                    space = free_space.get((vi, pickup, delivery), _capacity(truck))
                    fraction = min(1.0, space / rem_volume, free / rem_kg)
                    if large_batch and rem_volume > 10_000_000:
                        # Prefer zero-repack empty gaps and fast idle slots first so Phase 2 stays
                        # sub-second on large fleets, while ranking local regional bands (120 km)
                        # before distant cross-region trucks inside each tier.
                        detour_band = int(max(0.0, detour) // 120_000)
                        return (
                            not empty_gap,
                            kind != "idle",
                            detour_band,
                            -fraction,
                            -space,
                            slot_rank.get((vi, pickup, delivery), 0),
                            detour,
                        )
                    return (fraction < 1.0, slot_rank.get((vi, pickup, delivery), 0),
                            not empty_gap, -fraction, kind != "active", truck.service_day_index, detour)

                # Apply both limits *after* ranking. A row of cheap small vans
                # must not exclude the only truck able to carry the remainder.
                probes_left = {"active": _MAX_ROUTE_PROBES_PER_PART, "idle": _MAX_IDLE_VEHICLES_TO_PROBE}
                placed_slots: Set[int] = set()
                for _, kind, r_pos, v_idx, p_pos, d_pos_after, free_kg in sorted(
                    probe_proposals, key=probe_priority
                ):
                    if large_batch and completed_states:
                        break
                    if should_stop and should_stop():
                        break
                    if not probes_left[kind]:
                        continue
                    probes_left[kind] -= 1
                    now = time.perf_counter()
                    if order_deadline is not None and now >= order_deadline:
                        break
                    if (large_batch and next_beam and len(placed_slots) >= 1
                            and len(next_beam[-1][3]) <= len(rem_items) // 2):
                        break
                    if len(placed_slots) >= _BEAM_WIDTH and order_deadline is not None:
                        break
                    probe_deadline = None
                    if order_deadline is not None:
                        # Reserve time to try a different slot and finish the other parts.
                        probe_deadline = now + (order_deadline - now) / (_BEAM_WIDTH + 1)
                    if kind == "active":
                        target_route = state_routes[r_pos]
                        existing_stops = target_route.stops
                        route_order_ids = []
                        seen_ro: Set[str] = set()
                        for st in existing_stops:
                            oid = st.allocation_id or st.order_id or ""
                            if oid and oid not in seen_ro:
                                seen_ro.add(oid)
                                route_order_ids.append(oid)
                        route_orders = [state_order_map[oid] for oid in route_order_ids if oid in state_order_map]
                    else:
                        existing_stops = []
                        route_orders = []

                    packed = _find_maximal_3d_subset(
                        base_request,
                        v_idx,
                        existing_stops,
                        route_orders,
                        origin_map,
                        base_order,
                        origin_idx,
                        temp_part_id,
                        target_items,
                        p_pos,
                        d_pos_after,
                        free_kg,
                        free_volume=free_space.get((v_idx, p_pos, d_pos_after), _capacity(base_request.vehicles[v_idx])),
                        deadline=probe_deadline,
                    )
                    if packed is None:
                        continue

                    subset_items, audited_route = packed
                    placed_ids = {it.id for it in subset_items}
                    leftover_items = [it for it in rem_items if it.id not in placed_ids]

                    part_order_obj = build_split_order_parts(
                        base_order,
                        [(base_request.vehicles[v_idx], subset_items)],
                        allowed_source_ids_per_part=[base_order.allowed_source_vehicle_ids],
                    )[0].model_copy(update={"id": temp_part_id})

                    new_routes = list(state_routes)
                    if kind == "active":
                        new_routes[r_pos] = audited_route
                    else:
                        new_routes.append(audited_route)

                    new_order_map = dict(state_order_map)
                    new_order_map[part_order_obj.id] = part_order_obj
                    new_parts = [*state_parts, (v_idx, part_order_obj)]
                    new_used_rids = {*used_rids, audited_route.route_id}

                    part_arr = _part_delivery_arrival(audited_route, temp_part_id)
                    new_max_arr = max(prev_max_arr, part_arr) if state_parts else part_arr

                    # Check fleet feasibility immediately so illegal cross-day/driver branches are pruned early.
                    validated = _validate_fleet_routes(
                        new_routes,
                        committed_by_origin,
                        extra_order_parts=[(origin_idx, p) for _, p in new_parts],
                    )
                    if validated is None:
                        continue
                    assigned_routes, trial_plan, _ = validated
                    placed_slots.add(v_idx)

                    # Score: if order is now 100% placed, exact true score; else normalized marginal cost per placed kg.
                    if not leftover_items:
                        completed_states.append((assigned_routes, new_order_map, new_parts, new_max_arr))
                    else:
                        trial_score = (
                            int(trial_plan.planning_objective.selection_score_vnd)
                            if trial_plan.planning_objective is not None
                            else int(trial_plan.total_cost_vnd)
                        )
                        marginal_cost = trial_score - base_state_score
                        placed_kg = max(0.1, sum(it.weight_kg for it in subset_items))
                        # Prefer placing more weight in residual space cleanly (lower cost per kg, fewer parts left).
                        branch_score = (
                            0 if kind == "active" else 1,
                            round(marginal_cost / placed_kg, 2),
                            len(leftover_items),
                        )
                        next_beam.append(
                            (
                                assigned_routes,
                                new_order_map,
                                new_parts,
                                leftover_items,
                                new_used_rids,
                                new_max_arr,
                                branch_score,
                            )
                        )

            # With a time limit, compare complete candidates at this depth
            # before spending the next order's time on additional fragments.
            if completed_states and (order_deadline is not None or not next_beam):
                break
            if next_beam:
                # Keep diverse beam: best overall cost-per-kg + best residual-route branch + fewest remaining items.
                by_efficiency = sorted(next_beam, key=lambda b: (b[6][1], b[6][2], b[5]))
                by_residual = sorted(next_beam, key=lambda b: (b[6][0], b[6][1], b[6][2]))
                by_fewest_left = sorted(next_beam, key=lambda b: (b[6][2], b[6][1], b[5]))
                picked: List[
                    Tuple[
                        List[OptimizedRoute],
                        Dict[str, OrderPair],
                        List[Tuple[int, OrderPair]],
                        List[CargoItem],
                        Set[str],
                        int,
                        Tuple[int, float, int],
                    ]
                ] = []
                seen_rsets: Set[Tuple[Tuple[str, Tuple[str, ...]], ...]] = set()
                for pool_item in (by_efficiency[0], by_residual[0], by_fewest_left[0], *by_efficiency):
                    sig = tuple(
                        sorted(
                            (
                                r.route_id,
                                tuple(s.allocation_id or s.order_id or "" for s in r.stops),
                            )
                            for r in pool_item[0]
                        )
                    )
                    if sig in seen_rsets:
                        continue
                    seen_rsets.add(sig)
                    picked.append(pool_item)
                    if len(picked) >= _BEAM_WIDTH:
                        break
                beam_states = picked
            else:
                beam_states = []

        if not completed_states:
            # Strict all-or-nothing rollback: leave work_routes / committed_by_origin untouched.
            if order_deadline is not None and time.perf_counter() >= order_deadline:
                timed_out.add(src_order_id)
            rolled_back_ids.append(src_order_id)
            continue

        # Rank all 100%-complete branches by true fleet objective (which charges late penalty ONCE on last delivery).
        scored_completed: List[
            Tuple[
                Tuple[int, ...],
                List[OptimizedRoute],
                List[Tuple[int, OrderPair]],
                FleetOptimizationRequest,
            ]
        ] = []
        for comp_routes, _, comp_parts, _ in completed_states:
            if scored_completed and order_deadline is not None and time.perf_counter() >= order_deadline:
                break
            part_count = len(comp_parts)
            if part_count == 1:
                # Rescued whole without splitting: map back to original unsplit order_id!
                v_idx_p, tmp_p = comp_parts[0]
                old_id = tmp_p.id
                restored_routes: List[OptimizedRoute] = []
                for r in comp_routes:
                    new_stops = [
                        st.model_copy(
                            update={
                                "order_id": src_order_id,
                                "allocation_id": base_order.id,
                                "location_id": (
                                    base_order.pickup_location.id
                                    if st.stop_type == "PICKUP"
                                    else base_order.delivery_location.id
                                ),
                            }
                        )
                        if (st.allocation_id or st.order_id) == old_id
                        else st
                        for st in r.stops
                    ]
                    restored_routes.append(r.model_copy(update={"stops": new_stops}))
                validated = _validate_fleet_routes(restored_routes, committed_by_origin)
                if validated is None:
                    continue
                fin_routes, fin_plan, fin_req = validated
                obj_key = plan_objective_first_key(fin_plan)
                scored_completed.append((obj_key, fin_routes, [(v_idx_p, base_order)], fin_req))
            else:
                # Renumber parts 1..K sequentially and rebuild canonical OrderPair splits.
                canonical_parts: List[OrderPair] = build_split_order_parts(
                    base_order,
                    [(base_request.vehicles[v_idx_p], p.items) for v_idx_p, p in comp_parts],
                    allowed_source_ids_per_part=[base_order.allowed_source_vehicle_ids] * part_count,
                )
                id_remap: Dict[str, OrderPair] = {
                    tmp_p.id: can_p for (_, tmp_p), can_p in zip(comp_parts, canonical_parts)
                }
                renumbered_routes: List[OptimizedRoute] = []
                for r in comp_routes:
                    upd_stops: List[ScheduledStop] = []
                    for st in r.stops:
                        aid = st.allocation_id or st.order_id or ""
                        if aid in id_remap:
                            can_p = id_remap[aid]
                            loc_id = (
                                can_p.pickup_location.id
                                if st.stop_type == "PICKUP"
                                else can_p.delivery_location.id
                            )
                            upd_stops.append(
                                st.model_copy(
                                    update={
                                        "order_id": can_p.source_order_id or can_p.id,
                                        "allocation_id": can_p.id,
                                        "location_id": loc_id,
                                    }
                                )
                            )
                        else:
                            upd_stops.append(st)
                    renumbered_routes.append(r.model_copy(update={"stops": upd_stops}))
                validated = _validate_fleet_routes(
                    renumbered_routes,
                    committed_by_origin,
                    extra_order_parts=[(origin_idx, cp) for cp in canonical_parts],
                )
                if validated is None:
                    continue
                fin_routes, fin_plan, fin_req = validated
                obj_key = plan_objective_first_key(fin_plan)
                scored_completed.append(
                    (
                        obj_key,
                        fin_routes,
                        [(v_idx_p, cp) for (v_idx_p, _), cp in zip(comp_parts, canonical_parts)],
                        fin_req,
                    )
                )

        if not scored_completed:
            rolled_back_ids.append(src_order_id)
            continue

        scored_completed.sort(key=lambda item: item[0])
        _, best_routes, best_parts_with_v, _ = scored_completed[0]
        work_routes = best_routes
        served_sources.add(src_order_id)
        if len(best_parts_with_v) == 1 and best_parts_with_v[0][1].id == base_order.id:
            whole_rescued_ids.append(src_order_id)
            existing_orders_by_id[base_order.id] = base_order
        else:
            split_order_ids.append(src_order_id)
            extra_split_parts += len(best_parts_with_v) - 1
            parts_list = [p for _, p in best_parts_with_v]
            committed_by_origin[origin_idx] = _CommittedOrderParts(origin_idx, parts_list)
            for p in parts_list:
                existing_orders_by_id[p.id] = p

    # Assemble final expanded request and recompute plan response + full diagnostics + late penalty allocation.
    final_req = _expand_request_with_committed(base_request, committed_by_origin)
    unassigned_list: List[UnassignedOrder] = []
    seen_unassigned_src: Set[str] = set()
    for order in base_request.orders:
        src = order.source_order_id or order.id
        if src in served_sources or src in seen_unassigned_src:
            continue
        seen_unassigned_src.add(src)
        unassigned_list.append(
            UnassignedOrder(
                order_id=src,
                order_number=order.source_order_number or order.order_number,
                reason_code="DEFERRED_ROLLING_DISPATCH" if rolling else "UNASSIGNED",
                reason_message=(
                    "Chờ đợt điều phối tiếp theo."
                    if rolling
                    else "Chưa xếp đủ xe trống hoặc khoảng dư tuyến đáp ứng 100% kiện hàng của đơn."
                ),
            )
        )

    if work_routes:
        final_status = "PARTIAL" if unassigned_list else "SUCCESS"
    else:
        final_status = "TIMEOUT" if timed_out else "INFEASIBLE"
    diags = list(base_plan.diagnostics)
    if timed_out:
        diags.append(f"Hết thời gian tách động trước khi xếp đủ kiện cho {len(timed_out)} đơn.")
    if split_order_ids:
        diags.append(
            f"Cơ chế B (Tách động trên sức chứa dư): đã tách động {len(split_order_ids)} đơn "
            f"vào khoảng dư tuyến thực tế và xe trống (phí trễ tính theo phần giao sau cùng)."
        )
    if whole_rescued_ids:
        diags.append(
            f"Cơ chế B: đã ghép bổ sung nguyên {len(whole_rescued_ids)} đơn vào chuyến còn sức chứa."
        )

    deferred_estimate_vnd = 0
    if rolling and unassigned_list:
        next_sec = base_request.rolling_next_dispatch_sec
        fee_by_src: Dict[str, int] = {}
        v_cnt = len(base_request.vehicles)
        for o_idx, order in enumerate(base_request.orders):
            src = order.source_order_id or order.id
            if src not in seen_unassigned_src:
                continue
            pickup_node = v_cnt + o_idx * 2
            seconds = base_request.duration_matrix_seconds[pickup_node][pickup_node + 1]
            if next_sec is not None and math.isfinite(seconds) and seconds >= 0:
                fee = calculate_late_delivery_penalty(
                    order, int(next_sec + seconds), base_request.policy
                )
                fee_by_src[src] = max(fee, fee_by_src.get(src, 0))
        deferred_estimate_vnd = sum(fee_by_src.values())

    final_plan = FleetOptimizationResponse(
        job_id=base_request.job_id,
        status=final_status,
        routes=work_routes,
        transfer_handoffs=synchronized_handoffs(work_routes),
        unassigned_orders=unassigned_list,
        total_distance_km=round(sum(r.total_distance_km for r in work_routes), 2),
        total_duration_minutes=round(sum(r.total_duration_minutes for r in work_routes), 1),
        total_cost_vnd=sum(r.cost.total_cost_vnd for r in work_routes if r.cost is not None),
        deferred_late_penalty_estimate_vnd=deferred_estimate_vnd,
        diagnostics=diags,
        package_contract_version=base_plan.package_contract_version,
    )
    apply_planning_objective(final_req, final_plan)
    return (
        final_plan,
        final_req,
        ResidualSplitSummary(
            split_order_ids=tuple(split_order_ids),
            whole_rescued_order_ids=tuple(whole_rescued_ids),
            rolled_back_order_ids=tuple(rolled_back_ids),
            extra_split_parts=extra_split_parts,
        ),
    )
