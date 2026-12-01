"""Multi-hop Hub-and-Spoke relay planner for avoiding overnight allowances."""

from __future__ import annotations

import heapq
import threading
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Set, Tuple

from .hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from .interprovincial import (
    check_cross_day_resource_conflicts,
    is_driver_compatible_with_vehicle,
    resolve_rest_policy_limits,
    schedule_route_timeline,
)
from .models import (
    CargoItem,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    RelayHubOption,
    RelayTransferRecord,
    ScheduledStop,
    materialize_road_matrix,
)
from .planning_objective import apply_planning_objective
from .route_costing import calculate_driver_cost, resolve_vehicle_end_node_index


RELAY_SEPARATOR = "__relay__"
MAX_INTERMEDIATE_HUBS = 3
MIN_RELAY_DIRECT_DURATION_SEC = 9 * 3600
MIN_RELAY_DIRECT_DISTANCE_M = 450_000.0
MAX_DAY_LEG_DURATION_SEC = 8 * 3600
MAX_DETOUR_RATIO = 1.25
MAX_RELAYED_ORDERS_LARGE_BATCH = 30


@dataclass(frozen=True)
class RelayChain:
    order: OrderPair
    hubs: Tuple[RelayHubOption, ...]
    hub_matrix_indices: Tuple[int, ...]
    handoff_seconds: Tuple[int, ...]
    leg_est_durations: Tuple[int, ...]


def parse_relay_leg_id(virtual_order_id: str) -> Optional[Tuple[str, int, int]]:
    if RELAY_SEPARATOR not in virtual_order_id:
        return None
    parts = virtual_order_id.split(RELAY_SEPARATOR)
    if len(parts) != 2:
        return None
    base_id, tail = parts
    seg = tail.split("__")
    if len(seg) != 2:
        return None
    try:
        return base_id, int(seg[0]), int(seg[1])
    except ValueError:
        return None


def _compute_handoff_seconds(hub: RelayHubOption, order: OrderPair) -> int:
    total_kg = sum(item.weight_kg for item in order.items)
    total_tons = total_kg / 1000.0
    total_pkgs = len(order.items)
    handling = round(
        hub.docking_time_sec
        + total_tons * hub.handling_sec_per_ton
        + total_pkgs * hub.handling_sec_per_package
    )
    return max(900, handling)


def _is_hub_compatible_with_order(hub: RelayHubOption, order: OrderPair) -> bool:
    total_kg = sum(item.weight_kg for item in order.items)
    if hub.max_vehicle_payload_kg is not None and total_kg > hub.max_vehicle_payload_kg + 1e-6:
        return False
    if hub.max_vehicle_length_cm is not None:
        max_item_len = max((item.length_cm for item in order.items), default=0.0)
        if max_item_len > hub.max_vehicle_length_cm + 1e-6:
            return False
    if any(item.requires_lift_equipment for item in order.items) and not hub.has_forklift:
        return False
    return True


def _resolve_hub_matrix_indices(request: FleetOptimizationRequest) -> List[Tuple[RelayHubOption, int]]:
    key_to_idx: Dict[str, int] = {}
    coord_to_idx: Dict[Tuple[float, float], int] = {}

    for idx, v in enumerate(request.vehicles):
        for k in (v.depot.id, v.depot.source_location_id, v.depot.warehouse_location_id):
            if k:
                key_to_idx.setdefault(k, idx)
        coord_to_idx.setdefault((round(v.depot.latitude, 6), round(v.depot.longitude, 6)), idx)

    offset = len(request.vehicles)
    for oi, o in enumerate(request.orders):
        for loc_offset, loc in enumerate((o.pickup_location, o.delivery_location)):
            node_idx = offset + 2 * oi + loc_offset
            for k in (loc.id, loc.source_location_id, loc.warehouse_location_id):
                if k:
                    key_to_idx.setdefault(k, node_idx)
            coord_to_idx.setdefault((round(loc.latitude, 6), round(loc.longitude, 6)), node_idx)

    resolved: List[Tuple[RelayHubOption, int]] = []
    matrix_size = len(request.distance_matrix_meters)
    for hub in request.relay_hubs:
        idx = hub.matrix_index
        if idx is None:
            idx = key_to_idx.get(hub.id)
        if idx is None:
            idx = coord_to_idx.get((round(hub.latitude, 6), round(hub.longitude, 6)))
        if idx is not None and 0 <= idx < matrix_size:
            resolved.append((hub, idx))
    return resolved


