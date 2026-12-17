"""Regression tests for VND amounts shown during single-pass optimization."""

from app.convergence import ConvergenceMonitor, resolve_convergence_policy, snapshot_progress_from_batch
from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from app.ils_engine import PackingAwareILSOptimizer
from app.models import ConvergenceProgress, PlanCostWithLateness, ScheduledStop
from test_benchmark_contract import comparison_request


def make_monitor():
    return ConvergenceMonitor(resolve_convergence_policy(
        order_count=183, item_count=984, physical_vehicle_count=30,
        stop_mode="CONVERGENCE", requested_max_time_seconds=3600,
    ))


def test_final_cost_follows_refined_winner_and_resets_for_different_coverage():
    from app.main import _published_fleet_batch
    from app.models import FleetOptimizationBatchResponse, FleetOptimizationCandidate, PlanningObjectiveBreakdown
    from test_multi_start import _mock_plan

    request = comparison_request()
    plan = _mock_plan(request.job_id, "SUCCESS", 125_160_992, [o.id for o in request.orders])
    candidate = FleetOptimizationCandidate(
        rank=1, search_strategy="refined", solver_objective=427_947_751, is_best_found=True, result=plan,
    )
    batch = FleetOptimizationBatchResponse(
        job_id=request.job_id, solver_run_count=1, candidates=[candidate],
        convergence_progress=ConvergenceProgress(
            served_count=2, best_operating_cost_vnd=127_411_279,
            initial_operating_cost_vnd=127_411_279, lowest_operating_cost_vnd=127_411_279,
        ),
    )
    final = _published_fleet_batch(request, batch).convergence_progress
    assert final.best_operating_cost_vnd == final.lowest_operating_cost_vnd == 125_160_992
    assert final.initial_operating_cost_vnd == 127_411_279
    assert final.best_score == 427_947_751
    batch.convergence_progress.served_count = 1
    batch.convergence_progress.lowest_operating_cost_vnd = 10
    final = _published_fleet_batch(request, batch).convergence_progress
    assert final.served_count == 2
    assert final.initial_operating_cost_vnd == final.lowest_operating_cost_vnd == 125_160_992

    plan_with_late = plan.model_copy(
        update={
            "planning_objective": PlanningObjectiveBreakdown(
                planning_span_days=2,
                operating_cost_vnd=125_160_992,
                driver_calendar_salary_vnd=0,
                driver_idle_salary_allocation_vnd=0,
                operational_late_penalty_vnd=400_000,
                selection_score_vnd=125_560_992,
            ),
        },
    )
    late_batch = FleetOptimizationBatchResponse(
        job_id=request.job_id, solver_run_count=1,
        candidates=[FleetOptimizationCandidate(
            rank=1, search_strategy="refined", solver_objective=125_560_992,
            is_best_found=True, result=plan_with_late,
        )],
        convergence_progress=ConvergenceProgress(
            served_count=2, best_operating_cost_vnd=127_411_279,
            initial_operating_cost_vnd=127_411_279, lowest_operating_cost_vnd=127_411_279,
        ),
    )
    final_with_late = _published_fleet_batch(request, late_batch).convergence_progress
    assert final_with_late.best_score == 125_560_992
    assert final_with_late.best_operating_cost_vnd == final_with_late.lowest_operating_cost_vnd == 125_160_992
    assert final_with_late.best_cost_with_lateness.total_vnd == 125_560_992


def test_lateness_cost_stays_with_the_verified_incumbent():
    monitor = make_monitor()
    breakdown = PlanCostWithLateness(total_vnd=350, late_penalty_vnd=50, operational_late_penalty_vnd=50)
    monitor.observe_live_best(
        tier_key=(0, 0), score=450, operating_cost_vnd=300, served_count=183,
        cost_with_lateness=breakdown,
    )
    monitor.observe_live_best(tier_key=(0, 0), score=460, operating_cost_vnd=280, served_count=183)
    assert monitor.state.best_cost_with_lateness == breakdown
    monitor.observe_live_best(
        tier_key=(0, 0), score=400, operating_cost_vnd=290, served_count=183, verified=False,
    )
    assert monitor.state.best_cost_with_lateness == breakdown
    monitor.observe_live_best(tier_key=(0, 0), score=400, operating_cost_vnd=290, served_count=183)
    assert monitor.state.best_cost_with_lateness is None


