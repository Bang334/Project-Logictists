from math import isfinite
from statistics import median
from typing import Any, Dict, List, Optional, Protocol, Sequence, Tuple

from .interprovincial import (
    calculate_route_overnight_allowance_vnd,
    calculate_route_toll_vnd,
    estimate_driving_rest_lower_bound_sec,
    is_rest_policy_enabled,
    resolve_vehicle_end_node_index,
    stop_effective_service_seconds,
)
from .packing_rules import calculate_route_weight_balance_penalty_vnd
from .models import (
    CostPolicy,
    DriverOption,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    OrderPair,
    RouteCostBreakdown,
    ScheduledStop,
    materialize_road_matrix,
)


SECONDS_PER_DAY = 86_400


class DeliveryPenaltyOrder(Protocol):
    ordered_at_sec: int
    order_value_vnd: int


class DeliveryPenaltyPolicy(Protocol):
    delivery_grace_days: int
    late_delivery_penalty_mode: str
    late_delivery_penalty_value: float


def resolve_order_direct_distance_km(order: Any) -> float:
    """Return pre-populated or matrix-derived direct pickup->delivery distance (km)."""
    explicit = getattr(order, "direct_distance_km", None)
    if explicit is not None and isfinite(float(explicit)) and float(explicit) > 0:
        return float(explicit)
    resolved = getattr(order, "_resolved_direct_distance_km", None)
    if resolved is not None and isfinite(float(resolved)) and float(resolved) > 0:
        return float(resolved)
    return 0.0


def resolve_policy_average_daily_distance_km(policy: Any) -> Optional[float]:
    """Return configured or snapshot-derived average daily travel distance (km/day)."""
    explicit = getattr(policy, "average_daily_distance_km", None)
    if explicit is not None and isfinite(float(explicit)) and float(explicit) > 0:
        return float(explicit)
    resolved = getattr(policy, "_resolved_average_daily_distance_km", None)
    if resolved is not None and isfinite(float(resolved)) and float(resolved) > 0:
        return float(resolved)
    return None


def estimate_request_average_daily_distance_km(
    request: FleetOptimizationRequest,
) -> Optional[float]:
    """Derive achievable km/day from the snapshot's real road matrix and daily shift limits."""
    policy = request.policy
    configured = getattr(policy, "average_daily_distance_km", None)
    if configured is not None and isfinite(float(configured)) and float(configured) > 0:
        return float(configured)

    distances = materialize_road_matrix(request.distance_matrix_meters)
    durations = materialize_road_matrix(request.duration_matrix_seconds)
    if not distances or not durations:
        return None

    nv = len(request.vehicles)
    total_dist_m = 0.0
    total_dur_s = 0.0
    for idx in range(len(request.orders)):
        p_node = nv + 2 * idx
        d_node = p_node + 1
        if p_node < len(distances) and d_node < len(distances[p_node]) and p_node < len(durations) and d_node < len(durations[p_node]):
            dist_m = float(distances[p_node][d_node])
            dur_s = float(durations[p_node][d_node])
            if dist_m > 0 and dur_s > 0 and isfinite(dist_m) and isfinite(dur_s):
                total_dist_m += dist_m
                total_dur_s += dur_s

    if total_dist_m <= 0 or total_dur_s <= 0:
        for i in range(min(len(distances), len(durations))):
            row_d = distances[i]
            row_t = durations[i]
            for j in range(min(len(row_d), len(row_t))):
                if i == j:
                    continue
                dist_m = float(row_d[j])
                dur_s = float(row_t[j])
                if dist_m > 0 and dur_s > 0 and isfinite(dist_m) and isfinite(dur_s):
                    total_dist_m += dist_m
                    total_dur_s += dur_s

    if total_dist_m <= 0 or total_dur_s <= 0:
        return None

    avg_speed_kmh = (total_dist_m / 1000.0) / (total_dur_s / 3600.0)

    single_day_shifts = [
        float(v.available_end_sec - v.available_start_sec)
        for v in request.vehicles
        if 0 < (v.available_end_sec - v.available_start_sec) <= SECONDS_PER_DAY
    ]
    rest_policy = getattr(policy, "driving_rest_policy", None)
    rest_enabled = is_rest_policy_enabled(rest_policy)
    if single_day_shifts:
        daily_shift_sec = float(median(single_day_shifts))
    elif getattr(request, "calendar_work_minutes_by_day", None):
        work_secs = [float(m) * 60.0 for m in request.calendar_work_minutes_by_day.values() if float(m) > 0]
        daily_shift_sec = float(median(work_secs)) if work_secs else 8.0 * 3600.0
    elif rest_enabled and getattr(rest_policy, "max_daily_driving_sec", 0) > 0:
        daily_shift_sec = float(rest_policy.max_daily_driving_sec)
    else:
        # Derive daily shift hours from configured monthly working minutes (22 standard days/month).
        monthly_mins = int(getattr(policy, "monthly_working_minutes", 0) or 0)
        daily_shift_sec = max(3600.0, min(float(SECONDS_PER_DAY), (monthly_mins / 22.0) * 60.0)) if monthly_mins > 0 else 8.0 * 3600.0

    if rest_enabled and getattr(rest_policy, "max_daily_driving_sec", 0) > 0:
        daily_shift_sec = min(daily_shift_sec, float(rest_policy.max_daily_driving_sec))

    service_overheads: List[float] = []
    for order in request.orders:
        p_svc, p_key = stop_effective_service_seconds(order, "PICKUP", None)
        d_svc, _ = stop_effective_service_seconds(order, "DELIVERY", p_key)
        service_overheads.append(float(p_svc + d_svc))
    med_service_sec = min(daily_shift_sec * 0.25, float(median(service_overheads))) if service_overheads else 0.0
    rest_lb_sec = float(estimate_driving_rest_lower_bound_sec(daily_shift_sec, rest_policy)) if rest_enabled else 0.0
    effective_drive_sec = max(3600.0, daily_shift_sec - med_service_sec - min(daily_shift_sec * 0.25, rest_lb_sec))
    return avg_speed_kmh * (effective_drive_sec / 3600.0)


