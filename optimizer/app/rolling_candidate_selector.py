"""Whole-hub corridor & backhaul candidate selection for rolling multi-day dispatch."""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from typing import Sequence

from .interprovincial import (
    is_order_compatible_with_vehicle_and_warehouses,
    location_identity,
)
from .models import CostPolicy, FleetVehicle, OrderPair
from .route_costing import calculate_late_delivery_penalty

DEFAULT_HUB_RADIUS_SEC = 4_500.0
AGE_PRIORITY_BUCKET_SEC = 7_200
BASE_SHARD_CREW_COUNT = 50
BASE_SHARD_MAX_CANDIDATES = 500
HARD_MAX_ROLLING_CANDIDATES = 10_000
BASE_SHARD_MAX_PACKAGES = 4_000
HARD_MAX_ROLLING_PACKAGES = 80_000


def compute_fleet_scaled_rolling_caps(
    *,
    matched_crew_count: int,
    estimated_order_count: int,
    required_order_count: int = 0,
    effective_search_seconds: float | int | None = None,
    candidate_multiplier: float = 3.0,
    add_required_on_top: bool = True,
) -> tuple[int, int]:
    """Scale rolling candidate `(order_cap, package_cap)` with matched fleet crews."""
    safe_crews = max(1, int(matched_crew_count))
    safe_required = max(0, int(required_order_count))
    shard_scale = max(1.0, safe_crews / BASE_SHARD_CREW_COUNT)
    max_order_ceiling = min(
        HARD_MAX_ROLLING_CANDIDATES,
        max(
            BASE_SHARD_MAX_CANDIDATES,
            math.ceil(BASE_SHARD_MAX_CANDIDATES * shard_scale),
            safe_required,
        ),
    )
    raw_target = math.ceil(max(1, int(estimated_order_count)) * candidate_multiplier) + (
        safe_required if add_required_on_top else 0
    )
    order_cap = max(safe_required, min(max_order_ceiling, raw_target))
    per_shard_pkg = (
        min(BASE_SHARD_MAX_PACKAGES, max(600, int(float(effective_search_seconds) * 17)))
        if effective_search_seconds is not None
        else BASE_SHARD_MAX_PACKAGES
    )
    package_cap = min(
        HARD_MAX_ROLLING_PACKAGES,
        math.ceil(per_shard_pkg * shard_scale),
    )
    return order_cap, package_cap


def group_locations_into_hubs(
    loc_rep_node: dict[str, int],
    durations: Sequence[Sequence[float]],
    hub_radius_sec: float = DEFAULT_HUB_RADIUS_SEC,
    loc_weights: dict[str, int] | None = None,
) -> dict[str, str]:
    """Cluster nearby warehouses within `hub_radius_sec` of a hub medoid (no transitive chaining)."""
    loc_keys = list(loc_rep_node.keys())
    if hub_radius_sec <= 0 or len(loc_keys) <= 1:
        return {key: key for key in loc_keys}

    ordered_keys = sorted(
        loc_keys,
        key=lambda key: (-(loc_weights.get(key, 1) if loc_weights else 1), key),
    )

    def _pair_sec(key_a: str, key_b: str) -> float:
        if key_a == key_b:
            return 0.0
        node_a = loc_rep_node[key_a]
        node_b = loc_rep_node[key_b]
        dur_ab = float(durations[node_a][node_b])
        dur_ba = float(durations[node_b][node_a])
        if math.isfinite(dur_ab) and math.isfinite(dur_ba):
            return min(dur_ab, dur_ba)
        return math.inf

    centers: list[str] = []
    for key in ordered_keys:
        if any(_pair_sec(key, center) <= hub_radius_sec for center in centers):
            continue
        centers.append(key)

    assignments: dict[str, str] = {}
    for key in loc_keys:
        best_center = key
        best_dur = math.inf
        for center in centers:
            dur = _pair_sec(key, center)
            if dur <= hub_radius_sec and dur < best_dur - 1e-9:
                best_dur = dur
                best_center = center
        assignments[key] = best_center
    return assignments


