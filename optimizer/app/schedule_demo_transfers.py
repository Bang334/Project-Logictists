"""Warehouse transfer (multi-vehicle handoff) integration for the driver schedule demo."""

from __future__ import annotations

from collections import Counter
from time import perf_counter
from threading import Event

from pydantic import Field

from .alns_engine import ALNSFleetOptimizer
from .driver_matcher import DriverMatcher

from .interprovincial import (
    build_vehicle_end_node_indices,
    is_driver_compatible_with_vehicle,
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
from .multi_start import _is_plan_complete_for_request, check_cross_day_resource_conflicts, is_fully_served
from .planning_objective import _project_customer_stops_for_objective, apply_planning_objective, plan_objective_first_key
from .residual_order_split import build_expanded_request_for_plan
from .spatial_cache import scoped_spatial_cache
from .stacking import DemoStacks, sync_route_stacking_unloads
from .route_costing import (
    bind_request_grace_context,
    resolve_policy_average_daily_distance_km,
)
from .transfer_trial import Handoff, TrialWarehouse, _add_driver, search_transfers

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
    if len(routes) < 2:
        return None
    # Each fixed split allocation has its own cargo and matrix nodes. The transfer
    # search can use its route, but never hands off a split_group_id.
    served_ids = {
        stop.allocation_id or stop.order_id
        for route in routes for stop in route.stops
        if stop.items_unloaded
    }
    order_index_by_id = {order.id: idx for idx, order in enumerate(request.orders)}
    if not served_ids or not served_ids.issubset(order_index_by_id):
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
    total_cost = sum(route.cost.total_cost_vnd for route in routes if route.cost is not None)
    sub_plan = FleetOptimizationResponse(
        job_id=request.job_id,
        status='SUCCESS',
        routes=[route.model_copy(deep=True) for route in routes],
        unassigned_orders=[],
        total_cost_vnd=total_cost,
        total_distance_km=round(sum(route.total_distance_km for route in routes), 2),
        total_duration_minutes=round(sum(route.total_duration_minutes for route in routes), 1),
    )
    sub_plan.planning_objective = apply_planning_objective(sub_request, sub_plan)
    return sub_request, sub_plan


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


def price_demo_routes(request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
                      current_routes: list[OptimizedRoute], handoffs: tuple[DemoTransferHandoff, ...]
                      ) -> FleetOptimizationResponse:
    """Score customer deliveries once while retaining both physical hub legs."""
    inbound_set = {ev.inbound_allocation_id for ev in handoffs}
    outbound_map = {ev.outbound_allocation_id: ev.order_id for ev in handoffs}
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
    return plan.model_copy(deep=True, update={
        'routes': synced_routes,
        'benchmarks': None,
        'total_cost_vnd': objective_projection.total_cost_vnd,
        'total_distance_km': objective_projection.total_distance_km,
        'total_duration_minutes': objective_projection.total_duration_minutes,
        'planning_objective': updated_breakdown,
    })


def refine_plan_with_transfers(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
    *,
    budget_seconds: float = 8.0,
    max_disjoint_pairs: int = 3,
    max_trials_per_round: int = 48,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
) -> tuple[FleetOptimizationResponse, tuple[DemoTransferHandoff, ...]]:
    """Search for cost-saving warehouse handoffs while preserving all served orders and 3D constraints."""
    def should_stop() -> bool:
        return any(event is not None and event.is_set() for event in (cancel_event, stop_event))

    if budget_seconds <= 0.2 or len(plan.routes) < 2:
        return plan, ()
    if should_stop():
        return plan, ()

    warehouses = build_demo_trial_warehouses(request)
    if not warehouses:
        return plan, ()
    warehouses_by_id = {w.location.id: w for w in warehouses}

    if plan.transfer_handoffs:
        return plan, ()
    overall_deadline = perf_counter() + budget_seconds
    bind_request_grace_context(request)
    expanded = build_expanded_request_for_plan(request, plan)
    full_subproblem = _build_served_subproblem(expanded, list(plan.routes))
    if full_subproblem is None:
        return plan, ()
    served_req, baseline_served_plan = full_subproblem
    vehicle_by_id = {v.id: v for v in request.vehicles}
    driver_by_id = {d.id: d for d in request.drivers}

    current_routes = [route.model_copy(deep=True) for route in plan.routes]
    used_route_indices: set[int] = set()
    used_vehicles: set[str] = set()
    used_drivers: set[str] = set()
    collected_events: list[Handoff] = []

    for round_idx in range(max_disjoint_pairs):
        now = perf_counter()
        if now >= overall_deadline or should_stop():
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
        round_sub = full_subproblem if not used_route_indices else _build_served_subproblem(served_req, eligible_routes)
        if round_sub is None:
            break
        round_req, round_plan = round_sub
        remaining_rounds = max(1, max_disjoint_pairs - round_idx)
        round_share = 0.65 if round_idx == 0 and remaining_rounds > 1 else 1.0 / remaining_rounds
        step_deadline = min(overall_deadline, now + max(1.5, (overall_deadline - now) * round_share))
        trial, _ = search_transfers(round_req, round_plan, warehouses, step_deadline, max_trials_per_round)
        if should_stop() or trial is None or not trial.handoffs:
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
        combined_check = baseline_served_plan.model_copy(update={'routes': trial_routes, 'benchmarks': None})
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
            for r in trial_routes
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
            'routes': _project_customer_stops_for_objective(trial_routes, inbound_allocs, outbound_to_order),
            'total_cost_vnd': sum(r.cost.total_cost_vnd for r in trial_routes if r.cost is not None),
        })
        new_objective = apply_planning_objective(request, customer_projected)
        scored_candidate = combined_check.model_copy(update={
            'total_cost_vnd': customer_projected.total_cost_vnd,
            'total_distance_km': round(sum(r.total_distance_km for r in trial_routes), 2),
            'total_duration_minutes': round(sum(r.total_duration_minutes for r in trial_routes), 1),
            'planning_objective': new_objective,
        })
        if (scored_candidate.total_cost_vnd >= baseline_served_plan.total_cost_vnd
                or plan_objective_first_key(scored_candidate) >= plan_objective_first_key(baseline_served_plan)):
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
            (order.source_order_id or order.id, item.id) for order in served_req.orders for item in order.items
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

    updated_plan = price_demo_routes(request, plan, current_routes, tuple(described))

    baseline_projection = plan.model_copy(deep=True, update={
        'routes': _project_customer_stops_for_objective(list(plan.routes), set(), {}),
        'total_cost_vnd': sum(r.cost.total_cost_vnd for r in plan.routes if r.cost is not None),
    })
    apply_planning_objective(request, baseline_projection)
    if (updated_plan.total_cost_vnd >= baseline_projection.total_cost_vnd
            or plan_objective_first_key(updated_plan) >= plan_objective_first_key(baseline_projection)):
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