def bind_request_grace_context(request: FleetOptimizationRequest) -> Optional[float]:
    """Attach road distance and daily travel speed context without mutating model_dump()."""
    avg_daily_km = estimate_request_average_daily_distance_km(request)
    if getattr(request.policy, "average_daily_distance_km", None) is None:
        try:
            object.__setattr__(request.policy, "_resolved_average_daily_distance_km", avg_daily_km)
        except Exception:
            pass

    nv = len(request.vehicles)
    distances = materialize_road_matrix(request.distance_matrix_meters)
    for idx, order in enumerate(request.orders):
        if getattr(order, "direct_distance_km", None) is not None:
            continue
        p_node = nv + 2 * idx
        d_node = p_node + 1
        dist_km: Optional[float] = None
        if distances and p_node < len(distances) and d_node < len(distances[p_node]):
            raw_m = float(distances[p_node][d_node])
            if isfinite(raw_m) and raw_m > 0:
                dist_km = raw_m / 1000.0
        try:
            object.__setattr__(order, "_resolved_direct_distance_km", dist_km)
        except Exception:
            pass
    return avg_daily_km


def order_travel_grace_seconds(
    order: Any,
    policy: Any,
    *,
    direct_distance_km: Optional[float] = None,
    average_daily_distance_km: Optional[float] = None,
) -> int:
    """Extra delivery allowance (sec) = distance_km / avg_daily_distance_km * 86400."""
    dist_km = float(direct_distance_km) if direct_distance_km is not None else resolve_order_direct_distance_km(order)
    if dist_km <= 0 or not isfinite(dist_km):
        return 0
    avg_km = (
        float(average_daily_distance_km)
        if average_daily_distance_km is not None
        else resolve_policy_average_daily_distance_km(policy)
    )
    if avg_km is None or avg_km <= 0 or not isfinite(avg_km):
        return 0
    return round(dist_km / avg_km * SECONDS_PER_DAY)


def resolve_order_grace_end_sec(
    order: Any,
    policy: Any,
    *,
    direct_distance_km: Optional[float] = None,
    average_daily_distance_km: Optional[float] = None,
) -> int:
    """Compute deadline = ordered_at + base_grace_days*86400 + distance/avg_daily_distance."""
    return (
        int(order.ordered_at_sec)
        + int(policy.delivery_grace_days) * SECONDS_PER_DAY
        + order_travel_grace_seconds(
            order,
            policy,
            direct_distance_km=direct_distance_km,
            average_daily_distance_km=average_daily_distance_km,
        )
    )


