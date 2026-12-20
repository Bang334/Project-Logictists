"""Lossless reductions and geometric order splitting before routing search."""

import time
from dataclasses import dataclass
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Set, Tuple

from .interprovincial import (
    align_arrival_with_warehouse_hours,
    build_vehicle_end_node_indices,
    is_driver_compatible_with_vehicle,
    is_order_compatible_with_vehicle_and_warehouses,
    stop_effective_service_seconds,
)
from .models import (
    CargoItem,
    FleetOptimizationRequest,
    FleetVehicle,
    LocationPoint,
    OrderPair,
    StopAction,
    VehicleFloor,
    advance_past_curfews,
)
from .spatial_validator import SpatialValidator
from .packing_rules import resolve_can_rotate, resolve_weight_balance_thresholds
from .stacking import (
    effective_floor_capacity_cm2,
    enforce_spatial_weight_balance_if_needed,
    validate_stop_actions,
)


_GEOMETRY_TOLERANCE = 0.01
_MAX_LAYOUT_CHECK_SECONDS = 0.5
_MIN_LAYOUT_CHECK_SECONDS = 0.05


def _can_serve_order_with_zero_travel_lower_bound(
    request: FleetOptimizationRequest,
    vehicle_index: int,
    order_index: int,
) -> bool:
    """Return whether the slot could serve the order even with zero travel.

    Using a zero-travel lower bound keeps the reduction safe even when a
    provider matrix is asymmetric or does not satisfy the triangle inequality.
    """
    vehicle: FleetVehicle = request.vehicles[vehicle_index]
    order: OrderPair = request.orders[order_index]
    if not is_order_compatible_with_vehicle_and_warehouses(order, vehicle):
        return False

    p_svc, p_key = stop_effective_service_seconds(order, "PICKUP", None)
    pickup_arrival = max(
        float(vehicle.available_start_sec),
        float(order.pickup_window_start_sec),
    )
    pickup_arrival = advance_past_curfews(
        pickup_arrival, p_svc, vehicle.payload_limit_kg, order.pickup_curfew_windows
    )
    pickup_arrival = align_arrival_with_warehouse_hours(
        pickup_arrival, p_svc, order.pickup_location.operating_windows
    )
    if pickup_arrival > order.pickup_window_end_sec:
        return False

    d_svc, _ = stop_effective_service_seconds(order, "DELIVERY", p_key)
    delivery_arrival = max(
        pickup_arrival + p_svc,
        float(order.delivery_window_start_sec),
    )
    delivery_arrival = advance_past_curfews(
        delivery_arrival, d_svc, vehicle.payload_limit_kg, order.delivery_curfew_windows
    )
    delivery_arrival = align_arrival_with_warehouse_hours(
        delivery_arrival, d_svc, order.delivery_location.operating_windows
    )
    if delivery_arrival > order.delivery_window_end_sec:
        return False

    route_end = delivery_arrival + d_svc
    return route_end <= vehicle.available_end_sec


def _drivers_can_cover_vehicles(
    vehicles: List[FleetVehicle], drivers: List
) -> bool:
    if len(drivers) < len(vehicles):
        return False
    adj: List[List[int]] = [
        [
            d_idx
            for d_idx, d in enumerate(drivers)
            if is_driver_compatible_with_vehicle(d, v)
        ]
        for v in vehicles
    ]
    if any(not choices for choices in adj):
        return False
    match_d: Dict[int, int] = {}

    def _dfs(v_idx: int, seen: Set[int]) -> bool:
        for d_idx in adj[v_idx]:
            if d_idx in seen:
                continue
            seen.add(d_idx)
            if d_idx not in match_d or _dfs(match_d[d_idx], seen):
                match_d[d_idx] = v_idx
                return True
        return False

    return all(_dfs(v_idx, set()) for v_idx in range(len(vehicles)))


def prune_unserviceable_virtual_resources(
    request: FleetOptimizationRequest,
) -> Tuple[FleetOptimizationRequest, int]:
    """Remove vehicle/day copies that cannot serve any order.

    Matrix rows and columns are sliced together so node indexes remain aligned.
    If every slot is rejected, the original request is retained; the solver can
    then return its existing evidence-based infeasibility/timeout diagnostics.
    """
    retained_vehicle_indices = [
        vehicle_index
        for vehicle_index in range(len(request.vehicles))
        if any(
            _can_serve_order_with_zero_travel_lower_bound(
                request, vehicle_index, order_index
            )
            for order_index in range(len(request.orders))
        )
    ]
    removed_count = len(request.vehicles) - len(retained_vehicle_indices)
    if removed_count == 0 or not retained_vehicle_indices:
        return request, 0

    reduced = request_with_vehicle_slots(request, retained_vehicle_indices)
    return (reduced, removed_count) if reduced is not None else (request, 0)


