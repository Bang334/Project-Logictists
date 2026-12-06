"""Evaluate one planned warehouse handoff against an audited fleet schedule."""

from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from time import perf_counter
from pydantic import Field

from .alns_engine import ALNSFleetOptimizer
from .interprovincial import (
    align_arrival_with_warehouse_hours,
    build_vehicle_end_node_indices,
    is_driver_compatible_with_vehicle,
    is_driver_eligible_for_route_end,
    is_item_hazmat,
    location_identity,
    resolve_rest_policy_limits,
)
from .models import (
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    CurfewWindow,
    FleetVehicle,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    ScheduledStop,
    StrictContractModel,
)
from .multi_start import is_fully_served
from .planning_objective import apply_planning_objective, plan_objective_first_key
from .route_costing import (
    calculate_driver_cost,
    compute_order_detour_holding_cost_vnd,
    resolve_order_direct_distance_km,
)
from .spatial_cache import scoped_spatial_cache


class TrialWarehouse(StrictContractModel):
    location: LocationPoint
    unload_seconds: int = Field(ge=0)
    load_seconds: int = Field(ge=0)
    processing_seconds: int = Field(ge=0)
    max_dwell_seconds: int = Field(ge=0)
    fee_per_order_vnd: int = Field(ge=0)
    curfews: tuple[CurfewWindow, ...]


@dataclass(frozen=True)
class TransferMove:
    sender: int
    receiver: int
    warehouse: TrialWarehouse
    order_ids: tuple[str, ...]
    unload_after_pickups: bool = False
    receiver_hub_stop: int | None = None


@dataclass(frozen=True)
class Handoff:
    order_id: str
    package_ids: tuple[str, ...]
    warehouse_id: str
    inbound_allocation_id: str
    outbound_allocation_id: str
    received_sec: int
    ready_sec: int
    outbound_pickup_sec: int


@dataclass
class TransferTrial:
    plan: FleetOptimizationResponse
    handoffs: tuple[Handoff, ...]
    transfer_fee_vnd: int


def _allocation(stop: ScheduledStop) -> str:
    return stop.allocation_id or stop.order_id or ""


def _leg(order: OrderPair, suffix: str, **updates: object) -> OrderPair:
    leg_id = f"{order.id}::transfer:{suffix}"
    return order.model_copy(update={
        "id": leg_id,
        "source_order_id": order.source_order_id or order.id,
        "direct_distance_km": None,
        "items": [
            item.model_copy(update={"id": f"{item.id}::transfer:{suffix}", "order_id": leg_id})
            for item in order.items
        ],
        **updates,
    })


def _stop_for(leg: OrderPair, stop_type: str) -> ScheduledStop:
    pickup = stop_type == "PICKUP"
    location = leg.pickup_location if pickup else leg.delivery_location
    items = [item.id for item in leg.items]
    return ScheduledStop(
        sequence=1, location_id=location.id, location_name=location.name,
        stop_type="PICKUP" if pickup else "DELIVERY",
        order_id=leg.source_order_id or leg.id, allocation_id=leg.id,
        latitude=location.latitude, longitude=location.longitude,
        arrival_time_sec=0, departure_time_sec=0,
        items_loaded=items if pickup else [],
        items_unloaded=[] if pickup else items,
    )


def _dry_order(order: OrderPair) -> bool:
    return all(
        item.required_temperature in (None, "DRY") and not is_item_hazmat(item)
        for item in order.items
    )


def _ready_time(received: int, warehouse: TrialWarehouse) -> int:
    if not warehouse.processing_seconds:
        return received
    windows = [window for window in warehouse.location.operating_windows
               if window.end_sec - window.start_sec >= warehouse.processing_seconds]
    return round(align_arrival_with_warehouse_hours(
        received, warehouse.processing_seconds, windows,
    )) + warehouse.processing_seconds


def _during_warehouse_hours(stop: ScheduledStop, warehouse: TrialWarehouse) -> bool:
    start = stop.arrival_time_sec % 86400
    end = start + stop.departure_time_sec - stop.arrival_time_sec
    return any(window.start_sec <= start < window.end_sec and end <= window.end_sec
               for window in warehouse.location.operating_windows)