def reserve_transfer_time(request: FleetOptimizationRequest) -> FleetOptimizationRequest:
    """Keep the final handoff search within the original fleet time limit."""
    limit = request.safety_limit_seconds or request.max_time_seconds
    if (not limit or limit < 90 or len(request.orders) < 2 or len(request.vehicles) < 2
            or (request.stop_mode != "FIXED_CEILING" and not request.safety_limit_seconds and limit >= 3600)
            or not build_demo_trial_warehouses(request)):
        return request
    search_limit = limit - min(18, limit // 8)
    return request.model_copy(update={
        "safety_limit_seconds": search_limit,
        "max_time_seconds": min(request.max_time_seconds or limit, search_limit),
    })


def _reuse_decks(request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
                 deadline: float, cancel_event: Event | None) -> FleetOptimizationResponse:
    if request.demo_stacking is None or not request.vehicles or plan.transfer_handoffs:
        return plan
    vehicles = {v.id: v for v in request.vehicles}
    stacks = DemoStacks(request.demo_stacking, request.vehicles)
    stacks.cargo = {item.id: item for order in request.orders for item in order.items}
    routes = list(plan.routes)
    changed = False
    with scoped_spatial_cache():
        for index, route in enumerate(routes):
            remaining = deadline - perf_counter()
            if remaining < 0.02 or (cancel_event is not None and cancel_event.is_set()):
                break
            vehicle = vehicles.get(route.route_id or route.vehicle_id)
            if vehicle is None:
                continue
            layout = stacks.improve_route_layout(route.stops, route.spatial_validation, vehicle,
                                                 max_seconds=min(remaining, 0.25))
            if layout is not route.spatial_validation:
                routes[index] = route.model_copy(update={
                    "spatial_validation": layout,
                    "stops": sync_route_stacking_unloads(route.stops, layout),
                })
                changed = True
    return plan.model_copy(update={"routes": routes}) if changed else plan


def reduce_vehicle_cost(
    request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
    deadline: float, cancel_event: Event | None = None,
) -> FleetOptimizationResponse:
    """Try lighter idle trucks on existing routes, preserving stop order and hub legs."""
    if (perf_counter() >= deadline or (cancel_event and cancel_event.is_set())
            or plan.status != "SUCCESS" or plan.unassigned_orders or not plan.routes
            or any(not route.cost for route in plan.routes)
            or len({v.payload_limit_kg for v in request.vehicles}) < 2):
        return plan
    used = {r.vehicle_id for r in plan.routes}
    if all((v.source_vehicle_id or v.id) in used for v in request.vehicles):
        return plan
    expanded = build_expanded_request_for_plan(request, plan)
    engine = ALNSFleetOptimizer(expanded, should_split_orders=False)
    vehicles = {v.id: v for v in expanded.vehicles}
    drivers = {d.id: d for d in expanded.drivers}
    rest, weekly = resolve_rest_policy_limits(expanded.policy.driving_rest_policy)
    handoffs = tuple(plan.transfer_handoffs)
    locked = {rid for h in handoffs for rid in (h.inbound_route_id, h.outbound_route_id)}
    best = plan
    changed = 0
    idle = [(idx, v) for idx, v in enumerate(expanded.vehicles)
            if (v.source_vehicle_id or v.id) not in used]
    indexes = {v.id: idx for idx, v in enumerate(expanded.vehicles)}
    proposals: list[tuple[bool, float, int, int, int, int]] = []
    volumes = {item.id: item.length_cm * item.width_cm * item.height_cm
               for order in expanded.orders for item in order.items}
    fuel = expanded.policy.fuel_price_per_liter_vnd / 100
    # A cut is legal only with an empty deck. Never move an individual parcel
    # away from its pickup or create a new handoff during vehicle selection.
    for i, old in enumerate(plan.routes):
        key = old.route_id or old.vehicle_id
        if key not in vehicles or key in locked or not old.stops:
            continue
        current = vehicles[key]
        cuts = [0] + [n for n, st in enumerate(old.stops, 1)
                      if st.stop_type == "DELIVERY" and st.current_weight_kg == 0]
        for pos, start in enumerate(cuts[:-1]):
            for end in cuts[pos + 1:]:
                if perf_counter() >= deadline or (cancel_event and cancel_event.is_set()):
                    break
                block = old.stops[start:end]
                volume = peak_volume = 0.0
                for stop in block:
                    volume += sum(volumes[item] for item in stop.items_loaded)
                    volume -= sum(volumes[item] for item in stop.items_unloaded)
                    peak_volume = max(peak_volume, volume)
                peak = max(st.current_weight_kg for st in block)
                keep = old.stops[:start] + old.stops[end:]
                saved_km = old.total_distance_km - engine._calc_route_distance_km(indexes[key], keep)
                for idx, v in idle:
                    if (v.service_day_index != old.service_day_index
                            or peak_volume > v.length_cm * v.width_cm * v.height_cm
                            or not peak <= v.payload_limit_kg < current.payload_limit_kg):
                        continue
                    km = engine._calc_route_distance_km(idx, block)
                    # Fuel and fixed costs only rank trials. Acceptance uses the full plan.
                    saving = fuel * (saved_km * current.fuel_consumption_liters_per_100_km
                                     - km * v.fuel_consumption_liters_per_100_km)
                    saving += (0 if keep else current.fixed_operating_cost_vnd) - v.fixed_operating_cost_vnd
                    # Prefer compact runs with high savings per stop before expensive 3D checks.
                    pickup = engine._stop_node_index(block[0])
                    if pickup is None:
                        continue
                    approach = expanded.distance_matrix_meters[idx][pickup] / 1000
                    priority = -saving / (len(block) * max(1, km)) if saving > 0 else -saving
                    proposals.append((approach > km / 2, priority, i, idx, start, end))

    replaced: set[int] = set()
    for _, _, i, idx, start, end in sorted(proposals):
        remaining = deadline - perf_counter()
        if remaining < 0.05 or (cancel_event and cancel_event.is_set()):
            break
        vehicle = expanded.vehicles[idx]
        if i in replaced or (vehicle.source_vehicle_id or vehicle.id) in used:
            continue
        old = best.routes[i]
        keep = old.stops[:start] + old.stops[end:]
        busy = {rt.driver_id for j, rt in enumerate(best.routes) if j != i or keep}
        available = [d for d in expanded.drivers if (d.source_driver_id or d.id) not in busy
                     and (not d.home_location_id or d.home_location_id == location_identity(vehicle.depot))
                     and is_driver_compatible_with_vehicle(d, vehicle)]
        if not available:
            continue
        route = engine.audit_pool_route_stub(idx, old.stops[start:end], max_time_seconds=min(0.35, remaining))
        if route is None:
            continue
        try:
            DriverMatcher(expanded.model_copy(update={"drivers": available})).assign_drivers_to_routes([route])
        except ValueError:
            continue
        routes = list(best.routes)
        if keep:
            remaining = deadline - perf_counter()
            if remaining < 0.05:
                break
            source = indexes[old.route_id or old.vehicle_id]
            shortened = engine.audit_pool_route_stub(source, keep, max_time_seconds=min(0.55, remaining))
            if shortened is None or not _add_driver(expanded, shortened, old, expanded.vehicles[source]):
                continue
            routes[i] = shortened
            routes.append(route)
        else:
            routes[i] = route
        trial = price_demo_routes(expanded, best, routes, handoffs)
        if (trial.total_cost_vnd >= best.total_cost_vnd
                or plan_objective_first_key(trial) >= plan_objective_first_key(best)):
            continue
        if _is_plan_complete_for_request(
            request, trial, max_routes_per_day=request.policy.max_routes_per_day,
            vehicle_by_id=vehicles, driver_by_id=drivers,
            min_inter_trip_rest_sec=rest, max_weekly_driving_sec=weekly,
        ):
            best = trial
            used.add(route.vehicle_id)
            replaced.add(i)
            changed += 1
    if changed:
        best.diagnostics.append(f"Dùng thêm {changed} xe nhỏ hơn, giảm {plan.total_cost_vnd - best.total_cost_vnd} đ.")
    return best


def refine_batch_candidates_with_transfers(
    request: FleetOptimizationRequest,
    batch: FleetOptimizationBatchResponse,
    *,
    started_at: float,
    cancel_event: Event | None = None,
) -> FleetOptimizationBatchResponse:
    """Post-optimize top fleet candidates with 2-leg warehouse hub handoffs within remaining ceiling."""
    if not batch.candidates:
        return batch
    if cancel_event is not None and cancel_event.is_set():
        return batch

    warehouses = build_demo_trial_warehouses(request)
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

    transfer_budget_total = min(16.0, remaining_ceiling)
    transfer_deadline = perf_counter() + transfer_budget_total
    target_count = min(2, len(batch.candidates))
    any_improved = False
    layout_changed = False
    updated_candidates = list(batch.candidates)

    for idx in range(target_count):
        now = perf_counter()
        rem = transfer_deadline - now
        if rem < 0.8 or (cancel_event is not None and cancel_event.is_set()):
            break
        cand = updated_candidates[idx]
        cheaper = reduce_vehicle_cost(request, cand.result, now + min(3.0, rem * 0.25), cancel_event)
        if cheaper is not cand.result:
            cand = cand.model_copy(update={"result": cheaper,
                                          "solver_objective": cheaper.planning_objective.selection_score_vnd})
            updated_candidates[idx] = cand
            any_improved = True
        now = perf_counter()
        rem = max(0.0, transfer_deadline - now)
        repacked = _reuse_decks(request, cand.result, now + min(1.0, rem * 0.15), cancel_event)
        if repacked is not cand.result:
            cand = cand.model_copy(update={"result": repacked})
            updated_candidates[idx] = cand
            layout_changed = True
        if not warehouses or len(cand.result.routes) < 2 or cand.result.transfer_handoffs:
            continue
        per_cand_budget = (transfer_deadline - perf_counter()) / max(1, target_count - idx)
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
        return batch.model_copy(update={"candidates": updated_candidates}) if layout_changed else batch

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
