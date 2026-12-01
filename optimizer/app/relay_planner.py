"""Multi-hop Hub-and-Spoke relay planner for avoiding overnight allowances."""

from __future__ import annotations

import heapq
import threading
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .alns_engine import ALNSFleetOptimizer
from .models import (
    CargoItem,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    LocationPoint,
    OrderPair,
    RelayHubOption,
    RelayTransferRecord,
)
from .planning_objective import apply_planning_objective
from .route_costing import resolve_vehicle_end_node_index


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

    dist = request.distance_matrix_meters
    dur = request.duration_matrix_seconds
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
                    id=f"{hub.id}:leg{leg_idx}",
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
                    id=f"{hub.id}:drop{leg_idx}",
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
            # Restore original order_id & item IDs
            stop.order_id = base_id
            if stop.allocation_id and parse_relay_leg_id(stop.allocation_id) is not None:
                stop.allocation_id = None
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

    plan.job_id = request.job_id
    plan.relay_transfers = transfers
    return plan


def solve_relay_candidate(
    request: FleetOptimizationRequest,
    time_budget_seconds: float,
    cancel_event: Optional[threading.Event] = None,
) -> Optional[Tuple[FleetOptimizationResponse, int]]:
    """Run HybridALNSSolver on a relay-split request and return (plan, selection_score_vnd)."""
    chains = find_relay_chains(request)
    if not chains:
        return None
    relay_request, _ = build_relay_request(request, chains)
    if cancel_event is not None and cancel_event.is_set():
        return None
    solver = ALNSFleetOptimizer(
        relay_request,
        time_budget_seconds=max(2.0, time_budget_seconds),
        should_split_orders=False,
    )
    raw_plan = solver.solve()
    final_plan = synchronize_and_finalize_relay_plan(request, raw_plan, chains)
    if final_plan is None:
        return None
    objective = apply_planning_objective(request, final_plan)
    return final_plan, objective.selection_score_vnd
