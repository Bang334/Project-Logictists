import time

from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from app.models import FleetOptimizationResponse, OptimizedRoute, PlanningObjectiveBreakdown
from app.models import RouteTimelineSegment
from app.rolling_capacity import departure_work, free_shifts, preferred_index
from test_benchmark_contract import comparison_request


def roster():
    r = comparison_request()
    r.rolling_next_dispatch_sec = 115200
    r.calendar_work_minutes_by_day = {0: 480, 1: 480, 2: 480}
    r.rolling_benchmark_drivers = [
        r.drivers[0].model_copy(update=dict(
            id=f"d{i}-{day}", source_driver_id=f"d{i}", service_day_index=day,
            fixed_salary_monthly_vnd=10560000))
        for day in range(3) for i in range(3)]
    r.rolling_benchmark_vehicles = [
        r.vehicles[0].model_copy(update=dict(
            id=f"v{i}-{day}", source_vehicle_id=f"v{i}", service_day_index=day,
            available_start_sec=28800+86400*day, available_end_sec=259200))
        for day in range(3) for i in range(3)]
    r.drivers = r.rolling_benchmark_drivers[:3]
    r.vehicles = r.rolling_benchmark_vehicles[:3]
    return r


def segment(kind, start, end):
    return RouteTimelineSegment(type=kind, leg_after_sequence=0, stop_sequence=1,
                                start_time_sec=start, end_time_sec=end)


def plan(end, work_hours, premium=0, span=3, other=230000, deliveries=1):
    routes = [OptimizedRoute.model_construct(
        route_id=f"v{i}-0", vehicle_id=f"v{i}", driver_id=f"d{i}",
        start_time_sec=28800, end_time_sec=t, stops=[],
        timeline=[segment("SERVICE", 28800, 28800 + work_hours * 3600)])
        for i, t in enumerate([end, other])]
    return FleetOptimizationResponse(job_id="test", status="SUCCESS", routes=routes,
        planning_objective=PlanningObjectiveBreakdown(
            selection_score_vnd=10000000+premium, planning_span_days=span,
            departure_day_deliveries=deliveries))


def test_premium_requires_more_deliveries_and_net_free_pairs_at_dispatch():
    r = roster()
    cheap = plan(150000, 1)
    assert len(free_shifts(r, cheap)[1]) == 1
    assert preferred_index(r, [cheap, plan(80000, 2, 480000)]) == 1
    assert preferred_index(r, [cheap, plan(80000, 2, 480001)]) == 0
    assert preferred_index(r, [cheap, plan(80000, 1, 1)]) == 0
    # At 08:00 both are occupied. Returning at 130000 frees the final 14000s.
    assert len(free_shifts(r, plan(130000, 2))[1]) == 1
    assert preferred_index(r, [cheap, plan(130000, 2, 233333)]) == 1
    assert preferred_index(r, [cheap, plan(130000, 2, 233334)]) == 0
    assert preferred_index(r, [cheap, plan(150000, 2, 1)]) == 0
    assert preferred_index(r, [cheap, plan(80000, 2, 480001, 2, 150000)]) == 0
    assert preferred_index(r, [cheap, plan(80000, 2, 450000), plan(80000, 3, 480001)]) == 1
    r.rolling_benchmark_vehicles[3].available_start_sec += 1
    assert preferred_index(r, [cheap, plan(80000, 2, 1)]) == 0
    r.rolling_benchmark_drivers = None
    assert preferred_index(r, [cheap, plan(80000, 2, 1)]) == 0


def test_split_long_route_to_use_idle_vehicle_today():
    request = comparison_request()
    request.rolling_next_dispatch_sec = 115200
    request.vehicles = [request.vehicles[0].model_copy(update={
        "id": f"v-{i}", "fixed_operating_cost_vnd": 0,
        "available_start_sec": 57600, "available_end_sec": 172800,
    }) for i in range(2)]
    request.drivers = [request.drivers[0].model_copy(update={"id": f"d-{i}"}) for i in range(2)]
    for order in request.orders:
        order.source_order_id = order.id
        order.split_group_id = None
        order.pickup_service_time_sec = 18000
    request.distance_matrix_meters = [[0]*6 for _ in range(6)]
    request.duration_matrix_seconds = [[0]*6 for _ in range(6)]
    engine = PackingAwareHybridALNSOptimizer(request, include_benchmarks=False)
    stops = []
    for order in engine.orders:
        ok, stops = engine._can_insert_order(0, stops, order, len(stops), len(stops)+1)
        assert ok
    scheduled = engine._schedule_stops(0, stops)
    assert scheduled and scheduled[0][-1].departure_time_sec > 86400
    after, changed, _ = engine._rebalance_fleet_span(
        [scheduled[0], []], time.perf_counter() + 2, departure_day_only=True,
    )
    assert changed
    assert [len(r) for r in after] == [2, 2]
    assert {r[0].order_id for r in after} == {o.id for o in engine.orders}
    assert all(r[-1].departure_time_sec < 86400 for r in after)

    baseline = engine._build_final_response([scheduled[0], []], [], include_benchmarks=False)
    assert baseline.status == "SUCCESS"
    alternatives = engine.departure_day_alternatives(baseline, time.perf_counter() + 3)
    assert len(alternatives) == 1
    assert len(alternatives[0].routes) == 2
    assert all(route.spatial_validation.is_valid for route in alternatives[0].routes)
    assert len(baseline.routes) == 1

    # A phase-2 allocation cannot be rebalanced against the original matrix.
    for stop in baseline.routes[0].stops:
        stop.allocation_id = f"{stop.order_id}::split:2"
    assert engine.departure_day_alternatives(baseline, time.perf_counter() + 3) == []


