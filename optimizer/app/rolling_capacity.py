"""Value unused future shifts separately from the amount actually payable."""
from collections import Counter
from fractions import Fraction
from typing import Sequence

from .interprovincial import (
    calendar_week_origin, driver_week_totals, is_driver_compatible_with_vehicle,
    resolve_rest_policy_limits, route_week_totals,
)
from .models import FleetOptimizationRequest, FleetOptimizationResponse, RouteTimelineSegment
from .route_timeline import build_route_timeline


ShiftProfile = dict[int, dict[int, dict[str, int]]]


def work_seconds(timeline: Sequence[RouteTimelineSegment], start: int) -> int:
    return sum(
        max(0, min(part.end_time_sec, start + 86400) - max(part.start_time_sec, start))
        for part in timeline if part.type in ("DRIVE", "SERVICE")
    )


def departure_work(plan: FleetOptimizationResponse) -> tuple[int, int] | None:
    """Sum actual scheduled driving and handling before the first local midnight."""
    if not plan.routes:
        return None
    start = min(rt.service_day_index for rt in plan.routes) * 86400
    total = 0
    drivers = set()
    for route in plan.routes:
        if not route.driver_id:
            return None
        timeline = route.timeline or build_route_timeline(route)
        if timeline is None:
            return None
        seconds = work_seconds(timeline, start)
        if seconds:
            drivers.add(route.driver_id)
            total += seconds
    return total, len(drivers)