def find_relay_chains(request: FleetOptimizationRequest) -> Dict[str, RelayChain]:
    """Find shortest multi-hop hub chains for long-haul orders."""
    if not request.policy.enable_relay_transfers or not request.relay_hubs:
        return {}
    hub_entries = _resolve_hub_matrix_indices(request)
    if not hub_entries:
        return {}

    dist = materialize_road_matrix(request.distance_matrix_meters)
    dur = materialize_road_matrix(request.duration_matrix_seconds)
    v_count = len(request.vehicles)
    chains: Dict[str, RelayChain] = {}

    for oi, order in enumerate(request.orders):
        p_idx = v_count + 2 * oi
        d_idx = p_idx + 1
        direct_dist = float(dist[p_idx][d_idx])
        direct_dur = float(dur[p_idx][d_idx])
        if direct_dur < MIN_RELAY_DIRECT_DURATION_SEC and direct_dist < MIN_RELAY_DIRECT_DISTANCE_M:
            continue

        compat_hubs = [
            (hub, h_idx)
            for hub, h_idx in hub_entries
            if h_idx not in (p_idx, d_idx) and _is_hub_compatible_with_order(hub, order)
        ]
        if not compat_hubs:
            continue

        # Dijkstra over (cost, hops, current_matrix_idx, path_hub_indices)
        # Penalize legs > MAX_DAY_LEG_DURATION_SEC to encourage day-shift relay hops.
        pq: List[Tuple[float, int, int, Tuple[int, ...]]] = [(0.0, 0, p_idx, ())]
        best_cost: Dict[Tuple[int, int], float] = {(p_idx, 0): 0.0}
        winning_path: Optional[Tuple[int, ...]] = None

        while pq:
            cur_cost, hops, u_idx, path = heapq.heappop(pq)
            if u_idx == d_idx:
                if len(path) >= 1:
                    winning_path = path
                    break
                continue
            if hops > MAX_INTERMEDIATE_HUBS:
                continue

            # Try going directly to destination if we already visited >= 1 hub
            if hops >= 1:
                leg_dur = float(dur[u_idx][d_idx])
                leg_pen = 18_000.0 if leg_dur > MAX_DAY_LEG_DURATION_SEC else 0.0
                nxt_cost = cur_cost + leg_dur + leg_pen
                state = (d_idx, hops)
                if nxt_cost < best_cost.get(state, float("inf")):
                    best_cost[state] = nxt_cost
                    heapq.heappush(pq, (nxt_cost, hops, d_idx, path))

            if hops < MAX_INTERMEDIATE_HUBS:
                for hi, (_, h_idx) in enumerate(compat_hubs):
                    if hi in path:
                        continue
                    leg_dur = float(dur[u_idx][h_idx])
                    leg_dist = float(dist[u_idx][h_idx])
                    if leg_dist <= 0 or leg_dur <= 0:
                        continue
                    leg_pen = 18_000.0 if leg_dur > MAX_DAY_LEG_DURATION_SEC else 0.0
                    nxt_cost = cur_cost + leg_dur + leg_pen + 900.0
                    state = (h_idx, hops + 1)
                    if nxt_cost < best_cost.get(state, float("inf")):
                        best_cost[state] = nxt_cost
                        heapq.heappush(pq, (nxt_cost, hops + 1, h_idx, (*path, hi)))

        if not winning_path:
            continue

        chosen_hubs = tuple(compat_hubs[i][0] for i in winning_path)
        chosen_indices = tuple(compat_hubs[i][1] for i in winning_path)
        seq_nodes = [p_idx, *chosen_indices, d_idx]
        total_relay_dist = sum(float(dist[seq_nodes[k]][seq_nodes[k + 1]]) for k in range(len(seq_nodes) - 1))
        if direct_dist > 0 and total_relay_dist > direct_dist * MAX_DETOUR_RATIO:
            continue
        leg_durs = tuple(round(float(dur[seq_nodes[k]][seq_nodes[k + 1]])) for k in range(len(seq_nodes) - 1))
        if all(ld > MAX_DAY_LEG_DURATION_SEC for ld in leg_durs):
            continue
        handoffs = tuple(_compute_handoff_seconds(hub, order) for hub in chosen_hubs)
        chains[order.id] = RelayChain(
            order=order,
            hubs=chosen_hubs,
            hub_matrix_indices=chosen_indices,
            handoff_seconds=handoffs,
            leg_est_durations=leg_durs,
        )

    if len(request.orders) > 50 and len(chains) > MAX_RELAYED_ORDERS_LARGE_BATCH:
        top_ids = sorted(
            chains.keys(),
            key=lambda oid: sum(chains[oid].leg_est_durations),
            reverse=True,
        )[:MAX_RELAYED_ORDERS_LARGE_BATCH]
        chains = {oid: chains[oid] for oid in top_ids}

    return chains


def build_relay_request(
    request: FleetOptimizationRequest,
    chains: Dict[str, RelayChain],
) -> Tuple[FleetOptimizationRequest, Dict[str, OrderPair]]:
    """Build a FleetOptimizationRequest with multi-hop orders split into leg orders."""
    v_count = len(request.vehicles)
    parent_order_map: Dict[str, OrderPair] = {}
    leg_orders: List[OrderPair] = []
    # Map each new node in the transformed request back to its index in request's matrix
    node_source_indices: List[int] = list(range(v_count))

    for oi, order in enumerate(request.orders):
        p_idx = v_count + 2 * oi
        d_idx = p_idx + 1
        chain = chains.get(order.id)
        if chain is None:
            leg_orders.append(order)
            node_source_indices.extend((p_idx, d_idx))
            continue

        total_legs = len(chain.hubs) + 1
        seq_nodes = [p_idx, *chain.hub_matrix_indices, d_idx]
        cur_earliest = order.pickup_window_start_sec
        for leg_idx in range(1, total_legs + 1):
            virtual_id = f"{order.id}{RELAY_SEPARATOR}{leg_idx}__{total_legs}"
            parent_order_map[virtual_id] = order
            if leg_idx == 1:
                pickup_loc = order.pickup_location
            else:
                hub = chain.hubs[leg_idx - 2]
                pickup_loc = LocationPoint(
                    id=f"{hub.id}:leg{leg_idx}:{order.id}",
                    source_location_id=hub.id,
                    warehouse_location_id=hub.id,
                    name=hub.name,
                    latitude=hub.latitude,
                    longitude=hub.longitude,
                    docking_time_sec=hub.docking_time_sec,
                    handling_sec_per_ton=hub.handling_sec_per_ton,
                    handling_sec_per_package=hub.handling_sec_per_package,
                    max_vehicle_payload_kg=hub.max_vehicle_payload_kg,
                    max_vehicle_length_cm=hub.max_vehicle_length_cm,
                    has_forklift=hub.has_forklift,
                    operating_windows=list(hub.operating_windows),
                )

            if leg_idx == total_legs:
                delivery_loc = order.delivery_location
            else:
                hub = chain.hubs[leg_idx - 1]
                delivery_loc = LocationPoint(
                    id=f"{hub.id}:drop{leg_idx}:{order.id}",
                    source_location_id=hub.id,
                    warehouse_location_id=hub.id,
                    name=hub.name,
                    latitude=hub.latitude,
                    longitude=hub.longitude,
                    docking_time_sec=hub.docking_time_sec,
                    handling_sec_per_ton=hub.handling_sec_per_ton,
                    handling_sec_per_package=hub.handling_sec_per_package,
                    max_vehicle_payload_kg=hub.max_vehicle_payload_kg,
                    max_vehicle_length_cm=hub.max_vehicle_length_cm,
                    has_forklift=hub.has_forklift,
                    operating_windows=list(hub.operating_windows),
                )

            leg_dur = chain.leg_est_durations[leg_idx - 1]
            leg_items = [
                CargoItem(**{**item.model_dump(), "id": f"{item.id}__leg{leg_idx}", "order_id": virtual_id})
                for item in order.items
            ]
            leg_order = order.model_copy(
                update={
                    "id": virtual_id,
                    "source_order_id": order.source_order_id or order.id,
                    "order_value_vnd": order.order_value_vnd if leg_idx == total_legs else 0,
                    "pickup_location": pickup_loc,
                    "delivery_location": delivery_loc,
                    "pickup_window_start_sec": cur_earliest,
                    "pickup_window_end_sec": order.pickup_window_end_sec if leg_idx == 1 else order.delivery_window_end_sec,
                    "delivery_window_start_sec": cur_earliest,
                    "delivery_window_end_sec": order.delivery_window_end_sec,
                    "pickup_service_time_sec": order.pickup_service_time_sec if leg_idx == 1 else 600,
                    "delivery_service_time_sec": order.delivery_service_time_sec if leg_idx == total_legs else 600,
                    "items": leg_items,
                }
            )
            leg_orders.append(leg_order)
            node_source_indices.extend((seq_nodes[leg_idx - 1], seq_nodes[leg_idx]))
            if leg_idx < total_legs:
                cur_earliest = cur_earliest + leg_dur + chain.handoff_seconds[leg_idx - 1] + 600

    # An end depot may now already be represented by a leg stop at the hub.
    new_base = len(node_source_indices)
    end_nodes = {}
    for vi, v in enumerate(request.vehicles):
        new_end = resolve_vehicle_end_node_index(request.vehicles, leg_orders, vi, v)
        if new_end is not None and new_end >= new_base:
            old_end = resolve_vehicle_end_node_index(request.vehicles, request.orders, vi, v)
            if old_end is not None:
                end_nodes.setdefault(new_end, old_end)
    node_source_indices.extend(end_nodes[index] for index in sorted(end_nodes))

    relay_req = FleetOptimizationRequest(
        job_id=f"{request.job_id}:relay",
        vehicles=request.vehicles,
        drivers=request.drivers,
        orders=leg_orders,
        relay_hubs=[],
        demo_stacking=request.demo_stacking,
        policy=request.policy,
        max_time_seconds=request.max_time_seconds,
        search_time_seconds=request.search_time_seconds,
        early_stop_patience=request.early_stop_patience,
        calendar_work_minutes_by_day=request.calendar_work_minutes_by_day,
        **request.matrix_payload_for_nodes(node_source_indices),
    )
    return relay_req, parent_order_map