def test_score_improvement_can_raise_leader_cost_without_losing_previous_low():
    monitor = make_monitor()
    for score, cost in [(905_515_575, 268_483_525), (900_963_787, 262_384_491),
                        (896_327_302, 262_412_333)]:
        monitor.observe_live_best(tier_key=(0, 0, 0), score=score, operating_cost_vnd=cost,
                                  served_count=183, active_routes=19)
    progress = ConvergenceProgress.model_validate(monitor.state.to_payload())
    assert progress.best_score == 896_327_302
    assert progress.best_operating_cost_vnd == 262_412_333
    assert progress.initial_operating_cost_vnd == 268_483_525
    assert progress.lowest_operating_cost_vnd == 262_384_491
    # A cheaper alternative with a worse objective must not take over the ranked leader.
    improved, significant = monitor.observe_live_best(
        tier_key=(0, 0, 0), score=910_000_000, operating_cost_vnd=260_000_000, served_count=183,
    )
    assert not improved and not significant
    assert monitor.state.lowest_operating_cost_vnd == 260_000_000
    assert monitor.state.best_operating_cost_vnd == 262_412_333


def test_minimum_respects_coverage_and_survives_phase_change():
    monitor = make_monitor()
    monitor.observe_live_best(tier_key=(0, 1, 0), score=100, operating_cost_vnd=50,
                              served_count=182, phase="P1_CONSTRUCT")
    monitor.observe_live_best(tier_key=(0, 0, 0), score=180, operating_cost_vnd=80,
                              served_count=183, phase="P1_CONSTRUCT")
    monitor.observe_live_best(tier_key=(0, 0, 0), score=160, operating_cost_vnd=75,
                              served_count=183, phase="ALNS")
    assert monitor.state.lowest_operating_cost_vnd == 75
    assert monitor.state.initial_operating_cost_vnd == 80
    monitor.record_operating_cost(182, 60, leader=True)
    assert monitor.state.lowest_operating_cost_vnd == 50
    assert monitor.state.initial_operating_cost_vnd == 50
    assert monitor.state.best_operating_cost_vnd == 60
    empty = snapshot_progress_from_batch(monitor=monitor, candidates=(), stop_reason="SAFETY_LIMIT")
    assert all(empty[k] is None for k in (
        "initial_operating_cost_vnd", "lowest_operating_cost_vnd", "best_operating_cost_vnd",
    ))


def test_missing_operating_cost_does_not_default_to_score_or_zero():
    monitor = make_monitor()
    monitor.observe_live_best(tier_key=(0, 0), score=998_000, served_count=183)
    assert monitor.state.best_operating_cost_vnd is None
    assert monitor.state.lowest_operating_cost_vnd is None
    monitor.observe_live_best(tier_key=(0, 0), score=900_000, served_count=183, operating_cost_vnd=0)
    assert monitor.state.lowest_operating_cost_vnd == 0


def test_construction_and_ils_include_late_penalties_in_display(monkeypatch):
    from app import alns_engine

    req = comparison_request()
    req.policy.late_delivery_penalty_mode = "NONE"
    req.policy.late_delivery_penalty_value = 0
    routes = [[ScheduledStop(
        sequence=idx + 1, location_id=point.id, location_name=point.name,
        latitude=point.latitude, longitude=point.longitude, order_id=order.id,
        stop_type=kind, arrival_time_sec=100 * idx, departure_time_sec=100 * idx + 10,
    ) for idx, (order, kind, point) in enumerate(
        (order, kind, point) for order in req.orders for kind, point in (
            ("PICKUP", order.pickup_location), ("DELIVERY", order.delivery_location)
        )
    )]]
    monkeypatch.setattr(alns_engine, "operational_late_penalty_for_stops", lambda *a, **kw: 630_000_000)
    events = []
    for engine in (PackingAwareHybridALNSOptimizer, PackingAwareILSOptimizer):
        opt = engine(req, should_split_orders=False, progress_callback=events.append)
        key = opt._candidate_key(routes, [])
        assert events[-1]["est_sel_score"] == key[2]
        assert events[-1]["est_cost_vnd"] == key[2]
        assert events[-1]["est_cost_vnd"] > 630_000_000
        assert key == engine(req, should_split_orders=False)._candidate_key(routes, [])
    assert [ev["phase"] for ev in events] == ["P1_CONSTRUCT", "ILS"]
    assert events[0]["est_cost_vnd"] == events[1]["est_cost_vnd"] > 0