def select_rolling_dispatch_candidates(
    waiting: Sequence[OrderPair],
    required_ids: set[str],
    matched_vehicles: Sequence[tuple[int, FleetVehicle]],
    durations: Sequence[Sequence[float]],
    order_node_indexes: dict[str, int],
    policy: CostPolicy | None,
    next_dispatch_sec: int | None,
    *,
    package_cap: int,
    order_cap: int,
    hub_radius_sec: float = DEFAULT_HUB_RADIUS_SEC,
) -> list[OrderPair]:
    """Select daily rolling candidates up to `(package_cap, order_cap)` without stranding hub tails.

    - Tier 1 (Full Fit): When all waiting orders fit inside `order_cap` and `package_cap`,
      returns the complete waiting list unchanged.
    - Tier 2 (Whole-Hub Corridor Bundling + Closed-Loop Backhaul):
      1) Always admits `required_ids` and SLA-urgent orders (orders that would incur a late
         delivery penalty if deferred to `next_dispatch_sec`).
      2) Clusters nearby warehouses (`<= hub_radius_sec` road time) into regional hubs and
         admits WHOLE hubs in priority order (oldest backlog bucket + local crew presence).
         Unopened hubs defer intact to the next dispatch wave instead of stranding 15-20%
         leftovers across every warehouse.
      3) Pulls closed-loop return orders (`backhauls`) from deferred hubs back to opened hubs,
         prioritizing multi-item / heavy orders first.
      4) Fills any remaining package/order headroom using complete O-D lanes first and
         heavy-anchor orders (`-item_count, -weight_kg`) before small 1-4 package orders,
         preserving easy 3D active-route insertions for later waves.
    """
    if not waiting or order_cap <= 0:
        return []

    total_waiting_pkgs = sum(len(order.items) for order in waiting)
    if len(waiting) <= order_cap and total_waiting_pkgs <= package_cap:
        return list(waiting)

    loc_rep_node: dict[str, int] = {}
    loc_weights: Counter[str] = Counter()
    depot_vehicle_count: Counter[str] = Counter()
    for vehicle_node, vehicle in matched_vehicles:
        depot_key = location_identity(vehicle.depot)
        loc_rep_node.setdefault(depot_key, vehicle_node)
        depot_vehicle_count[depot_key] += 1
        loc_weights[depot_key] += 3

    for order in waiting:
        pickup_key = location_identity(order.pickup_location)
        delivery_key = location_identity(order.delivery_location)
        pickup_node = order_node_indexes[order.id]
        loc_rep_node.setdefault(pickup_key, pickup_node)
        loc_rep_node.setdefault(delivery_key, pickup_node + 1)
        loc_weights[pickup_key] += 2
        loc_weights[delivery_key] += 1

    hub_of = group_locations_into_hubs(loc_rep_node, durations, hub_radius_sec, loc_weights=dict(loc_weights))
    hub_vehicles: Counter[str] = Counter()
    for depot_key, count in depot_vehicle_count.items():
        hub_vehicles[hub_of[depot_key]] += count

    selected: list[OrderPair] = []
    selected_ids: set[str] = set()
    total_pkgs = 0

    def try_admit(order: OrderPair, *, is_mandatory: bool = False) -> bool:
        nonlocal total_pkgs
        if order.id in selected_ids:
            return True
        item_count = len(order.items)
        if not is_mandatory and selected and (total_pkgs + item_count > package_cap or len(selected) >= order_cap):
            return False
        selected.append(order)
        selected_ids.add(order.id)
        total_pkgs += item_count
        return True

    # 1) Mandatory required orders, expiring hard-window orders & SLA-urgent orders
    for order in waiting:
        if order.id in required_ids:
            try_admit(order, is_mandatory=True)

    def is_feasible_for_wave_fleet(order: OrderPair) -> bool:
        if not matched_vehicles:
            return True
        return any(
            order.pickup_window_start_sec <= vehicle.available_end_sec
            and order.pickup_window_end_sec >= vehicle.available_start_sec
            and is_order_compatible_with_vehicle_and_warehouses(order, vehicle)
            for _, vehicle in matched_vehicles
        )

    if next_dispatch_sec is not None:
        expiring_window_orders: list[tuple[int, int, str, OrderPair]] = []
        for order in waiting:
            if order.id in selected_ids or not is_feasible_for_wave_fleet(order):
                continue
            pickup_node = order_node_indexes[order.id]
            direct_sec = durations[pickup_node][pickup_node + 1]
            min_deliv_if_deferred = (
                next_dispatch_sec + direct_sec
                if math.isfinite(direct_sec) and direct_sec >= 0
                else float(next_dispatch_sec)
            )
            if (
                order.pickup_window_end_sec < next_dispatch_sec
                or min_deliv_if_deferred > order.delivery_window_end_sec
            ):
                deadline_key = min(order.pickup_window_end_sec, order.delivery_window_end_sec)
                expiring_window_orders.append((deadline_key, order.ordered_at_sec, order.id, order))
        expiring_window_orders.sort(key=lambda row: row[:3])
        for _, _, _, order in expiring_window_orders:
            try_admit(order)

    if policy is not None and next_dispatch_sec is not None:
        urgent_candidates: list[tuple[int, int, str, OrderPair]] = []
        for order in waiting:
            if order.id in selected_ids or not is_feasible_for_wave_fleet(order):
                continue
            pickup_node = order_node_indexes[order.id]
            direct_sec = durations[pickup_node][pickup_node + 1]
            if math.isfinite(direct_sec) and direct_sec >= 0:
                penalty = calculate_late_delivery_penalty(order, int(next_dispatch_sec + direct_sec), policy)
                if penalty > 0:
                    urgent_candidates.append((-penalty, order.ordered_at_sec, order.id, order))
        urgent_candidates.sort(key=lambda row: row[:3])
        for _, _, _, order in urgent_candidates:
            try_admit(order)

    # Group remaining vehicle-compatible orders by pickup hub
    hub_orders: dict[str, list[OrderPair]] = defaultdict(list)
    incompatible_orders: list[OrderPair] = []
    for order in waiting:
        if order.id in selected_ids:
            continue
        if not is_feasible_for_wave_fleet(order):
            incompatible_orders.append(order)
            continue
        pickup_hub = hub_of[location_identity(order.pickup_location)]
        hub_orders[pickup_hub].append(order)

    # Single-hub fast path: preserve pure age order up to (order_cap, package_cap)
    distinct_hubs = set(hub_orders.keys()) | {
        hub_of[location_identity(order.pickup_location)] for order in selected
    }
    if len(distinct_hubs) <= 1:
        for order in waiting:
            if order.id in selected_ids:
                continue
            item_count = len(order.items)
            if selected and (total_pkgs + item_count > package_cap or len(selected) >= order_cap):
                break
            try_admit(order)
        order_rank = {order.id: idx for idx, order in enumerate(waiting)}
        selected.sort(key=lambda order: order_rank[order.id])
        return selected

    forced_hubs = {
        hub_of[location_identity(order.pickup_location)]
        for order in selected
        if order.id in required_ids
    }

    def hub_priority_key(entry: tuple[str, list[OrderPair]]) -> tuple[int, int, int, int, str]:
        hub_id, orders_in_hub = entry
        oldest_sec = min(order.ordered_at_sec for order in orders_in_hub)
        age_bucket = oldest_sec // AGE_PRIORITY_BUCKET_SEC
        has_local_fleet = 1 if hub_vehicles[hub_id] > 0 else 0
        return (0 if hub_id in forced_hubs else 1, age_bucket, -has_local_fleet, oldest_sec, hub_id)

    ranked_hubs = sorted(hub_orders.items(), key=hub_priority_key)
    opened_hubs: set[str] = set(forced_hubs)
    opened_dest_hubs: Counter[str] = Counter(
        hub_of[location_identity(order.delivery_location)] for order in selected
    )
    deferred_hubs: list[tuple[str, list[OrderPair]]] = []
    deferred_hub_ids: set[str] = set()
    outbound_budget_orders: Counter[str] = Counter()
    outbound_budget_pkgs: Counter[str] = Counter()

    def record_outbound(order: OrderPair) -> None:
        p_hub = hub_of[location_identity(order.pickup_location)]
        d_hub = hub_of[location_identity(order.delivery_location)]
        opened_dest_hubs[d_hub] += 1
        if d_hub != p_hub:
            outbound_budget_orders[d_hub] += 1
            outbound_budget_pkgs[d_hub] += len(order.items)

    def can_hub_fit_whole(orders_in_hub: Sequence[OrderPair]) -> bool:
        rem = [order for order in orders_in_hub if order.id not in selected_ids]
        if not rem:
            return True
        rem_pkgs = sum(len(order.items) for order in rem)
        return total_pkgs + rem_pkgs <= package_cap and len(selected) + len(rem) <= order_cap

    def pull_interleaved_backhauls(dest_hub: str, target_return_hubs: set[str]) -> None:
        if dest_hub in opened_hubs or total_pkgs >= package_cap or len(selected) >= order_cap:
            return
        dest_orders = hub_orders.get(dest_hub)
        if not dest_orders:
            return
        rem_budget_pkgs = outbound_budget_pkgs[dest_hub]
        rem_budget_orders = outbound_budget_orders[dest_hub]
        if rem_budget_pkgs <= 0 and rem_budget_orders <= 0:
            return
        uses_pkg_budget = rem_budget_pkgs > 0
        candidates = sorted(
            (
                order
                for order in dest_orders
                if order.id not in selected_ids
                and hub_of[location_identity(order.delivery_location)] in target_return_hubs
            ),
            key=lambda order: (-len(order.items), -order.total_weight_kg, order.ordered_at_sec, order.id),
        )
        for order in candidates:
            if total_pkgs >= package_cap or len(selected) >= order_cap:
                break
            if (outbound_budget_pkgs[dest_hub] <= 0) if uses_pkg_budget else (outbound_budget_orders[dest_hub] <= 0):
                break
            if try_admit(order):
                opened_dest_hubs[hub_of[location_identity(order.delivery_location)]] += 1
                outbound_budget_orders[dest_hub] = max(0, outbound_budget_orders[dest_hub] - 1)
                outbound_budget_pkgs[dest_hub] = max(0, outbound_budget_pkgs[dest_hub] - len(order.items))

    def admit_destinations_backhauls(touched_dests: set[str], return_hubs: set[str]) -> None:
        for d_hub in sorted(touched_dests):
            if d_hub in opened_hubs:
                continue
            dest_orders = hub_orders.get(d_hub)
            if not dest_orders:
                continue
            if d_hub in deferred_hub_ids or not can_hub_fit_whole(dest_orders):
                pull_interleaved_backhauls(d_hub, return_hubs)

    # 2) Whole-Hub Admission + Oversized-Hub Corridor Soft-Split + Interleaved Backhaul Pull
    for hub_id, orders_in_hub in ranked_hubs:
        rem_orders = [order for order in orders_in_hub if order.id not in selected_ids]
        if not rem_orders:
            opened_hubs.add(hub_id)
            continue
        hub_pkg_count = sum(len(order.items) for order in rem_orders)
        if total_pkgs + hub_pkg_count <= package_cap and len(selected) + len(rem_orders) <= order_cap:
            touched_dests: set[str] = set()
            for order in rem_orders:
                if try_admit(order):
                    record_outbound(order)
                    touched_dests.add(hub_of[location_identity(order.delivery_location)])
            opened_hubs.add(hub_id)
            admit_destinations_backhauls(touched_dests, opened_hubs)
            continue

        # Soft-split inherently oversized hubs (> wave cap on their own) by complete O-D lanes at
        # their rightful age-priority rank so smaller newer hubs cannot jump ahead and starve them.
        is_inherently_oversized = len(rem_orders) > order_cap or hub_pkg_count > package_cap
        under_utilized_pool = total_pkgs < int(package_cap * 0.60) and len(selected) < int(order_cap * 0.60)
        has_meaningful_headroom = under_utilized_pool or (
            (package_cap - total_pkgs) >= int(package_cap * 0.25)
            and (order_cap - len(selected)) >= max(1, int(order_cap * 0.25))
        )
        if is_inherently_oversized and has_meaningful_headroom:
            by_dest_hub: dict[str, list[OrderPair]] = defaultdict(list)
            for order in rem_orders:
                by_dest_hub[hub_of[location_identity(order.delivery_location)]].append(order)

            def _has_reverse_backhaul(dest_hub: str) -> bool:
                return (
                    dest_hub != hub_id
                    and dest_hub not in opened_hubs
                    and any(
                        item.id not in selected_ids
                        and hub_of[location_identity(item.delivery_location)] == hub_id
                        for item in hub_orders.get(dest_hub, ())
                    )
                )

            lane_groups = sorted(
                by_dest_hub.items(),
                key=lambda kv: (
                    0 if (kv[0] in opened_hubs or kv[0] in opened_dest_hubs) else 1,
                    min(order.ordered_at_sec for order in kv[1]) // AGE_PRIORITY_BUCKET_SEC,
                    0 if _has_reverse_backhaul(kv[0]) else 1,
                    -sum(order.total_weight_kg for order in kv[1]),
                    min(order.ordered_at_sec for order in kv[1]),
                ),
            )
            admitted_from_oversized = 0
            for dest_hub, lane_orders in lane_groups:
                if total_pkgs >= package_cap or len(selected) >= order_cap:
                    break
                lane_pkgs = sum(len(order.items) for order in lane_orders)
                has_reverse_backhaul = _has_reverse_backhaul(dest_hub)
                if total_pkgs + lane_pkgs <= package_cap and len(selected) + len(lane_orders) <= order_cap:
                    lane_admitted = 0
                    for order in lane_orders:
                        if try_admit(order):
                            record_outbound(order)
                            lane_admitted += 1
                            admitted_from_oversized += 1
                    if lane_admitted > 0:
                        opened_hubs.add(hub_id)
                        admit_destinations_backhauls({dest_hub}, opened_hubs)
                elif admitted_from_oversized == 0 or len(lane_orders) > order_cap or lane_pkgs > package_cap:
                    rem_orders_cap = order_cap - len(selected)
                    rem_pkgs_cap = package_cap - total_pkgs
                    slice_order_limit = max(1, int(rem_orders_cap * 0.70)) if has_reverse_backhaul else rem_orders_cap
                    slice_pkg_limit = max(1, int(rem_pkgs_cap * 0.70)) if has_reverse_backhaul else rem_pkgs_cap
                    max_lane_direct_sec = max(
                        (
                            float(durations[order_node_indexes[item.id]][order_node_indexes[item.id] + 1])
                            for item in lane_orders
                            if math.isfinite(durations[order_node_indexes[item.id]][order_node_indexes[item.id] + 1])
                        ),
                        default=0.0,
                    )
                    lane_sort_key = (
                        (lambda item: (item.ordered_at_sec, -len(item.items), -item.total_weight_kg, item.id))
                        if max_lane_direct_sec <= 14_400.0
                        else (lambda item: (-len(item.items), -item.total_weight_kg, item.ordered_at_sec, item.id))
                    )
                    sliced_orders = 0
                    sliced_pkgs = 0
                    for order in sorted(lane_orders, key=lane_sort_key):
                        item_count = len(order.items)
                        if sliced_orders >= slice_order_limit or (
                            item_count > 0 and sliced_pkgs + item_count > slice_pkg_limit and sliced_orders > 0
                        ):
                            break
                        if try_admit(order):
                            record_outbound(order)
                            sliced_orders += 1
                            sliced_pkgs += item_count
                            admitted_from_oversized += 1
                    if sliced_orders > 0:
                        opened_hubs.add(hub_id)
                        admit_destinations_backhauls({dest_hub}, opened_hubs)

            leftover = [order for order in rem_orders if order.id not in selected_ids]
            if leftover:
                deferred_hubs.append((hub_id, leftover))
                deferred_hub_ids.add(hub_id)
            continue

        deferred_hubs.append((hub_id, rem_orders))
        deferred_hub_ids.add(hub_id)
        if hub_id in opened_dest_hubs:
            pull_interleaved_backhauls(hub_id, opened_hubs)

    # 3) Closed-Loop Backhaul Pull: pull return cargo from deferred destinations back to opened hubs
    deferred_orders = [
        order for _, orders_in_hub in deferred_hubs for order in orders_in_hub if order.id not in selected_ids
    ]
    backhaul_orders = sorted(
        (
            order
            for order in deferred_orders
            if hub_of[location_identity(order.pickup_location)] in opened_dest_hubs
            and hub_of[location_identity(order.delivery_location)] in opened_hubs
        ),
        key=lambda order: (-len(order.items), -order.total_weight_kg, order.ordered_at_sec, order.id),
    )
    for order in backhaul_orders:
        if total_pkgs >= package_cap or len(selected) >= order_cap:
            break
        if try_admit(order):
            opened_dest_hubs[hub_of[location_identity(order.delivery_location)]] += 1

    # 4) Partial Corridor Fill ONLY when a deferred hub has no local fleet of its own,
    # or when >= 75% of that hub's packages fit (avoiding splitting a local-fleet hub in half),
    # or when opened hubs so far cover < 60% of package_cap (giant hub larger than package_cap).
    if total_pkgs < package_cap and len(selected) < order_cap:
        for hub_id, orders_in_hub in deferred_hubs:
            rem_in_hub = [order for order in orders_in_hub if order.id not in selected_ids]
            if not rem_in_hub:
                continue
            rem_hub_pkgs = sum(len(order.items) for order in rem_in_hub)
            headroom_pkgs = package_cap - total_pkgs
            under_utilized_pool = total_pkgs < int(package_cap * 0.60)
            if hub_vehicles[hub_id] > 0 and not under_utilized_pool and headroom_pkgs < rem_hub_pkgs * 0.75:
                continue

            by_dest_hub: dict[str, list[OrderPair]] = defaultdict(list)
            for order in rem_in_hub:
                by_dest_hub[hub_of[location_identity(order.delivery_location)]].append(order)

            lane_groups = sorted(
                by_dest_hub.items(),
                key=lambda kv: (
                    0 if (kv[0] in opened_hubs or kv[0] in opened_dest_hubs) else 1,
                    -sum(order.total_weight_kg for order in kv[1]),
                    min(order.ordered_at_sec for order in kv[1]),
                ),
            )
            for dest_hub, lane_orders in lane_groups:
                lane_pkgs = sum(len(order.items) for order in lane_orders)
                if total_pkgs + lane_pkgs <= package_cap and len(selected) + len(lane_orders) <= order_cap:
                    for order in lane_orders:
                        if try_admit(order):
                            opened_dest_hubs[dest_hub] += 1
                else:
                    max_lane_direct_sec = max(
                        (
                            float(durations[order_node_indexes[item.id]][order_node_indexes[item.id] + 1])
                            for item in lane_orders
                            if math.isfinite(durations[order_node_indexes[item.id]][order_node_indexes[item.id] + 1])
                        ),
                        default=0.0,
                    )
                    # Short intra-shift lanes (<= 4h direct drive) finish the same day without overnight
                    # continuations to absorb small leftovers tomorrow; keep age sequence on short lanes,
                    # and use Heavy-Anchor First on long inter-provincial lanes (> 4h).
                    lane_sort_key = (
                        (lambda item: (item.ordered_at_sec, -len(item.items), -item.total_weight_kg, item.id))
                        if max_lane_direct_sec <= 14_400.0
                        else (lambda item: (-len(item.items), -item.total_weight_kg, item.ordered_at_sec, item.id))
                    )
                    for order in sorted(lane_orders, key=lane_sort_key):
                        if total_pkgs >= package_cap or len(selected) >= order_cap:
                            break
                        try_admit(order)

    # Guarantee non-empty selection if every compatible order was larger than package_cap
    if not selected and waiting:
        selected.append(waiting[0])

    order_rank = {order.id: idx for idx, order in enumerate(waiting)}
    selected.sort(key=lambda order: order_rank[order.id])
    return selected