def synchronize_and_finalize_relay_plan(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
    chains: Dict[str, RelayChain],
) -> Optional[FleetOptimizationResponse]:
    """Map virtual relay leg IDs back to original order IDs and verify handoff precedence."""
    if plan.status != "SUCCESS" or plan.unassigned_orders:
        return None

    # Map (base_order_id, leg_idx) -> (route, stop)
    leg_drops: Dict[Tuple[str, int], Tuple[str, Optional[str], int, int, str, str]] = {}
    leg_pickups: Dict[Tuple[str, int], Tuple[str, Optional[str], int, int]] = {}

    for route in plan.routes:
        route_key = route.route_id or route.vehicle_id
        for stop in route.stops:
            virtual_ref = stop.allocation_id or stop.order_id
            if not virtual_ref:
                continue
            parsed = parse_relay_leg_id(virtual_ref)
            if parsed is None:
                continue
            base_id, leg_idx, total_legs = parsed
            chain = chains.get(base_id)
            if chain is None:
                return None

            stop.relay_order_id = base_id
            stop.relay_leg_index = leg_idx
            stop.relay_total_legs = total_legs
            # Restore original order_id, allocation_id & item IDs
            stop.order_id = base_id
            if not stop.allocation_id or parse_relay_leg_id(stop.allocation_id) is not None:
                stop.allocation_id = base_id
            suffix = f"__leg{leg_idx}"
            stop.items_loaded = [iid[: -len(suffix)] if iid.endswith(suffix) else iid for iid in stop.items_loaded]
            stop.items_unloaded = [iid[: -len(suffix)] if iid.endswith(suffix) else iid for iid in stop.items_unloaded]

            if stop.stop_type == "DELIVERY" and leg_idx < total_legs:
                hub = chain.hubs[leg_idx - 1]
                stop.relay_hub_location_id = hub.id
                stop.relay_hub_name = hub.name
                leg_drops[(base_id, leg_idx)] = (
                    route_key,
                    route.driver_id,
                    stop.sequence,
                    stop.arrival_time_sec,
                    hub.id,
                    hub.name,
                )
            elif stop.stop_type == "PICKUP" and leg_idx > 1:
                hub = chain.hubs[leg_idx - 2]
                stop.relay_hub_location_id = hub.id
                stop.relay_hub_name = hub.name
                leg_pickups[(base_id, leg_idx)] = (
                    route_key,
                    route.driver_id,
                    stop.sequence,
                    stop.departure_time_sec,
                )

    transfers: List[RelayTransferRecord] = []
    for base_id, chain in chains.items():
        total_legs = len(chain.hubs) + 1
        for leg_idx in range(1, total_legs):
            drop_info = leg_drops.get((base_id, leg_idx))
            pick_info = leg_pickups.get((base_id, leg_idx + 1))
            if drop_info is None or pick_info is None:
                return None
            in_route, in_drv, in_seq, in_arr, hub_id, hub_name = drop_info
            out_route, out_drv, out_seq, out_dep = pick_info
            # Must actually hand off to a different driver/route
            if in_route == out_route or (in_drv and out_drv and in_drv == out_drv):
                return None
            handoff_ready = in_arr + chain.handoff_seconds[leg_idx - 1]
            if out_dep < handoff_ready:
                return None
            transfers.append(
                RelayTransferRecord(
                    order_id=base_id,
                    hub_location_id=hub_id,
                    hub_name=hub_name,
                    leg_index=leg_idx,
                    total_legs=total_legs,
                    inbound_route_id=in_route,
                    inbound_stop_sequence=in_seq,
                    outbound_route_id=out_route,
                    outbound_stop_sequence=out_seq,
                    inbound_arrival_sec=in_arr,
                    handoff_ready_sec=handoff_ready,
                    outbound_departure_sec=out_dep,
                )
            )

    item_restore_map: Dict[str, str] = {}
    order_restore_map: Dict[str, str] = {}
    for oid, chain in chains.items():
        tot = len(chain.hubs) + 1
        for k in range(1, tot + 1):
            order_restore_map[f"{oid}{RELAY_SEPARATOR}{k}__{tot}"] = oid
            for it in chain.order.items:
                item_restore_map[f"{it.id}__leg{k}"] = it.id

    if item_restore_map or order_restore_map:
        for route in plan.routes:
            sv = route.spatial_validation
            if sv is None or not sv.step_states:
                continue
            for state in sv.step_states:
                if state.unload_sequence:
                    state.unload_sequence = [
                        item_restore_map.get(iid, iid) for iid in state.unload_sequence
                    ]
                for placed in state.placed_items:
                    placed.item_id = item_restore_map.get(placed.item_id, placed.item_id)
                    if placed.support_item_id:
                        placed.support_item_id = item_restore_map.get(
                            placed.support_item_id, placed.support_item_id
                        )
                    placed.order_id = order_restore_map.get(placed.order_id, placed.order_id)
                for path in state.package_access_paths:
                    path.item_id = item_restore_map.get(path.item_id, path.item_id)
                    if path.blocker_item_ids:
                        path.blocker_item_ids = [
                            item_restore_map.get(bid, bid)
                            for bid in path.blocker_item_ids
                        ]

    plan.job_id = request.job_id
    plan.relay_transfers = transfers
    return plan