def test_hybrid_solver_live_candidate_includes_200k_late_penalty():
    from app.hybrid_alns.models import (
        CargoItem as HybridCargo,
        CostPolicy as HybridPolicy,
        DriverOption as HybridDriver,
        FleetVehicle as HybridVehicle,
        LocationPoint as HybridPoint,
        OrderPair as HybridOrder,
    )
    from app.hybrid_alns.solver import HybridALNSSolver

    depot = HybridPoint(id="depot", name="Kho", latitude=10.0, longitude=106.0)
    p1 = HybridPoint(id="p1", name="P1", latitude=10.05, longitude=106.05)
    d1 = HybridPoint(id="d1", name="D1", latitude=10.10, longitude=106.10)
    vehicle = HybridVehicle(
        id="v1", plate_number="51C-001", length_cm=400, width_cm=200, height_cm=200,
        payload_limit_kg=2000, depot=depot, available_start_sec=0, available_end_sec=10 * 86_400,
        fuel_consumption_liters_per_100_km=10.0, fixed_operating_cost_vnd=100_000,
    )
    driver = HybridDriver(
        id="drv1", full_name="Tai xe 1", fixed_salary_monthly_vnd=0,
        trip_base_pay_vnd=50_000, per_km_pay_vnd=1_000,
    )
    order = HybridOrder(
        id="ord1", order_number="ORD-1", pickup_location=p1, delivery_location=d1,
        items=[HybridCargo(id="i1", order_id="ord1", length_cm=50, width_cm=50, height_cm=50, weight_kg=50)],
        service_time_sec=0, ordered_at_sec=-4 * 86_400, direct_distance_km=0.0,
        pickup_window_start_sec=0, pickup_window_end_sec=10 * 86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=10 * 86_400,
    )
    order2 = HybridOrder(
        id="other-unassigned", order_number="ORD-2", pickup_location=p1, delivery_location=d1,
        items=[HybridCargo(id="i2", order_id="other-unassigned", length_cm=50, width_cm=50, height_cm=50, weight_kg=50)],
        service_time_sec=0, ordered_at_sec=0, direct_distance_km=0.0,
        pickup_window_start_sec=0, pickup_window_end_sec=10 * 86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=10 * 86_400,
    )
    policy = HybridPolicy(
        delivery_grace_days=2, average_daily_distance_km=500.0,
        fuel_price_per_liter_vnd=20_000, monthly_working_minutes=10_560,
        unassigned_order_penalty_vnd=1_000_000_000,
        late_delivery_penalty_mode="NONE", late_delivery_penalty_value=0.0,
    )
    events = []
    solver = HybridALNSSolver(
        vehicles=[vehicle], drivers=[driver], orders=[order, order2], policy=policy,
        distance_matrix=[[0.0] * 5 for _ in range(5)],
        duration_matrix=[[0.0] * 5 for _ in range(5)],
        node_id_to_index={"depot": 0, "p1": 1, "d1": 2},
        time_limit_sec=2.0, is_rolling=True, progress_callback=events.append,
    )
    assert solver._op_late_daily_weight_vnd == 200_000
    p_stop, d_stop = solver._make_stops(order)
    ev_route = solver._evaluate_route(0, [p_stop, d_stop])
    assert ev_route.feasible and ev_route.cost is not None
    solver._candidate_key([ev_route.stops], [order2.id])
    assert len(events) == 1
    ev = events[0]
    assert ev["est_cost_vnd"] is not None
    # Ordered 4 days ago, grace 2 days -> 2 days late at arrival_time_sec=0 => 400_000 VND late penalty,
    # plus 150_000 base route cost (100_000 fixed + 50_000 trip), without unassigned sentinel.
    assert ev["est_cost_vnd"] == 550_000
    assert ev["est_sel_score"] - ev["est_cost_vnd"] == policy.unassigned_order_penalty_vnd