def late_delivery_daily_penalty(order: DeliveryPenaltyOrder, policy: DeliveryPenaltyPolicy) -> float:
    if policy.late_delivery_penalty_mode == "FIXED_PER_DAY":
        return policy.late_delivery_penalty_value
    return 0


def calculate_late_delivery_penalty(
    order: DeliveryPenaltyOrder,
    delivery_time_sec: int,
    policy: DeliveryPenaltyPolicy,
) -> int:
    grace_end_sec = resolve_order_grace_end_sec(order, policy)
    late_seconds = max(0, delivery_time_sec - grace_end_sec)
    return round(
        late_delivery_daily_penalty(order, policy)
        * late_seconds
        / SECONDS_PER_DAY
    )


def allocate_order_late_penalties(
    request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
) -> None:
    """Charge each customer order once, on its final delivery, even across trips."""
    bind_request_grace_context(request)
    orders = {order.id: order for order in request.orders}
    final_deliveries: Dict[str, Tuple[int, int, OrderPair]] = {}
    for route_index, route in enumerate(plan.routes):
        for stop in route.stops:
            order = orders.get(stop.allocation_id or '') or orders.get(stop.order_id or '')
            if stop.stop_type != 'DELIVERY' or order is None:
                continue
            source_id = order.source_order_id or order.id
            previous = final_deliveries.get(source_id)
            if previous is None or stop.arrival_time_sec > previous[0]:
                final_deliveries[source_id] = (stop.arrival_time_sec, route_index, order)
    fees_by_route = [0] * len(plan.routes)
    for delivered_at, route_index, order in final_deliveries.values():
        fees_by_route[route_index] += calculate_late_delivery_penalty(order, delivered_at, request.policy)
    for route, fee in zip(plan.routes, fees_by_route):
        if route.cost is None:
            continue
        delta = fee - route.cost.late_delivery_penalty_vnd
        route.cost.late_delivery_penalty_vnd = fee
        route.cost.total_cost_vnd += delta
        plan.total_cost_vnd += delta


def allocate_order_split_fees(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
) -> None:
    """Charge ``split_fee_per_extra_part_vnd`` once per extra delivery part (>1) of each order.

    Sequential warehouse hub transfers (``::transfer:in`` drop-offs at warehouse) belong to a
    single customer delivery chain and already pay ``transfer_fee_vnd``, so they are excluded.
    """
    fee_per_extra = int(getattr(request.policy, "split_fee_per_extra_part_vnd", 50_000) or 0)
    inbound_transfer_allocs = {
        handoff.inbound_allocation_id
        for handoff in plan.transfer_handoffs
        if handoff.inbound_allocation_id
    }
    orders = {order.id: order for order in request.orders}

    # source_order_id -> list of (arrival_time_sec, route_index, sequence, alloc_key)
    deliveries_by_source: Dict[str, List[Tuple[int, int, int, str]]] = {}
    seen_allocs_per_source: Dict[str, set] = {}

    for route_index, route in enumerate(plan.routes):
        for stop in route.stops:
            if stop.stop_type != "DELIVERY":
                continue
            alloc_id = stop.allocation_id or stop.order_id or ""
            if alloc_id in inbound_transfer_allocs or (
                stop.hub_location_id and "::transfer:in" in alloc_id
            ):
                continue
            matched = orders.get(alloc_id) or orders.get(stop.order_id or "")
            if matched is not None:
                source_id = matched.source_order_id or matched.id
            else:
                source_id = stop.order_id or alloc_id.split("::split:", 1)[0]
            if not source_id:
                continue
            part_key = f"{route_index}::{alloc_id or source_id}"
            seen = seen_allocs_per_source.setdefault(source_id, set())
            if part_key in seen:
                continue
            seen.add(part_key)
            deliveries_by_source.setdefault(source_id, []).append(
                (stop.arrival_time_sec, route_index, stop.sequence, part_key)
            )

    fees_by_route = [0] * len(plan.routes)
    if fee_per_extra > 0:
        for entries in deliveries_by_source.values():
            if len(entries) <= 1:
                continue
            ordered = sorted(entries)
            for _, route_index, _, _ in ordered[1:]:
                fees_by_route[route_index] += fee_per_extra

    for route, fee in zip(plan.routes, fees_by_route):
        if route.cost is None:
            continue
        delta = fee - int(getattr(route.cost, "split_fee_vnd", 0) or 0)
        route.cost.split_fee_vnd = fee
        route.cost.total_cost_vnd += delta
        plan.total_cost_vnd += delta