def _with_tightened_leg_windows(
    relay_request: FleetOptimizationRequest,
    min_pickup_by_virtual_id: Optional[Dict[str, int]],
    max_delivery_by_virtual_id: Optional[Dict[str, int]] = None,
) -> FleetOptimizationRequest:
    if not min_pickup_by_virtual_id and not max_delivery_by_virtual_id:
        return relay_request
    updated_orders: List[OrderPair] = []
    changed = False
    for order in relay_request.orders:
        updates: Dict[str, int] = {}
        target_start = (min_pickup_by_virtual_id or {}).get(order.id)
        if target_start is not None and target_start > order.pickup_window_start_sec:
            new_start = min(int(target_start), int(order.delivery_window_end_sec))
            updates["pickup_window_start_sec"] = new_start
            updates["pickup_window_end_sec"] = max(int(order.pickup_window_end_sec), new_start)

        target_end = (max_delivery_by_virtual_id or {}).get(order.id)
        eff_pick_start = updates.get("pickup_window_start_sec", int(order.pickup_window_start_sec))
        if target_end is not None and target_end < order.delivery_window_end_sec:
            new_end = max(int(target_end), eff_pick_start)
            updates["delivery_window_end_sec"] = new_end
            if order.delivery_window_start_sec > new_end:
                updates["delivery_window_start_sec"] = new_end
            eff_pick_end = updates.get("pickup_window_end_sec", int(order.pickup_window_end_sec))
            if eff_pick_end > new_end:
                updates["pickup_window_end_sec"] = max(eff_pick_start, new_end)

        if updates:
            updated_orders.append(order.model_copy(update=updates))
            changed = True
        else:
            updated_orders.append(order)
    return relay_request.model_copy(update={"orders": updated_orders}) if changed else relay_request