def test_weekly_exhaustion_rest_and_other_days_can_cancel_the_premium():
    from app.models import DrivingRestPolicy, UnassignedOrder

    r = roster()
    r.policy.driving_rest_policy = DrivingRestPolicy()
    cheap = plan(150000, 1)
    # With eight hours of rest the driver misses the first second of this shift.
    assert preferred_index(r, [cheap, plan(86401, 2, 479983)]) == 1
    assert preferred_index(r, [cheap, plan(86401, 2, 479984)]) == 0
    assert preferred_index(r, [cheap, plan(115200, 2, 1)]) == 0
    r.drivers[0].initial_weekly_driving_sec = 41 * 3600
    assert preferred_index(r, [cheap, plan(80000, 2, 1)]) == 0
    r.drivers[0].initial_weekly_driving_sec = 0
    pending = UnassignedOrder(order_id="x", order_number="x", reason_code="LIMIT", reason_message="limit")
    cheap.unassigned_orders = [pending]
    better = plan(80000, 2, 1)
    assert preferred_index(r, [cheap, better]) == 0
    better.unassigned_orders = [pending]
    assert preferred_index(r, [cheap, better]) == 1
    assert "_capacity_reference" not in better.model_dump()
    # The third driver is still occupied on day 3. Moving the second driver's
    # return from day 2 to day 3 offsets the first driver's freed day 2.
    cheap.unassigned_orders = []
    cheap.routes[1].end_time_sec = 150000
    cheap.routes.append(cheap.routes[0].model_copy(update={
        "route_id": "v2-0", "vehicle_id": "v2", "driver_id": "d2", "end_time_sec": 230000,
    }))
    other = plan(80000, 2, 1)
    other.routes.append(cheap.routes[2])
    assert preferred_index(r, [cheap, other]) == 0


def test_same_availability_tomorrow_but_gain_on_third_day():
    r = roster()
    cheap, better = plan(230400, 1), plan(160000, 2, 480000)
    assert free_shifts(r, cheap)[1] == free_shifts(r, better)[1]
    assert preferred_index(r, [cheap, better]) == 1
    assert preferred_index(r, [cheap, plan(160000, 2, 480001)]) == 0
    assert preferred_index(r, [cheap, plan(230400, 2, 1)]) == 0


def test_rejected_split_does_not_block_an_independent_idle_vehicle(monkeypatch):
    request = comparison_request()
    request.rolling_next_dispatch_sec = 115200
    request.vehicles = [request.vehicles[0].model_copy(update={
        "id": f"v-{i}", "plate_number": f"T{i}", "available_start_sec": 57600,
        "available_end_sec": 172800,
    }) for i in range(4)]
    request.drivers = [request.drivers[0].model_copy(update={"id": f"d-{i}"}) for i in range(4)]
    orders = []
    for i in range(4):
        order = request.orders[0].model_copy(deep=True)
        order.id = order.order_number = order.source_order_id = f"order-{i}"
        order.split_group_id = None
        order.pickup_service_time_sec = 18000
        order.pickup_location.id = f"pick-{i}"
        order.delivery_location.id = f"drop-{i}"
        order.items[0].id = f"item-{i}"
        order.items[0].order_id = order.id
        orders.append(order)
    request.orders = orders
    request.distance_matrix_meters = [[0]*12 for _ in range(12)]
    request.duration_matrix_seconds = [[0]*12 for _ in range(12)]
    engine = PackingAwareHybridALNSOptimizer(request, include_benchmarks=False)
    routes = [[], [], [], []]
    for i, order in enumerate(engine.orders):
        idx = i // 2
        pos = len(routes[idx])
        ok, routes[idx] = engine._can_insert_order(idx, routes[idx], order, pos, pos+1)
        assert ok
    for idx in (0, 1):
        routes[idx] = engine._schedule_stops(idx, routes[idx])[0]
    build = engine._build_final_response
    baseline = build(routes, [], include_benchmarks=False)
    assert baseline.status == "SUCCESS"
    rejected = set()

    def reject_first_split(trial, *args, **kwargs):
        if not rejected:
            rejected.update(i for i in (2, 3) if trial[i])
        if any(trial[i] for i in rejected):
            return baseline
        return build(trial, *args, **kwargs)

    monkeypatch.setattr(engine, "_build_final_response", reject_first_split)
    results = engine.departure_day_alternatives(baseline, time.perf_counter() + 4)
    assert len(rejected) == 1
    assert len(results) == 1 and len(results[0].routes) == 3
    assert {stop.order_id for rt in results[0].routes for stop in rt.stops} == {o.id for o in orders}
    assert all(rt.spatial_validation.is_valid for rt in results[0].routes)


def test_hours_outrank_delivery_count_and_exclude_wait_rest_and_next_day():
    r = roster()
    cheap = plan(150000, 1, deliveries=12)
    more_work = plan(80000, 3, 120000, deliveries=2)
    more_deliveries = plan(80000, 1, 10000, deliveries=25)
    assert preferred_index(r, [cheap, more_deliveries, more_work]) == 2
    assert preferred_index(r, [cheap, more_deliveries]) == 0
    more_work.routes[1].timeline = [
        segment("WAIT", 28800, 40000), segment("REST_DAILY", 40000, 68800),
        segment("SERVICE", 68800, 70000), segment("REST_CONTINUOUS", 70000, 72000),
        segment("WAIT", 72000, 80000), segment("DRIVE", 80000, 90000),
        segment("SERVICE", 90000, 91000),
    ]
    assert departure_work(more_work) == (10800 + 1200 + 6400, 2)
    more_work.routes[1].driver_id = None
    assert departure_work(more_work) is None
    assert preferred_index(r, [cheap, more_work]) == 0
