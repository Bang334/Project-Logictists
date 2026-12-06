"""Warehouse transfer (multi-vehicle handoff) integration for the driver schedule demo."""

from __future__ import annotations

from collections import Counter
from time import perf_counter
from threading import Event

from pydantic import Field

from .interprovincial import (
    build_vehicle_end_node_indices,
    location_identity,
    resolve_rest_policy_limits,
)
from .models import (
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    PlacedItem,
    StrictContractModel,
)
from .multi_start import check_cross_day_resource_conflicts, is_fully_served
from .planning_objective import apply_planning_objective, plan_objective_first_key
from .route_costing import (
    bind_request_grace_context,
    resolve_policy_average_daily_distance_km,
)
from .transfer_trial import Handoff, TrialWarehouse, search_transfers

TRANSFER_UNLOAD_SEC = 600
TRANSFER_LOAD_SEC = 600
TRANSFER_PROCESSING_SEC = 1_800
TRANSFER_MAX_DWELL_SEC = 86_400
TRANSFER_FEE_PER_ORDER_VND = 50_000
_TRANSFER_SUFFIXES = ('::transfer:in', '::transfer:out')


class DemoTransferHandoff(StrictContractModel):
    order_id: str
    package_count: int = Field(ge=1)
    package_ids: tuple[str, ...] = ()
    warehouse_id: str
    warehouse_name: str
    warehouse_latitude: float
    warehouse_longitude: float
    inbound_route_id: str
    outbound_route_id: str
    inbound_driver_id: str
    outbound_driver_id: str
    inbound_vehicle_plate: str | None = None
    outbound_vehicle_plate: str | None = None
    received_sec: int = Field(ge=0)
    ready_sec: int = Field(ge=0)
    outbound_pickup_sec: int = Field(ge=0)
    delivered_sec: int = Field(ge=0)
    fee_vnd: int = Field(default=0, ge=0)


def strip_transfer_item_suffix(item_id: str) -> str:
    for suffix in _TRANSFER_SUFFIXES:
        if item_id.endswith(suffix):
            return item_id[:-len(suffix)]
    return item_id


def normalize_transfer_placed_items(placed_items: list[PlacedItem], order_id_fallback: str) -> list[PlacedItem]:
    normalized: list[PlacedItem] = []
    for item in placed_items:
        clean_id = strip_transfer_item_suffix(item.item_id)
        clean_support = strip_transfer_item_suffix(item.support_item_id) if item.support_item_id else None
        clean_order_id = strip_transfer_item_suffix(item.order_id) if item.order_id else order_id_fallback
        if (clean_id, clean_support, clean_order_id) == (item.item_id, item.support_item_id, item.order_id):
            normalized.append(item)
        else:
            normalized.append(item.model_copy(update={
                'item_id': clean_id,
                'order_id': clean_order_id,
                'support_item_id': clean_support,
            }))
    return normalized


def build_demo_trial_warehouses(request: FleetOptimizationRequest) -> list[TrialWarehouse]:
    """Extract eligible transfer hubs from real warehouse locations in the request."""
    hub_locations: dict[str, LocationPoint] = {}
    fallback_locations: dict[str, LocationPoint] = {}

    def consider(loc: LocationPoint | None) -> None:
        if loc is None or not loc.operating_windows:
            return
        if not any(w.end_sec - w.start_sec >= TRANSFER_PROCESSING_SEC for w in loc.operating_windows):
            return
        key = location_identity(loc)
        if loc.warehouse_role in ('HUB', 'TRANSIT'):
            hub_locations.setdefault(key, loc)
        else:
            fallback_locations.setdefault(key, loc)

    for vehicle in request.vehicles:
        consider(vehicle.depot)
    for order in request.orders:
        consider(order.pickup_location)
        consider(order.delivery_location)

    chosen = hub_locations if hub_locations else fallback_locations
    return [
        TrialWarehouse(
            location=loc,
            unload_seconds=TRANSFER_UNLOAD_SEC,
            load_seconds=TRANSFER_LOAD_SEC,
            processing_seconds=TRANSFER_PROCESSING_SEC,
            max_dwell_seconds=TRANSFER_MAX_DWELL_SEC,
            fee_per_order_vnd=TRANSFER_FEE_PER_ORDER_VND,
            curfews=(),
        )
        for loc in chosen.values()
    ]