def calculate_driver_cost(
    request: FleetOptimizationRequest,
    driver: DriverOption,
    duration_minutes: float,
    distance_km: float,
) -> Tuple[int, int, int]:
    fixed_salary_allocation = round(
        driver.fixed_salary_monthly_vnd
        * duration_minutes
        / request.policy.monthly_working_minutes
    )
    trip_pay = driver.trip_base_pay_vnd + round(driver.per_km_pay_vnd * distance_km)
    return (
        fixed_salary_allocation + trip_pay,
        fixed_salary_allocation,
        trip_pay,
    )


def _resolve_node_lookup_context(
    request: FleetOptimizationRequest,
    nodes: List[dict],
    vehicle: FleetVehicle,
) -> Tuple[Dict[str, int], Dict[str, int], int]:
    node_index_by_id = {node["id"]: index for index, node in enumerate(nodes)}
    pickup_index_by_order = {
        order.id: len(request.vehicles) + 2 * i for i, order in enumerate(request.orders)
    }
    vehicle_index = next(
        (
            index
            for index, candidate in enumerate(request.vehicles)
            if candidate.id == vehicle.id
        ),
        next(
            index
            for index, candidate in enumerate(request.vehicles)
            if (candidate.source_vehicle_id or candidate.id)
            == (vehicle.source_vehicle_id or vehicle.id)
        ),
    )
    return node_index_by_id, pickup_index_by_order, vehicle_index


def _resolve_stop_node_index(
    stop: ScheduledStop,
    pickup_index_by_order: Dict[str, int],
    node_index_by_id: Dict[str, int],
) -> Optional[int]:
    pickup = pickup_index_by_order.get(stop.allocation_id or stop.order_id or "")
    if pickup is None:
        return node_index_by_id.get(stop.location_id)
    return pickup if stop.stop_type == "PICKUP" else pickup + 1


def compute_order_detour_holding_cost_vnd(
    onboard_km: float,
    direct_km: float,
    order_value_vnd: float,
    fixed_vnd_per_km: int,
    value_rate_per_km: float,
) -> int:
    """Compute detour holding penalty based on extra onboard km and order value."""
    if fixed_vnd_per_km <= 0 and value_rate_per_km <= 0.0:
        return 0
    detour_km = max(0.0, onboard_km - max(0.0, direct_km))
    if detour_km <= 0.0:
        return 0
    raw_penalty = detour_km * (
        max(0, int(fixed_vnd_per_km)) + max(0.0, float(value_rate_per_km)) * max(0.0, float(order_value_vnd))
    )
    return round(raw_penalty)


