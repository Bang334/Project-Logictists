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
    FleetOptimizationBatchResponse,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    PackageAccessPath,
    PlacedItem,
    TransferHandoffRecord,
    WarehouseOperatingWindow,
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

DemoTransferHandoff = TransferHandoffRecord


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
    hub_locations: dict[str, TrialWarehouse] = {}
    fallback_locations: dict[str, TrialWarehouse] = {}

    def consider(loc: LocationPoint | None) -> None:
        if loc is None:
            return
        prof = getattr(loc, 'transfer_receiving_profile', None)
        if prof is not None:
            windows = list(loc.operating_windows) or [
                WarehouseOperatingWindow(start_sec=prof.opens_at_sec, end_sec=prof.closes_at_sec)
            ]
            proc_sec = int(prof.handling_seconds)
            if not any(w.end_sec - w.start_sec >= proc_sec for w in windows):
                return
            loc_eff = loc if loc.operating_windows else loc.model_copy(update={'operating_windows': windows})
            wh = TrialWarehouse(
                location=loc_eff,
                unload_seconds=TRANSFER_UNLOAD_SEC,
                load_seconds=TRANSFER_LOAD_SEC,
                processing_seconds=proc_sec,
                max_dwell_seconds=TRANSFER_MAX_DWELL_SEC,
                fee_per_order_vnd=int(prof.fee_vnd_per_handoff),
                curfews=(),
            )
            hub_locations.setdefault(location_identity(loc_eff), wh)
            return

        if not loc.operating_windows:
            return
        if not any(w.end_sec - w.start_sec >= TRANSFER_PROCESSING_SEC for w in loc.operating_windows):
            return
        key = location_identity(loc)
        wh = TrialWarehouse(
            location=loc,
            unload_seconds=TRANSFER_UNLOAD_SEC,
            load_seconds=TRANSFER_LOAD_SEC,
            processing_seconds=TRANSFER_PROCESSING_SEC,
            max_dwell_seconds=TRANSFER_MAX_DWELL_SEC,
            fee_per_order_vnd=TRANSFER_FEE_PER_ORDER_VND,
            curfews=(),
        )
        if loc.warehouse_role in ('HUB', 'TRANSIT'):
            hub_locations.setdefault(key, wh)
        else:
            fallback_locations.setdefault(key, wh)

    for vehicle in request.vehicles:
        consider(vehicle.depot)
        if vehicle.end_depot is not None:
            consider(vehicle.end_depot)
    for order in request.orders:
        consider(order.pickup_location)
        consider(order.delivery_location)

    chosen = hub_locations if hub_locations else fallback_locations
    return list(chosen.values())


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
        rolling_next_dispatch_sec=request.rolling_next_dispatch_sec,
        rolling_benchmark_drivers=request.rolling_benchmark_drivers,
        rolling_benchmark_vehicles=request.rolling_benchmark_vehicles,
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
        inbound_allocation_id=event.inbound_allocation_id,
        outbound_allocation_id=event.outbound_allocation_id,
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
        round_share = 0.65 if round_idx == 0 and remaining_rounds > 1 else 1.0 / remaining_rounds
        step_deadline = min(overall_deadline, now + max(1.5, (overall_deadline - now) * round_share))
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
            (veh := (vehicle_by_id.get(r.route_id or r.vehicle_id) or vehicle_by_id.get(r.vehicle_id))) is None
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