_SECONDS_PER_DAY = 86_400


def _is_split_route(route: OptimizedRoute) -> bool:
    return any(
        bool(
            stop.allocation_id
            and stop.order_id
            and stop.allocation_id != stop.order_id
            and '::transfer:' not in stop.allocation_id
        )
        for stop in route.stops
    )


def _copy_policy_with_resolved_grace(request: FleetOptimizationRequest):
    policy_copy = request.policy.model_copy()
    resolved_avg = resolve_policy_average_daily_distance_km(request.policy)
    if resolved_avg is not None:
        setattr(policy_copy, '_resolved_average_daily_distance_km', resolved_avg)
    return policy_copy


def _build_served_subproblem(
    request: FleetOptimizationRequest,
    routes: list[OptimizedRoute],
) -> tuple[FleetOptimizationRequest, FleetOptimizationResponse] | None:
    clean_routes = [route for route in routes if not _is_split_route(route)]
    if len(clean_routes) < 2:
        return None
    split_order_ids = {
        stop.order_id
        for route in routes
        if _is_split_route(route)
        for stop in route.stops
        if stop.order_id
    }
    order_index_by_id = {order.id: idx for idx, order in enumerate(request.orders)}
    served_ids = {
        stop.order_id
        for route in clean_routes
        for stop in route.stops
        if stop.order_id
        and stop.order_id in order_index_by_id
        and stop.order_id not in split_order_ids
        and stop.items_unloaded
    }
    if not served_ids:
        return None
    served_orders: list[OrderPair] = [order for order in request.orders if order.id in served_ids]
    old_vehicle_count = len(request.vehicles)
    matrix_nodes: list[int] = list(range(old_vehicle_count))
    for order in served_orders:
        orig_idx = order_index_by_id[order.id]
        pickup_node = old_vehicle_count + 2 * orig_idx
        matrix_nodes.extend((pickup_node, pickup_node + 1))

    new_base = len(matrix_nodes)
    new_end_indices = build_vehicle_end_node_indices(request.vehicles, served_orders)
    old_end_indices = build_vehicle_end_node_indices(request.vehicles, request.orders)
    end_nodes: dict[int, int] = {}
    for v_idx, vehicle in enumerate(request.vehicles):
        if vehicle.end_depot is None:
            continue
        new_end = new_end_indices[v_idx]
        if new_end is not None and new_end >= new_base:
            old_end = old_end_indices[v_idx]
            if old_end is not None and old_end < len(request.distance_matrix_meters):
                end_nodes.setdefault(new_end, old_end)
    matrix_nodes.extend(end_nodes[idx] for idx in sorted(end_nodes))

    sub_request = FleetOptimizationRequest(
        job_id=request.job_id,
        vehicles=request.vehicles,
        drivers=request.drivers,
        orders=served_orders,
        policy=_copy_policy_with_resolved_grace(request),
        demo_stacking=request.demo_stacking,
        calendar_work_minutes_by_day=request.calendar_work_minutes_by_day,
        **request.matrix_payload_for_nodes(matrix_nodes),
    )
    total_cost = sum(route.cost.total_cost_vnd for route in clean_routes if route.cost is not None)
    sub_plan = FleetOptimizationResponse(
        job_id=request.job_id,
        status='SUCCESS',
        routes=[route.model_copy(deep=True) for route in clean_routes],
        unassigned_orders=[],
        total_cost_vnd=total_cost,
        total_distance_km=round(sum(route.total_distance_km for route in clean_routes), 2),
        total_duration_minutes=round(sum(route.total_duration_minutes for route in clean_routes), 1),
    )
    sub_plan.planning_objective = apply_planning_objective(sub_request, sub_plan)
    return sub_request, sub_plan