def _estimate_initial_relay_window_bounds(
    request: FleetOptimizationRequest,
    chains: Dict[str, RelayChain],
) -> Tuple[Dict[str, int], Dict[str, int]]:
    """Compute sound forward min-pickup and backward max-delivery bounds for relay legs."""
    if not request.vehicles or not chains:
        return {}, {}
    nv = len(request.vehicles)
    dur = materialize_road_matrix(request.duration_matrix_seconds)
    hub_idx_map = {hub.id: idx for hub, idx in _resolve_hub_matrix_indices(request)}
    order_idx_map = {order.id: (i, order) for i, order in enumerate(request.orders)}
    min_pickups: Dict[str, int] = {}
    max_deliveries: Dict[str, int] = {}

    for oid, chain in chains.items():
        pair = order_idx_map.get(oid)
        if pair is None or not chain.hubs:
            continue
        oi, orig = pair
        p_node = nv + 2 * oi
        d_node = p_node + 1
        order_weight = sum(it.weight_kg for it in orig.items)
        allowed_src = set(orig.allowed_source_vehicle_ids or ())
        compatible_vehicles = [
            (vi, veh)
            for vi, veh in enumerate(request.vehicles)
            if veh.payload_limit_kg + 1e-6 >= order_weight
            and (not allowed_src or (veh.source_vehicle_id or veh.id) in allowed_src)
        ]
        if not compatible_vehicles:
            continue

        total_legs = len(chain.hubs) + 1
        seq_nodes = [p_node, *(hub_idx_map.get(h.id) for h in chain.hubs), d_node]
        if any(idx is None or idx >= len(dur) for idx in seq_nodes):
            continue

        # Forward lower bound for leg k+1 pickup window
        earliest_pick = None
        for vi, veh in compatible_vehicles:
            if vi < len(dur) and p_node < len(dur[vi]):
                arr = max(
                    int(orig.pickup_window_start_sec),
                    int(veh.available_start_sec) + round(float(dur[vi][p_node])),
                )
                if earliest_pick is None or arr < earliest_pick:
                    earliest_pick = arr
        if earliest_pick is not None:
            cur_node = p_node
            cur_ready = earliest_pick + int(orig.pickup_service_time_sec or 0)
            for leg_k in range(1, total_legs):
                hub = chain.hubs[leg_k - 1]
                hub_idx = hub_idx_map[hub.id]
                in_arr = cur_ready + round(float(dur[cur_node][hub_idx]))
                handoff_sec = _compute_handoff_seconds(hub, orig)
                next_ready = min(int(orig.delivery_window_end_sec), in_arr + handoff_sec)
                vid = f"{oid}{RELAY_SEPARATOR}{leg_k + 1}__{total_legs}"
                min_pickups[vid] = max(min_pickups.get(vid, 0), next_ready)
                cur_node = hub_idx
                cur_ready = next_ready

        # Backward upper bound for leg k delivery deadline from compatible outbound fleet
        cur_latest_next_pick: Optional[int] = None
        for leg_k in range(total_legs - 1, 0, -1):
            from_hub = chain.hubs[leg_k - 1]
            from_idx = hub_idx_map[from_hub.id]
            to_idx = d_node if leg_k + 1 == total_legs else hub_idx_map[chain.hubs[leg_k].id]
            handoff_sec = _compute_handoff_seconds(from_hub, orig)
            out_leg_drive = round(float(dur[from_idx][to_idx]))
            out_delivery_svc = (
                int(orig.delivery_service_time_sec or 0)
                if leg_k + 1 == total_legs
                else _compute_handoff_seconds(chain.hubs[leg_k], orig)
            )
            out_pickup_svc = handoff_sec
            latest_next_end = (
                int(orig.delivery_window_end_sec)
                if cur_latest_next_pick is None
                else cur_latest_next_pick
            )

            best_out_latest_dep: Optional[int] = None
            for vi, veh in compatible_vehicles:
                end_idx = resolve_vehicle_end_node_index(
                    request.vehicles, request.orders, vi, veh
                )
                ret_dur = (
                    round(float(dur[to_idx][end_idx]))
                    if end_idx is not None and to_idx < len(dur) and end_idx < len(dur[to_idx])
                    else 0
                )
                dep_by_shift = (
                    int(veh.available_end_sec)
                    - ret_dur
                    - out_delivery_svc
                    - out_leg_drive
                    - out_pickup_svc
                )
                dep_by_order = (
                    latest_next_end - out_delivery_svc - out_leg_drive - out_pickup_svc
                )
                cand_dep = min(dep_by_shift, dep_by_order)
                reach_earliest = (
                    int(veh.available_start_sec) + round(float(dur[vi][from_idx]))
                    if vi < len(dur) and from_idx < len(dur[vi])
                    else int(veh.available_start_sec)
                )
                if cand_dep >= reach_earliest:
                    if best_out_latest_dep is None or cand_dep > best_out_latest_dep:
                        best_out_latest_dep = cand_dep

            if best_out_latest_dep is not None:
                latest_in_arr = best_out_latest_dep - handoff_sec
                cur_vid = f"{oid}{RELAY_SEPARATOR}{leg_k}__{total_legs}"
                prev_bound = max_deliveries.get(cur_vid, int(orig.delivery_window_end_sec))
                max_deliveries[cur_vid] = min(prev_bound, latest_in_arr)
                cur_latest_next_pick = latest_in_arr
            else:
                break

    return min_pickups, max_deliveries


def _collect_relay_route_links(
    raw_plan: FleetOptimizationResponse,
) -> List[Tuple[str, int, int, int, int, ScheduledStop, ScheduledStop]]:
    """Return transitions [(orig_id, k, in_route_idx, out_route_idx, tot, drop_stop, pick_stop)]."""
    drops: Dict[Tuple[str, int], Tuple[int, ScheduledStop]] = {}
    picks: Dict[Tuple[str, int], Tuple[int, ScheduledStop]] = {}
    totals: Dict[str, int] = {}
    for r_idx, route in enumerate(raw_plan.routes):
        for stop in route.stops:
            vref = stop.allocation_id or stop.order_id or ""
            parsed = parse_relay_leg_id(vref)
            if parsed is None:
                continue
            orig_id, leg_idx, tot_legs = parsed
            totals[orig_id] = tot_legs
            if stop.stop_type == "DELIVERY":
                drops[(orig_id, leg_idx)] = (r_idx, stop)
            elif stop.stop_type == "PICKUP":
                picks[(orig_id, leg_idx)] = (r_idx, stop)

    links: List[Tuple[str, int, int, int, int, ScheduledStop, ScheduledStop]] = []
    for orig_id, tot_legs in totals.items():
        for k in range(1, tot_legs):
            d_entry = drops.get((orig_id, k))
            p_entry = picks.get((orig_id, k + 1))
            if d_entry is None or p_entry is None:
                continue
            links.append((orig_id, k, d_entry[0], p_entry[0], tot_legs, d_entry[1], p_entry[1]))
    return links


def _resolve_route_vehicle_index(
    route: OptimizedRoute,
    veh_index_by_id: Dict[str, int],
    veh_index_by_src_day: Dict[Tuple[str, int], int],
    veh_index_by_src: Dict[str, int],
) -> Optional[int]:
    if route.route_id and route.route_id in veh_index_by_id:
        return veh_index_by_id[route.route_id]
    src_day_key = (route.vehicle_id, int(getattr(route, "service_day_index", 0) or 0))
    if src_day_key in veh_index_by_src_day:
        return veh_index_by_src_day[src_day_key]
    if route.vehicle_id in veh_index_by_id:
        return veh_index_by_id[route.vehicle_id]
    return veh_index_by_src.get(route.vehicle_id)


