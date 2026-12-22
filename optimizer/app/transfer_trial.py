"""Evaluate one planned warehouse handoff against an audited fleet schedule."""

from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, replace
from itertools import groupby
from time import perf_counter
from pydantic import Field

from .alns_engine import ALNSFleetOptimizer
from .interprovincial import (
    align_arrival_with_warehouse_hours,
    build_vehicle_end_node_indices,
    is_driver_compatible_with_vehicle,
    is_driver_eligible_for_route_end,
    is_item_hazmat,
    is_order_compatible_with_vehicle_and_warehouses,
    location_identity,
    resolve_rest_policy_limits,
)
from .models import (
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    ScheduledStop,
    SpatialValidationResult,
    StrictContractModel,
)
from .multi_start import is_fully_served
from .planning_objective import apply_planning_objective, plan_objective_first_key
from .route_costing import (
    bind_request_grace_context,
    calculate_driver_cost,
    compute_order_detour_holding_cost_vnd,
    resolve_order_direct_distance_km,
    resolve_policy_average_daily_distance_km,
)
from .spatial_cache import scoped_spatial_cache


class TrialWarehouse(StrictContractModel):
    location: LocationPoint
    unload_seconds: int = Field(ge=0)
    load_seconds: int = Field(ge=0)
    processing_seconds: int = Field(ge=0)
    max_dwell_seconds: int = Field(ge=0)
    fee_per_order_vnd: int = Field(ge=0)


@dataclass(frozen=True)
class TransferMove:
    sender: int
    receiver: int
    warehouse: TrialWarehouse
    order_ids: tuple[str, ...]
    unload_after_pickups: bool = False
    receiver_hub_stop: int | None = None
    deliver_before_next_pickup: bool = False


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


def _order_fits_vehicle_basic(
    order: OrderPair,
    vehicle: FleetVehicle,
    hub: LocationPoint,
    *,
    is_sender: bool,
) -> bool:
    """Fast O(1) compatibility check for weight, dimensions, and warehouse/vehicle rules."""
    if order.total_weight_kg > vehicle.payload_limit_kg + 1e-6:
        return False
    door_w = vehicle.door_width_cm or vehicle.width_cm
    floor_max = max(vehicle.length_cm, vehicle.width_cm)
    floor_min = min(vehicle.length_cm, vehicle.width_cm)
    for item in order.items:
        short_side = min(item.length_cm, item.width_cm)
        long_side = max(item.length_cm, item.width_cm)
        if (
            item.height_cm > vehicle.height_cm + 1e-6
            or short_side > min(door_w, floor_min) + 1e-6
            or long_side > floor_max + 1e-6
        ):
            return False
    leg_order = order.model_copy(
        update={"delivery_location": hub} if is_sender else {"pickup_location": hub}
    )
    return is_order_compatible_with_vehicle_and_warehouses(leg_order, vehicle)


def _driver_can_cover(
    request: FleetOptimizationRequest,
    prior: OptimizedRoute,
    vehicle: FleetVehicle,
    route_end_sec: int,
) -> bool:
    driver = next(
        (
            d
            for d in request.drivers
            if (d.source_driver_id or d.id) == prior.driver_id
            and d.service_day_index == vehicle.service_day_index
        ),
        None,
    )
    return bool(
        driver is not None
        and is_driver_compatible_with_vehicle(driver, vehicle)
        and is_driver_eligible_for_route_end(driver, route_end_sec)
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
    return any((window.start_sec == 0 and window.end_sec == 86400)
               or (window.start_sec <= start < window.end_sec and end <= window.end_sec)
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
        route.model_copy(update={
            "cost": (
                route.cost.model_copy()
                if idx not in (sender, receiver) and route.cost is not None
                else route.cost
            ),
            "stops": [
                stop.model_copy(update={"allocation_id": internal_out[_allocation(stop)]})
                if _allocation(stop) in internal_out else stop
                for stop in route.stops
                if _allocation(stop) not in internal_in
                and not (_allocation(stop) in internal_out and stop.stop_type == "PICKUP")
            ],
        })
        for idx, route in enumerate(plan.routes)
    ]})
    projected.total_cost_vnd = sum(
        route.cost.total_cost_vnd for route in projected.routes if route.cost is not None
    )
    plan.planning_objective = apply_planning_objective(request, projected)
    plan.total_cost_vnd = projected.total_cost_vnd
    plan.total_distance_km = round(sum(route.total_distance_km for route in plan.routes), 2)
    plan.total_duration_minutes = round(sum(route.total_duration_minutes for route in plan.routes), 1)