def request_with_vehicle_slots(
    request: FleetOptimizationRequest, retained_vehicle_indices: List[int],
    *, require_all_drivers: bool = True,
) -> Optional[FleetOptimizationRequest]:
    """Keep the matching shift days and the corresponding provider matrix nodes."""
    if not retained_vehicle_indices:
        return None
    retained_vehicles = [request.vehicles[index] for index in retained_vehicle_indices]
    retained_days = {vehicle.service_day_index for vehicle in retained_vehicles}
    retained_drivers = [
        driver
        for driver in request.drivers
        if driver.service_day_index in retained_days
    ]
    if not retained_drivers or (
        require_all_drivers and not _drivers_can_cover_vehicles(retained_vehicles, retained_drivers)
    ):
        # Avoid creating a sliced snapshot where compatible drivers are missing.
        return None

    old_vehicle_count = len(request.vehicles)
    base_expected = old_vehicle_count + 2 * len(request.orders)
    retained_node_indices: List[int] = (
        retained_vehicle_indices
        + list(range(old_vehicle_count, base_expected))
    )
    new_base = len(retained_node_indices)
    new_end_indices = build_vehicle_end_node_indices(retained_vehicles, request.orders)
    old_end_indices = build_vehicle_end_node_indices(request.vehicles, request.orders)
    end_nodes = {}
    for new_index, (old_index, vehicle) in enumerate(zip(retained_vehicle_indices, retained_vehicles)):
        if vehicle.end_depot is None:
            continue
        new_end = new_end_indices[new_index]
        if new_end is not None and new_end >= new_base:
            old_end = old_end_indices[old_index]
            if old_end is None or old_end >= len(request.distance_matrix_meters):
                return None
            end_nodes.setdefault(new_end, old_end)
    retained_node_indices.extend(end_nodes[index] for index in sorted(end_nodes))

    payload = request.model_dump()
    payload.update(
        vehicles=[vehicle.model_dump() for vehicle in retained_vehicles],
        drivers=[driver.model_dump() for driver in retained_drivers],
        **request.matrix_payload_for_nodes(retained_node_indices),
    )
    return FleetOptimizationRequest(**payload)


def _cargo_fits_vehicle(
    cargo: CargoItem,
    vehicle: FleetVehicle,
    demo_stacking: Optional[object] = None,
) -> bool:
    if cargo.weight_kg > vehicle.payload_limit_kg + _GEOMETRY_TOLERANCE:
        return False
    if cargo.height_cm > vehicle.height_cm + _GEOMETRY_TOLERANCE:
        return False
    orientations = [(cargo.length_cm, cargo.width_cm)]
    if resolve_can_rotate(cargo, d11_default=True):
        orientations.append((cargo.width_cm, cargo.length_cm))
    return any(
        length <= vehicle.length_cm + _GEOMETRY_TOLERANCE
        and width <= vehicle.width_cm + _GEOMETRY_TOLERANCE
        and (vehicle.door_width_cm is None or width <= vehicle.door_width_cm + _GEOMETRY_TOLERANCE)
        for length, width in orientations
    )


def cargo_fits_vehicle_spec(
    cargo: CargoItem,
    vehicle: FleetVehicle,
    demo_stacking: Optional[object] = None,
) -> bool:
    """Return whether a single package physically fits into a vehicle body and door."""
    return _cargo_fits_vehicle(cargo, vehicle, demo_stacking)


def volume_cm3(box: CargoItem | VehicleFloor) -> float:
    return box.length_cm * box.width_cm * box.height_cm


def _minimum_bin_count_for_total(required: float, capacities: List[float]) -> int:
    accumulated = 0.0
    for idx, cap in enumerate(sorted(capacities, reverse=True)):
        accumulated += cap
        if accumulated + _GEOMETRY_TOLERANCE >= required:
            return idx + 1
    return len(capacities) + 1


def _quick_single_tier_shelf_fits(
    items: List[CargoItem],
    vehicle: FleetVehicle,
    demo_stacking: Optional[object] = None,
) -> bool:
    """Constructive 1-tier (z=0) non-overlapping shelf certificate on an empty vehicle.

    Returns True ONLY when a concrete collision-free 1-layer layout exists inside
    ``[0, L] x [0, W]`` honoring height, door width, rotation, and payload limits.
    Returns False when uncertain (caller then falls back to full 3D validation).
    """
    if not items:
        return True
    total_weight = sum(it.weight_kg for it in items)
    if total_weight > vehicle.payload_limit_kg + _GEOMETRY_TOLERANCE:
        return False
    door_w = vehicle.door_width_cm
    clearance = (
        float(getattr(demo_stacking, "lift_clearance_cm", 0.0) or 0.0)
        if demo_stacking is not None
        else 0.0
    )
    footprints: List[Tuple[float, float]] = []
    for it in items:
        if it.allowed_orientations is not None:
            return False
        if it.height_cm + clearance > vehicle.height_cm + _GEOMETRY_TOLERANCE:
            return False
        l_cm, w_cm = float(it.length_cm), float(it.width_cm)
        can_rot = resolve_can_rotate(it, d11_default=True)
        opts: List[Tuple[float, float]] = []
        if l_cm <= vehicle.length_cm + _GEOMETRY_TOLERANCE and w_cm <= vehicle.width_cm + _GEOMETRY_TOLERANCE:
            if door_w is None or w_cm <= door_w + _GEOMETRY_TOLERANCE:
                opts.append((l_cm, w_cm))
        if can_rot and w_cm <= vehicle.length_cm + _GEOMETRY_TOLERANCE and l_cm <= vehicle.width_cm + _GEOMETRY_TOLERANCE:
            if door_w is None or l_cm <= door_w + _GEOMETRY_TOLERANCE:
                opts.append((w_cm, l_cm))
        if not opts:
            return False
        # Pick orientation with smaller length along X to pack rows tightly across Y.
        opts.sort(key=lambda pair: (pair[0], pair[1]))
        footprints.append(opts[0])

    # Sort descending by row depth (dx) for Next-Fit Decreasing Height shelf packing along X.
    footprints.sort(key=lambda pair: (-pair[0], -pair[1]))
    x_pos = 0.0
    y_pos = 0.0
    row_depth = 0.0
    v_len = float(vehicle.length_cm) + _GEOMETRY_TOLERANCE
    v_wid = float(vehicle.width_cm) + _GEOMETRY_TOLERANCE
    for dx, dy in footprints:
        if y_pos + dy > v_wid:
            x_pos += row_depth
            y_pos = 0.0
            row_depth = 0.0
        if x_pos + dx > v_len or y_pos + dy > v_wid:
            return False
        y_pos += dy
        if dx > row_depth:
            row_depth = dx
    return True