def _diversify_relay_drivers(
    request: FleetOptimizationRequest,
    raw_plan: FleetOptimizationResponse,
) -> None:
    """Reassign outbound or inbound driver when two connected relay routes share one driver."""
    if not raw_plan.routes or len(request.drivers) < 2:
        return
    veh_by_id = {v.id: v for v in request.vehicles}
    veh_index_by_id = {v.id: i for i, v in enumerate(request.vehicles)}
    veh_index_by_src_day = {
        (v.source_vehicle_id or v.id, int(v.service_day_index)): i
        for i, v in enumerate(request.vehicles)
    }
    veh_index_by_src = {
        (v.source_vehicle_id or v.id): i for i, v in enumerate(request.vehicles)
    }
    drv_by_id = {d.id: d for d in request.drivers}
    rest_gap, max_weekly = resolve_rest_policy_limits(
        getattr(request.policy, "driving_rest_policy", None)
    )

    for _ in range(len(raw_plan.routes) + 1):
        links = _collect_relay_route_links(raw_plan)
        changed = False
        forbidden_by_route: Dict[int, Set[str]] = {}
        collision_pairs: List[Tuple[int, int]] = []
        for _, _, in_idx, out_idx, _, _, _ in links:
            if in_idx == out_idx:
                continue
            in_drv = raw_plan.routes[in_idx].driver_id
            out_drv = raw_plan.routes[out_idx].driver_id
            if in_drv:
                forbidden_by_route.setdefault(out_idx, set()).add(in_drv)
            if out_drv:
                forbidden_by_route.setdefault(in_idx, set()).add(out_drv)
            if in_drv and out_drv and in_drv == out_drv:
                collision_pairs.append((in_idx, out_idx))

        if not collision_pairs:
            break

        for in_idx, out_idx in collision_pairs:
            for target_idx in (out_idx, in_idx):
                route = raw_plan.routes[target_idx]
                v_idx = _resolve_route_vehicle_index(
                    route, veh_index_by_id, veh_index_by_src_day, veh_index_by_src
                )
                veh = request.vehicles[v_idx] if v_idx is not None else None
                if veh is None:
                    continue
                forbidden = forbidden_by_route.get(target_idx, set())
                route_day = int(getattr(route, "service_day_index", 0) or 0)
                best_choice = None
                for cand in request.drivers:
                    cand_phys = cand.source_driver_id or cand.id
                    if int(cand.service_day_index) != route_day:
                        continue
                    if cand_phys in forbidden or cand_phys == route.driver_id:
                        continue
                    if not is_driver_compatible_with_vehicle(cand, veh):
                        continue
                    cand_route = route.model_copy(
                        update={
                            "driver_id": cand_phys,
                            "driver_name": cand.full_name,
                            "driver_license_class": cand.license_class,
                        }
                    )
                    trial_routes = list(raw_plan.routes)
                    trial_routes[target_idx] = cand_route
                    if check_cross_day_resource_conflicts(
                        trial_routes,
                        veh_by_id,
                        min_inter_trip_rest_sec=rest_gap,
                        max_weekly_driving_sec=max_weekly,
                        driver_by_id=drv_by_id,
                    ):
                        continue
                    cand_drv_cost, cand_fixed, cand_trip = calculate_driver_cost(
                        request,
                        cand,
                        route.total_duration_minutes,
                        route.total_distance_km,
                    )
                    if best_choice is None or cand_drv_cost < best_choice[0]:
                        best_choice = (cand_drv_cost, cand_fixed, cand_trip, cand_route)

                if best_choice is not None:
                    cand_drv_cost, cand_fixed, cand_trip, new_route = best_choice
                    if new_route.cost is not None:
                        old_drv_cost = (
                            new_route.cost.driver_fixed_salary_allocation_vnd
                            + new_route.cost.driver_trip_pay_vnd
                        )
                        delta_vnd = cand_drv_cost - old_drv_cost
                        new_route = new_route.model_copy(
                            update={
                                "cost": new_route.cost.model_copy(
                                    update={
                                        "driver_fixed_salary_allocation_vnd": cand_fixed,
                                        "driver_trip_pay_vnd": cand_trip,
                                        "total_cost_vnd": max(
                                            0, new_route.cost.total_cost_vnd + delta_vnd
                                        ),
                                    }
                                )
                            }
                        )
                        raw_plan.total_cost_vnd = max(0, raw_plan.total_cost_vnd + delta_vnd)
                    raw_plan.routes[target_idx] = new_route
                    changed = True
                    break
            if changed:
                break
        if not changed:
            break