def _add_driver(
    request: FleetOptimizationRequest, route: OptimizedRoute, prior: OptimizedRoute,
    vehicle: FleetVehicle,
) -> bool:
    driver = next((
        d for d in request.drivers
        if (d.source_driver_id or d.id) == prior.driver_id
        and d.service_day_index == vehicle.service_day_index
    ), None)
    if (
        driver is None or route.cost is None
        or not is_driver_compatible_with_vehicle(driver, vehicle)
        or not is_driver_eligible_for_route_end(driver, route.end_time_sec)
    ):
        return False
    pay, fixed, trip = calculate_driver_cost(
        request, driver, route.total_duration_minutes, route.total_distance_km,
    )
    route.driver_id = prior.driver_id
    route.driver_name = driver.full_name
    route.driver_license_class = driver.license_class
    route.managing_branch_id = prior.managing_branch_id
    route.cost.driver_fixed_salary_allocation_vnd = fixed
    route.cost.driver_trip_pay_vnd = trip
    route.cost.total_cost_vnd += pay
    return True


def _handoff(
    order: OrderPair, incoming: OrderPair, outgoing: OrderPair,
    sender: OptimizedRoute, receiver: OptimizedRoute, warehouse: TrialWarehouse,
) -> Handoff | None:
    drops = [s for s in sender.stops if _allocation(s) == incoming.id and s.stop_type == "DELIVERY"]
    loads = [s for s in receiver.stops if _allocation(s) == outgoing.id and s.stop_type == "PICKUP"]
    if len(drops) != 1 or len(loads) != 1 or sender.vehicle_id == receiver.vehicle_id:
        return None
    drop, load = drops[0], loads[0]
    ready = _ready_time(drop.departure_time_sec, warehouse)
    if (
        drop.location_id != warehouse.location.id or load.location_id != warehouse.location.id
        or Counter(drop.items_unloaded) != Counter(item.id for item in incoming.items)
        or Counter(load.items_loaded) != Counter(item.id for item in outgoing.items)
        or not _during_warehouse_hours(drop, warehouse) or not _during_warehouse_hours(load, warehouse)
        or not ready <= load.arrival_time_sec <= drop.departure_time_sec + warehouse.max_dwell_seconds
    ):
        return None
    return Handoff(
        order.id, tuple(item.id for item in order.items), warehouse.location.id,
        incoming.id, outgoing.id, drop.departure_time_sec, ready, load.arrival_time_sec,
    )


def _onboard_km(
    engine: ALNSFleetOptimizer, route: OptimizedRoute, allocation_id: str,
) -> float:
    previous = None
    carrying = False
    meters = 0.0
    for stop in route.stops:
        node = engine._stop_node_index(stop)
        if carrying and previous is not None and node is not None:
            meters += engine.request.distance_matrix_meters[previous][node]
        if _allocation(stop) == allocation_id:
            if stop.stop_type == "DELIVERY":
                return meters / 1000
            carrying = True
        previous = node
    raise ValueError("An audited transfer leg must have both stops")