def _project_customer_stops_for_objective(
    routes: list[OptimizedRoute],
    inbound_allocations: set[str],
    outbound_to_order: dict[str, str],
) -> list[OptimizedRoute]:
    projected_routes: list[OptimizedRoute] = []
    for route in routes:
        kept_stops = []
        for stop in route.stops:
            alloc = stop.allocation_id or stop.order_id or ''
            if alloc in inbound_allocations or (alloc in outbound_to_order and stop.stop_type == 'PICKUP'):
                continue
            if alloc in outbound_to_order:
                kept_stops.append(stop.model_copy(update={'allocation_id': outbound_to_order[alloc]}))
            elif (
                stop.allocation_id
                and stop.order_id
                and stop.allocation_id != stop.order_id
                and '::transfer:' not in stop.allocation_id
            ):
                kept_stops.append(stop.model_copy(update={'allocation_id': stop.order_id}))
            else:
                kept_stops.append(stop)
        projected_routes.append(
            route.model_copy(
                update={
                    'stops': kept_stops,
                    'cost': route.cost.model_copy() if route.cost is not None else None,
                }
            )
        )
    return projected_routes


def _describe_handoff(
    event: Handoff,
    routes: list[OptimizedRoute],
    warehouses_by_id: dict[str, TrialWarehouse],
) -> DemoTransferHandoff | None:
    warehouse = warehouses_by_id.get(event.warehouse_id)
    if warehouse is None:
        return None
    inbound_route = next(
        (
            r for r in routes
            if any(
                (s.allocation_id or s.order_id) == event.inbound_allocation_id and s.stop_type == 'DELIVERY'
                for s in r.stops
            )
        ),
        None,
    )
    outbound_route = next(
        (
            r for r in routes
            if any(
                (s.allocation_id or s.order_id) == event.outbound_allocation_id and s.stop_type == 'PICKUP'
                for s in r.stops
            )
        ),
        None,
    )
    if inbound_route is None or outbound_route is None:
        return None
    final_stop = next(
        (
            s for s in outbound_route.stops
            if (s.allocation_id or s.order_id) == event.outbound_allocation_id and s.stop_type == 'DELIVERY'
        ),
        None,
    )
    if final_stop is None:
        return None
    clean_pkg_ids = tuple(strip_transfer_item_suffix(pid) for pid in event.package_ids)
    return DemoTransferHandoff(
        order_id=event.order_id,
        package_count=len(clean_pkg_ids),
        package_ids=clean_pkg_ids,
        warehouse_id=warehouse.location.id,
        warehouse_name=warehouse.location.name,
        warehouse_latitude=warehouse.location.latitude,
        warehouse_longitude=warehouse.location.longitude,
        inbound_route_id=inbound_route.route_id,
        outbound_route_id=outbound_route.route_id,
        inbound_driver_id=inbound_route.driver_id,
        outbound_driver_id=outbound_route.driver_id,
        inbound_vehicle_plate=inbound_route.plate_number or None,
        outbound_vehicle_plate=outbound_route.plate_number or None,
        received_sec=event.received_sec,
        ready_sec=event.ready_sec,
        outbound_pickup_sec=event.outbound_pickup_sec,
        delivered_sec=final_stop.departure_time_sec,
        fee_vnd=warehouse.fee_per_order_vnd,
    )