def _try_shift_outbound_routes_for_handoff(
    eff_relay_request: FleetOptimizationRequest,
    raw_plan: FleetOptimizationResponse,
    chains: Dict[str, RelayChain],
) -> None:
    """Shift outbound route schedules forward in-place when handoff ready > out departure."""
    if not raw_plan.routes or not chains:
        return
    nv = len(eff_relay_request.vehicles)
    veh_index_by_id = {v.id: idx for idx, v in enumerate(eff_relay_request.vehicles)}
    veh_index_by_src_day = {
        (v.source_vehicle_id or v.id, int(v.service_day_index)): idx
        for idx, v in enumerate(eff_relay_request.vehicles)
    }
    veh_index_by_src = {
        (v.source_vehicle_id or v.id): idx for idx, v in enumerate(eff_relay_request.vehicles)
    }
    veh_by_id = {v.id: v for v in eff_relay_request.vehicles}
    drv_by_id = {d.id: d for d in eff_relay_request.drivers}
    drv_by_src_day = {
        (d.source_driver_id or d.id, int(d.service_day_index)): d
        for d in eff_relay_request.drivers
    }
    drv_by_src = {
        (d.source_driver_id or d.id): d for d in eff_relay_request.drivers
    }
    order_by_id = {o.id: o for o in eff_relay_request.orders}
    orig_order_by_id: Dict[str, OrderPair] = {}
    for oid, chain in chains.items():
        if chain.order is not None:
            orig_order_by_id[oid] = chain.order
    order_node_by_id = {
        o.id: (nv + 2 * i, nv + 2 * i + 1)
        for i, o in enumerate(eff_relay_request.orders)
    }
    distances = materialize_road_matrix(eff_relay_request.distance_matrix_meters)
    durations = materialize_road_matrix(eff_relay_request.duration_matrix_seconds)
    rest_policy = getattr(eff_relay_request.policy, "driving_rest_policy", None)
    rest_gap, max_weekly = resolve_rest_policy_limits(rest_policy)

    for _ in range(len(raw_plan.routes) + 1):
        links = _collect_relay_route_links(raw_plan)
        needed_by_route: Dict[int, Dict[str, int]] = {}
        for orig_id, k, in_idx, out_idx, tot_legs, drop_stop, pick_stop in links:
            if in_idx == out_idx:
                continue
            chain = chains.get(orig_id)
            if chain is None or k - 1 >= len(chain.hubs):
                continue
            orig_order = orig_order_by_id.get(orig_id)
            if orig_order is None:
                continue
            handoff_sec = _compute_handoff_seconds(chain.hubs[k - 1], orig_order)
            ready_sec = int(drop_stop.arrival_time_sec) + int(handoff_sec)
            if int(pick_stop.departure_time_sec) < ready_sec:
                vref = pick_stop.allocation_id or pick_stop.order_id or ""
                if not vref:
                    continue
                route_map = needed_by_route.setdefault(out_idx, {})
                if ready_sec > route_map.get(vref, 0):
                    route_map[vref] = ready_sec

        if not needed_by_route:
            break

        any_shifted = False
        for out_idx, min_starts in needed_by_route.items():
            route = raw_plan.routes[out_idx]
            v_idx = _resolve_route_vehicle_index(
                route, veh_index_by_id, veh_index_by_src_day, veh_index_by_src
            )
            if v_idx is None:
                continue
            veh = eff_relay_request.vehicles[v_idx]
            tight_orders = dict(order_by_id)
            for vid, req_start in min_starts.items():
                cur_ord = tight_orders.get(vid)
                if cur_ord is None:
                    continue
                if req_start > cur_ord.delivery_window_end_sec:
                    tight_orders = {}
                    break
                tight_orders[vid] = cur_ord.model_copy(
                    update={
                        "pickup_window_start_sec": max(cur_ord.pickup_window_start_sec, req_start),
                        "pickup_window_end_sec": max(cur_ord.pickup_window_end_sec, req_start),
                    }
                )
            if not tight_orders:
                continue

            def _resolve_node(stop: ScheduledStop) -> Optional[int]:
                ref = stop.allocation_id or stop.order_id or ""
                pair = order_node_by_id.get(ref)
                if pair is None:
                    return None
                return pair[0] if stop.stop_type == "PICKUP" else pair[1]

            end_node = resolve_vehicle_end_node_index(
                eff_relay_request.vehicles, eff_relay_request.orders, v_idx, veh
            )
            shifted_timeline = None
            for jit_flag in (True, False):
                timeline = schedule_route_timeline(
                    vehicle=veh,
                    vehicle_index=v_idx,
                    stops=route.stops,
                    order_by_id=tight_orders,
                    distance_matrix=distances,
                    duration_matrix=durations,
                    stop_node_resolver=_resolve_node,
                    end_node_index=end_node,
                    rest_policy=rest_policy,
                    apply_jit_start=jit_flag,
                    initial_start_sec=None if jit_flag else max(int(veh.available_start_sec), int(route.start_time_sec)),
                )
                if not timeline.feasible:
                    continue
                new_dur_min = max(0.0, (timeline.route_end_sec - timeline.route_start_sec) / 60.0)
                cand_route = route.model_copy(
                    update={
                        "start_time_sec": timeline.route_start_sec,
                        "end_time_sec": timeline.route_end_sec,
                        "total_duration_minutes": new_dur_min,
                        "return_travel_time_sec": timeline.return_travel_time_sec,
                        "return_waiting_time_sec": timeline.return_waiting_time_sec,
                        "mandatory_rest_sec": timeline.mandatory_rest_sec,
                        "total_driving_sec": timeline.total_driving_sec,
                        "rest_breaks": timeline.rest_breaks,
                        "stops": timeline.scheduled_stops,
                    }
                )
                trial_routes = list(raw_plan.routes)
                trial_routes[out_idx] = cand_route
                if not check_cross_day_resource_conflicts(
                    trial_routes,
                    veh_by_id,
                    min_inter_trip_rest_sec=rest_gap,
                    max_weekly_driving_sec=max_weekly,
                    driver_by_id=drv_by_id,
                ):
                    shifted_timeline = (timeline, cand_route, new_dur_min)
                    break

            if shifted_timeline is not None:
                _, new_route, new_dur_min = shifted_timeline
                r_day = int(getattr(new_route, "service_day_index", 0) or 0)
                r_drv_id = new_route.driver_id or ""
                drv = (
                    drv_by_id.get(r_drv_id)
                    or drv_by_src_day.get((r_drv_id, r_day))
                    or drv_by_src.get(r_drv_id)
                )
                if drv is not None and new_route.cost is not None:
                    new_drv_cost, new_fixed, new_trip = calculate_driver_cost(
                        eff_relay_request, drv, new_dur_min, new_route.total_distance_km
                    )
                    old_drv_cost = (
                        new_route.cost.driver_fixed_salary_allocation_vnd
                        + new_route.cost.driver_trip_pay_vnd
                    )
                    delta_vnd = new_drv_cost - old_drv_cost
                    new_route = new_route.model_copy(
                        update={
                            "cost": new_route.cost.model_copy(
                                update={
                                    "driver_fixed_salary_allocation_vnd": new_fixed,
                                    "driver_trip_pay_vnd": new_trip,
                                    "total_cost_vnd": max(0, new_route.cost.total_cost_vnd + delta_vnd),
                                }
                            )
                        }
                    )
                    raw_plan.total_cost_vnd = max(0, raw_plan.total_cost_vnd + delta_vnd)
                raw_plan.routes[out_idx] = new_route
                any_shifted = True
        if not any_shifted:
            break