def _score(
    request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
    legs: Sequence[tuple[OrderPair, OrderPair, OrderPair]], sender: int, receiver: int,
    warehouse: TrialWarehouse, engine: ALNSFleetOptimizer, hub_node: int,
    nodes: dict[str, tuple[int, int]],
) -> None:
    inbound, outbound = plan.routes[sender], plan.routes[receiver]
    fixed = request.policy.cargo_detour_fixed_vnd_per_km
    rate = request.policy.cargo_detour_value_rate_per_km
    for order, first, second in legs:
        origin, destination = nodes[order.id]
        matrix = request.distance_matrix_meters
        first_km = _onboard_km(engine, inbound, first.id)
        second_km = _onboard_km(engine, outbound, second.id)
        first_charge = compute_order_detour_holding_cost_vnd(
            first_km, matrix[origin][hub_node] / 1000, order.order_value_vnd, fixed, rate,
        )
        second_charge = compute_order_detour_holding_cost_vnd(
            second_km, matrix[hub_node][destination] / 1000, order.order_value_vnd, fixed, rate,
        )
        final_charge = compute_order_detour_holding_cost_vnd(
            first_km + second_km, resolve_order_direct_distance_km(order),
            order.order_value_vnd, fixed, rate,
        )
        inbound.cost.cargo_holding_cost_vnd -= first_charge
        inbound.cost.total_cost_vnd -= first_charge
        outbound.cost.cargo_holding_cost_vnd += final_charge - second_charge
        outbound.cost.transfer_fee_vnd += warehouse.fee_per_order_vnd
        outbound.cost.total_cost_vnd += final_charge - second_charge + warehouse.fee_per_order_vnd

    # Score actual customer deliveries against the original orders and their original grace period.
    internal_in = {first.id for _, first, _ in legs}
    internal_out = {second.id: order.id for order, _, second in legs}
    projected = plan.model_copy(update={"routes": [
        route.model_copy(update={"stops": [
            stop.model_copy(update={"allocation_id": internal_out[_allocation(stop)]})
            if _allocation(stop) in internal_out else stop
            for stop in route.stops
            if _allocation(stop) not in internal_in
            and not (_allocation(stop) in internal_out and stop.stop_type == "PICKUP")
        ]})
        for route in plan.routes
    ]})
    projected.total_cost_vnd = sum(route.cost.total_cost_vnd for route in plan.routes)
    plan.planning_objective = apply_planning_objective(request, projected)
    plan.total_cost_vnd = projected.total_cost_vnd
    plan.total_distance_km = round(sum(route.total_distance_km for route in plan.routes), 2)
    plan.total_duration_minutes = round(sum(route.total_duration_minutes for route in plan.routes), 1)