def calculate_route_economic_metrics(
    request: FleetOptimizationRequest,
    nodes: List[dict],
    order_by_id: Dict[str, OrderPair],
    vehicle: FleetVehicle,
    stops: List[ScheduledStop],
    *,
    start_node_index: Optional[int] = None,
    return_to_depot: bool = True,
    end_node_index: Optional[int] = None,
    node_lookup: Optional[Tuple[Dict[str, int], Dict[str, int], int]] = None,
) -> Tuple[int, int, int, float, float]:
    """Calculate the same traceable leg costs for every candidate method."""
    node_index_by_id, pickup_index_by_order, vehicle_index = node_lookup or _resolve_node_lookup_context(
        request, nodes, vehicle
    )
    distances = materialize_road_matrix(request.distance_matrix_meters)
    previous_node = vehicle_index if start_node_index is None else start_node_index
    onboard_weight_kg = 0.0
    base_fuel_liters = 0.0
    load_fuel_surcharge_liters = 0.0
    cargo_distance_kg_m = 0.0
    cum_distance_m = 0.0
    pickup_dist_by_order: Dict[str, float] = {}
    delivery_dist_by_order: Dict[str, float] = {}
    pickup_node_by_order: Dict[str, int] = {}
    delivery_node_by_order: Dict[str, int] = {}

    for stop in stops:
        pickup = pickup_index_by_order.get(stop.allocation_id or stop.order_id)
        if pickup is None:
            node_index = node_index_by_id[stop.location_id]
        else:
            node_index = pickup if stop.stop_type == "PICKUP" else pickup + 1
        distance_meters = distances[previous_node][node_index]
        cum_distance_m += distance_meters
        oid = stop.allocation_id or stop.order_id
        if oid:
            if stop.stop_type == "PICKUP":
                pickup_dist_by_order.setdefault(oid, cum_distance_m)
                pickup_node_by_order.setdefault(oid, node_index)
            elif stop.stop_type == "DELIVERY":
                delivery_dist_by_order[oid] = cum_distance_m
                delivery_node_by_order[oid] = node_index
        base_leg_liters = (
            distance_meters
            / 100_000
            * vehicle.fuel_consumption_liters_per_100_km
        )
        load_ratio = min(
            1.0, max(0.0, onboard_weight_kg / vehicle.payload_limit_kg)
        )
        base_fuel_liters += base_leg_liters
        load_fuel_surcharge_liters += (
            base_leg_liters
            * vehicle.load_fuel_surcharge_percent_at_full_payload
            / 100
            * load_ratio
        )
        cargo_distance_kg_m += onboard_weight_kg * distance_meters
        onboard_weight_kg = stop.current_weight_kg
        previous_node = node_index

    if not return_to_depot:
        resolved_end_node: Optional[int] = None
    elif end_node_index is not None:
        resolved_end_node = end_node_index
    else:
        resolved_end_node = resolve_vehicle_end_node_index(
            request.vehicles, request.orders, vehicle_index, vehicle
        )
    return_distance_meters = (
        distances[previous_node][resolved_end_node]
        if resolved_end_node is not None
        else 0
    )
    return_base_liters = (
        return_distance_meters
        / 100_000
        * vehicle.fuel_consumption_liters_per_100_km
    )
    return_load_ratio = min(
        1.0, max(0.0, onboard_weight_kg / vehicle.payload_limit_kg)
    )
    base_fuel_liters += return_base_liters
    load_fuel_surcharge_liters += (
        return_base_liters
        * vehicle.load_fuel_surcharge_percent_at_full_payload
        / 100
        * return_load_ratio
    )
    cargo_distance_kg_m += onboard_weight_kg * return_distance_meters

    pickup_by_order = {
        (stop.allocation_id or stop.order_id): stop
        for stop in stops
        if (stop.allocation_id or stop.order_id) and stop.stop_type == "PICKUP"
    }
    delivery_by_order = {
        (stop.allocation_id or stop.order_id): stop
        for stop in stops
        if (stop.allocation_id or stop.order_id) and stop.stop_type == "DELIVERY"
    }
    cargo_time_kg_seconds = 0.0
    detour_holding_cost = 0
    detour_fixed = int(getattr(request.policy, "cargo_detour_fixed_vnd_per_km", 0) or 0)
    detour_rate = float(getattr(request.policy, "cargo_detour_value_rate_per_km", 0.0) or 0.0)
    for order_id, pickup in pickup_by_order.items():
        delivery = delivery_by_order.get(order_id)
        order = order_by_id.get(order_id)
        if delivery is None or order is None:
            continue
        order_weight_kg = sum(item.weight_kg for item in order.items)
        onboard_seconds = max(
            0, delivery.arrival_time_sec - pickup.departure_time_sec
        )
        cargo_time_kg_seconds += order_weight_kg * onboard_seconds
        if (detour_fixed > 0 or detour_rate > 0.0) and order_id in delivery_dist_by_order:
            onboard_km = max(
                0.0,
                (delivery_dist_by_order[order_id] - pickup_dist_by_order.get(order_id, 0.0))
                / 1000.0,
            )
            p_node = pickup_node_by_order.get(order_id)
            d_node = delivery_node_by_order.get(order_id)
            direct_km = (
                float(order.direct_distance_km)
                if getattr(order, "direct_distance_km", None) and float(order.direct_distance_km) > 0
                else (
                    distances[p_node][d_node] / 1000.0
                    if p_node is not None and d_node is not None
                    else 0.0
                )
            )
            detour_holding_cost += compute_order_detour_holding_cost_vnd(
                onboard_km=onboard_km,
                direct_km=direct_km,
                order_value_vnd=float(getattr(order, "order_value_vnd", 0) or 0),
                fixed_vnd_per_km=detour_fixed,
                value_rate_per_km=detour_rate,
            )

    fuel_price = request.policy.fuel_price_per_liter_vnd
    base_fuel_cost = round(base_fuel_liters * fuel_price)
    load_fuel_surcharge = round(load_fuel_surcharge_liters * fuel_price)
    cargo_time_ton_hours = cargo_time_kg_seconds / (1000 * 3600)
    cargo_holding_cost = detour_holding_cost
    return (
        base_fuel_cost,
        load_fuel_surcharge,
        cargo_holding_cost,
        round(cargo_distance_kg_m / 1_000_000, 3),
        round(cargo_time_ton_hours, 3),
    )