def _analyze_relay_failures_and_windows(
    eff_relay_request: FleetOptimizationRequest,
    raw_plan: FleetOptimizationResponse,
    active_chains: Dict[str, RelayChain],
) -> Tuple[Set[str], Set[str], Dict[str, int]]:
    """Inspect failed relayed orders -> (drop_orders, tightenable_orders, learned_min_pickup)."""
    drop_orders: Set[str] = set()
    tightenable_orders: Set[str] = set()
    learned_min_pickup: Dict[str, int] = {}

    unassigned_sources = {u.order_id for u in raw_plan.unassigned_orders}
    eff_order_by_id = {o.id: o for o in eff_relay_request.orders}
    dur = materialize_road_matrix(eff_relay_request.duration_matrix_seconds)
    nv = len(eff_relay_request.vehicles)
    order_nodes = {o.id: (nv + 2 * i, nv + 2 * i + 1) for i, o in enumerate(eff_relay_request.orders)}

    picks: Dict[Tuple[str, int], Tuple[int, Optional[str], int]] = {}
    drops: Dict[Tuple[str, int], Tuple[int, Optional[str], int]] = {}
    for r_idx, route in enumerate(raw_plan.routes):
        for stop in route.stops:
            vref = stop.allocation_id or stop.order_id or ""
            parsed = parse_relay_leg_id(vref)
            if parsed is None:
                continue
            orig_id, leg_idx, _ = parsed
            if stop.stop_type == "PICKUP":
                picks[(orig_id, leg_idx)] = (r_idx, route.driver_id, int(stop.departure_time_sec))
            elif stop.stop_type == "DELIVERY":
                drops[(orig_id, leg_idx)] = (r_idx, route.driver_id, int(stop.arrival_time_sec))

    for oid, chain in active_chains.items():
        if oid in unassigned_sources:
            drop_orders.add(oid)
            continue
        total_legs = len(chain.hubs) + 1
        failed_hard = False
        needs_tighten = False
        for k in range(1, total_legs + 1):
            if (oid, k) not in picks or (oid, k) not in drops:
                failed_hard = True
                break
        if failed_hard:
            drop_orders.add(oid)
            continue

        for k in range(1, total_legs):
            in_route, in_drv, in_arr = drops[(oid, k)]
            out_route, out_drv, out_dep = picks[(oid, k + 1)]
            if in_route == out_route or (in_drv and out_drv and in_drv == out_drv):
                failed_hard = True
                break
            handoff_sec = _compute_handoff_seconds(chain.hubs[k - 1], chain.order)
            ready_sec = in_arr + handoff_sec
            next_vid = f"{oid}{RELAY_SEPARATOR}{k + 1}__{total_legs}"
            learned_min_pickup[next_vid] = max(learned_min_pickup.get(next_vid, 0), ready_sec)
            if out_dep < ready_sec:
                next_ord = eff_order_by_id.get(next_vid)
                pair = order_nodes.get(next_vid)
                leg_drive = (
                    round(float(dur[pair[0]][pair[1]]))
                    if pair is not None and pair[0] < len(dur) and pair[1] < len(dur[pair[0]])
                    else 0
                )
                if (
                    next_ord is not None
                    and ready_sec > next_ord.pickup_window_start_sec
                    and ready_sec + int(next_ord.pickup_service_time_sec or 0) + leg_drive
                    <= int(next_ord.delivery_window_end_sec)
                ):
                    needs_tighten = True
                else:
                    failed_hard = True
                    break

        if failed_hard:
            drop_orders.add(oid)
        elif needs_tighten:
            tightenable_orders.add(oid)

    return drop_orders, tightenable_orders, learned_min_pickup


def solve_relay_candidate(
    request: FleetOptimizationRequest,
    time_budget_seconds: float,
    cancel_event: Optional[threading.Event] = None,
) -> Optional[Tuple[FleetOptimizationResponse, int]]:
    """Run Hybrid ALNS on selective relay-split legs with handoff sync and fallback."""
    chains = find_relay_chains(request)
    if not chains:
        return None
    start_ts = time.perf_counter()
    deadline = start_ts + max(2.0, float(time_budget_seconds))
    active_chains: Dict[str, RelayChain] = dict(chains)
    min_pickup_by_leg, max_delivery_by_leg = _estimate_initial_relay_window_bounds(
        request, active_chains
    )
    veh_by_id = {v.id: v for v in request.vehicles}
    drv_by_id = {d.id: d for d in request.drivers}
    rest_gap, max_weekly = resolve_rest_policy_limits(
        getattr(request.policy, "driving_rest_policy", None)
    )
    best_result: Optional[Tuple[FleetOptimizationResponse, int]] = None

    for attempt in range(3):
        if cancel_event is not None and cancel_event.is_set():
            break
        remaining = deadline - time.perf_counter()
        if remaining < 0.7 or not active_chains:
            break

        raw_relay_request, _ = build_relay_request(request, active_chains)
        eff_relay_request = _with_tightened_leg_windows(
            raw_relay_request, min_pickup_by_leg, max_delivery_by_leg
        )

        round_budget = remaining * 0.62 if attempt == 0 and remaining >= 2.2 else remaining
        round_deadline = min(deadline, time.perf_counter() + max(0.6, round_budget))

        solver = PackingAwareHybridALNSOptimizer(
            eff_relay_request,
            time_budget_seconds=max(0.5, round_deadline - time.perf_counter()),
            random_seed=attempt,
            should_split_orders=False,
            include_benchmarks=False,
        )
        raw_plan = solver.solve(hard_deadline=round_deadline)
        _diversify_relay_drivers(eff_relay_request, raw_plan)
        _try_shift_outbound_routes_for_handoff(eff_relay_request, raw_plan, active_chains)

        final_plan = synchronize_and_finalize_relay_plan(
            request, raw_plan.model_copy(deep=True), active_chains
        )
        if final_plan is not None and not check_cross_day_resource_conflicts(
            final_plan.routes,
            veh_by_id,
            min_inter_trip_rest_sec=rest_gap,
            max_weekly_driving_sec=max_weekly,
            driver_by_id=drv_by_id,
        ):
            objective = apply_planning_objective(request, final_plan)
            if not final_plan.unassigned_orders and final_plan.relay_transfers:
                return final_plan, objective.selection_score_vnd
            if final_plan.relay_transfers and (
                best_result is None
                or (
                    len(final_plan.unassigned_orders),
                    objective.selection_score_vnd,
                )
                < (
                    len(best_result[0].unassigned_orders),
                    best_result[1],
                )
            ):
                best_result = (final_plan, objective.selection_score_vnd)

        drop_orders, tightenable_orders, learned = _analyze_relay_failures_and_windows(
            eff_relay_request, raw_plan, active_chains
        )
        min_pickup_by_leg.update(learned)
        if attempt >= 1:
            drop_orders = drop_orders | tightenable_orders
        for oid in drop_orders:
            active_chains.pop(oid, None)
        if not drop_orders and not tightenable_orders:
            break

    return best_result