def evaluate_transfer(
    request: FleetOptimizationRequest, base: FleetOptimizationResponse, move: TransferMove,
    deadline: float,
) -> tuple[TransferTrial | None, str]:
    """Try a group on two active trips, keeping its explicit schedule dependency."""
    if perf_counter() >= deadline:
        return None, "deadline"
    if (
        not 0 <= move.sender < len(base.routes) or not 0 <= move.receiver < len(base.routes)
        or move.sender == move.receiver or not move.order_ids
        or len(move.order_ids) != len(set(move.order_ids))
    ):
        return None, "invalid_move"
    original_sender, original_receiver = base.routes[move.sender], base.routes[move.receiver]
    warehouse = move.warehouse
    hub = warehouse.location
    if (
        not any(window.end_sec - window.start_sec >= warehouse.processing_seconds
                for window in hub.operating_windows)
        or warehouse.max_dwell_seconds < warehouse.processing_seconds
        or original_sender.vehicle_id == original_receiver.vehicle_id
    ):
        return None, "warehouse_policy"

    vehicles = {v.id: v for v in request.vehicles}
    slots = {v.id: i for i, v in enumerate(request.vehicles)}
    sender_slot = slots.get(original_sender.route_id or original_sender.vehicle_id)
    receiver_slot = slots.get(original_receiver.route_id or original_receiver.vehicle_id)
    if sender_slot is None or receiver_slot is None:
        return None, "missing_vehicle_slot"
    hub_key = location_identity(hub)
    selected = set(move.order_ids)
    orders = {order.id: order for order in request.orders}
    nodes = {order.id: (len(vehicles) + 2 * i, len(vehicles) + 2 * i + 1)
             for i, order in enumerate(request.orders)}
    hub_node = receiver_slot
    hub_reference = request.vehicles[receiver_slot].depot
    pickup_position = 0
    if move.receiver_hub_stop is not None:
        if not 0 <= move.receiver_hub_stop < len(original_receiver.stops):
            return None, "warehouse_matrix"
        stop = original_receiver.stops[move.receiver_hub_stop]
        stop_order = orders.get(_allocation(stop))
        if stop_order is None:
            return None, "warehouse_matrix"
        side = int(stop.stop_type == "DELIVERY")
        hub_reference = stop_order.delivery_location if side else stop_order.pickup_location
        hub_node = nodes[stop_order.id][side]
        pickup_position = move.receiver_hub_stop + 1
    if location_identity(hub_reference) != hub_key or (
        (round(hub.latitude, 6), round(hub.longitude, 6))
        != (round(hub_reference.latitude, 6), round(hub_reference.longitude, 6))
    ):
        return None, "warehouse_matrix"
    sender_counts = Counter((_allocation(s), s.stop_type) for s in original_sender.stops)
    if any(
        oid not in orders or not _dry_order(orders[oid])
        or orders[oid].split_group_id is not None
        or warehouse.location.id in (orders[oid].pickup_location.id, orders[oid].delivery_location.id)
        or hub_key in (location_identity(orders[oid].pickup_location), location_identity(orders[oid].delivery_location))
        or sender_counts[oid, "PICKUP"] != 1 or sender_counts[oid, "DELIVERY"] != 1
        for oid in selected
    ):
        return None, "unsupported_order"

    legs = []
    effective_orders = []
    matrix_nodes = list(range(len(request.vehicles)))
    for order in request.orders:
        pickup, delivery = nodes[order.id]
        if order.id not in selected:
            effective_orders.append(order.model_copy())
            matrix_nodes.extend((pickup, delivery))
            continue
        first = _leg(
            order, "in", delivery_location=hub, delivery_window_start_sec=0,
            delivery_service_time_sec=warehouse.unload_seconds, delivery_curfew_windows=list(warehouse.curfews),
        )
        second = _leg(
            order, "out", pickup_location=hub, pickup_window_start_sec=0,
            pickup_window_end_sec=order.delivery_window_end_sec,
            pickup_service_time_sec=warehouse.load_seconds, pickup_curfew_windows=list(warehouse.curfews),
        )
        legs.append((order, first, second))
        effective_orders.extend((first, second))
        matrix_nodes.extend((pickup, hub_node, hub_node, delivery))
    # Every original endpoint is retained and the hub reuses an existing road node.
    matrix_nodes.extend(range(len(nodes) * 2 + len(vehicles), len(request.distance_matrix_meters)))
    candidate_request = FleetOptimizationRequest(
        job_id=request.job_id, vehicles=request.vehicles, drivers=request.drivers,
        orders=effective_orders, demo_stacking=request.demo_stacking, policy=request.policy.model_copy(),
        **request.matrix_payload_for_nodes(matrix_nodes),
    )
    engine = ALNSFleetOptimizer(candidate_request, should_split_orders=False)
    first_by_order = {o.id: first for o, first, _ in legs}
    sender_stops = [
        _stop_for(first_by_order[_allocation(s)], s.stop_type)
        if _allocation(s) in selected else s
        for s in original_sender.stops
    ]
    if move.unload_after_pickups:
        inbound_ids = {first.id for _, first, _ in legs}
        drops = [s for s in sender_stops if s.stop_type == "DELIVERY" and _allocation(s) in inbound_ids]
        sender_stops = [
            s for s in sender_stops
            if s.stop_type != "DELIVERY" or _allocation(s) not in inbound_ids
        ]
        insertion = 1 + max(i for i, s in enumerate(sender_stops) if _allocation(s) in inbound_ids)
        sender_stops[insertion:insertion] = drops
    if perf_counter() >= deadline:
        return None, "deadline"
    sender, reason = engine.audit_route_with_reason(
        sender_slot, sender_stops, max_time_seconds=min(.6, deadline - perf_counter()),
    )
    if sender is None:
        return None, f"inbound_{reason}"
    if not _add_driver(request, sender, original_sender, request.vehicles[sender_slot]):
        return None, "inbound_driver"
    inbound_completed = {_allocation(s): s.departure_time_sec for s in sender.stops if s.stop_type == "DELIVERY"}
    for _, first, second in legs:
        ready = _ready_time(inbound_completed[first.id], warehouse)
        if ready > second.pickup_window_end_sec:
            return None, "handoff_window"
        second.pickup_window_start_sec = ready
    outbound_legs = [second for _, _, second in legs]
    if any(_allocation(s) not in nodes for s in original_receiver.stops):
        return None, "unsupported_receiver"
    stops = list(original_receiver.stops)
    stops[pickup_position:pickup_position] = [_stop_for(leg, "PICKUP") for leg in outbound_legs]
    delta = request.distance_matrix_meters
    positions = [
        nodes[_allocation(stop)][0 if stop.stop_type == "PICKUP" else 1]
        for stop in original_receiver.stops
    ]
    positions[pickup_position:pickup_position] = [hub_node] * len(outbound_legs)
    end_node = engine._end_node_index_by_vehicle[receiver_slot]
    end_nodes = [] if end_node is None else [matrix_nodes[end_node]]
    for order, _, leg in legs:
        # Insert the customer drop beside the cheapest existing edge for that destination.
        target = nodes[order.id][1]
        edges = positions + end_nodes
        slot = min(range(pickup_position + len(outbound_legs), len(stops) + 1), key=lambda i: (
            delta[edges[i - 1]][target] + (
                delta[target][edges[i]] - delta[edges[i - 1]][edges[i]]
                if i < len(edges) else 0
            )
        ))
        positions.insert(slot, target)
        stops.insert(slot, _stop_for(leg, "DELIVERY"))
    if perf_counter() >= deadline:
        return None, "deadline"
    receiver, reason = engine.audit_route_with_reason(
        receiver_slot, stops, max_time_seconds=min(.6, deadline - perf_counter()),
    )
    if receiver is None:
        return None, f"outbound_{reason}"
    if not _add_driver(request, receiver, original_receiver, request.vehicles[receiver_slot]):
        return None, "outbound_driver"

    handoffs = tuple(_handoff(o, first, second, sender, receiver, warehouse) for o, first, second in legs)
    if any(handoff is None for handoff in handoffs):
        return None, "handoff_window"
    plan = base.model_copy(deep=True)
    plan.benchmarks = None
    plan.routes[move.sender], plan.routes[move.receiver] = sender, receiver
    for prior, replacement in ((original_sender, sender), (original_receiver, receiver)):
        if location_identity(prior.end_location) == location_identity(replacement.end_location):
            continue
        next_route = min((
            route for route in plan.routes
            if route.service_day_index > replacement.service_day_index
            and route.vehicle_id == replacement.vehicle_id
        ), key=lambda route: route.start_time_sec, default=None)
        if next_route is not None and location_identity(replacement.end_location) != location_identity(next_route.depot):
            return None, "next_vehicle_location"
    expected_items = {o.id: {i.id for i in o.items} for o in effective_orders}
    rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
    if any(route.cost is None or not route.driver_id for route in plan.routes) or not is_fully_served(
        plan, set(expected_items), request.policy.max_routes_per_day, expected_items,
        vehicle_by_id=vehicles,
        driver_by_id={d.id: d for d in request.drivers},
        min_inter_trip_rest_sec=rest, max_weekly_driving_sec=weekly,
    ):
        return None, "fleet_audit"
    _score(request, plan, legs, move.sender, move.receiver, warehouse, engine, hub_node, nodes)
    if perf_counter() >= deadline:
        return None, "deadline"
    if plan_objective_first_key(plan) >= plan_objective_first_key(base):
        return None, "no_improvement"
    return TransferTrial(
        plan, tuple(h for h in handoffs if h is not None), warehouse.fee_per_order_vnd * len(handoffs),
    ), "improved"