def _plan_with_replaced_routes(
    base: FleetOptimizationResponse,
    sender_idx: int,
    sender_route: OptimizedRoute,
    receiver_idx: int,
    receiver_route: OptimizedRoute,
) -> FleetOptimizationResponse:
    routes = list(base.routes)
    routes[sender_idx] = sender_route
    routes[receiver_idx] = receiver_route
    return base.model_copy(update={"benchmarks": None, "routes": routes})


_LOWER_BOUND_SPATIAL = SpatialValidationResult(is_valid=True)

_QUICK_REJECT_OUTCOMES = frozenset({
    "invalid_move",
    "warehouse_policy",
    "missing_vehicle_slot",
    "warehouse_matrix",
    "unsupported_order",
    "unsupported_receiver",
    "inbound_invalid_route",
    "inbound_cargo_conflict",
    "inbound_vehicle_or_warehouse",
    "inbound_timeline",
    "inbound_driver",
    "outbound_invalid_route",
    "outbound_cargo_conflict",
    "outbound_vehicle_or_warehouse",
    "outbound_timeline",
    "outbound_driver",
    "handoff_window",
    "next_vehicle_location",
})


def _spatial_budget_for_stops(stops: Sequence[ScheduledStop], order_by_id: dict[str, OrderPair], deadline: float) -> float:
    remaining = deadline - perf_counter()
    if remaining <= 0:
        return 0.0
    item_count = sum(
        len(order_by_id[oid].items)
        for s in stops
        if s.stop_type == "PICKUP" and (oid := _allocation(s)) in order_by_id
    )
    cap = 0.55 if item_count >= 35 else 0.45
    return min(cap, remaining)


def evaluate_transfer(
    request: FleetOptimizationRequest, base: FleetOptimizationResponse, move: TransferMove,
    deadline: float,
    *,
    sender_spatial_cache: dict[tuple, SpatialValidationResult] | None = None,
    precomputed_ends: Sequence[int | None] | None = None,
    resolved_avg_daily_km: float | None = None,
) -> tuple[TransferTrial | None, str]:
    """Try a group on two active trips, keeping its explicit schedule dependency."""
    trial, outcome, _ = _evaluate_transfer_core(
        request,
        base,
        move,
        deadline,
        sender_spatial_cache=sender_spatial_cache,
        precomputed_ends=precomputed_ends,
        resolved_avg_daily_km=resolved_avg_daily_km,
    )
    return trial, outcome


