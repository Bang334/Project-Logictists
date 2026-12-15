"""Regression tests for VND amounts shown during single-pass optimization."""

from app.convergence import ConvergenceMonitor, resolve_convergence_policy, snapshot_progress_from_batch
from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from app.ils_engine import PackingAwareILSOptimizer
from app.models import ConvergenceProgress, ScheduledStop
from test_benchmark_contract import comparison_request


def make_monitor():
    return ConvergenceMonitor(resolve_convergence_policy(
        order_count=183, item_count=984, physical_vehicle_count=30,
        stop_mode="CONVERGENCE", requested_max_time_seconds=3600,
    ))


def test_final_cost_follows_refined_winner_and_resets_for_different_coverage():
    from app.main import _published_fleet_batch
    from app.models import FleetOptimizationBatchResponse, FleetOptimizationCandidate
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


def test_construction_and_ils_exclude_search_penalties_from_display(monkeypatch):
    from app import alns_engine

    req = comparison_request()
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
        assert key[2] - events[-1]["est_cost_vnd"] == 630_000_000
        assert key == engine(req, should_split_orders=False)._candidate_key(routes, [])
    assert [ev["phase"] for ev in events] == ["P1_CONSTRUCT", "ILS"]
    assert events[0]["est_cost_vnd"] == events[1]["est_cost_vnd"] > 0