def normalize_production_transfer_plan(
    plan: FleetOptimizationResponse,
    handoffs: tuple[DemoTransferHandoff, ...],
    warehouses_by_id: dict[str, TrialWarehouse],
) -> FleetOptimizationResponse:
    """Normalize transfer suffixes into physical package IDs and attach hub metadata for persistence."""
    if not handoffs:
        return plan

    inbound_hub_by_alloc: dict[str, str] = {}
    outbound_hub_by_alloc: dict[str, str] = {}
    normalized_handoffs: list[DemoTransferHandoff] = []

    for h in handoffs:
        wh = warehouses_by_id.get(h.warehouse_id)
        real_hub_id = (
            (wh.location.warehouse_location_id or wh.location.id)
            if wh is not None
            else h.warehouse_id
        )
        inbound_alloc = h.inbound_allocation_id or f'{h.order_id}::transfer:in'
        outbound_alloc = h.outbound_allocation_id or f'{h.order_id}::transfer:out'
        inbound_hub_by_alloc[inbound_alloc] = real_hub_id
        outbound_hub_by_alloc[outbound_alloc] = real_hub_id
        normalized_handoffs.append(
            h.model_copy(
                update={
                    'warehouse_id': real_hub_id,
                    'inbound_allocation_id': inbound_alloc,
                    'outbound_allocation_id': outbound_alloc,
                    'package_ids': tuple(strip_transfer_item_suffix(pid) for pid in h.package_ids),
                }
            )
        )

    normalized_routes: list[OptimizedRoute] = []
    for route in plan.routes:
        seen_stop_ids: set[str] = set()
        new_stops = []
        stop_id_by_idx: list[str] = []
        route_has_transfer = False

        for stop in route.stops:
            alloc = stop.allocation_id or stop.order_id or ''
            clean_loaded = [strip_transfer_item_suffix(pid) for pid in stop.items_loaded]
            clean_unloaded = [strip_transfer_item_suffix(pid) for pid in stop.items_unloaded]
            is_hub_drop = alloc in inbound_hub_by_alloc and stop.stop_type == 'DELIVERY'
            is_hub_load = alloc in outbound_hub_by_alloc and stop.stop_type == 'PICKUP'
            is_transfer_leg = alloc in inbound_hub_by_alloc or alloc in outbound_hub_by_alloc
            if is_transfer_leg:
                route_has_transfer = True

            if is_hub_drop or is_hub_load:
                real_hub_id = inbound_hub_by_alloc[alloc] if is_hub_drop else outbound_hub_by_alloc[alloc]
                unique_loc_id = real_hub_id if real_hub_id not in seen_stop_ids else f'{real_hub_id}::{alloc}'
                seen_stop_ids.add(unique_loc_id)
                updated_stop = stop.model_copy(
                    update={
                        'location_id': unique_loc_id,
                        'hub_location_id': real_hub_id,
                        'order_stop_id': f'hub:{real_hub_id}:{alloc}',
                        'items_loaded': clean_loaded,
                        'items_unloaded': clean_unloaded,
                    }
                )
            else:
                unique_loc_id = (
                    stop.location_id
                    if stop.location_id not in seen_stop_ids
                    else f'{stop.location_id}::{alloc}'
                )
                seen_stop_ids.add(unique_loc_id)
                updated_stop = (
                    stop.model_copy(
                        update={
                            'location_id': unique_loc_id,
                            'items_loaded': clean_loaded,
                            'items_unloaded': clean_unloaded,
                        }
                    )
                    if (
                        unique_loc_id != stop.location_id
                        or clean_loaded != stop.items_loaded
                        or clean_unloaded != stop.items_unloaded
                    )
                    else stop
                )
            new_stops.append(updated_stop)
            stop_id_by_idx.append(updated_stop.location_id)

        if not route_has_transfer:
            normalized_routes.append(route)
            continue

        new_steps = []
        old_steps = route.spatial_validation.step_states
        align_by_idx = len(old_steps) == len(new_stops)
        for idx, step in enumerate(old_steps):
            clean_placed = normalize_transfer_placed_items(step.placed_items, '')
            clean_unload_seq = [strip_transfer_item_suffix(pid) for pid in step.unload_sequence]
            clean_paths = [
                PackageAccessPath(
                    item_id=strip_transfer_item_suffix(p.item_id),
                    is_clear=p.is_clear,
                    points=p.points,
                    blocker_item_ids=[strip_transfer_item_suffix(bid) for bid in p.blocker_item_ids],
                )
                for p in step.package_access_paths
            ]
            step_stop_id = stop_id_by_idx[idx] if align_by_idx else step.stop_id
            new_steps.append(
                step.model_copy(
                    update={
                        'stop_id': step_stop_id,
                        'placed_items': clean_placed,
                        'unload_sequence': clean_unload_seq,
                        'package_access_paths': clean_paths,
                    }
                )
            )
        normalized_routes.append(
            route.model_copy(
                update={
                    'stops': new_stops,
                    'spatial_validation': route.spatial_validation.model_copy(
                        update={'step_states': new_steps}
                    ),
                }
            )
        )

    total_pkgs = sum(h.package_count for h in normalized_handoffs)
    note = (
        f'Trung chuyển qua kho Hub: đã ghép nối 2 chặng cho {len(normalized_handoffs)} đơn '
        f'({total_pkgs} kiện) qua kho trung gian để giảm tổng chi phí toàn đội.'
    )
    return plan.model_copy(
        update={
            'routes': normalized_routes,
            'transfer_handoffs': normalized_handoffs,
            'diagnostics': [note, *plan.diagnostics],
        }
    )


