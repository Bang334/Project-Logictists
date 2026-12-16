"""Stop-level search must preserve manifests and hard pickup/delivery constraints."""
import time
from dataclasses import replace
import pytest

from app.hybrid_alns.models import CargoItem, CostPolicy, DriverOption, FleetVehicle, LocationPoint, OrderPair
from app.hybrid_alns.solver import HybridALNSSolver


def make_solver(positions=None, post_audit_reserve_sec=0):
    positions = positions if positions is not None else [0, 1, 2, 7, 8, 3, 4]
    locations = [LocationPoint(id=f"n{i}", name=f"Node {i}", latitude=10, longitude=106) for i in range(len(positions))]
    vehicle = FleetVehicle(id="vehicle", plate_number="test", depot=locations[0],
        length_cm=400, width_cm=200, height_cm=200, payload_limit_kg=1000,
        fuel_consumption_liters_per_100_km=10, fixed_operating_cost_vnd=0)
    orders = [OrderPair(id=f"o{i}", order_number=f"o{i}",
        pickup_location=locations[2*i+1], delivery_location=locations[2*i+2],
        pickup_window_end_sec=10000, delivery_window_end_sec=10000,
        service_time_sec=0,
        items=[CargoItem(id=f"c{i}", order_id=f"o{i}", length_cm=20,
            width_cm=20, height_cm=20, weight_kg=10)]) for i in range(len(positions)//2)]
    matrix = [[abs(x-y)*1000 for y in positions] for x in positions]
    solver = HybridALNSSolver([vehicle], [DriverOption(id="d", full_name="test",
        fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=0)], orders,
        CostPolicy(fuel_price_per_liter_vnd=20000, monthly_working_minutes=10000,
            cargo_detour_fixed_vnd_per_km=0, cargo_detour_value_rate_per_km=0.0), matrix,
        [[value/10 for value in row] for row in matrix],
        {location.id: i for i, location in enumerate(locations)},
        post_audit_reserve_sec=post_audit_reserve_sec)
    stops = [stop for order in orders for stop in solver._make_stops(order)]
    return solver, stops


@pytest.mark.parametrize("reserve", [-1, 3])
def test_post_audit_reservation_cannot_exceed_the_solver_budget(reserve):
    with pytest.raises(ValueError, match="post_audit_reserve_sec"):
        make_solver(post_audit_reserve_sec=reserve)


def test_alns_repair_can_use_the_remaining_search_budget(monkeypatch):
    solver, _ = make_solver()
    solver.time_limit_sec = 60.0
    solver.max_iterations = 1
    original_repair = solver._repair
    repair_budgets = []

    def record_repair(routes, pool, operator, deadline):
        repair_budgets.append(deadline - time.perf_counter())
        return original_repair(routes, pool, operator, deadline)

    monkeypatch.setattr(solver, "_repair", record_repair)
    result = solver.solve()

    assert repair_budgets
    assert all(0 < budget <= 60.0 for budget in repair_budgets)
    assert any(budget > 8.0 for budget in repair_budgets)
    assert result.solution_audited
    assert not result.unassigned_orders


def test_order_compatibility_cache_respects_vehicle_allowlist(monkeypatch):
    from app.hybrid_alns import solver as solver_module

    solver, _ = make_solver()
    order = solver.orders[0]
    allowed_vehicle = solver.vehicles[0]
    other_vehicle = replace(allowed_vehicle, id="other-vehicle")
    order.allowed_source_vehicle_ids = [allowed_vehicle.id]
    original = solver_module.is_order_compatible_with_vehicle_and_warehouses
    checks = []

    def track_compatibility(order, vehicle):
        checks.append(vehicle.id)
        return original(order, vehicle)

    monkeypatch.setattr(
        solver_module, "is_order_compatible_with_vehicle_and_warehouses", track_compatibility
    )
    for _ in range(2):
        assert solver._order_vehicle_compatible(order, allowed_vehicle)
        assert not solver._order_vehicle_compatible(order, other_vehicle)
    assert checks == [allowed_vehicle.id, other_vehicle.id]


@pytest.mark.parametrize("return_to_depot", [False, True])
def test_insertion_prefix_matches_full_schedule_with_jit_and_breaks(monkeypatch, return_to_depot):
    from app import interprovincial
    from app.hybrid_alns.route_evaluator import schedule_and_evaluate_route
    from app.models import DrivingRestPolicy

    solver, stops = make_solver()
    solver.vehicles[0].return_to_depot = return_to_depot
    solver.orders[0].pickup_window_start_sec = 500
    solver.orders[1].service_time_sec = 45
    solver.policy.driving_rest_policy = DrivingRestPolicy(
        max_continuous_driving_sec=300, short_rest_duration_sec=60,
        max_daily_driving_sec=900, daily_rest_duration_sec=350,
        overnight_allowance_vnd=100000,
    )
    original_leg = interprovincial.simulate_driving_leg
    calls = []

    def count_leg(*args):
        calls.append(args[-1])
        return original_leg(*args)

    monkeypatch.setattr(interprovincial, "simulate_driving_leg", count_leg)
    timeline = interprovincial.InsertionTimeline()
    base = stops[:-2]
    pickup, delivery = stops[-2:]
    full_calls = incremental_calls = 0
    for p, d in solver._candidate_positions(len(base)):
        candidate = base[:p] + [pickup] + base[p:d-1] + [delivery] + base[d-1:]
        calls.clear()
        full = schedule_and_evaluate_route(
            solver.vehicles[0], solver.drivers[0], candidate, solver.order_by_id,
            solver.cargo_by_id, solver.policy, solver.distance_matrix, solver.duration_matrix,
            solver.node_id_to_index, use_fast_packing=False,
        )
        full_calls += len(calls)
        calls.clear()
        quick = solver._evaluate_route_without_packing(0, candidate, insertion_timeline=timeline)
        incremental_calls += len(calls)
        assert full.feasible and full.driving_intervals
        assert quick == full
        assert solver._evaluate_route_without_packing(0, candidate) == full
    assert 0 < incremental_calls < full_calls
    assert all(stop.arrival_time_sec == 0 for stop in stops)


def test_failed_suffix_does_not_change_the_next_insertion():
    from app.interprovincial import InsertionTimeline

    solver, stops = make_solver()
    solver.orders[2].delivery_window_end_sec = 500
    timeline = InsertionTimeline()
    common = [stops[0], stops[1], stops[4]]
    late = common + [stops[2], stops[3], stops[5]]
    on_time = common + [stops[5], stops[2], stops[3]]
    assert not solver._evaluate_route_without_packing(0, late, insertion_timeline=timeline).feasible
    quick = solver._evaluate_route_without_packing(0, on_time, insertion_timeline=timeline)
    assert quick.feasible
    assert quick == solver._evaluate_route(0, on_time)


def test_insertion_cost_bound_skips_packing_and_preserves_ties(monkeypatch):
    solver, _ = make_solver()
    probes = []
    evaluate = solver._evaluate_route

    def record(*args, **kwargs):
        probes.append(args[0])
        return evaluate(*args, **kwargs)

    monkeypatch.setattr(solver, "_evaluate_route", record)
    args = ("o0", [[]], [0], time.perf_counter() + 3, 1)
    best, = solver._insertions_on_vehicles(*args)
    probes.clear()
    assert solver._insertions_on_vehicles(*args, max_delta=best.delta_cost - 1) == []
    assert not probes
    assert solver._insertions_on_vehicles(*args, max_delta=best.delta_cost) == [best]
    assert probes == [0]


def test_stop_relocation_improves_real_cost_and_keeps_every_package():
    solver, stops = make_solver()
    original = solver._route_key(stops)
    before = solver._candidate_key([stops], [])
    result = solver._first_improving_stop_relocation([stops], [], time.perf_counter()+1)
    assert result is not None
    _, routes, unassigned = result
    assert not unassigned
    assert solver._candidate_key(routes, []) < before
    assert sorted(solver._route_key(routes[0])) == sorted(original)
    evaluation = solver._evaluate_route(0, routes[0])
    assert evaluation.feasible, evaluation.reason
    assert solver._route_key(stops) == original  # Input is an immutable incumbent.


def test_stop_relocation_cannot_accept_cheaper_delivery_before_pickup():
    solver, stops = make_solver()
    # On this one-order route every non-identity stop move reverses precedence.
    assert solver._first_improving_stop_relocation([[stops[0], stops[1]]], [], time.perf_counter()+1) is None


def test_expired_budget_does_not_modify_or_search_incumbent():
    solver, stops = make_solver()
    original = solver._route_key(stops)
    assert solver._first_improving_stop_relocation([stops], [], time.perf_counter()-1) is None
    assert solver._route_key(stops) == original


def test_small_probe_budget_can_improve_a_later_route(monkeypatch):
    import app.hybrid_alns.solver as module
    solver, stops = make_solver([0, 1, 2, 3, 4, 7, 8, 1, 2, 7, 8, 3, 4])
    solver.vehicles.append(replace(solver.vehicles[0], id="second"))
    solver.drivers.append(replace(solver.drivers[0], id="second-driver"))
    routes = [stops[:6], stops[6:]]
    before = solver._candidate_key(routes, [])
    clock = [0.0]
    original = solver._evaluate_route_without_packing
    def one_probe(index, route):
        result = original(index, route)
        clock[0] = 2.0
        return result
    monkeypatch.setattr(module.time, "perf_counter", lambda: clock[0])
    monkeypatch.setattr(solver, "_evaluate_route_without_packing", one_probe)
    result = solver._first_improving_stop_relocation(routes, [], deadline=1.0)
    assert result is not None
    assert solver._candidate_key(result[1], result[2]) < before
    assert sorted(solver._route_key(result[1][1])) == sorted(solver._route_key(routes[1]))


@pytest.mark.parametrize("salary,detour_fixed", [(0, 0), (12000000, 500)])
def test_pre_audit_ranking_matches_production_cost_and_objective(salary, detour_fixed):
    from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
    from app.planning_objective import plan_lexicographic_key
    from test_benchmark_contract import comparison_request

    request = comparison_request()
    request.drivers[0].fixed_salary_monthly_vnd = salary
    request.policy.cargo_detour_fixed_vnd_per_km = detour_fixed
    engine = PackingAwareHybridALNSOptimizer(request, time_budget_seconds=1)
    routes, missing = engine._repair_greedy_insert([[]], [o.id for o in engine.orders],
        start_time=time.perf_counter(), randomize=False)
    assert not missing
    key = engine._rank_candidate_for_audit(routes, missing)
    audited = engine._build_final_response(routes, missing, include_benchmarks=False)
    assert not audited.unassigned_orders
    assert all(route.spatial_validation.is_valid for route in audited.routes)
    assert key == (0, *plan_lexicographic_key(audited))