def _evaluate_transfer_core(
    request: FleetOptimizationRequest, base: FleetOptimizationResponse, move: TransferMove,
    deadline: float,
    *,
    sender_spatial_cache: dict[tuple, SpatialValidationResult] | None = None,
    precomputed_ends: Sequence[int | None] | None = None,
    resolved_avg_daily_km: float | None = None,
    base_objective_key: tuple[int, int, int, int, int] | None = None,
) -> tuple[TransferTrial | None, str, bool]:
    if perf_counter() >= deadline:
        return None, "deadline", False
    if (
        not 0 <= move.sender < len(base.routes) or not 0 <= move.receiver < len(base.routes)
        or move.sender == move.receiver or not move.order_ids
        or len(move.order_ids) != len(set(move.order_ids))
    ):
        return None, "invalid_move", False
    original_sender, original_receiver = base.routes[move.sender], base.routes[move.receiver]
    warehouse = move.warehouse
    hub = warehouse.location
    if (
        not any(window.end_sec - window.start_sec >= warehouse.processing_seconds
                for window in hub.operating_windows)
        or warehouse.max_dwell_seconds < warehouse.processing_seconds
        or original_sender.vehicle_id == original_receiver.vehicle_id
    ):
        return None, "warehouse_policy", False

    vehicles = {v.id: v for v in request.vehicles}
    slots = {v.id: i for i, v in enumerate(request.vehicles)}
    sender_slot = slots.get(original_sender.route_id or original_sender.vehicle_id)
    receiver_slot = slots.get(original_receiver.route_id or original_receiver.vehicle_id)
    if sender_slot is None or receiver_slot is None:
        return None, "missing_vehicle_slot", False
    sender_vehicle = request.vehicles[sender_slot]
    receiver_vehicle = request.vehicles[receiver_slot]
    hub_key = location_identity(hub)
    selected = set(move.order_ids)
    orders = {order.id: order for order in request.orders}
    nodes = {order.id: (len(vehicles) + 2 * i, len(vehicles) + 2 * i + 1)
             for i, order in enumerate(request.orders)}
    hub_node = receiver_slot
    hub_reference = receiver_vehicle.depot
    pickup_position = 0
    if move.receiver_hub_stop is not None:
        if not 0 <= move.receiver_hub_stop < len(original_receiver.stops):
            return None, "warehouse_matrix", False
        stop = original_receiver.stops[move.receiver_hub_stop]
        stop_order = orders.get(_allocation(stop))
        if stop_order is None:
            return None, "warehouse_matrix", False
        side = int(stop.stop_type == "DELIVERY")
        hub_reference = stop_order.delivery_location if side else stop_order.pickup_location
        hub_node = nodes[stop_order.id][side]
        pickup_position = move.receiver_hub_stop + 1
    if location_identity(hub_reference) != hub_key or (
        (round(hub.latitude, 6), round(hub.longitude, 6))
        != (round(hub_reference.latitude, 6), round(hub_reference.longitude, 6))
    ):
        return None, "warehouse_matrix", False
    sender_counts = Counter((_allocation(s), s.stop_type) for s in original_sender.stops)
    if any(
        oid not in orders or not _dry_order(orders[oid])
        or orders[oid].split_group_id is not None
        or warehouse.location.id in (orders[oid].pickup_location.id, orders[oid].delivery_location.id)
        or hub_key in (location_identity(orders[oid].pickup_location), location_identity(orders[oid].delivery_location))
        or sender_counts[oid, "PICKUP"] != 1 or sender_counts[oid, "DELIVERY"] != 1
        for oid in selected
    ):
        return None, "unsupported_order", False
    if any(_allocation(s) not in nodes for s in original_receiver.stops):
        return None, "unsupported_receiver", False
    for oid in selected:
        if not _order_fits_vehicle_basic(orders[oid], sender_vehicle, hub, is_sender=True):
            return None, "inbound_vehicle_or_warehouse", False
        if not _order_fits_vehicle_basic(orders[oid], receiver_vehicle, hub, is_sender=False):
            return None, "outbound_vehicle_or_warehouse", False

    # Build a compact 2-vehicle sub-request containing only the orders on sender & receiver
    # so Pydantic validation and matrix slicing take ~1ms instead of 100-500ms on large fleets.
    sub_order_ids: list[str] = []
    seen_sub_orders: set[str] = set()
    for s in (*original_sender.stops, *original_receiver.stops):
        oid = _allocation(s)
        if oid not in seen_sub_orders:
            seen_sub_orders.add(oid)
            sub_order_ids.append(oid)

    legs: list[tuple[OrderPair, OrderPair, OrderPair]] = []
    sub_orders: list[OrderPair] = []
    sub_matrix_nodes: list[int] = [sender_slot, receiver_slot]
    for oid in sub_order_ids:
        order = orders[oid]
        pickup, delivery = nodes[oid]
        if oid not in selected:
            sub_orders.append(order.model_copy())
            sub_matrix_nodes.extend((pickup, delivery))
            continue
        first = _leg(
            order, "in", delivery_location=hub, delivery_window_start_sec=0,
            delivery_service_time_sec=warehouse.unload_seconds,
        )
        second = _leg(
            order, "out", pickup_location=hub, pickup_window_start_sec=0,
            pickup_window_end_sec=order.delivery_window_end_sec,
            pickup_service_time_sec=warehouse.load_seconds,
        )
        legs.append((order, first, second))
        sub_orders.extend((first, second))
        sub_matrix_nodes.extend((pickup, hub_node, hub_node, delivery))

    orig_ends = (
        precomputed_ends
        if precomputed_ends is not None
        else build_vehicle_end_node_indices(request.vehicles, request.orders)
    )
    sub_vehicles = [sender_vehicle, receiver_vehicle]
    sub_ends = build_vehicle_end_node_indices(sub_vehicles, sub_orders)
    sub_extra_base = 2 + 2 * len(sub_orders)
    added_sub_ends: set[int] = set()
    for orig_slot, sub_end in ((sender_slot, sub_ends[0]), (receiver_slot, sub_ends[1])):
        if sub_end is not None and sub_end >= sub_extra_base and sub_end not in added_sub_ends:
            orig_end = orig_ends[orig_slot]
            if orig_end is not None:
                added_sub_ends.add(sub_end)
                sub_matrix_nodes.append(orig_end)

    avg_daily_km = resolved_avg_daily_km
    if avg_daily_km is None:
        avg_daily_km = resolve_policy_average_daily_distance_km(request.policy)
        if avg_daily_km is None:
            bind_request_grace_context(request)
            avg_daily_km = resolve_policy_average_daily_distance_km(request.policy)
    sub_policy = request.policy.model_copy()
    if sub_policy.average_daily_distance_km is None and avg_daily_km is not None:
        sub_policy.average_daily_distance_km = avg_daily_km

    sub_sender_slot, sub_receiver_slot = 0, 1
    sub_drivers = [
        d for d in request.drivers
        if (d.source_driver_id or d.id) in (original_sender.driver_id, original_receiver.driver_id)
    ]
    sub_request = FleetOptimizationRequest(
        job_id=request.job_id,
        vehicles=sub_vehicles,
        drivers=sub_drivers or request.drivers,
        orders=sub_orders,
        demo_stacking=request.demo_stacking,
        policy=sub_policy,
        **request.matrix_payload_for_nodes(sub_matrix_nodes),
    )
    engine = ALNSFleetOptimizer(sub_request, should_split_orders=False)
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

    # Phase 1 (fast <1ms): validate 1D timelines, driver eligibility, warehouse handoff windows,
    # and an exact lower-bound route/objective check before running expensive 3D packing validation.
    if perf_counter() >= deadline:
        return None, "deadline", False
    sender_wrapped, sender_tl_reason = engine.audit_route_timeline_with_reason(sub_sender_slot, sender_stops)
    if sender_wrapped is None:
        return None, f"inbound_{sender_tl_reason}", False
    sender_timeline = sender_wrapped[1]
    if not _driver_can_cover(request, original_sender, sender_vehicle, sender_timeline.route_end_sec):
        return None, "inbound_driver", False
    inbound_drop_stops = {
        _allocation(s): s for s in sender_timeline.scheduled_stops if s.stop_type == "DELIVERY"
    }
    ready_by_in_id: dict[str, int] = {}
    for _, first, second in legs:
        drop_stop = inbound_drop_stops.get(first.id)
        if drop_stop is None or not _during_warehouse_hours(drop_stop, warehouse):
            return None, "handoff_window", False
        ready = _ready_time(drop_stop.departure_time_sec, warehouse)
        if ready > second.pickup_window_end_sec:
            return None, "handoff_window", False
        second.pickup_window_start_sec = ready
        ready_by_in_id[first.id] = ready

    outbound_legs = [second for _, _, second in legs]
    stops = list(original_receiver.stops)
    stops[pickup_position:pickup_position] = [_stop_for(leg, "PICKUP") for leg in outbound_legs]
    delta = request.distance_matrix_meters
    positions = [
        nodes[_allocation(stop)][0 if stop.stop_type == "PICKUP" else 1]
        for stop in original_receiver.stops
    ]
    positions[pickup_position:pickup_position] = [hub_node] * len(outbound_legs)
    orig_end_receiver = orig_ends[receiver_slot]
    end_nodes = [] if orig_end_receiver is None else [orig_end_receiver]
    # A cheap edge late in the route may carry the transferred goods through
    # several unrelated loads. A second trial can deliver before the next load.
    first_drop = pickup_position + len(outbound_legs)
    last_drop = len(stops)
    if move.deliver_before_next_pickup:
        last_drop = next((i for i in range(first_drop, len(stops))
                          if stops[i].stop_type == "PICKUP"
                          and location_identity(orders[_allocation(stops[i])].pickup_location) != hub_key),
                         len(stops))
    for order, _, leg in legs:
        # Insert the customer drop beside the cheapest existing edge for that destination.
        target = nodes[order.id][1]
        edges = positions + end_nodes
        slot = min(range(first_drop, last_drop + 1), key=lambda i: (
            delta[edges[i - 1]][target] + (
                delta[target][edges[i]] - delta[edges[i - 1]][edges[i]]
                if i < len(edges) else 0
            )
        ))
        positions.insert(slot, target)
        stops.insert(slot, _stop_for(leg, "DELIVERY"))
        last_drop += 1

    receiver_wrapped, receiver_tl_reason = engine.audit_route_timeline_with_reason(sub_receiver_slot, stops)
    if receiver_wrapped is None:
        return None, f"outbound_{receiver_tl_reason}", False
    receiver_timeline = receiver_wrapped[1]
    if not _driver_can_cover(request, original_receiver, receiver_vehicle, receiver_timeline.route_end_sec):
        return None, "outbound_driver", False
    outbound_load_stops = {
        _allocation(s): s for s in receiver_timeline.scheduled_stops if s.stop_type == "PICKUP"
    }
    for _, first, second in legs:
        drop_stop = inbound_drop_stops[first.id]
        load_stop = outbound_load_stops.get(second.id)
        ready = ready_by_in_id[first.id]
        if (
            load_stop is None
            or not _during_warehouse_hours(load_stop, warehouse)
            or not ready <= load_stop.arrival_time_sec <= drop_stop.departure_time_sec + warehouse.max_dwell_seconds
        ):
            return None, "handoff_window", False

    eco_nodes = engine._economic_nodes()
    s_prep, s_tl = sender_wrapped
    sender_lb = engine._finalize_optimized_route(
        s_prep[0], s_prep[1], s_prep[3], s_prep[4], s_prep[5], s_prep[6], s_prep[7],
        _LOWER_BOUND_SPATIAL, nodes=eco_nodes, timeline=s_tl,
    )
    if not _add_driver(request, sender_lb, original_sender, sender_vehicle):
        return None, "inbound_driver", False
    r_prep, r_tl = receiver_wrapped
    receiver_lb = engine._finalize_optimized_route(
        r_prep[0], r_prep[1], r_prep[3], r_prep[4], r_prep[5], r_prep[6], r_prep[7],
        _LOWER_BOUND_SPATIAL, nodes=eco_nodes, timeline=r_tl,
    )
    if not _add_driver(request, receiver_lb, original_receiver, receiver_vehicle):
        return None, "outbound_driver", False
    lb_plan = _plan_with_replaced_routes(base, move.sender, sender_lb, move.receiver, receiver_lb)
    for prior, replacement in ((original_sender, sender_lb), (original_receiver, receiver_lb)):
        if location_identity(prior.end_location) == location_identity(replacement.end_location):
            continue
        next_route = min((
            route for route in lb_plan.routes
            if route.service_day_index > replacement.service_day_index
            and route.vehicle_id == replacement.vehicle_id
        ), key=lambda route: route.start_time_sec, default=None)
        if next_route is not None and location_identity(replacement.end_location) != location_identity(next_route.depot):
            return None, "next_vehicle_location", False
    _score(request, lb_plan, legs, move.sender, move.receiver, warehouse, engine, hub_node, nodes)
    target_base_key = base_objective_key if base_objective_key is not None else plan_objective_first_key(base)
    if plan_objective_first_key(lb_plan) >= target_base_key:
        return None, "no_improvement", False

    # Phase 2 (3D packing): check receiver first (adding cargo is more constrained than removing it),
    # and cache sender's 3D validation across different candidate receivers.
    if perf_counter() >= deadline:
        return None, "deadline", False
    rec_budget = _spatial_budget_for_stops(stops, engine.order_by_id, deadline)
    receiver, rec_reason, _ = engine.audit_route_spatial_from_timeline(
        sub_receiver_slot, receiver_wrapped, max_time_seconds=rec_budget,
    )
    if receiver is None:
        return None, f"outbound_{rec_reason}", True

    sender_cache_key = (move.sender, hub_key, move.order_ids, move.unload_after_pickups)
    cached_sender_spatial = (
        sender_spatial_cache.get(sender_cache_key) if sender_spatial_cache is not None else None
    )
    if cached_sender_spatial is not None and not cached_sender_spatial.is_valid:
        return None, f"inbound_{cached_sender_spatial.violation_code or 'packing'}", True
    if cached_sender_spatial is None and perf_counter() >= deadline:
        return None, "deadline", True
    snd_budget = _spatial_budget_for_stops(sender_stops, engine.order_by_id, deadline)
    sender, snd_reason, snd_spatial = engine.audit_route_spatial_from_timeline(
        sub_sender_slot,
        sender_wrapped,
        max_time_seconds=snd_budget,
        cached_spatial=cached_sender_spatial,
    )
    if (
        sender_spatial_cache is not None
        and cached_sender_spatial is None
        and snd_spatial is not None
        and snd_reason != "deadline"
    ):
        sender_spatial_cache[sender_cache_key] = snd_spatial
    if sender is None:
        return None, f"inbound_{snd_reason}", True

    if not _add_driver(request, sender, original_sender, sender_vehicle):
        return None, "inbound_driver", True
    if not _add_driver(request, receiver, original_receiver, receiver_vehicle):
        return None, "outbound_driver", True

    handoffs = tuple(_handoff(o, first, second, sender, receiver, warehouse) for o, first, second in legs)
    if any(handoff is None for handoff in handoffs):
        return None, "handoff_window", True
    plan = _plan_with_replaced_routes(base, move.sender, sender, move.receiver, receiver)
    for prior, replacement in ((original_sender, sender), (original_receiver, receiver)):
        if location_identity(prior.end_location) == location_identity(replacement.end_location):
            continue
        next_route = min((
            route for route in plan.routes
            if route.service_day_index > replacement.service_day_index
            and route.vehicle_id == replacement.vehicle_id
        ), key=lambda route: route.start_time_sec, default=None)
        if next_route is not None and location_identity(replacement.end_location) != location_identity(next_route.depot):
            return None, "next_vehicle_location", True
    expected_items = {
        (first.id if o.id in selected else o.id): (
            {i.id for i in first.items} if o.id in selected else {i.id for i in o.items}
        )
        for o in request.orders
        for first in ([next(f for orig, f, _ in legs if orig.id == o.id)] if o.id in selected else [None])
    }
    for o, _, second in legs:
        expected_items[second.id] = {i.id for i in second.items}
    rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
    if any(route.cost is None or not route.driver_id for route in plan.routes) or not is_fully_served(
        plan, set(expected_items), request.policy.max_routes_per_day, expected_items,
        vehicle_by_id=vehicles,
        driver_by_id={d.id: d for d in request.drivers},
        min_inter_trip_rest_sec=rest, max_weekly_driving_sec=weekly,
    ):
        return None, "fleet_audit", True
    _score(request, plan, legs, move.sender, move.receiver, warehouse, engine, hub_node, nodes)
    if perf_counter() >= deadline:
        return None, "deadline", True
    # A better penalty score alone does not pay for another warehouse handoff.
    if plan.total_cost_vnd >= base.total_cost_vnd or plan_objective_first_key(plan) >= target_base_key:
        return None, "no_improvement", True
    return TransferTrial(
        plan.model_copy(deep=True), tuple(h for h in handoffs if h is not None), warehouse.fee_per_order_vnd * len(handoffs),
    ), "improved", True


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
    avg_daily_km = resolve_policy_average_daily_distance_km(request.policy)
    if avg_daily_km is None:
        bind_request_grace_context(request)
        avg_daily_km = resolve_policy_average_daily_distance_km(request.policy)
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
        depot = location_identity(route.depot or request.vehicles[slot].depot)
        if depot in by_warehouse:
            receivers.append((idx, slot, by_warehouse[depot], slot, path, None))
        previous = depot
        for anchor, stop in enumerate(route.stops):
            order = orders[_allocation(stop)]
            side = int(stop.stop_type == "DELIVERY")
            key = location_identity(order.delivery_location if side else order.pickup_location)
            # A later visit can meet the handoff window or have newly freed floor
            # space. Within a visit, finish consecutive deliveries before loading.
            following = route.stops[anchor + 1] if anchor + 1 < len(route.stops) else None
            more_drops = (following is not None and following.stop_type == "DELIVERY"
                          and location_identity(orders[_allocation(following)].delivery_location) == key)
            if key in by_warehouse and not more_drops and (key != previous or side):
                receivers.append((idx, slot, by_warehouse[key], nodes[order.id] + side, path[anchor + 1:], anchor))
            previous = key
    groups = defaultdict(list)
    joint_drops = {}
    for sender, route in enumerate(base.routes):
        if perf_counter() >= deadline:
            return None, {"deadline": 1}
        path = route_paths.get(sender)
        if path is None:
            continue
        sender_slot = path[0]
        sender_vehicle = request.vehicles[sender_slot]
        # Dropping one order elsewhere does not remove a shared delivery stop.
        # Estimate the detour once for the whole visit, then audit every leg below.
        def delivery_key(stop: ScheduledStop) -> str | None:
            if stop.stop_type == "DELIVERY" and _allocation(stop) in dry_ids:
                return location_identity(orders[_allocation(stop)].delivery_location)
            return None

        visits = {}
        for key, run in groupby(enumerate(route.stops, 1), lambda entry: delivery_key(entry[1])):
            if key is None:
                continue
            visit = list(run)
            if 2 <= len(visit) <= 4:
                visits[visit[0][0]] = tuple(_allocation(s) for _, s in visit)
        for number, stop in enumerate(route.stops, start=1):
            order_id = _allocation(stop)
            if stop.stop_type != "DELIVERY" or order_id not in dry_ids:
                continue
            order = orders[order_id]
            origin = nodes[order_id]
            dest = origin + 1
            before = path[number - 1]
            after = path[number + 1] if number + 1 < len(path) else None
            for receiver, receiver_slot, hub, hub_node, onward_path, anchor in receivers:
                target = base.routes[receiver]
                if sender == receiver or route.vehicle_id == target.vehicle_id:
                    continue
                # Avoid reversed shifts and pickup/delivery masquerading as a handoff.
                if (
                    target.end_time_sec <= route.start_time_sec
                    or not matrix[origin][hub_node] or not matrix[hub_node][dest]
                ):
                    continue
                receiver_vehicle = request.vehicles[receiver_slot]
                if not _order_fits_vehicle_basic(order, sender_vehicle, hub.location, is_sender=True):
                    continue
                if not _order_fits_vehicle_basic(order, receiver_vehicle, hub.location, is_sender=False):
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
                visit_ids = visits.get(number)
                if visit_ids:
                    next_index = number + len(visit_ids)
                    joint = matrix[before][dest] - matrix[before][hub_node] - extra_out
                    if next_index < len(path):
                        following = path[next_index]
                        joint += matrix[dest][following] - matrix[hub_node][following]
                    if joint > 0:
                        joint_drops[sender, receiver, hub.location.id, anchor, visit_ids] = (joint, hub)
    route_item_count = {
        idx: sum(
            len(orders[_allocation(s)].items)
            for s in route.stops
            if s.stop_type == "PICKUP" and _allocation(s) in orders
        )
        for idx, route in enumerate(base.routes)
    }
    proposals = []
    for (sender, receiver, _, anchor), matches in groups.items():
        matches.sort(key=lambda match: (-match[0], match[1]))
        has_multi_stop = len(base.routes[sender].stops) > 2
        rec_base_items = route_item_count.get(receiver, 0)

        def add_proposal(rank_saving: float, order_ids: tuple[str, ...], hub: TrialWarehouse, unload_after: bool) -> None:
            added_items = sum(len(orders[oid].items) for oid in order_ids)
            total_rec_items = rec_base_items + added_items
            if len(order_ids) == 1 and total_rec_items <= 36:
                tier = 0
            elif (len(order_ids) == 1) or total_rec_items <= 42:
                tier = 1
            else:
                tier = 2
            proposals.append((tier, rank_saving, TransferMove(sender, receiver, hub, order_ids, unload_after, anchor)))

        for saving, order_id, hub in matches[:3]:
            add_proposal(saving, (order_id,), hub, True)
            if has_multi_stop:
                add_proposal(saving, (order_id,), hub, False)
        for group_size in (2, 4):
            group = matches[:group_size]
            if len(group) == group_size or (group_size == 4 and len(group) > 2):
                ranking = sum(match[0] for match in group) / len(group)
                order_ids = tuple(match[1] for match in group)
                hub = group[0][2]
                add_proposal(ranking, order_ids, hub, True)
                add_proposal(ranking, order_ids, hub, False)
    existing = {
        (m.sender, m.receiver, m.warehouse.location.id, m.receiver_hub_stop, m.order_ids, m.unload_after_pickups)
        for _, _, m in proposals
    }
    for (sender, receiver, hub_id, anchor, visit_ids), (saving, hub) in joint_drops.items():
        for after_pickups in (True, False):
            if (sender, receiver, hub_id, anchor, visit_ids, after_pickups) not in existing:
                proposals.append((1, saving, TransferMove(sender, receiver, hub, visit_ids, after_pickups, anchor)))
    def priority(entry: tuple[int, float, TransferMove]) -> tuple[bool, int, float]:
        tier, saving, move = entry
        route = base.routes[move.receiver]
        empty = move.receiver_hub_stop is None or route.stops[move.receiver_hub_stop].current_weight_kg == 0
        # Prefer a free bed and visits that eliminate the entire delivery detour.
        joint = len(move.order_ids) > 1 and saving > 0
        return not (empty and joint), tier, -saving

    proposals.sort(key=priority)
    verdicts = Counter(considered=len(proposals))
    best = None
    best_key: tuple[int, int, int, int, int] | None = None
    base_objective_key = plan_objective_first_key(base)
    sender_spatial_cache: dict[tuple, SpatialValidationResult] = {}
    failed_receiver_orders: dict[tuple[int, int | None], set[str]] = defaultdict(set)
    spatial_budget_limit = max(0, max_trials)
    quick_scan_limit = max(spatial_budget_limit * 60, 2500)
    spatial_evals = 0
    total_scanned = 0
    with scoped_spatial_cache():
        for _, _, move in proposals:
            if spatial_evals >= spatial_budget_limit or total_scanned >= quick_scan_limit:
                break
            if perf_counter() >= deadline:
                verdicts["deadline"] += 1
                break
            rec_key = (move.receiver, move.receiver_hub_stop)
            if len(move.order_ids) > 1 and (failed_receiver_orders[rec_key] & set(move.order_ids)):
                verdicts["pruned_group"] += 1
                continue
            total_scanned += 1
            trial, outcome, used_3d = _evaluate_transfer_core(
                request,
                base,
                move,
                deadline,
                sender_spatial_cache=sender_spatial_cache,
                precomputed_ends=ends,
                resolved_avg_daily_km=avg_daily_km,
                base_objective_key=base_objective_key,
            )
            verdicts[outcome] += 1
            if used_3d:
                spatial_evals += 1
            if (outcome in ("outbound_PLACEMENT_SEARCH_LIMIT_REACHED", "outbound_NO_FEASIBLE_LAYOUT",
                            "outbound_FLOOR_AREA_EXCEEDED")
                    and spatial_evals < spatial_budget_limit and perf_counter() < deadline):
                trial, outcome, used_3d = _evaluate_transfer_core(
                    request, base, replace(move, deliver_before_next_pickup=True), deadline,
                    sender_spatial_cache=sender_spatial_cache, precomputed_ends=ends,
                    resolved_avg_daily_km=avg_daily_km, base_objective_key=base_objective_key,
                )
                verdicts["early_drop_" + outcome] += 1
                if used_3d:
                    spatial_evals += 1
            if len(move.order_ids) == 1 and outcome in (
                "outbound_FLOOR_AREA_EXCEEDED",
                "outbound_NO_FEASIBLE_LAYOUT",
                "outbound_vehicle_or_warehouse",
            ):
                failed_receiver_orders[rec_key].add(move.order_ids[0])
            if trial is not None:
                trial_key = plan_objective_first_key(trial.plan)
                if best_key is None or trial_key < best_key:
                    best = trial
                    best_key = trial_key
    return best, dict(verdicts)