def refine_batch_candidates_with_transfers(
    request: FleetOptimizationRequest,
    batch: FleetOptimizationBatchResponse,
    *,
    started_at: float,
    cancel_event: Event | None = None,
) -> FleetOptimizationBatchResponse:
    """Post-optimize top fleet candidates with 2-leg warehouse hub handoffs within remaining ceiling."""
    if not batch.candidates or len(request.orders) < 2:
        return batch
    if cancel_event is not None and cancel_event.is_set():
        return batch

    warehouses = build_demo_trial_warehouses(request)
    if not warehouses:
        return batch
    warehouses_by_id = {w.location.id: w for w in warehouses}

    explicit_ceiling = (
        request.stop_mode == "FIXED_CEILING"
        or request.safety_limit_seconds is not None
        or (request.max_time_seconds is not None and int(request.max_time_seconds) < 3600)
    )
    if explicit_ceiling:
        limit_sec = float(request.safety_limit_seconds or request.max_time_seconds or 3600)
        ceiling_deadline = started_at + limit_sec - 0.6
        remaining_ceiling = ceiling_deadline - perf_counter()
        if remaining_ceiling < 1.5:
            return batch
    else:
        remaining_ceiling = 18.0

    transfer_budget_total = min(10.0, max(1.5, remaining_ceiling * 0.55))
    transfer_deadline = perf_counter() + transfer_budget_total
    target_count = min(2, len(batch.candidates))
    any_improved = False
    updated_candidates = list(batch.candidates)

    for idx in range(target_count):
        now = perf_counter()
        rem = transfer_deadline - now
        if rem < 0.8 or (cancel_event is not None and cancel_event.is_set()):
            break
        cand = updated_candidates[idx]
        if len(cand.result.routes) < 2:
            continue
        per_cand_budget = rem / max(1, target_count - idx)
        refined_plan, handoffs = refine_plan_with_transfers(
            request,
            cand.result,
            budget_seconds=per_cand_budget,
            max_disjoint_pairs=4,
            max_trials_per_round=48,
            cancel_event=cancel_event,
        )
        if not handoffs:
            continue
        normalized_plan = normalize_production_transfer_plan(
            refined_plan,
            handoffs,
            warehouses_by_id,
        )
        reference = cand.result._capacity_reference
        if reference is not None:
            from .rolling_capacity import preferred_index

            normalized_plan.diagnostics = [
                msg for msg in normalized_plan.diagnostics if not msg.startswith("Ưu tiên ngày đầu:")
            ]
            normalized_plan._capacity_reference = None
            original = reference.planning_objective
            updated = normalized_plan.planning_objective
            if not original or not updated:
                continue
            if (updated.selection_score_vnd > original.selection_score_vnd
                    and not preferred_index(request, [reference, normalized_plan])):
                continue
        new_score = (
            int(normalized_plan.planning_objective.selection_score_vnd)
            if normalized_plan.planning_objective is not None
            else int(normalized_plan.total_cost_vnd)
        )
        strat_label = (
            cand.search_strategy
            if 'Trung chuyển Hub' in cand.search_strategy
            else f'{cand.search_strategy} + Trung chuyển Hub'
        )
        updated_candidates[idx] = cand.model_copy(
            update={
                'search_strategy': strat_label,
                'solver_objective': new_score,
                'result': normalized_plan,
            }
        )
        any_improved = True

    if not any_improved:
        return batch

    updated_candidates.sort(
        key=lambda c: (
            len(c.result.unassigned_orders),
            c.solver_objective,
            c.result.total_cost_vnd,
            len(c.result.routes),
        )
    )
    re_ranked = [
        c.model_copy(update={'rank': rank_i, 'is_best_found': rank_i == 1})
        for rank_i, c in enumerate(updated_candidates, start=1)
    ]
    return batch.model_copy(update={'candidates': re_ranked})
