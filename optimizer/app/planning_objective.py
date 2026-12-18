"""Shared candidate-ranking objective for every fleet search engine.

The reported route cost remains an operating-cost estimate. Candidate ranking
for rolling dispatch compares coverage then cost including calendar salary.
Other modes use the following hierarchy:
1. Serve all required orders/packages under hard constraints.
2. Minimize extra order trips: sum(max(0, distinct_trip_count(order) - 1)).
3. Minimize selection_score_vnd (operating cost + idle calendar salary + late penalty),
   then operating_cost_vnd.
4. Minimize active route count (trips), then physical vehicle count.
"""

from collections import defaultdict
from typing import Dict, Mapping, Optional, Sequence, Set, Tuple
from .route_costing import (
    allocate_order_late_penalties,
    allocate_order_split_fees,
    resolve_order_grace_end_sec,
)

from .interprovincial import (
    build_fleet_region_context,
    out_of_region_order_metrics,
)
from .models import (
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    OptimizedRoute,
    OrderPair,
    PlanCostWithLateness,
    PlanningObjectiveBreakdown,
    ScheduledStop,
)


SECONDS_PER_DAY = 86_400
DEFAULT_OPERATIONAL_LATE_DAILY_WEIGHT_VND = 200_000


def resolve_operational_late_daily_weight_vnd(
    unassigned_order_penalty_vnd: int,
    late_delivery_penalty_mode: str,
) -> int:
    """Return the default daily lateness fee (200k VND/day) when no explicit fee is set."""
    if late_delivery_penalty_mode != "NONE":
        return 0
    return min(
        DEFAULT_OPERATIONAL_LATE_DAILY_WEIGHT_VND,
        max(1, int(unassigned_order_penalty_vnd) // 1000),
    )


def _reference_late_weight(request: FleetOptimizationRequest) -> int:
    return resolve_operational_late_daily_weight_vnd(
        request.policy.unassigned_order_penalty_vnd,
        "NONE",
    )


def operational_late_daily_weight_vnd(request: FleetOptimizationRequest) -> int:
    """Return the non-financial daily weight used only when no fee is configured."""
    return resolve_operational_late_daily_weight_vnd(
        request.policy.unassigned_order_penalty_vnd,
        request.policy.late_delivery_penalty_mode,
    )


def has_daily_resource_slots_for_fleet(
    vehicles: Sequence[object],
    drivers: Sequence[object],
    calendar_work_minutes_by_day: Optional[Mapping[int, float]] = None,
    *,
    allow_multi_day_without_source: bool = False,
) -> bool:
    """Return True when the fleet models fixed per-day calendar shifts rather than continuous multi-day windows."""
    has_source_ids = any(
        getattr(v, "source_vehicle_id", None) is not None for v in vehicles
    ) and any(
        getattr(d, "source_driver_id", None) is not None for d in drivers
    )
    if not has_source_ids:
        if not allow_multi_day_without_source:
            return False
        has_multi_day_slots = any(
            int(getattr(v, "service_day_index", 0) or 0) > 0 for v in vehicles
        ) and any(
            int(getattr(d, "service_day_index", 0) or 0) > 0 for d in drivers
        )
        if not has_multi_day_slots:
            return False

    # Un-slotted continuous multi-day vehicles (e.g. a single day-0 record with a >24h window and id == source_vehicle_id)
    # represent corridor windows rather than daily shift payroll.
    if (
        not calendar_work_minutes_by_day
        and vehicles
        and drivers
        and all(int(getattr(v, "service_day_index", 0) or 0) == 0 for v in vehicles)
        and all(int(getattr(d, "service_day_index", 0) or 0) == 0 for d in drivers)
        and all((getattr(v, "source_vehicle_id", None) or getattr(v, "id", None)) == getattr(v, "id", None) for v in vehicles)
        and all((getattr(d, "source_driver_id", None) or getattr(d, "id", None)) == getattr(d, "id", None) for d in drivers)
        and any(
            ((getattr(v, "available_end_sec", 0) or 0) - (getattr(v, "available_start_sec", 0) or 0)) > SECONDS_PER_DAY
            for v in vehicles
        )
    ):
        return False
    return True


def _calendar_salary_vnd(
    request: FleetOptimizationRequest,
    planning_span_days: int,
    active_salary_vnd: int,
) -> int:
    if planning_span_days <= 0:
        return 0

    # Production fleet planning expands every physical resource into one slot
    # per service day. Legacy/single-vehicle requests do not, so retain their
    # existing active-time allocation instead of inventing a workday length.
    # Dispatch exposes only departure slots to routing. Payroll needs the full
    # roster, including drivers not assigned to a route on the departure date.
    rolling = request.rolling_next_dispatch_sec is not None
    drivers = (request.rolling_benchmark_drivers or request.drivers) if rolling else request.drivers
    vehicles = (request.rolling_benchmark_vehicles or request.vehicles) if rolling else request.vehicles
    if not has_daily_resource_slots_for_fleet(
        vehicles,
        drivers,
        getattr(request, "calendar_work_minutes_by_day", None),
    ):
        return active_salary_vnd

    service_minutes_by_day: Dict[int, float] = defaultdict(float)
    for vehicle in vehicles:
        if vehicle.service_day_index >= planning_span_days:
            continue
        available_minutes = max(
            0.0,
            (vehicle.available_end_sec - vehicle.available_start_sec) / 60.0,
        )
        service_minutes_by_day[vehicle.service_day_index] = max(
            service_minutes_by_day[vehicle.service_day_index],
            available_minutes,
        )

    service_minutes_by_day.update(request.calendar_work_minutes_by_day)
    salary_vnd = 0
    seen_driver_days = set()
    for driver in drivers:
        day_index = driver.service_day_index
        if day_index >= planning_span_days:
            continue
        physical_driver_id = driver.source_driver_id or driver.id
        driver_day = (physical_driver_id, day_index)
        if driver_day in seen_driver_days:
            continue
        seen_driver_days.add(driver_day)
        salary_vnd += round(
            driver.fixed_salary_monthly_vnd
            * service_minutes_by_day.get(day_index, 0.0)
            / request.policy.monthly_working_minutes
        )

    # When daily resource slots are present, calendar payroll is fixed by the
    # schedule span (independent of how many route-minutes a plan consumes).
    return salary_vnd


def calendar_salary_for_span(request: FleetOptimizationRequest, planning_span_days: int) -> int:
    """Snapshot calendar payroll used to price a search horizon extension.

    Final objective calculation still applies its active-salary lower bound.
    Single-day legacy snapshots without daily resource slots add no calendar
    payroll beyond their existing active route allocation.
    """
    return _calendar_salary_vnd(request, planning_span_days, 0)


def operational_late_penalty_for_stops(
    request: FleetOptimizationRequest,
    route_stops: Sequence[Sequence[ScheduledStop]],
    *,
    order_by_id: Optional[Mapping[str, OrderPair]] = None,
) -> int:
    """Compute operational grace-day lateness weight across route stop sequences."""
    daily_weight_vnd = operational_late_daily_weight_vnd(request)
    if not daily_weight_vnd:
        return 0

    return _late_statistics(request, route_stops, daily_weight_vnd, order_by_id)[1]


def _late_statistics(
    request: FleetOptimizationRequest,
    route_stops: Sequence[Sequence[ScheduledStop]],
    daily_weight_vnd: int,
    order_by_id: Optional[Mapping[str, OrderPair]] = None,
) -> tuple[int, int, int]:
    """Count each source order once at its last customer delivery."""
    orders_map = order_by_id if order_by_id is not None else {o.id: o for o in request.orders}
    latest_delivery_by_source_order: Dict[str, int] = {}
    completed: Dict[str, int] = {}
    departure_day = min((v.service_day_index for v in request.vehicles), default=0)
    optimizer_order_by_source: Dict[str, str] = {}
    for stops in route_stops:
        for stop in stops:
            if stop.stop_type != "DELIVERY":
                continue
            optimizer_order_id = stop.allocation_id or stop.order_id
            order = orders_map.get(optimizer_order_id or "") or orders_map.get(stop.order_id or "")
            if order is None:
                continue
            source_order_id = order.source_order_id or order.id
            optimizer_order_by_source.setdefault(source_order_id, order.id)
            completed[source_order_id] = max(completed.get(source_order_id, 0), stop.departure_time_sec)
            latest_delivery_by_source_order[source_order_id] = max(
                latest_delivery_by_source_order.get(source_order_id, 0),
                stop.arrival_time_sec,
            )

    total = late_count = 0
    for source_order_id, delivered_at_sec in latest_delivery_by_source_order.items():
        order = orders_map[optimizer_order_by_source[source_order_id]]
        grace_end_sec = resolve_order_grace_end_sec(order, request.policy)
        late_seconds = max(0, delivered_at_sec - grace_end_sec)
        if late_seconds:
            late_count += 1
        total += round(daily_weight_vnd * late_seconds / SECONDS_PER_DAY)
    return late_count, total, sum(t // SECONDS_PER_DAY == departure_day for t in completed.values())


def route_operational_late_penalty(
    request: FleetOptimizationRequest,
    stops: Sequence[ScheduledStop],
    order_by_id: Optional[Mapping[str, OrderPair]] = None,
) -> int:
    """Compute single-route operational grace-day lateness weight."""
    return operational_late_penalty_for_stops(request, (stops,), order_by_id=order_by_id)


def _operational_late_penalty_vnd(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
) -> int:
    # Solver-only guidance weight when no financial late-fee policy is enabled.
    return operational_late_penalty_for_stops(
        request,
        [route.stops for route in plan.routes],
    )


def compute_grouping_metrics(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
) -> Dict[str, int]:
    """Compute order-grouping and fleet-usage metrics for a candidate plan."""
    order_by_id = {order.id: order for order in request.orders}
    source_by_order_id: Dict[str, str] = {}
    for order in request.orders:
        source_id = order.source_order_id or order.id
        source_by_order_id[order.id] = source_id
        source_by_order_id.setdefault(source_id, source_id)

    trips_by_source_order: Dict[str, Set[str]] = defaultdict(set)
    trips_by_request: Dict[str, Set[str]] = defaultdict(set)
    delivery_visits_by_source_order: Dict[str, Set[str]] = defaultdict(set)

    for route_index, route in enumerate(plan.routes):
        route_key = route.route_id or f"{route.vehicle_id}::{route_index}"
        for stop in route.stops:
            allocation_or_order = stop.allocation_id or stop.order_id or ""
            matched_order = order_by_id.get(allocation_or_order) or order_by_id.get(
                stop.order_id or ""
            )
            if matched_order is not None:
                source_order_id = matched_order.source_order_id or matched_order.id
                base_request_id = matched_order.id.split("::split:")[0]
            else:
                raw_id = stop.order_id or allocation_or_order.split("::split:")[0]
                if not raw_id:
                    continue
                source_order_id = source_by_order_id.get(raw_id, raw_id)
                base_request_id = (
                    allocation_or_order.split("::split:")[0] or raw_id
                )

            trips_by_source_order[source_order_id].add(route_key)
            trips_by_request[base_request_id].add(route_key)
            if stop.stop_type == "DELIVERY":
                delivery_visits_by_source_order[source_order_id].add(route_key)

    extra_order_trips = sum(
        max(0, len(route_keys) - 1)
        for route_keys in trips_by_source_order.values()
    )
    split_order_count = sum(
        1 for route_keys in trips_by_source_order.values() if len(route_keys) > 1
    )
    max_trips_per_order = max(
        (len(route_keys) for route_keys in trips_by_source_order.values()),
        default=0,
    )
    extra_request_trips = sum(
        max(0, len(route_keys) - 1)
        for route_keys in trips_by_request.values()
    )
    active_route_count = len(plan.routes)
    physical_vehicle_count = len(
        {route.vehicle_id for route in plan.routes if route.vehicle_id}
    )
    delivery_visit_count = sum(
        len(route_keys)
        for route_keys in delivery_visits_by_source_order.values()
    )

    return {
        "extra_order_trips": extra_order_trips,
        "split_order_count": split_order_count,
        "max_trips_per_order": max_trips_per_order,
        "extra_request_trips": extra_request_trips,
        "active_route_count": active_route_count,
        "physical_vehicle_count": physical_vehicle_count,
        "delivery_visit_count": delivery_visit_count,
    }


def _plan_key_components(
    plan: FleetOptimizationResponse,
) -> Tuple[int, int, int, int, int]:
    breakdown = plan.planning_objective
    if breakdown is not None:
        extra_order_trips = breakdown.extra_order_trips
        active_route_count = (
            breakdown.active_route_count
            if breakdown.active_route_count > 0 or not plan.routes
            else len(plan.routes)
        )
        selection_score_vnd = breakdown.selection_score_vnd
        physical_vehicle_count = (
            breakdown.physical_vehicle_count
            if breakdown.physical_vehicle_count > 0 or not plan.routes
            else len({route.vehicle_id for route in plan.routes if route.vehicle_id})
        )
    else:
        trips_by_order: Dict[str, Set[str]] = defaultdict(set)
        for idx, route in enumerate(plan.routes):
            r_key = route.route_id or f"{route.vehicle_id}::{idx}"
            for stop in route.stops:
                oid = stop.order_id or (
                    stop.allocation_id.split("::split:")[0]
                    if stop.allocation_id
                    else ""
                )
                if oid:
                    trips_by_order[oid].add(r_key)
        extra_order_trips = sum(
            max(0, len(r_keys) - 1) for r_keys in trips_by_order.values()
        )
        active_route_count = len(plan.routes)
        selection_score_vnd = plan.total_cost_vnd
        physical_vehicle_count = len(
            {route.vehicle_id for route in plan.routes if route.vehicle_id}
        )

    return (
        extra_order_trips,
        active_route_count,
        selection_score_vnd,
        plan.total_cost_vnd,
        physical_vehicle_count,
    )


def plan_lexicographic_key(
    plan: FleetOptimizationResponse,
) -> Tuple[int, int, int, int, int]:
    """Return the confirmed cost-first lexicographic comparison tuple for two plans.

    Ordering:
    1. extra_order_trips: sum(max(0, distinct_trip_count(order) - 1))
    2. selection_score_vnd: financial + calendar + operational lateness score
    3. total_cost_vnd: direct operating cost tie-breaker
    4. active_route_count: total active trips tie-breaker
    5. physical_vehicle_count: distinct physical vehicles tie-breaker
    """
    return plan_objective_first_key(plan)


def plan_objective_first_key(
    plan: FleetOptimizationResponse,
) -> Tuple[int, int, int, int, int]:
    """Rank candidates by company objective before active route count."""
    (
        extra_order_trips,
        active_route_count,
        selection_score_vnd,
        operating_cost_vnd,
        physical_vehicle_count,
    ) = _plan_key_components(plan)
    return (
        extra_order_trips,
        selection_score_vnd,
        operating_cost_vnd,
        active_route_count,
        physical_vehicle_count,
    )


def route_schedule_span_days(routes: Sequence[OptimizedRoute]) -> int:
    return 1 + max(
        (max(route.service_day_index, (route.end_time_sec - 1) // SECONDS_PER_DAY) for route in routes),
        default=-1,
    )


def plan_cost_with_lateness(plan: FleetOptimizationResponse) -> Optional[PlanCostWithLateness]:
    objective = plan.planning_objective
    if objective is None:
        return None
    route_penalty = sum(route.cost.late_delivery_penalty_vnd for route in plan.routes if route.cost is not None)
    operational_penalty = objective.operational_late_penalty_vnd
    return PlanCostWithLateness(
        total_vnd=plan.total_cost_vnd + operational_penalty,
        late_penalty_vnd=route_penalty + operational_penalty,
        operational_late_penalty_vnd=operational_penalty,
    )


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


def apply_planning_objective(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
) -> PlanningObjectiveBreakdown:
    allocate_order_late_penalties(request, plan)
    allocate_order_split_fees(request, plan)
    output = plan
    if plan.transfer_handoffs:
        # Keep the audited physical legs and their costs, count only customer deliveries.
        plan = plan.model_copy(update={"routes": _project_customer_stops_for_objective(
            plan.routes,
            {h.inbound_allocation_id for h in plan.transfer_handoffs},
            {h.outbound_allocation_id: h.order_id for h in plan.transfer_handoffs},
        )})
    planning_span_days = route_schedule_span_days(plan.routes)
    active_salary_vnd = sum(
        route.cost.driver_fixed_salary_allocation_vnd
        for route in plan.routes
        if route.cost is not None
    )
    calendar_salary_vnd = _calendar_salary_vnd(
        request,
        planning_span_days,
        active_salary_vnd,
    )
    effective_active_salary_vnd = min(active_salary_vnd, calendar_salary_vnd)
    idle_salary_vnd = max(0, calendar_salary_vnd - effective_active_salary_vnd)
    late_count = late_estimate = None
    departure_deliveries = 0
    if request.rolling_next_dispatch_sec is not None:
        late_count, late_estimate, departure_deliveries = _late_statistics(
            request, [r.stops for r in plan.routes],
            _reference_late_weight(request),
        )
        operational_late_penalty_vnd = late_estimate if operational_late_daily_weight_vnd(request) else 0
    else:
        operational_late_penalty_vnd = _operational_late_penalty_vnd(request, plan)
    order_by_id = {order.id: order for order in request.orders}
    region_ctx = build_fleet_region_context(request.vehicles, drivers=request.drivers)
    v_idx_by_slot: Dict[str, int] = {}
    v_idx_by_source: Dict[str, int] = {}
    for v_idx, v in enumerate(request.vehicles):
        v_idx_by_slot[v.id] = v_idx
        if v.source_vehicle_id:
            v_idx_by_source.setdefault(v.source_vehicle_id, v_idx)
    indexed_routes = []
    for route in plan.routes:
        v_idx = v_idx_by_slot.get(route.route_id or "")
        if v_idx is None:
            v_idx = v_idx_by_slot.get(route.vehicle_id or "")
        if v_idx is None:
            v_idx = v_idx_by_source.get(route.vehicle_id or "")
        if v_idx is not None:
            indexed_routes.append((v_idx, route.stops))
    out_region_cnt, out_region_guidance = out_of_region_order_metrics(
        region_ctx,
        indexed_routes,
        order_by_id,
        int(getattr(request.policy, "out_of_region_order_penalty_vnd", 250_000) or 0),
    )

    selection_score_vnd = (
        plan.total_cost_vnd
        - effective_active_salary_vnd
        + calendar_salary_vnd
        + operational_late_penalty_vnd
        + out_region_guidance
    )
    grouping = compute_grouping_metrics(request, plan)
    breakdown = PlanningObjectiveBreakdown(
        planning_span_days=planning_span_days,
        operating_cost_vnd=plan.total_cost_vnd,
        driver_active_salary_allocation_vnd=effective_active_salary_vnd,
        driver_calendar_salary_vnd=calendar_salary_vnd,
        driver_idle_salary_allocation_vnd=idle_salary_vnd,
        operational_late_penalty_vnd=operational_late_penalty_vnd,
        out_of_region_order_count=out_region_cnt,
        out_of_region_guidance_vnd=out_region_guidance,
        estimated_late_order_count=late_count,
        departure_day_deliveries=departure_deliveries,
        estimated_late_penalty_vnd=late_estimate,
        selection_score_vnd=max(0, selection_score_vnd),
        **grouping,
    )
    output.planning_objective = breakdown
    return breakdown