def refine_plan_with_transfers(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
    *,
    budget_seconds: float = 8.0,
    max_disjoint_pairs: int = 3,
    max_trials_per_round: int = 48,
    cancel_event: Event | None = None,
) -> tuple[FleetOptimizationResponse, tuple[DemoTransferHandoff, ...]]:
    """Search for cost-saving warehouse handoffs while preserving all served orders and 3D constraints."""
    if budget_seconds <= 0.2 or len(plan.routes) < 2:
        return plan, ()
    if cancel_event is not None and cancel_event.is_set():
        return plan, ()

    warehouses = build_demo_trial_warehouses(request)
    if not warehouses:
        return plan, ()
    warehouses_by_id = {w.location.id: w for w in warehouses}

    bind_request_grace_context(request)
    full_subproblem = _build_served_subproblem(request, list(plan.routes))
    if full_subproblem is None:
        return plan, ()
    served_req, baseline_served_plan = full_subproblem
    vehicle_by_id = {v.id: v for v in request.vehicles}
    driver_by_id = {d.id: d for d in request.drivers}

    overall_deadline = perf_counter() + budget_seconds
    current_routes = [route.model_copy(deep=True) for route in plan.routes]
    split_route_indices = {idx for idx, route in enumerate(current_routes) if _is_split_route(route)}
    used_route_indices: set[int] = set(split_route_indices)
    used_vehicles: set[str] = set()
    used_drivers: set[str] = set()
    collected_events: list[Handoff] = []

    for round_idx in range(max_disjoint_pairs):
        now = perf_counter()
        if now >= overall_deadline or (cancel_event is not None and cancel_event.is_set()):
            break
        eligible_indices = [
            idx for idx, route in enumerate(current_routes)
            if idx not in used_route_indices
            and route.vehicle_id not in used_vehicles
            and route.driver_id not in used_drivers
        ]
        if len(eligible_indices) < 2:
            break
        eligible_routes = [current_routes[idx] for idx in eligible_indices]
        round_sub = _build_served_subproblem(served_req, eligible_routes)
        if round_sub is None:
            break
        round_req, round_plan = round_sub
        remaining_rounds = max(1, max_disjoint_pairs - round_idx)
        step_deadline = min(overall_deadline, now + max(1.0, (overall_deadline - now) / remaining_rounds))
        trial, _ = search_transfers(round_req, round_plan, warehouses, step_deadline, max_trials_per_round)
        if trial is None or not trial.handoffs:
            break

        changed_local = [
            local_i for local_i, (before_r, after_r) in enumerate(zip(round_plan.routes, trial.plan.routes))
            if before_r != after_r
        ]
        if len(changed_local) != 2:
            break

        trial_routes = list(current_routes)
        modified_routes: list[OptimizedRoute] = []
        for local_i in changed_local:
            orig_i = eligible_indices[local_i]
            trial_routes[orig_i] = trial.plan.routes[local_i]
            modified_routes.append(trial_routes[orig_i])

        if any(r.cost is None or not r.driver_id or not r.spatial_validation.is_valid for r in trial_routes):
            break
        if any(
            (veh := vehicle_by_id.get(r.vehicle_id)) is None
            or r.service_day_index != veh.service_day_index
            or not (veh.service_day_index * _SECONDS_PER_DAY <= r.start_time_sec < (veh.service_day_index + 1) * _SECONDS_PER_DAY)
            for r in modified_routes
        ):
            break

        # Verify global fleet resource invariants and package conservation across all routes
        candidate_events = collected_events + list(trial.handoffs)
        expected_allocations: dict[str, set[str]] = {
            order.id: {item.id for item in order.items} for order in served_req.orders
        }
        inbound_allocs: set[str] = set()
        outbound_to_order: dict[str, str] = {}
        valid_events = True
        for ev in candidate_events:
            orig_pkgs = expected_allocations.pop(ev.order_id, None)
            wh = warehouses_by_id.get(ev.warehouse_id)
            if orig_pkgs is None or wh is None or orig_pkgs != set(ev.package_ids):
                valid_events = False
                break
            if not (ev.received_sec <= ev.ready_sec <= ev.outbound_pickup_sec <= ev.received_sec + wh.max_dwell_seconds):
                valid_events = False
                break
            expected_allocations[ev.inbound_allocation_id] = {f'{pid}::transfer:in' for pid in orig_pkgs}
            expected_allocations[ev.outbound_allocation_id] = {f'{pid}::transfer:out' for pid in orig_pkgs}
            inbound_allocs.add(ev.inbound_allocation_id)
            outbound_to_order[ev.outbound_allocation_id] = ev.order_id
        if not valid_events:
            break

        rest_gap, weekly_limit = resolve_rest_policy_limits(served_req.policy.driving_rest_policy)
        non_split_trial_routes = [route for route in trial_routes if not _is_split_route(route)]
        combined_check = baseline_served_plan.model_copy(update={'routes': non_split_trial_routes, 'benchmarks': None})
        transfer_allocs = inbound_allocs | set(outbound_to_order)
        alloc_check_routes = [
            r.model_copy(update={
                'stops': [
                    s.model_copy(update={'order_id': s.allocation_id})
                    if s.allocation_id in transfer_allocs
                    else s
                    for s in r.stops
                ]
            })
            for r in non_split_trial_routes
        ]
        if not is_fully_served(
            combined_check.model_copy(update={'routes': alloc_check_routes}),
            set(expected_allocations),
            None,
            expected_allocations,
        ):
            break
        if check_cross_day_resource_conflicts(
            trial_routes,
            vehicle_by_id,
            min_inter_trip_rest_sec=rest_gap,
            max_weekly_driving_sec=weekly_limit,
            driver_by_id=driver_by_id,
        ):
            break
        if served_req.policy.max_routes_per_day is not None:
            routes_per_day: dict[int, int] = {}
            exceeded_daily_limit = False
            for r in trial_routes:
                routes_per_day[r.service_day_index] = routes_per_day.get(r.service_day_index, 0) + 1
                if routes_per_day[r.service_day_index] > served_req.policy.max_routes_per_day:
                    exceeded_daily_limit = True
                    break
            if exceeded_daily_limit:
                break

        customer_projected = baseline_served_plan.model_copy(update={
            'routes': _project_customer_stops_for_objective(non_split_trial_routes, inbound_allocs, outbound_to_order),
            'total_cost_vnd': sum(r.cost.total_cost_vnd for r in non_split_trial_routes if r.cost is not None),
        })
        new_objective = apply_planning_objective(served_req, customer_projected)
        scored_candidate = combined_check.model_copy(update={
            'total_cost_vnd': customer_projected.total_cost_vnd,
            'total_distance_km': round(sum(r.total_distance_km for r in non_split_trial_routes), 2),
            'total_duration_minutes': round(sum(r.total_duration_minutes for r in non_split_trial_routes), 1),
            'planning_objective': new_objective,
        })
        if plan_objective_first_key(scored_candidate) >= plan_objective_first_key(baseline_served_plan):
            break

        # Verify customer final deliveries match original served packages 1-to-1
        customer_delivered = Counter(
            (s.order_id, strip_transfer_item_suffix(pid))
            for r in customer_projected.routes
            for s in r.stops
            if s.stop_type == 'DELIVERY'
            for pid in s.items_unloaded
        )
        expected_customer = Counter(
            (order.id, item.id) for order in served_req.orders for item in order.items
        )
        if customer_delivered != expected_customer:
            break

        current_routes = trial_routes
        baseline_served_plan = scored_candidate
        collected_events = candidate_events
        for local_i in changed_local:
            orig_i = eligible_indices[local_i]
            used_route_indices.add(orig_i)
            used_vehicles.add(trial_routes[orig_i].vehicle_id)
            used_drivers.add(trial_routes[orig_i].driver_id)

    if not collected_events:
        return plan, ()

    described: list[DemoTransferHandoff] = []
    for event in collected_events:
        info = _describe_handoff(event, current_routes, warehouses_by_id)
        if info is None:
            return plan, ()
        described.append(info)

    inbound_set = {ev.inbound_allocation_id for ev in collected_events}
    outbound_map = {ev.outbound_allocation_id: ev.order_id for ev in collected_events}
    # Recompute full planning objective (including any unserved deferred orders and split routes) before syncing operating cost
    objective_projection = plan.model_copy(deep=True, update={
        'routes': _project_customer_stops_for_objective(current_routes, inbound_set, outbound_map),
        'benchmarks': None,
        'total_cost_vnd': sum(r.cost.total_cost_vnd for r in current_routes if r.cost is not None),
        'total_distance_km': round(sum(r.total_distance_km for r in current_routes), 2),
        'total_duration_minutes': round(sum(r.total_duration_minutes for r in current_routes), 1),
    })
    updated_breakdown = apply_planning_objective(request, objective_projection)
    synced_routes = [
        route.model_copy(update={'cost': proj_route.cost.model_copy() if proj_route.cost is not None else route.cost})
        for route, proj_route in zip(current_routes, objective_projection.routes, strict=True)
    ]
    updated_plan = plan.model_copy(deep=True, update={
        'routes': synced_routes,
        'benchmarks': None,
        'total_cost_vnd': objective_projection.total_cost_vnd,
        'total_distance_km': objective_projection.total_distance_km,
        'total_duration_minutes': objective_projection.total_duration_minutes,
        'planning_objective': updated_breakdown,
    })

    baseline_projection = plan.model_copy(deep=True, update={
        'routes': _project_customer_stops_for_objective(list(plan.routes), set(), {}),
        'total_cost_vnd': sum(r.cost.total_cost_vnd for r in plan.routes if r.cost is not None),
    })
    apply_planning_objective(request, baseline_projection)
    if plan_objective_first_key(updated_plan) >= plan_objective_first_key(baseline_projection):
        return plan, ()
    return updated_plan, tuple(described)