def _vehicle_geometry_key(vehicle: FleetVehicle) -> Tuple[object, ...]:
    return (
        round(vehicle.length_cm, 2),
        round(vehicle.width_cm, 2),
        round(vehicle.height_cm, 2),
        round(vehicle.payload_limit_kg, 2),
        vehicle.door_position,
        round(vehicle.door_width_cm, 2) if vehicle.door_width_cm is not None else None,
    )


def _best_minimum_excess_vehicle_subset(
    sorted_cargo: List[CargoItem],
    bins: List[Tuple[FleetVehicle, List[CargoItem]]],
    vehicle_limit: int,
    total_weight: float,
    total_area: float,
    demo_stacking: Optional[object] = None,
) -> Optional[List[FleetVehicle]]:
    """Find a `vehicle_limit`-vehicle subset minimizing total excess capacity while covering all cargo.

    Groups physical vehicles by identical box geometry so fleet size (e.g. 500 trucks across
    5 box types) stays tiny. Returns None if there is only one box type or search is too wide.
    """
    grouped: Dict[Tuple[object, ...], List[FleetVehicle]] = {}
    for veh, _ in bins:
        grouped.setdefault(_vehicle_geometry_key(veh), []).append(veh)
    if len(grouped) <= 1 or len(grouped) > 12 or vehicle_limit > 6:
        return None

    type_entries = sorted(
        (
            (
                vehs[0].payload_limit_kg,
                effective_floor_capacity_cm2(vehs[0], demo_stacking),
                vehs,
            )
            for vehs in grouped.values()
        ),
        key=lambda row: (row[0], row[1]),
    )
    # Precompute which vehicle types can fit each individual item.
    item_fitting_types: List[int] = []
    for cargo in sorted_cargo:
        mask = 0
        for t_idx, (_, _, vehs) in enumerate(type_entries):
            if _cargo_fits_vehicle(cargo, vehs[0], demo_stacking):
                mask |= 1 << t_idx
        item_fitting_types.append(mask)

    best_score: Optional[Tuple[float, float]] = None
    best_counts: Optional[List[int]] = None
    counts = [0] * len(type_entries)
    n_types = len(type_entries)
    # Suffix max payload/area for branch-and-bound pruning.
    max_pay = max(row[0] for row in type_entries)
    max_area = max(row[1] for row in type_entries)

    def _pick(t_idx: int, remaining_slots: int, acc_w: float, acc_a: float, type_mask: int) -> None:
        nonlocal best_score, best_counts
        if remaining_slots == 0:
            if acc_w + _GEOMETRY_TOLERANCE < total_weight or acc_a + _GEOMETRY_TOLERANCE < total_area:
                return
            if any((mask & type_mask) == 0 for mask in item_fitting_types):
                return
            score = (acc_w - total_weight, acc_a - total_area)
            if best_score is None or score < best_score:
                best_score = score
                best_counts = list(counts)
            return
        if t_idx >= n_types:
            return
        if acc_w + remaining_slots * max_pay + _GEOMETRY_TOLERANCE < total_weight:
            return
        if acc_a + remaining_slots * max_area + _GEOMETRY_TOLERANCE < total_area:
            return
        if best_score is not None and (acc_w - total_weight) > best_score[0] + _GEOMETRY_TOLERANCE:
            return

        pay, area, vehs = type_entries[t_idx]
        max_take = min(remaining_slots, len(vehs))
        for take in range(max_take + 1):
            counts[t_idx] = take
            _pick(
                t_idx + 1,
                remaining_slots - take,
                acc_w + take * pay,
                acc_a + take * area,
                type_mask | ((1 << t_idx) if take > 0 else 0),
            )
        counts[t_idx] = 0

    _pick(0, vehicle_limit, 0.0, 0.0, 0)
    if best_counts is None:
        return None
    chosen: List[FleetVehicle] = []
    for t_idx, take in enumerate(best_counts):
        chosen.extend(type_entries[t_idx][2][:take])
    chosen.sort(
        key=lambda v: (-effective_floor_capacity_cm2(v, demo_stacking), -v.payload_limit_kg)
    )
    return chosen