def build_route_cost_breakdown(
    request: FleetOptimizationRequest,
    nodes: List[dict],
    order_by_id: Dict[str, OrderPair],
    vehicle: FleetVehicle,
    driver: DriverOption,
    stops: List[ScheduledStop],
    distance_km: float,
    duration_minutes: float,
    *,
    start_node_index: Optional[int] = None,
    return_to_depot: bool = True,
    end_node_index: Optional[int] = None,
    rest_breaks: Sequence = (),
    step_balances: Sequence = (),
    weight_balance_penalty_vnd: Optional[int] = None,
    node_lookup: Optional[Tuple[Dict[str, int], Dict[str, int], int]] = None,
) -> RouteCostBreakdown:
    node_lookup = node_lookup or _resolve_node_lookup_context(
        request, nodes, vehicle
    )
    node_index_by_id, pickup_index_by_order, vehicle_index = node_lookup
    if not return_to_depot:
        resolved_end_node: Optional[int] = None
    elif end_node_index is not None:
        resolved_end_node = end_node_index
    else:
        resolved_end_node = resolve_vehicle_end_node_index(
            request.vehicles, request.orders, vehicle_index, vehicle
        )
    (
        base_fuel_cost,
        load_fuel_surcharge,
        cargo_holding_cost,
        cargo_distance_ton_km,
        cargo_time_ton_hours,
    ) = calculate_route_economic_metrics(
        request, nodes, order_by_id, vehicle, stops,
        start_node_index=start_node_index,
        return_to_depot=return_to_depot,
        end_node_index=resolved_end_node,
        node_lookup=node_lookup,
    )
    _, fixed_salary_allocation, trip_pay = calculate_driver_cost(
        request, driver, duration_minutes, distance_km
    )
    late_delivery_penalty = sum(
        calculate_late_delivery_penalty(
            order_by_id[stop.allocation_id or stop.order_id],
            stop.arrival_time_sec,
            request.policy,
        )
        for stop in stops
        if stop.stop_type == "DELIVERY"
        and (stop.allocation_id or stop.order_id) in order_by_id
    )
    toll_cost_vnd = calculate_route_toll_vnd(
        getattr(request, "toll_matrix_vnd", None),
        vehicle_index,
        vehicle,
        stops,
        lambda s: _resolve_stop_node_index(s, pickup_index_by_order, node_index_by_id),
        start_node_index=start_node_index,
        end_node_index=resolved_end_node,
    )
    overnight_allowance_vnd = calculate_route_overnight_allowance_vnd(
        rest_breaks, getattr(request.policy, "driving_rest_policy", None)
    )
    resolved_balance_penalty = (
        calculate_route_weight_balance_penalty_vnd(
            step_balances,
            request.policy,
            getattr(request, "demo_stacking", None),
        )
        if weight_balance_penalty_vnd is None
        else int(weight_balance_penalty_vnd)
    )
    fuel_cost = base_fuel_cost + load_fuel_surcharge
    total_cost = (
        fuel_cost
        + vehicle.fixed_operating_cost_vnd
        + fixed_salary_allocation
        + trip_pay
        + cargo_holding_cost
        + late_delivery_penalty
        + toll_cost_vnd
        + overnight_allowance_vnd
        + resolved_balance_penalty
    )
    return RouteCostBreakdown(
        base_fuel_cost_vnd=base_fuel_cost,
        load_fuel_surcharge_vnd=load_fuel_surcharge,
        fuel_cost_vnd=fuel_cost,
        cargo_holding_cost_vnd=cargo_holding_cost,
        late_delivery_penalty_vnd=late_delivery_penalty,
        cargo_distance_ton_km=cargo_distance_ton_km,
        cargo_time_ton_hours=cargo_time_ton_hours,
        vehicle_fixed_cost_vnd=vehicle.fixed_operating_cost_vnd,
        driver_fixed_salary_allocation_vnd=fixed_salary_allocation,
        driver_trip_pay_vnd=trip_pay,
        toll_cost_vnd=toll_cost_vnd,
        overnight_allowance_vnd=overnight_allowance_vnd,
        weight_balance_penalty_vnd=resolved_balance_penalty,
        total_cost_vnd=total_cost,
    )
