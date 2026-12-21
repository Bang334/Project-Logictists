"""Crew work estimates for automatic rolling dispatch, matching selectByCrewWork in the API."""

from __future__ import annotations

from dataclasses import dataclass, field
from math import ceil, floor, isfinite
from typing import Sequence

from .interprovincial import _haversine_km, is_order_compatible_with_vehicle_and_warehouses
from .models import CostPolicy, FleetVehicle, LocationPoint, OrderPair
from .request_preprocessor import volume_cm3
from .rolling_candidate_selector import AGE_PRIORITY_BUCKET_SEC, DEFAULT_HUB_RADIUS_SEC

Point = tuple[float, float]


def _key(point: LocationPoint) -> Point:
    return round(point.latitude, 6), round(point.longitude, 6)


@dataclass
class _Leg:
    origin: Point
    destination: Point
    kg: float
    volume: float
    empty_return: bool = False


@dataclass
class CrewBudget:
    node: int
    vehicle: FleetVehicle
    seconds: float
    overnight: bool
    end_node: int | None
    shift_seconds: float = field(init=False)
    handling_left: float = field(init=False)
    legs: list[_Leg] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.handling_left = self.seconds
        self.shift_seconds = self.seconds


def _urgent(order: OrderPair, direct: float, next_start: int, policy: CostPolicy) -> bool:
    if order.pickup_window_end_sec < next_start or order.delivery_window_end_sec < next_start + direct:
        return True
    if policy.late_delivery_penalty_mode == 'NONE' or policy.late_delivery_penalty_value <= 0:
        return False
    a, b = order.pickup_location, order.delivery_location
    # Only the SLA grace estimate uses geographic distance. Route times come from the road matrix.
    grace = floor(_haversine_km(a.latitude, a.longitude, b.latitude, b.longitude) * 300 + 0.5)
    return next_start + direct > order.ordered_at_sec + policy.delivery_grace_days * 86400 + grace


def select_by_crew_work(
    waiting: Sequence[OrderPair], required: set[str], crews: list[CrewBudget],
    durations: Sequence[Sequence[float]], indexes: dict[str, int], policy: CostPolicy,
    next_start: int, order_cap: int, package_cap: int,
) -> list[OrderPair]:
    """Spend each crew's budget once per lane. ALNS still validates routes, splits and packing."""
    if not crews:
        return []
    groups: dict[str, list[OrderPair]] = {}
    for order in waiting:
        groups.setdefault(order.source_order_id or order.id, []).append(order)
    max_kg = max(c.vehicle.payload_limit_kg for c in crews)
    max_volume = max(volume_cm3(c.vehicle) for c in crews)
    ranked = []
    for parts in groups.values():
        kg = sum(o.total_weight_kg for o in parts)
        volume = sum(volume_cm3(item) for o in parts for item in o.items)
        split = kg > max_kg or volume > max_volume
        mandatory = any(o.id in required for o in parts)
        urgent = any(_urgent(o, durations[indexes[o.id]][indexes[o.id] + 1], next_start, policy)
                     and any(is_order_compatible_with_vehicle_and_warehouses(o, c.vehicle) for c in crews)
                     for o in parts)
        age = parts[0].ordered_at_sec // AGE_PRIORITY_BUCKET_SEC
        ranked.append(((not mandatory, not urgent, age, not split), parts, kg, volume))

    accepted: set[str] = set()
    for priority, parts, kg, volume in sorted(ranked, key=lambda entry: entry[0]):
        if len(accepted) >= order_cap:
            break
        count = sum(len(o.items) for o in parts)
        if count > package_cap:
            continue
        handling = max(60, sum(o.service_seconds('PICKUP') + o.service_seconds('DELIVERY') for o in parts))
        pickup = indexes[parts[0].id]
        direct = durations[pickup][pickup + 1]
        origin, dest = _key(parts[0].pickup_location), _key(parts[0].delivery_location)
        choices = []
        for crew in crews:
            v = crew.vehicle
            if not all(is_order_compatible_with_vehicle_and_warehouses(o, v) for o in parts):
                continue
            approach = durations[crew.node][pickup]
            back = 0 if crew.end_node is None else durations[pickup + 1][crew.end_node]
            if not all(isfinite(t) and t >= 0 for t in (direct, approach, back)):
                continue
            capacity = volume_cm3(v)
            loads = max(1, ceil(kg / v.payload_limit_kg), ceil(volume / capacity))
            fits = [leg for leg in crew.legs if leg.origin == origin
                    and leg.kg + kg <= v.payload_limit_kg and leg.volume + volume <= capacity]
            shared = next((leg for leg in fits if leg.destination == dest), None)
            detour = 0.0
            if shared is None:
                empty = next((leg for leg in fits if leg.empty_return), None)
                if empty is not None:
                    extra = direct + back - durations[pickup][crew.node]
                    if isfinite(extra) and extra <= DEFAULT_HUB_RADIUS_SEC:
                        shared, detour = empty, max(0, extra)
            cost = handling + (detour if shared else (approach + direct + back) * loads)
            choices.append((crew, shared, cost, approach, loads))

        nearest = min((c[3] for c in choices), default=float('inf'))
        feasible = []
        for crew, shared, cost, approach, loads in choices:
            if crew.handling_left < handling:
                continue
            if shared is None and approach > nearest + DEFAULT_HUB_RADIUS_SEC:
                continue
            # Only a single long lane may extend past the shift. Multiple short
            # round trips (or multiple loads) cannot borrow tomorrow's capacity.
            long_lane = cost > crew.shift_seconds and loads == 1 and not shared
            if crew.seconds >= cost or (crew.overnight and (
                shared or (long_lane and crew.seconds >= approach + handling)
            )):
                feasible.append((crew, shared, cost, loads))
        if feasible:
            crew, shared, cost, loads = min(feasible, key=lambda c: (c[1] is None, c[2], -c[0].seconds))
            crew.seconds -= cost
            crew.handling_left -= handling
            if shared:
                shared.empty_return = False
                shared.destination = dest
                shared.kg += kg
                shared.volume += volume
            elif loads == 1:
                crew.legs.append(_Leg(origin, dest, kg, volume))
                depot = _key(crew.vehicle.depot)
                if crew.vehicle.return_to_depot and crew.vehicle.end_depot is None and dest != depot:
                    crew.legs.append(_Leg(dest, depot, 0, 0, True))
        elif priority[0] and priority[1]:
            continue
        accepted.add(parts[0].source_order_id or parts[0].id)
        package_cap -= count
    # Ranking decides membership only. Keep solver input order stable, as in the API.
    return [order for order in waiting if (order.source_order_id or order.id) in accepted]