def _shift_profile(request: FleetOptimizationRequest, plan: FleetOptimizationResponse) -> ShiftProfile:
    """Maximum compatible pairs at dispatch, cheapest available drivers first."""
    drivers = request.rolling_benchmark_drivers or []
    vehicles = request.rolling_benchmark_vehicles or []
    obj = plan.planning_objective
    if not drivers or not vehicles or not obj or request.rolling_next_dispatch_sec is None:
        return {}
    driver_ids = {d.id: d.source_driver_id or d.id for d in [*drivers, *request.drivers]}
    vehicle_ids = {v.id: v.source_vehicle_id or v.id for v in [*vehicles, *request.vehicles]}
    policy = request.policy.driving_rest_policy
    rest, weekly = resolve_rest_policy_limits(policy)
    origin = calendar_week_origin(drivers)
    if policy and policy.enabled:
        rest = max(rest, policy.daily_rest_duration_sec)
        if policy.week_start_sec is not None:
            origin = policy.week_start_sec
    used = Counter(driver_week_totals(drivers, origin))
    busy_driver: Counter[str] = Counter()
    busy_vehicle: Counter[str] = Counter()
    for route in plan.routes:
        if not route.driver_id:
            return {}
        did = driver_ids.get(route.driver_id, route.driver_id)
        vid = vehicle_ids.get(route.route_id, vehicle_ids.get(route.vehicle_id, route.vehicle_id))
        if did not in driver_ids.values() or vid not in vehicle_ids.values():
            return {}
        busy_driver[did] = max(busy_driver[did], route.end_time_sec + rest)
        busy_vehicle[vid] = max(busy_vehicle[vid], route.end_time_sec)
        for week, seconds in route_week_totals(route, origin).items():
            used[did, week] += seconds

    result = {}
    first = request.rolling_next_dispatch_sec // 86400
    for day in range(first, obj.planning_span_days):
        minutes = request.calendar_work_minutes_by_day.get(day, 0)
        if minutes <= 0:
            continue
        start = request.rolling_next_dispatch_sec + (day - first) * 86400
        end = start + round(minutes * 60)
        if end <= start:
            continue
        fleet = [v for v in vehicles if v.service_day_index == day
                 and busy_vehicle[vehicle_ids[v.id]] < end
                 and v.available_start_sec <= start and v.available_end_sec >= end]
        edges: dict[str, list[str]] = {}
        wages = {}
        for driver in drivers:
            if driver.service_day_index != day:
                continue
            key = driver_ids[driver.id]
            if busy_driver[key] >= end or (driver.available_end_sec is not None and driver.available_end_sec < end):
                continue
            if weekly and used[key, (start-origin)//604800] + minutes * 60 > weekly:
                continue
            edges[key] = [vehicle_ids[v.id] for v in fleet if is_driver_compatible_with_vehicle(driver, v)]
            wages[key] = round(driver.fixed_salary_monthly_vnd * minutes / request.policy.monthly_working_minutes)
        matched: dict[str, str] = {}

        def assign(driver_id: str, seen: set[str]) -> bool:
            for vehicle in edges[driver_id]:
                if vehicle in seen or busy_vehicle[vehicle] > instant:
                    continue
                seen.add(vehicle)
                if vehicle not in matched or assign(matched[vehicle], seen):
                    matched[vehicle] = driver_id
                    return True
            return False

        # Evaluate only instants when a truck or driver actually becomes free.
        changes = {start, end}
        changes.update(t for k in edges if start < (t := busy_driver[k]) < end)
        changes.update(t for v in fleet if start < (t := busy_vehicle[vehicle_ids[v.id]]) < end)
        result[day] = {}
        order = sorted(edges, key=lambda k: (wages[k], k))
        for instant in sorted(changes):
            matched.clear()
            if instant < end:
                for driver_id in order:
                    if busy_driver[driver_id] <= instant:
                        assign(driver_id, set())
            result[day][instant] = {key: wages[key] for key in matched.values()}
    return result


def free_shifts(request: FleetOptimizationRequest, plan: FleetOptimizationResponse) -> dict[int, dict[str, int]]:
    return {day: timeline[min(timeline)] for day, timeline in _shift_profile(request, plan).items()}


def _capacity_budget(old: ShiftProfile, new: ShiftProfile) -> tuple[int, int]:
    """Price the net change in usable pair-seconds, once per common shift."""
    amount = Fraction()
    seconds = 0
    for day, timeline in new.items():
        previous = old[day]
        events = sorted(timeline.keys() | previous.keys())
        duration = events[-1] - events[0]
        before = previous[events[0]]
        after = timeline[events[0]]
        for start, end in zip(events, events[1:]):
            if start in previous:
                before = previous[start]
            if start in timeline:
                after = timeline[start]
            change = len(after) - len(before)
            seconds += change * (end - start)
            if change > 0:
                value = sum(sorted(after[k] for k in after.keys() - before.keys())[:change])
            elif change < 0:
                value = -sum(sorted((before[k] for k in before.keys() - after.keys()), reverse=True)[:-change])
            else:
                continue
            amount += Fraction(value * (end - start), duration)
    return seconds, amount.numerator // amount.denominator


def preferred_index(request: FleetOptimizationRequest, plans: list[FleetOptimizationResponse]) -> int:
    """Compare every premium against the same cheapest validated incumbent."""
    if len(plans) < 2 or request.rolling_next_dispatch_sec is None:
        return 0
    base = plans[0].planning_objective
    if not base:
        return 0
    pending = {order.order_id for order in plans[0].unassigned_orders}
    baseline = None
    winner = 0
    initial = departure_work(plans[0])
    if initial is None:
        return 0
    best = (*initial, -base.selection_score_vnd)
    reason = ""
    for index, plan in enumerate(plans[1:], 1):
        obj = plan.planning_objective
        if (not obj or {order.order_id for order in plan.unassigned_orders} != pending
                or obj.planning_span_days > base.planning_span_days):
            continue
        work = departure_work(plan)
        if work is None or work <= initial:
            continue
        if baseline is None:
            baseline = _shift_profile(request, plans[0])
        shifts = _shift_profile(request, plan)
        if not shifts or shifts.keys() != {day for day in baseline if day < obj.planning_span_days}:
            continue
        gain, budget = _capacity_budget(baseline, shifts)
        premium = obj.selection_score_vnd - base.selection_score_vnd
        rank = (*work, -obj.selection_score_vnd)
        if (premium <= 0 or (gain > 0 and premium <= budget)) and rank > best:
            winner, best = index, rank
            reason = (f"Ưu tiên ngày đầu: {work[1]} tài xế, thêm {(work[0]-initial[0]) // 60} phút làm việc, "
                      f"thêm {gain // 60} phút xe và tài xế rảnh các ngày sau, tăng {premium} đ trong giới hạn {budget} đ.")
    if winner:
        plans[winner]._capacity_reference = plans[0]
        plans[winner].diagnostics.append(reason)
    return winner