def search_transfers(
    request: FleetOptimizationRequest, base: FleetOptimizationResponse,
    warehouses: Sequence[TrialWarehouse], deadline: float, max_trials: int,
) -> tuple[TransferTrial | None, dict[str, int]]:
    """Rank eligible connections using road distances before auditing two changed trips."""
    by_warehouse = {location_identity(w.location): w for w in warehouses}
    matrix = request.distance_matrix_meters
    slots = {v.id: i for i, v in enumerate(request.vehicles)}
    orders = {order.id: order for order in request.orders}
    nodes = {o.id: len(request.vehicles) + 2 * i for i, o in enumerate(request.orders)}
    dry_ids = {o.id for o in request.orders if _dry_order(o) and o.split_group_id is None}
    ends = build_vehicle_end_node_indices(request.vehicles, request.orders)
    route_paths = {}
    receivers = []
    for idx, route in enumerate(base.routes):
        slot = slots.get(route.route_id or route.vehicle_id)
        if slot is None or not route.stops or any(_allocation(s) not in nodes for s in route.stops):
            continue
        path = [slot] + [nodes[_allocation(s)] + int(s.stop_type == "DELIVERY") for s in route.stops]
        if ends[slot] is not None:
            path.append(ends[slot])
        route_paths[idx] = path
        visited = set()
        depot = location_identity(route.depot or request.vehicles[slot].depot)
        if depot in by_warehouse:
            receivers.append((idx, by_warehouse[depot], slot, path, None))
            visited.add(depot)
        for anchor, stop in enumerate(route.stops[:-1]):
            order = orders.get(_allocation(stop))
            if order is None:
                continue
            side = int(stop.stop_type == "DELIVERY")
            key = location_identity(order.delivery_location if side else order.pickup_location)
            if key in by_warehouse and key not in visited:
                receivers.append((idx, by_warehouse[key], nodes[order.id] + side, path[anchor + 1:], anchor))
                visited.add(key)
    groups = defaultdict(list)
    for sender, route in enumerate(base.routes):
        if perf_counter() >= deadline:
            return None, {"deadline": 1}
        path = route_paths.get(sender)
        if path is None:
            continue
        for number, stop in enumerate(route.stops, start=1):
            order_id = _allocation(stop)
            if stop.stop_type != "DELIVERY" or order_id not in dry_ids:
                continue
            origin = nodes[order_id]
            dest = origin + 1
            before = path[number - 1]
            after = path[number + 1] if number + 1 < len(path) else None
            for receiver, hub, hub_node, onward_path, anchor in receivers:
                target = base.routes[receiver]
                if sender == receiver or route.vehicle_id == target.vehicle_id:
                    continue
                # Avoid reversed shifts and pickup/delivery masquerading as a handoff.
                if (
                    target.end_time_sec <= route.start_time_sec
                    or not matrix[origin][hub_node] or not matrix[hub_node][dest]
                ):
                    continue
                extra_out = min(
                    (matrix[a][dest] + matrix[dest][b] - matrix[a][b]
                     for a, b in zip(onward_path, onward_path[1:])),
                    default=matrix[hub_node][dest],
                )
                saving = matrix[before][dest] - matrix[before][hub_node] - extra_out
                if after is not None:
                    saving += matrix[dest][after] - matrix[hub_node][after]
                # A small detour can still be worthwhile because of pay, late fees or overnight rest.
                if extra_out <= matrix[origin][dest] and saving >= -.2 * matrix[origin][dest]:
                    groups[sender, receiver, hub.location.id, anchor].append((saving, order_id, hub))
    proposals = []
    for (sender, receiver, _, anchor), matches in groups.items():
        matches.sort(key=lambda match: (-match[0], match[1]))
        saving, order_id, hub = matches[0]
        proposals.append((saving, TransferMove(sender, receiver, hub, (order_id,), True, anchor)))
        if len(base.routes[sender].stops) > 2:
            proposals.append((saving, TransferMove(sender, receiver, hub, (order_id,), False, anchor)))
        group = matches[:4]
        if len(group) > 1:
            ranking = sum(match[0] for match in group) / len(group)
            order_ids = tuple(match[1] for match in group)
            proposals.append((ranking, TransferMove(sender, receiver, hub, order_ids, True, anchor)))
            proposals.append((ranking, TransferMove(sender, receiver, hub, order_ids, False, anchor)))
    proposals.sort(key=lambda pair: -pair[0])
    verdicts = Counter(considered=len(proposals))
    best = None
    with scoped_spatial_cache():
        for _, move in proposals[:max(0, max_trials)]:
            if perf_counter() >= deadline:
                verdicts["deadline"] += 1
                break
            trial, outcome = evaluate_transfer(request, base, move, deadline)
            verdicts[outcome] += 1
            if trial is not None and (best is None or plan_objective_first_key(trial.plan) < plan_objective_first_key(best.plan)):
                best = trial
    return best, dict(verdicts)