def _allocate_cargo_to_vehicles(
    items: List[CargoItem],
    physical_vehicles: List[FleetVehicle],
    fits_set_fn,
    min_bins_override: int = 1,
    demo_stacking: Optional[object] = None,
    deadline: Optional[float] = None,
) -> Optional[List[Tuple[FleetVehicle, List[CargoItem]]]]:
    bins: List[Tuple[FleetVehicle, List[CargoItem]]] = sorted(
        [(v, []) for v in physical_vehicles],
        key=lambda pair: (
            -effective_floor_capacity_cm2(pair[0], demo_stacking),
            -pair[0].payload_limit_kg,
        ),
    )
    if not bins:
        return None

    sorted_cargo = sorted(
        items,
        key=lambda c: (
            sum(1 for v in physical_vehicles if _cargo_fits_vehicle(c, v, demo_stacking)),
            -(c.length_cm * c.width_cm),
            -c.weight_kg,
            c.id,
        ),
    )
    total_weight = sum(c.weight_kg for c in sorted_cargo)
    total_volume = sum(map(volume_cm3, sorted_cargo))
    total_area = sum(c.length_cm * c.width_cm for c in sorted_cargo)
    if (
        total_weight > sum(v.payload_limit_kg for v, _ in bins) + _GEOMETRY_TOLERANCE
        or total_area
        > sum(effective_floor_capacity_cm2(v, demo_stacking) for v, _ in bins) + _GEOMETRY_TOLERANCE
    ):
        return None

    min_vehicles = max(
        min_bins_override,
        _minimum_bin_count_for_total(total_volume, [volume_cm3(v) for v, _ in bins]),
        _minimum_bin_count_for_total(
            total_weight, [v.payload_limit_kg for v, _ in bins]
        ),
        _minimum_bin_count_for_total(
            total_area, [effective_floor_capacity_cm2(v, demo_stacking) for v, _ in bins]
        ),
    )
    if min_vehicles > len(bins):
        return None

    # Precompute suffix totals for O(1) capacity pruning in backtracking.
    n_cargo = len(sorted_cargo)
    suffix_weight = [0.0] * (n_cargo + 1)
    suffix_area = [0.0] * (n_cargo + 1)
    for idx in range(n_cargo - 1, -1, -1):
        suffix_weight[idx] = suffix_weight[idx + 1] + sorted_cargo[idx].weight_kg
        suffix_area[idx] = suffix_area[idx + 1] + (
            sorted_cargo[idx].length_cm * sorted_cargo[idx].width_cm
        )

    def _run_search(
        active_bins: List[Tuple[FleetVehicle, List[CargoItem]]],
        vehicle_limit: int,
        state_budget: int,
    ) -> Tuple[Optional[List[Tuple[FleetVehicle, List[CargoItem]]]], bool]:
        bin_eff_areas = [
            effective_floor_capacity_cm2(v, demo_stacking) for v, _ in active_bins
        ]
        bin_weights = [0.0] * len(active_bins)
        bin_areas = [0.0] * len(active_bins)
        for _, b_items in active_bins:
            b_items.clear()
        visited = 0

        def search(cargo_idx: int) -> bool:
            nonlocal visited
            if cargo_idx >= n_cargo:
                used = sum(1 for _, b_items in active_bins if b_items)
                return used >= min_bins_override
            visited += 1
            if visited > state_budget or (
                deadline is not None and (visited & 31) == 0 and time.perf_counter() >= deadline
            ):
                return False

            used_count = 0
            open_rem_weight = 0.0
            open_rem_area = 0.0
            empty_weights: List[float] = []
            empty_areas: List[float] = []
            for idx, (veh, b_items) in enumerate(active_bins):
                if b_items:
                    used_count += 1
                    open_rem_weight += max(0.0, veh.payload_limit_kg - bin_weights[idx])
                    open_rem_area += max(0.0, bin_eff_areas[idx] - bin_areas[idx])
                else:
                    empty_weights.append(veh.payload_limit_kg)
                    empty_areas.append(bin_eff_areas[idx])

            slots_left = vehicle_limit - used_count
            rem_w_needed = suffix_weight[cargo_idx]
            rem_a_needed = suffix_area[cargo_idx]
            if slots_left > 0:
                max_extra_w = sum(sorted(empty_weights, reverse=True)[:slots_left])
                max_extra_a = sum(sorted(empty_areas, reverse=True)[:slots_left])
            else:
                max_extra_w = 0.0
                max_extra_a = 0.0
            if (
                open_rem_weight + max_extra_w + _GEOMETRY_TOLERANCE < rem_w_needed
                or open_rem_area + max_extra_a + _GEOMETRY_TOLERANCE < rem_a_needed
            ):
                return False

            cargo = sorted_cargo[cargo_idx]
            cargo_area = cargo.length_cm * cargo.width_cm
            remaining_items = n_cargo - cargo_idx
            need_new_bins = max(0, min_bins_override - used_count)
            is_opening_final_bin = slots_left == 1

            candidates: List[int] = []
            for idx, (veh, b_items) in enumerate(active_bins):
                is_open = len(b_items) > 0
                if not is_open and used_count >= vehicle_limit:
                    continue
                if is_open and remaining_items <= need_new_bins:
                    continue
                if not is_open and is_opening_final_bin:
                    # Prune final-bin vehicles too small to cover remaining cargo alongside open bins.
                    if (
                        open_rem_weight + veh.payload_limit_kg + _GEOMETRY_TOLERANCE < rem_w_needed
                        or open_rem_area + bin_eff_areas[idx] + _GEOMETRY_TOLERANCE < rem_a_needed
                    ):
                        continue
                if (
                    bin_weights[idx] + cargo.weight_kg > veh.payload_limit_kg + _GEOMETRY_TOLERANCE
                    or bin_areas[idx] + cargo_area > bin_eff_areas[idx] + _GEOMETRY_TOLERANCE
                ):
                    continue
                if fits_set_fn(b_items + [cargo], veh):
                    candidates.append(idx)

            def candidate_sort_key(idx: int) -> Tuple[int, float, float]:
                veh, b_items = active_bins[idx]
                is_open = len(b_items) > 0
                if not is_open:
                    if is_opening_final_bin:
                        # Final bin: prefer the smallest fitting vehicle to avoid wasting large trucks.
                        return (1, bin_eff_areas[idx], veh.payload_limit_kg)
                    return (
                        1,
                        -bin_eff_areas[idx],
                        -veh.payload_limit_kg,
                    )
                rem_area = bin_eff_areas[idx] - (bin_areas[idx] + cargo_area)
                rem_weight = veh.payload_limit_kg - (bin_weights[idx] + cargo.weight_kg)
                return (0, rem_area, rem_weight)

            candidates.sort(key=candidate_sort_key)
            tried_signatures: Set[Tuple[object, ...]] = set()
            for idx in candidates:
                veh, b_items = active_bins[idx]
                sig = (
                    _vehicle_geometry_key(veh),
                    tuple(
                        (round(it.length_cm, 2), round(it.width_cm, 2), round(it.weight_kg, 2))
                        for it in b_items
                    ),
                )
                if sig in tried_signatures:
                    continue
                tried_signatures.add(sig)

                b_items.append(cargo)
                bin_weights[idx] += cargo.weight_kg
                bin_areas[idx] += cargo_area
                if search(cargo_idx + 1):
                    return True
                b_items.pop()
                bin_weights[idx] -= cargo.weight_kg
                bin_areas[idx] -= cargo_area
                if visited > state_budget or (
                    deadline is not None and time.perf_counter() >= deadline
                ):
                    return False
            return False

        if search(0):
            return [(v, list(b_items)) for v, b_items in active_bins if b_items], False
        return None, visited > state_budget or (
            deadline is not None and time.perf_counter() >= deadline
        )

    max_states = 50_000
    for vehicle_limit in range(min_vehicles, len(bins) + 1):
        if deadline is not None and time.perf_counter() >= deadline:
            return None
        # First try the tightest minimum-excess k-vehicle combination (e.g. 10T+8T or 8T+8T+8T)
        # with a bounded probe budget so we preserve larger trucks whenever geometry permits.
        tight_subset = _best_minimum_excess_vehicle_subset(
            sorted_cargo,
            bins,
            vehicle_limit,
            total_weight,
            total_area,
            demo_stacking=demo_stacking,
        )
        if tight_subset is not None:
            tight_bins = [(v, []) for v in tight_subset]
            tight_result, _ = _run_search(tight_bins, vehicle_limit, min(4_000, max_states // 4))
            if tight_result is not None:
                return tight_result

        full_result, hit_limit = _run_search(bins, vehicle_limit, max_states)
        if full_result is not None:
            return full_result
        if hit_limit:
            return None

    return None


@dataclass(frozen=True)
class OrderSplitOutcome:
    request: FleetOptimizationRequest
    split_order_count: int
    unchecked_order_count: int


def expand_request_for_split_orders(
    request: FleetOptimizationRequest,
    new_orders: Sequence[OrderPair],
    order_origin_indices: Sequence[int],
) -> FleetOptimizationRequest:
    """Build a request replacing split orders while cloning exact matrix rows/cols."""
    vehicle_count = len(request.vehicles)
    base_expected = vehicle_count + 2 * len(request.orders)
    expanded_node_indices: List[int] = list(range(vehicle_count))
    for origin_idx in order_origin_indices:
        expanded_node_indices.append(vehicle_count + 2 * origin_idx)
        expanded_node_indices.append(vehicle_count + 2 * origin_idx + 1)
    expanded_node_indices.extend(range(base_expected, len(request.distance_matrix_meters)))

    payload = request.model_dump()
    payload.update(
        orders=[o.model_dump() for o in new_orders],
        **request.matrix_payload_for_nodes(expanded_node_indices),
    )
    return FleetOptimizationRequest(**payload)


def build_split_order_parts(
    order: OrderPair,
    parts: Sequence[Tuple[Optional[FleetVehicle], Sequence[CargoItem]]],
    *,
    allowed_source_ids_per_part: Optional[Sequence[Optional[List[str]]]] = None,
    candidate_vehicles: Sequence[FleetVehicle] = (),
    cargo_set_fits_fn: Optional[Callable[[List[CargoItem], FleetVehicle], Optional[bool]]] = None,
) -> List[OrderPair]:
    """Create canonical ``<order.id>::split:<n>`` allocations from ordered item subsets."""
    total_items = max(1, len(order.items))
    part_count = len(parts)
    source_order_id = order.source_order_id or order.id
    source_order_number = order.source_order_number or order.order_number
    split_group_id = order.split_group_id or source_order_id
    base_pickup_id = (
        order.pickup_location.source_location_id or order.pickup_location.id
    )
    base_delivery_id = (
        order.delivery_location.source_location_id or order.delivery_location.id
    )

    built_parts: List[OrderPair] = []
    for part_idx, (bin_vehicle, bin_items) in enumerate(parts, start=1):
        explicit_allowed = (
            allowed_source_ids_per_part[part_idx - 1]
            if allowed_source_ids_per_part is not None
            else None
        )
        if explicit_allowed is not None:
            compatible_source_ids: Optional[List[str]] = list(explicit_allowed)
        elif bin_vehicle is not None:
            primary_source_id = bin_vehicle.source_vehicle_id or bin_vehicle.id
            compatible_source_ids = [primary_source_id]
            geometry_fit_cache: Dict[Tuple[object, ...], bool] = {
                _vehicle_geometry_key(bin_vehicle): True
            }
            for veh in candidate_vehicles:
                vid = veh.source_vehicle_id or veh.id
                if vid in compatible_source_ids:
                    continue
                g_key = _vehicle_geometry_key(veh)
                fits_geom = geometry_fit_cache.get(g_key)
                if fits_geom is None and cargo_set_fits_fn is not None:
                    fits_geom = bool(cargo_set_fits_fn(list(bin_items), veh))
                    geometry_fit_cache[g_key] = fits_geom
                if fits_geom:
                    compatible_source_ids.append(vid)
        else:
            compatible_source_ids = order.allowed_source_vehicle_ids

        share = len(bin_items) / total_items
        part_payload = order.model_dump()
        part_payload.update(
            id=f"{order.id}::split:{part_idx}",
            source_order_id=source_order_id,
            source_order_number=source_order_number,
            split_group_id=split_group_id,
            allowed_source_vehicle_ids=compatible_source_ids,
            order_number=f"{order.order_number} ({part_idx}/{part_count})",
            pickup_location=order.pickup_location.model_copy(
                update={
                    "id": f"{order.pickup_location.id}::split:{part_idx}",
                    "source_location_id": base_pickup_id,
                }
            ).model_dump(),
            delivery_location=order.delivery_location.model_copy(
                update={
                    "id": f"{order.delivery_location.id}::split:{part_idx}",
                    "source_location_id": base_delivery_id,
                }
            ).model_dump(),
            items=[item.model_dump() for item in bin_items],
            order_value_vnd=round(order.order_value_vnd * share),
        )
        built_parts.append(OrderPair(**part_payload))
    return built_parts


def split_infeasible_orders_across_fleet(
    request: FleetOptimizationRequest,
    force_split_order_ids: Optional[Set[str]] = None,
) -> Tuple[FleetOptimizationRequest, int]:
    """Split multi-package orders that cannot fit onto any single vehicle.

    Uses weight/area bounds and bounded 2D floor validation. Search-limit
    results keep the original order for the solver to validate; they do not
    prove a split is required. Negative checks such as two 60x60 packages on
    a 100x100 floor (GK05) still permit geometrically checked split bins.
    """
    outcome = split_orders_within_deadline(request, force_split_order_ids)
    return outcome.request, outcome.split_order_count


def _sorted_physical_vehicles(request: FleetOptimizationRequest) -> List[FleetVehicle]:
    physical_by_source: Dict[str, FleetVehicle] = {}
    for vehicle in request.vehicles:
        key = vehicle.source_vehicle_id or vehicle.id
        if key not in physical_by_source:
            physical_by_source[key] = vehicle
    # Largest floors first: the first fitting vehicle ends the any() check, so
    # orders that fit somewhere need a single layout validation in most cases.
    return sorted(
        physical_by_source.values(),
        key=lambda v: (
            -effective_floor_capacity_cm2(v, request.demo_stacking),
            -v.payload_limit_kg,
        ),
    )


class _CargoFitProbe:
    """Cached single-vehicle spatial fit probe shared by pre-split and holdout detection."""

    def __init__(
        self,
        request: FleetOptimizationRequest,
        *,
        deadline: Optional[float] = None,
    ) -> None:
        self.request = request
        self.deadline = deadline
        self.fit_cache: Dict[Tuple[object, ...], Optional[bool]] = {}
        self.stacking_cache_tag = (
            request.demo_stacking.model_dump_json() if request.demo_stacking else None
        )
        self.enforce_weight_balance, _, _ = resolve_weight_balance_thresholds(
            request.demo_stacking, request.policy
        )
        self.owner_matters = bool(
            request.demo_stacking is not None
            and getattr(request.demo_stacking, "owner_mode", "ANY_CUSTOMER") != "ANY_CUSTOMER"
        )
        self.is_deadline_hit_for_order = False

    def remaining_seconds(self) -> Optional[float]:
        return None if self.deadline is None else self.deadline - time.perf_counter()

    def _normalized_owner_tags(self, items: List[CargoItem]) -> List[int]:
        if not self.owner_matters:
            return [0] * len(items)
        seen_owners: Dict[object, int] = {}
        tags: List[int] = []
        for it in items:
            raw = it.customer_id or it.order_id
            tag = seen_owners.get(raw)
            if tag is None:
                tag = len(seen_owners)
                seen_owners[raw] = tag
            tags.append(tag)
        return tags

    def cargo_set_fits_vehicle(
        self,
        items: List[CargoItem],
        vehicle: FleetVehicle,
    ) -> Optional[bool]:
        if not items:
            return True
        if not all(_cargo_fits_vehicle(item, vehicle, self.request.demo_stacking) for item in items):
            return False
        total_weight = sum(item.weight_kg for item in items)
        if total_weight > vehicle.payload_limit_kg + _GEOMETRY_TOLERANCE:
            return False
        if sum(map(volume_cm3, items)) > volume_cm3(vehicle) + _GEOMETRY_TOLERANCE:
            return False
        total_area = sum(item.length_cm * item.width_cm for item in items)
        if (
            total_area
            > effective_floor_capacity_cm2(vehicle, self.request.demo_stacking) + _GEOMETRY_TOLERANCE
        ):
            return False
        if len(items) == 1:
            return True

        owner_tags = self._normalized_owner_tags(items)
        cache_key = (
            _vehicle_geometry_key(vehicle),
            tuple(
                sorted(
                    (
                        round(it.length_cm, 2),
                        round(it.width_cm, 2),
                        round(it.height_cm, 2),
                        round(it.weight_kg, 2),
                        it.can_rotate,
                        # Keep optional fields sortable without changing the actual packing rules.
                        (it.allowed_orientations is not None, tuple(it.allowed_orientations or ())),
                        it.cargo_kind,
                        it.allow_upper_tier,
                        it.no_top_load_requested,
                        (it.max_top_load_g is not None, it.max_top_load_g),
                        owner_tag,
                    )
                    for it, owner_tag in zip(items, owner_tags)
                )
            ),
            self.stacking_cache_tag,
        )
        if cache_key in self.fit_cache:
            return self.fit_cache[cache_key]
        remaining = self.remaining_seconds()
        if remaining is not None and remaining <= _MIN_LAYOUT_CHECK_SECONDS:
            # Unknown because of the time cap; never cached so it cannot be
            # mistaken for a geometric result.
            self.is_deadline_hit_for_order = True
            return None

        stops = [
            StopAction(
                stop_id="pickup",
                sequence=1,
                stop_type="PICKUP",
                address="Pickup",
                latitude=0.0,
                longitude=0.0,
                items_to_load=items,
                items_to_unload=[],
            ),
            StopAction(
                stop_id="delivery",
                sequence=2,
                stop_type="DELIVERY",
                address="Delivery",
                latitude=0.0,
                longitude=0.0,
                items_to_load=[],
                items_to_unload=[item.id for item in items],
            ),
        ]
        result = enforce_spatial_weight_balance_if_needed(
            self.request.demo_stacking,
            validate_stop_actions(
                self.request.demo_stacking,
                vehicle,
                stops,
                max_search_nodes=2_500,
                max_time_seconds=(
                    _MAX_LAYOUT_CHECK_SECONDS
                    if remaining is None
                    else min(_MAX_LAYOUT_CHECK_SECONDS, remaining)
                ),
            ),
            cost_policy=self.request.policy,
        )
        # A search limit leaves feasibility unknown. It must neither force an
        # extra order trip nor count as a verified packing for a split bin.
        fit = None if result.violation_code == "PLACEMENT_SEARCH_LIMIT_REACHED" else result.is_valid
        self.fit_cache[cache_key] = fit
        return fit

    def fits_any_single_vehicle(
        self,
        order: OrderPair,
        all_physical_vehicles: Sequence[FleetVehicle],
    ) -> bool:
        checked_geometries: Set[Tuple[object, ...]] = set()
        for veh in all_physical_vehicles:
            g_key = _vehicle_geometry_key(veh)
            if g_key in checked_geometries:
                continue
            if not is_order_compatible_with_vehicle_and_warehouses(order, veh):
                continue
            checked_geometries.add(g_key)
            if not self.enforce_weight_balance and _quick_single_tier_shelf_fits(
                order.items, veh, self.request.demo_stacking
            ):
                return True
            if self.cargo_set_fits_vehicle(order.items, veh) is not False:
                return True
        return False

    def compatible_unique_geometries(
        self,
        order: OrderPair,
        all_physical_vehicles: Sequence[FleetVehicle],
    ) -> Tuple[List[FleetVehicle], List[FleetVehicle]]:
        candidate_vehicles = [
            v
            for v in all_physical_vehicles
            if is_order_compatible_with_vehicle_and_warehouses(order, v)
        ]
        unique_geometry_vehicles: List[FleetVehicle] = []
        seen_geometries: Set[Tuple[object, ...]] = set()
        for veh in candidate_vehicles:
            g_key = _vehicle_geometry_key(veh)
            if g_key not in seen_geometries:
                seen_geometries.add(g_key)
                unique_geometry_vehicles.append(veh)
        return candidate_vehicles, unique_geometry_vehicles

    def each_item_fits_some_vehicle(
        self,
        order: OrderPair,
        unique_geometry_vehicles: Sequence[FleetVehicle],
    ) -> bool:
        return all(
            any(_cargo_fits_vehicle(item, vehicle, self.request.demo_stacking) for vehicle in unique_geometry_vehicles)
            for item in order.items
        )


def find_oversized_splittable_order_ids(
    request: FleetOptimizationRequest,
    *,
    deadline: Optional[float] = None,
) -> Tuple[Set[str], int]:
    """Identify multi-package orders that cannot fit any single compatible vehicle.

    Returns ``(holdout_order_ids, unchecked_order_count)`` where ``holdout_order_ids``
    contains orders eligible for Phase 2 dynamic residual splitting.
    """
    all_physical_vehicles = _sorted_physical_vehicles(request)
    if len(all_physical_vehicles) <= 1:
        return set(), 0

    probe = _CargoFitProbe(request, deadline=deadline)
    oversized_ids: Set[str] = set()
    unchecked_count = 0
    for order in request.orders:
        if probe.is_deadline_hit_for_order:
            unchecked_count += 1
            probe.is_deadline_hit_for_order = False
        if len(order.items) <= 1 or "::split:" in order.id:
            continue
        if probe.fits_any_single_vehicle(order, all_physical_vehicles):
            continue
        _, unique_geoms = probe.compatible_unique_geometries(order, all_physical_vehicles)
        if not unique_geoms or not probe.each_item_fits_some_vehicle(order, unique_geoms):
            continue
        oversized_ids.add(order.id)

    if probe.is_deadline_hit_for_order:
        unchecked_count += 1
    return oversized_ids, unchecked_count


def balanced_package_groups(order: OrderPair, count: int) -> List[List[CargoItem]]:
    """Balance the larger of each package's shares of total weight and volume."""
    total_volume = sum(map(volume_cm3, order.items))
    total_weight = max(order.total_weight_kg, 1e-9)

    def size(item: CargoItem) -> float:
        return max(volume_cm3(item) / total_volume, item.weight_kg / total_weight)

    groups: List[List[CargoItem]] = [[] for _ in range(count)]
    loads = [0.0] * count
    for item in sorted(order.items, key=size, reverse=True):
        slot = min(range(count), key=loads.__getitem__)
        groups[slot].append(item)
        loads[slot] += size(item)
    return groups


def balanced_split_seed(
    request: FleetOptimizationRequest, targets: Set[str], deadline: float,
    *, extra_part: bool = False,
) -> Optional[FleetOptimizationRequest]:
    """Try balanced whole-package groups before searching tighter combinations."""
    probe = _CargoFitProbe(request, deadline=deadline)
    fleet = _sorted_physical_vehicles(request)
    expanded: List[OrderPair] = []
    origins: List[int] = []
    for idx, order in enumerate(request.orders):
        if order.id not in targets:
            expanded.append(order)
            origins.append(idx)
            continue
        compatible, geometries = probe.compatible_unique_geometries(order, fleet)
        if not compatible or order.split_group_id:
            return None
        limit = min(len(compatible), len(order.items))
        if limit < 2:
            return None
        bulky = sum(map(volume_cm3, order.items)) > max(map(volume_cm3, compatible))
        for count in range(min(3, limit) if extra_part and bulky else 2, limit + 1):
            if time.perf_counter() >= deadline:
                return None
            groups = balanced_package_groups(order, count)
            # A layout certificate for one layer is only a filter. The solver
            # must still validate the actual vehicle, schedule and all 3D moves.
            if all(any(_quick_single_tier_shelf_fits(part, v, request.demo_stacking)
                       for v in geometries) for part in groups):
                expanded.extend(build_split_order_parts(order, [(None, part) for part in groups]))
                origins.extend([idx] * count)
                break
        else:
            return None
    return expand_request_for_split_orders(request, expanded, origins)


def split_orders_within_deadline(
    request: FleetOptimizationRequest,
    force_split_order_ids: Optional[Set[str]] = None,
    deadline: Optional[float] = None,
    target_order_ids: Optional[Set[str]] = None,
) -> OrderSplitOutcome:
    """Same reduction as ``split_infeasible_orders_across_fleet`` with a time cap.

    ``deadline`` is a ``time.perf_counter()`` instant. Once it passes, the
    remaining orders are kept unsplit (feasibility unknown) instead of being
    validated, because each layout check can cost hundreds of milliseconds and
    must not consume the whole optimization budget.
    """
    all_physical_vehicles = _sorted_physical_vehicles(request)
    if len(all_physical_vehicles) <= 1:
        return OrderSplitOutcome(request, 0, 0)

    probe = _CargoFitProbe(request, deadline=deadline)
    new_orders: List[OrderPair] = []
    order_origin_indices: List[int] = []
    split_count = 0
    unchecked_order_count = 0

    for order_idx, order in enumerate(request.orders):
        if probe.is_deadline_hit_for_order:
            unchecked_order_count += 1
            probe.is_deadline_hit_for_order = False
        if (
            len(order.items) <= 1
            or "::split:" in order.id
            or (
                target_order_ids is not None
                and order.id not in target_order_ids
                and (order.source_order_id or order.id) not in target_order_ids
            )
        ):
            new_orders.append(order)
            order_origin_indices.append(order_idx)
            continue

        force_split = bool(
            force_split_order_ids
            and (
                order.id in force_split_order_ids
                or (order.source_order_id and order.source_order_id in force_split_order_ids)
            )
        )

        # Fast lazy probe: stop at the first compatible vehicle that fits the whole order
        # (avoids checking compatibility against every physical vehicle in large fleets).
        if not force_split and probe.fits_any_single_vehicle(order, all_physical_vehicles):
            new_orders.append(order)
            order_origin_indices.append(order_idx)
            continue

        candidate_vehicles, unique_geometry_vehicles = probe.compatible_unique_geometries(
            order, all_physical_vehicles
        )
        if not probe.each_item_fits_some_vehicle(order, unique_geometry_vehicles):
            new_orders.append(order)
            order_origin_indices.append(order_idx)
            continue

        used_bins = _allocate_cargo_to_vehicles(
            order.items,
            candidate_vehicles,
            lambda items, vehicle: probe.cargo_set_fits_vehicle(items, vehicle) is True,
            min_bins_override=2 if force_split else 1,
            demo_stacking=request.demo_stacking,
            deadline=deadline,
        )
        if not used_bins or len(used_bins) <= 1:
            new_orders.append(order)
            order_origin_indices.append(order_idx)
            continue

        split_count += 1
        built_parts = build_split_order_parts(
            order,
            [(bin_vehicle, bin_items) for bin_vehicle, bin_items in used_bins],
            candidate_vehicles=candidate_vehicles,
            cargo_set_fits_fn=probe.cargo_set_fits_vehicle,
        )
        new_orders.extend(built_parts)
        order_origin_indices.extend([order_idx] * len(built_parts))

    if probe.is_deadline_hit_for_order:
        unchecked_order_count += 1

    if split_count == 0:
        return OrderSplitOutcome(request, 0, unchecked_order_count)

    return OrderSplitOutcome(
        expand_request_for_split_orders(request, new_orders, order_origin_indices),
        split_count,
        unchecked_order_count,
    )
