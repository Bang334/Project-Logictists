from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import demo as demo_module
from app import main as main_module
from app import schedule_demo
from app.convergence import (
    ConvergenceMonitor,
    resolve_convergence_policy,
)
from app.models import FleetOptimizationBatchResponse, FleetOptimizationCandidate
from app.routing_solver import FleetRoutingSolver
from test_benchmark_contract import comparison_request


def test_convergence_monitor_waits_for_verified_solution_and_tracks_restarts():
    now = 0.0

    def clock() -> float:
        return now

    policy = resolve_convergence_policy(
        order_count=2,
        item_count=2,
        physical_vehicle_count=1,
        requested_min_cycles=2,
        requested_patience=2,
        requested_max_restarts=1,
        requested_min_delta=0.001,
    )
    monitor = ConvergenceMonitor(policy, clock=clock, started_at=0.0)

    # Unverified cycles must not advance stagnation or allow convergence stop.
    now = 1.0
    d0 = monitor.observe_cycle(has_verified_solution=False)
    assert d0.action == "CONTINUE"
    assert not monitor.state.has_verified_solution
    assert monitor.state.stagnant_cycles == 0

    # First verified solution resets stagnation and sets milestone.
    now = 2.0
    d1 = monitor.observe_cycle(
        has_verified_solution=True,
        tier_key=(0, 0),
        score=1_000_000,
        operating_cost_vnd=900_000,
        served_count=2,
        candidate_count=1,
    )
    assert d1.action == "CONTINUE"
    assert d1.improved_best and d1.significant_improvement
    assert monitor.state.has_verified_solution
    assert monitor.state.best_score == 1_000_000
    assert monitor.state.best_operating_cost_vnd == 900_000

    # Tiny improvement (<0.1%): updates best_score, but counts toward stagnation.
    now = 3.0
    d2 = monitor.observe_cycle(
        has_verified_solution=True,
        tier_key=(0, 0),
        score=999_800,
        operating_cost_vnd=899_800,
        served_count=2,
        candidate_count=1,
    )
    assert d2.improved_best and not d2.significant_improvement
    assert monitor.state.best_score == 999_800
    assert monitor.state.stagnant_cycles == 1

    # Next non-significant cycle hits patience -> triggers diversification restart #1.
    now = 4.0
    d3 = monitor.observe_cycle(
        has_verified_solution=True,
        tier_key=(0, 0),
        score=999_800,
        operating_cost_vnd=899_800,
        served_count=2,
    )
    assert d3.action == "RESTART"
    assert monitor.state.restart_count == 1
    assert monitor.state.stagnant_cycles == 0

    # Better discrete tier_key (e.g. rolling unassigned 1 -> 0) resets stagnation immediately.
    now = 5.0
    d4 = monitor.observe_cycle(
        has_verified_solution=True,
        tier_key=(-1, 0),
        score=1_200_000,
        operating_cost_vnd=1_100_000,
        served_count=3,
    )
    assert d4.action == "CONTINUE"
    assert d4.significant_improvement
    assert monitor.state.stagnant_cycles == 0

    # Patience after max_restarts exhausted -> STOP_CONVERGED.
    monitor.state.patience = 2
    for offset in (6.0, 7.0):
        now = offset
        decision = monitor.observe_cycle(
            has_verified_solution=True,
            tier_key=(-1, 0),
            score=1_200_000,
            operating_cost_vnd=1_100_000,
            served_count=3,
        )
    assert decision.action == "STOP_CONVERGED"


@pytest.mark.parametrize("rolling", [False, True])
def test_fleet_job_stop_vs_cancel_endpoints(monkeypatch, rolling):
    client = TestClient(main_module.app)
    req = comparison_request().model_copy(update={"max_time_seconds": 3})
    precomputed_plan = FleetRoutingSolver(req, time_budget_seconds=1.5).solve()
    started_gate = Event()
    release_gate = Event()

    class ControlledOptimizer:
        def __init__(self, request, *, cancel_event=None, stop_event=None, progress_callback=None, **_kwargs):
            self.request = request
            self.cancel_event = cancel_event
            self.stop_event = stop_event
            self.progress_callback = progress_callback

        def solve(self, max_candidates=3):
            if self.progress_callback:
                self.progress_callback({
                    "phase": "FINDING_FIRST_SOLUTION",
                    "cycle": 0,
                    "has_verified_solution": False,
                })
            started_gate.set()
            assert release_gate.wait(timeout=5.0)
            if self.cancel_event and self.cancel_event.is_set():
                return FleetOptimizationBatchResponse(
                    job_id=self.request.job_id,
                    solver_run_count=1,
                    candidates=[],
                    stop_reason="CANCELLED",
                )
            if self.progress_callback:
                self.progress_callback({
                    "phase": "CONVERGING",
                    "cycle": 1,
                    "has_verified_solution": True,
                    "best_score": 123456,
                    "best_operating_cost_vnd": 120000,
                    "served_count": len(self.request.orders),
                })
            # Wait for either USER_STOP or test release.
            deadline = monotonic() + 3.0
            while monotonic() < deadline:
                if (self.stop_event and self.stop_event.is_set()) or (self.cancel_event and self.cancel_event.is_set()):
                    break
                sleep(0.02)
            base_plan = precomputed_plan
            return FleetOptimizationBatchResponse(
                job_id=self.request.job_id,
                solver_run_count=1,
                fully_served_candidate_count=1,
                stop_reason="USER_STOP" if (self.stop_event and self.stop_event.is_set()) else "CONVERGED",
                candidates=[
                    FleetOptimizationCandidate(
                        rank=1,
                        search_strategy="Controlled test incumbent",
                        solver_objective=base_plan.total_cost_vnd,
                        is_best_found=True,
                        result=base_plan,
                    )
                ],
            )

    monkeypatch.setattr(main_module, "MultiStartFleetOptimizer", ControlledOptimizer)
    monkeypatch.setattr(main_module, "refine_batch_candidates_with_transfers", lambda _req, batch, **_kw: batch)
    monkeypatch.setattr(main_module, "annotate_batch_candidates", lambda _req, candidates: candidates)

    job_id = f"conv-test-{uuid4().hex[:8]}"
    payload = req.model_copy(update={"job_id": job_id}).model_dump(mode="json")
    if rolling:
        payload["rolling_next_dispatch_sec"] = 3600

    res = client.post("/optimize-fleet/jobs", json=payload)
    assert res.status_code == 202
    assert started_gate.wait(timeout=3.0)

    # Stop before verified solution -> 409 conflict.
    early_stop = client.post(f"/optimize-fleet/jobs/{job_id}/stop")
    assert early_stop.status_code == 409

    # Allow cycle 1 verified solution, then stop & take best -> SUCCEEDED with USER_STOP.
    release_gate.set()
    deadline = monotonic() + 3.0
    while not client.get(f"/optimize-fleet/jobs/{job_id}").json()["progress"]["has_verified_solution"]:
        assert monotonic() < deadline
        sleep(0.02)

    stop_res = client.post(f"/optimize-fleet/jobs/{job_id}/stop")
    assert stop_res.status_code == 200
    assert stop_res.json()["status"] in ("STOP_REQUESTED", "SUCCEEDED")

    while True:
        polled = client.get(f"/optimize-fleet/jobs/{job_id}").json()
        assert polled["status"] not in ("FAILED", "CANCELLED"), polled
        if polled["status"] == "SUCCEEDED":
            assert polled["result"]["stop_reason"] == "USER_STOP"
            assert len(polled["result"]["candidates"]) == 1
            unload_steps = [
                step
                for route in polled["result"]["candidates"][0]["result"]["routes"]
                for step in route["spatial_validation"]["step_states"]
                if step["unload_sequence"]
            ]
            assert unload_steps
            for step in unload_steps:
                assert [path["item_id"] for path in step["unload_paths"]] == step["unload_sequence"]
                assert all(path["is_clear"] and path["points"] for path in step["unload_paths"])
            break
        assert monotonic() < deadline + 3.0
        sleep(0.02)


def test_small_rolling_limits_use_matched_crews_and_full_backlog():
    limits = schedule_demo._rolling_patience_seconds
    assert limits(30, 151, 3) == 40
    assert limits(30, 123, 4) == 20
    for case in [(31, 151, 3), (30, 152, 4), (30, 151, 5), (30, 123, 2)]:
        assert limits(*case) == 80


def test_schedule_demo_jobs_and_replan_stop_endpoints(tmp_path, monkeypatch):
    monkeypatch.setenv("TMS_SCHEDULE_DEMO_SESSION_DIR", str(tmp_path))
    client = TestClient(main_module.app)

    # In CONVERGENCE mode without explicit search_time_seconds, _daily_request leaves effective_search_sec=None
    replay = schedule_demo.load_replay("200")
    indexes = {o.id: len(replay.request.vehicles) + 2 * i for i, o in enumerate(replay.request.orders)}
    seen_calls = []
    multipliers = []

    def spy_caps(**kwargs):
        multipliers.append(kwargs["candidate_multiplier"])
        seen_calls.append(kwargs.get("effective_search_seconds"))
        return 100, 1000

    monkeypatch.setattr(schedule_demo, "compute_fleet_scaled_rolling_caps", spy_caps)
    automatic = schedule_demo._daily_request(
        replay, 1, (), replay.request.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(stop_mode="CONVERGENCE", max_time_seconds=3600, search_time_seconds=None),
        monotonic() + 3600,
    )
    assert seen_calls == [None]
    assert multipliers == [4.0]
    assert automatic is not None
    assert automatic.use_savings_initialization
    assert automatic.construction_patience_seconds is None
    assert automatic.convergence_patience_seconds == 80
    bounded = schedule_demo._daily_request(
        replay, 1, (), replay.request.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(stop_mode="FIXED_CEILING", max_time_seconds=60),
        monotonic() + 60,
    )
    assert multipliers == [4.0, 4.0]
    following = schedule_demo._daily_request(
        replay, 2, (), replay.request.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(stop_mode="FIXED_CEILING", max_time_seconds=60),
        monotonic() + 60,
    )
    assert following is not None and multipliers == [4.0, 4.0, 3.0]
    assert bounded is not None
    assert not bounded.use_savings_initialization
    assert bounded.construction_patience_seconds is None and bounded.convergence_patience_seconds is None

    # Exercise /jobs/{job_id}/stop: 409 before verified, 200 after has_verified_solution=True.
    job_id = uuid4()
    job = schedule_demo.DemoJob(
        owner_id="owner-stop",
        cancel=Event(),
        dataset_id="200",
        stop_mode="CONVERGENCE",
        max_time_sec=3600,
        convergence={"has_verified_solution": False},
    )
    with schedule_demo._JOB_LOCK:
        schedule_demo._JOBS[job_id] = job
    try:
        res_409 = client.post(f"/demo/driver-schedule/jobs/{job_id}/stop", json={"owner_id": "owner-stop"})
        assert res_409.status_code == 409

        with schedule_demo._JOB_LOCK:
            job.convergence = {"has_verified_solution": True, "cycle": 2, "best_score": 5000}
        res_200 = client.post(f"/demo/driver-schedule/jobs/{job_id}/stop", json={"owner_id": "owner-stop"})
        assert res_200.status_code == 200
        body = res_200.json()
        assert body["status"] == "STOP_REQUESTED"
        assert body["progress"]["has_verified_solution"] is True
        assert job.stop.is_set()
    finally:
        with schedule_demo._JOB_LOCK:
            schedule_demo._JOBS.pop(job_id, None)


def test_demo_run_job_stop_requires_verified_solution(monkeypatch):
    client = TestClient(main_module.app)
    job_id = uuid4()
    job = demo_module._DemoRunJob(
        cancel=Event(),
        stop_mode="CONVERGENCE",
        max_time_sec=3600,
        convergence={"has_verified_solution": False},
    )
    with demo_module._DEMO_RUN_JOB_LOCK:
        demo_module._DEMO_RUN_JOBS[job_id] = job
    try:
        r_409 = client.post(f"/demo/run/jobs/{job_id}/stop")
        assert r_409.status_code == 409

        with demo_module._DEMO_RUN_JOB_LOCK:
            job.convergence = {"has_verified_solution": True, "cycle": 1, "best_score": 1000}
        r_200 = client.post(f"/demo/run/jobs/{job_id}/stop")
        assert r_200.status_code == 200
        assert r_200.json()["status"] == "STOP_REQUESTED"
        assert job.stop.is_set()
    finally:
        with demo_module._DEMO_RUN_JOB_LOCK:
            demo_module._DEMO_RUN_JOBS.pop(job_id, None)


def test_uncapped_rolling_policy_only_stops_after_verified_stagnation():
    policy = resolve_convergence_policy(
        order_count=183,
        item_count=984,
        physical_vehicle_count=30,
        stop_mode="CONVERGENCE",
        requested_min_explore_seconds=60,
        requested_patience_seconds=60,
    )
    assert policy.safety_limit_seconds is None
    assert (policy.min_explore_seconds, policy.patience_seconds) == (60, 60)
    now = 3610.0
    monitor = ConvergenceMonitor(policy, clock=lambda: now, started_at=0.0)
    assert monitor.evaluate_single_pass_tick() == "CONTINUE"
    monitor.observe_live_best(tier_key=(0, 4), score=1000, verified=True)
    now = 3669.0
    monitor.observe_live_best(tier_key=(0, 0), score=100, verified=False)
    assert monitor.evaluate_single_pass_tick() == "CONTINUE"
    now = 3670.0
    assert monitor.evaluate_single_pass_tick() == "STOP_CONVERGED"


def test_single_pass_policy_and_live_early_stop_tick():
    policy = resolve_convergence_policy(
        order_count=165,
        item_count=850,
        physical_vehicle_count=30,
        stop_mode="CONVERGENCE",
        requested_max_time_seconds=3600,
    )
    assert policy.min_explore_seconds == 120.0
    assert policy.patience_seconds == 80.0
    assert policy.max_restarts == 0

    now = 0.0
    monitor = ConvergenceMonitor(policy, clock=lambda: now, started_at=0.0)
    assert monitor.evaluate_single_pass_tick() == "CONTINUE"
    assert not monitor.state.has_verified_solution

    now = 25.0
    imp, sig = monitor.observe_live_best(
        tier_key=(0, 0),
        score=260_000_000,
        tiebreak=(255_000_000, 18),
        operating_cost_vnd=255_000_000,
        served_count=165,
        active_routes=18,
        is_complete=True,
    )
    assert imp and sig
    assert monitor.state.has_verified_solution
    assert monitor.state.active_routes == 18

    # Before min_explore_seconds (120s), stagnation must NOT trigger STOP_CONVERGED.
    now = 115.0
    assert monitor.evaluate_single_pass_tick() == "CONTINUE"
    assert monitor.state.stagnant_sec == 90.0

    # Minor (<0.1%) drop updates best_operating_cost_vnd without resetting stagnation milestone.
    now = 118.0
    imp2, sig2 = monitor.observe_live_best(
        tier_key=(0, 0),
        score=259_900_000,
        tiebreak=(254_900_000, 18),
        operating_cost_vnd=254_900_000,
        served_count=165,
        active_routes=18,
        is_complete=True,
    )
    assert imp2 and not sig2
    assert monitor.state.best_operating_cost_vnd == 254_900_000

    # After min_explore (120s) and patience_seconds (80s since milestone at 25s -> 105s+), stop fires.
    now = 121.0
    assert monitor.evaluate_single_pass_tick() == "STOP_CONVERGED"


def test_convergence_monitor_freezes_stagnant_sec_during_polishing_3d():
    now = 0.0
    policy = resolve_convergence_policy(
        order_count=165,
        item_count=850,
        physical_vehicle_count=30,
        stop_mode="CONVERGENCE",
        requested_max_time_seconds=3600,
    )
    monitor = ConvergenceMonitor(policy, clock=lambda: now, started_at=0.0)

    now = 25.0
    monitor.observe_live_best(
        tier_key=(0, 0),
        score=260_000_000,
        tiebreak=(255_000_000, 18),
        operating_cost_vnd=255_000_000,
        served_count=165,
        active_routes=18,
        is_complete=True,
    )
    now = 121.0
    assert monitor.evaluate_single_pass_tick() == "STOP_CONVERGED"
    monitor.freeze_stagnation(at=now)
    monitor.set_phase("POLISHING_3D")
    assert monitor.state.stagnant_sec == 96.0

    # Advancing wall clock + calling evaluate_single_pass_tick() during POLISHING_3D must NOT unfreeze stagnant_sec.
    now = 250.0
    assert monitor.evaluate_single_pass_tick() == "STOP_CONVERGED"
    assert monitor.state.stagnant_sec == 96.0
    monitor.mark_stop_reason("CONVERGED")
    payload = monitor.state.to_payload(now=now)
    assert payload["stagnant_sec"] == 96.0
    assert payload["elapsed_sec"] == 250.0
    assert payload["phase"] == "COMPLETED"
    assert payload["stop_reason"] == "CONVERGED"


def test_hybrid_engine_exits_promptly_when_stop_event_set_on_large_horizon():
    from threading import Timer
    from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer

    req = comparison_request().model_copy(
        update={"search_time_seconds": 600, "max_time_seconds": 600}
    )
    stop_event = Event()
    timer = Timer(0.6, stop_event.set)
    timer.start()
    t0 = monotonic()
    try:
        opt = PackingAwareHybridALNSOptimizer(
            req,
            time_budget_seconds=600.0,
            random_seed=42,
            stop_event=stop_event,
        )
        res = opt.solve()
    finally:
        timer.cancel()
    elapsed = monotonic() - t0
    assert stop_event.is_set()
    assert elapsed < 12.0, f"Expected prompt exit after stop_event, took {elapsed:.2f}s"
    assert res.status == "SUCCESS"
    assert len(res.unassigned_orders) == 0


def _large_convergence_test_request(*, job_id: str):
    base = comparison_request()
    order_tpl = base.orders[0]
    large_orders = [
        order_tpl.model_copy(
            update={
                "id": f"ord-c-{idx}",
                "order_number": f"ORD-C-{idx}",
                "source_order_id": f"ord-c-{idx}",
                "split_group_id": None,
                "items": [
                    item.model_copy(update={"id": f"item-c-{idx}"})
                    for item in order_tpl.items
                ],
            }
        )
        for idx in range(60)
    ]
    n_nodes = 1 + len(large_orders) * 2
    request = base.model_copy(
        update={
            "job_id": job_id,
            "orders": large_orders,
            "hybrid_seed_count": 2,
            "early_stop_patience": 0,
            "stop_mode": "CONVERGENCE",
            "max_time_seconds": 3600,
            "safety_limit_seconds": 3600,
            "distance_matrix_meters": [[0 if i == j else 1_000 for j in range(n_nodes)] for i in range(n_nodes)],
            "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        }
    )
    return request, large_orders


def test_single_pass_coordinator_breaks_straggler_with_ready_grace_via_public_solve(monkeypatch):
    from threading import Timer
    from app import multi_start as ms_module
    from app.multi_start import MultiStartFleetOptimizer
    from test_multi_start import _mock_plan

    request, large_orders = _large_convergence_test_request(job_id=f"sp-ready-{uuid4().hex[:8]}")
    plan = _mock_plan(
        "single-pass-break",
        "SUCCESS",
        100_000,
        [item.id for order in large_orders for item in order.items],
    )
    release_straggler = Event()
    observed_phases = []

    def seed_aware_hybrid(_req, _obj, seed, _budget, *args, **kwargs):
        if seed == 0:
            sleep(0.05)
            return seed, plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None
        release_straggler.wait(timeout=10.0)
        return seed, None, None, [], "hung"

    # Ready grace (0.25s) is intentionally much shorter than hard grace (2.0s) so
    # finishing in < 1.3s proves immediate ingestion triggered the ready-bundle cutoff.
    monkeypatch.setattr(ms_module, "_POST_STOP_READY_GRACE_SEC", 0.25)
    monkeypatch.setattr(ms_module, "_POST_STOP_HARD_GRACE_SEC", 2.0)
    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 4)
    monkeypatch.setattr(ms_module, "_solve_hybrid_worker_bundle", seed_aware_hybrid)
    monkeypatch.setattr(ms_module, "_solve_ils_worker_bundle", seed_aware_hybrid)
    monkeypatch.setattr(MultiStartFleetOptimizer, "_search_direct_span", lambda *args: None)
    monkeypatch.setattr(ms_module, "is_fully_served", lambda p, *_a, **_k: p.status == "SUCCESS")
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module.BaselineCostCalculator, "compute_direct_dedicated", lambda self: None)

    stop_event = Event()
    timer = Timer(0.20, stop_event.set)
    timer.start()
    t0 = monotonic()
    try:
        opt = MultiStartFleetOptimizer(
            request,
            stop_event=stop_event,
            progress_callback=lambda p: observed_phases.append(p.get("phase")),
        )
        opt._allow_process_pool = False
        batch = opt.solve(max_candidates=2)
    finally:
        timer.cancel()
        release_straggler.set()
    elapsed = monotonic() - t0

    assert elapsed < 1.3, f"Expected ready grace (~0.25s), not hard grace (2.0s) or safety wait: {elapsed:.2f}s"
    assert batch.stop_reason == "USER_STOP"
    assert batch.candidates
    assert "POLISHING_3D" in observed_phases


def test_single_pass_timeout_without_bundle_never_reports_infeasible(monkeypatch):
    from app import multi_start as ms_module
    from app.convergence import ConvergencePolicy
    from app.multi_start import MultiStartFleetOptimizer

    request, large_orders = _large_convergence_test_request(job_id=f"sp-timeout-{uuid4().hex[:8]}")
    release_workers = Event()

    def live_then_hung(_req, _obj, seed, _budget, *args, **kwargs):
        q = next((a for a in (*args, *kwargs.values()) if hasattr(a, "put")), None)
        if q is not None:
            q.put({
                "kind": "BEST",
                "phase": "ALNS",
                "unassigned_count": 0,
                "extra_trips": 0,
                "est_sel_score": 120_000,
                "est_cost_vnd": 120_000,
                "active_routes": 1,
                "total_orders": len(large_orders),
                "served_count": len(large_orders),
                "verified": True,
            })
        release_workers.wait(timeout=10.0)
        return seed, None, None, [], "timeout"

    monkeypatch.setattr(ms_module, "_POST_STOP_READY_GRACE_SEC", 0.15)
    monkeypatch.setattr(ms_module, "_POST_STOP_HARD_GRACE_SEC", 0.35)
    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 4)
    monkeypatch.setattr(
        ms_module,
        "resolve_convergence_policy",
        lambda **_kw: ConvergencePolicy(
            stop_mode="CONVERGENCE",
            safety_limit_seconds=3600.0,
            min_cycles=1,
            patience=1,
            restart_patience=1,
            min_delta=0.001,
            max_restarts=0,
            bootstrap_budget_seconds=1.0,
            cycle_budget_seconds=1.0,
            cross_seed_budget_seconds=0.5,
            polish_budget_seconds=0.5,
            min_explore_seconds=0.15,
            patience_seconds=0.15,
            post_stop_refine_cap_seconds=0.5,
        ),
    )
    monkeypatch.setattr(ms_module, "_solve_hybrid_worker_bundle", live_then_hung)
    monkeypatch.setattr(ms_module, "_solve_ils_worker_bundle", live_then_hung)
    monkeypatch.setattr(MultiStartFleetOptimizer, "_search_direct_span", lambda *args: None)
    monkeypatch.setattr(ms_module.BaselineCostCalculator, "compute_direct_dedicated", lambda self: None)

    t0 = monotonic()
    try:
        opt = MultiStartFleetOptimizer(request)
        opt._allow_process_pool = False
        batch = opt.solve(max_candidates=2)
    finally:
        release_workers.set()
    elapsed = monotonic() - t0

    assert elapsed < 2.5
    assert batch.candidates == []
    assert batch.stop_reason == "SAFETY_LIMIT"
    assert batch.no_plan_status == "TIMEOUT"
    assert batch.convergence_progress.has_verified_solution is False


def test_single_pass_recovers_verified_backup_checkpoint_when_workers_lost(monkeypatch):
    from threading import Timer
    from app import multi_start as ms_module
    from app.multi_start import MultiStartFleetOptimizer
    from app.plan_backup import load_verified_plan_backups, save_verified_plan_backup
    from test_multi_start import _mock_plan

    request, large_orders = _large_convergence_test_request(job_id=f"sp-backup-{uuid4().hex[:8]}")
    plan = _mock_plan(
        "backup-plan",
        "SUCCESS",
        95_000,
        [item.id for order in large_orders for item in order.items],
    )
    release_workers = Event()

    def backup_then_hang(req_dict, _obj, seed, _budget, *args, **kwargs):
        from app.models import FleetOptimizationRequest
        worker_req = FleetOptimizationRequest.model_validate(req_dict)
        save_verified_plan_backup(
            worker_req,
            strategy_key=f"hybrid-seed-{seed}-p1",
            strategy_label=f"Packing-aware Hybrid ALNS (seed {seed})",
            plan=plan,
        )
        release_workers.wait(timeout=10.0)
        return seed, None, None, [], "lost"

    monkeypatch.setattr(ms_module, "_POST_STOP_READY_GRACE_SEC", 0.15)
    monkeypatch.setattr(ms_module, "_POST_STOP_HARD_GRACE_SEC", 0.30)
    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 4)
    monkeypatch.setattr(ms_module, "_solve_hybrid_worker_bundle", backup_then_hang)
    monkeypatch.setattr(ms_module, "_solve_ils_worker_bundle", lambda *a, **kw: (release_workers.wait(10.0) and None) or (0, None, None, [], "lost"))
    monkeypatch.setattr(MultiStartFleetOptimizer, "_search_direct_span", lambda *args: None)
    monkeypatch.setattr(ms_module, "is_fully_served", lambda p, *_a, **_k: p.status == "SUCCESS")
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module.BaselineCostCalculator, "compute_direct_dedicated", lambda self: None)

    stop_event = Event()
    timer = Timer(0.20, stop_event.set)
    timer.start()
    try:
        opt = MultiStartFleetOptimizer(request, stop_event=stop_event)
        opt._allow_process_pool = False
        batch = opt.solve(max_candidates=2)
    finally:
        timer.cancel()
        release_workers.set()

    assert batch.fully_served_candidate_count >= 1
    assert len(batch.candidates) >= 1
    assert batch.candidates[0].result.total_cost_vnd == 95_000
    assert load_verified_plan_backups(request) == []


@pytest.mark.parametrize("newer_live", [False, True])
def test_single_pass_rolling_immediate_ingestion_hits_ready_grace(monkeypatch, newer_live):
    from threading import Timer
    from app import multi_start as ms_module
    from app.multi_start import MultiStartFleetOptimizer
    from test_multi_start import _mock_plan

    request, large_orders = _large_convergence_test_request(job_id=f"sp-roll-{uuid4().hex[:8]}")
    request = request.model_copy(
        update={
            "rolling_next_dispatch_sec": 3600,
            "rolling_required_order_ids": [large_orders[0].id],
        }
    )
    plan = _mock_plan(
        "rolling-ready-break",
        "SUCCESS",
        88_000,
        [item.id for order in large_orders for item in order.items],
    )
    release_straggler = Event()

    def seed_aware_rolling(_req, _obj, seed, _budget, *args, **kwargs):
        if seed == 0:
            sleep(0.05)
            if newer_live:
                kwargs["progress_queue"].put({
                    "kind": "BEST", "verified": True, "worker": "hybrid-seed-1",
                    "est_sel_score": 77_000, "active_routes": 1,
                })
            return seed, plan.model_dump(), {"selection_score_vnd": 88_000, "active_route_count": 1}, [], None
        release_straggler.wait(timeout=10.0)
        return seed, None, None, [], "hung"

    monkeypatch.setattr(ms_module, "_POST_STOP_READY_GRACE_SEC", 0.25)
    monkeypatch.setattr(ms_module, "_POST_STOP_HARD_GRACE_SEC", 2.0)
    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 4)
    from app.plan_backup import save_verified_plan_backup
    if newer_live:
        for seed, cost in [(1, 77_000), (10, 66_000)]:
            assert save_verified_plan_backup(
                request, strategy_key=f"hybrid-seed-{seed}-live", strategy_label="live",
                plan=plan.model_copy(update={"total_cost_vnd": cost}),
            )
    monkeypatch.setattr(ms_module, "_solve_hybrid_worker_bundle", seed_aware_rolling)
    monkeypatch.setattr(ms_module, "_solve_ils_worker_bundle", seed_aware_rolling)
    monkeypatch.setattr(MultiStartFleetOptimizer, "_search_direct_span", lambda *args: None)
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module.BaselineCostCalculator, "compute_direct_dedicated", lambda self: None)
    monkeypatch.setattr(
        ms_module,
        "_rolling_plan",
        lambda _req, cand: cand if cand.routes else None,
    )

    stop_event = Event()
    timer = Timer(0.20, stop_event.set)
    timer.start()
    t0 = monotonic()
    try:
        opt = MultiStartFleetOptimizer(request, stop_event=stop_event)
        opt._allow_process_pool = False
        batch = opt.solve(max_candidates=2)
    finally:
        timer.cancel()
        release_straggler.set()
    elapsed = monotonic() - t0

    assert elapsed < 1.3, f"Rolling ready-bundle grace failed, waited: {elapsed:.2f}s"
    assert batch.stop_reason == "USER_STOP"
    assert batch.candidates
    assert batch.candidates[0].result.total_cost_vnd == (66_000 if newer_live else 88_000)



@pytest.mark.parametrize("legacy_payload", [False, True])
def test_staged_convergence_passes_constructed_plan_to_alns(monkeypatch, legacy_payload):
    from app import multi_start

    request = comparison_request()
    request.rolling_next_dispatch_sec = 86400
    if legacy_payload:
        request.construction_patience_seconds = 60
    else:
        request.use_savings_initialization = True
    request.convergence_patience_seconds = 1.1
    request.safety_limit_seconds = 12
    request.hybrid_seed_count = 1
    original_worker = multi_start._run_hybrid_pool_worker
    calls = []
    progress = []

    def track_worker(*args, **kwargs):
        calls.append((kwargs.get("construction_only", False), args[4]))
        return original_worker(*args, **kwargs)

    monkeypatch.setattr(multi_start, "_run_hybrid_pool_worker", track_worker)
    batch = multi_start.MultiStartFleetOptimizer(
        request, progress_callback=progress.append, _allow_process_pool=False,
    ).solve(max_candidates=1)
    assert batch.candidates
    assert batch.stop_reason == "CONVERGED"
    assert calls[0] == (True, None)
    first_alns = next(warm for constructing, warm in calls if not constructing)
    assert first_alns and first_alns["routes"]
    construction = next(point for point in progress if point["phase"] == "P1_CONSTRUCT")
    alns = next(point for point in progress if point["phase"] == "ALNS")
    assert construction["patience_sec"] == construction["stagnant_sec"] == 0
    assert len([call for call in calls if call[0]]) == 1
    assert alns["patience_sec"] == 1.1
    assert alns["stagnant_sec"] == 0


def test_convergence_monitor_preserves_last_improved_on_micro_drop_and_phase_handoff():
    now = 10.0
    policy = resolve_convergence_policy(
        order_count=165,
        item_count=850,
        physical_vehicle_count=30,
        stop_mode="CONVERGENCE",
        requested_max_time_seconds=3600,
    )
    monitor = ConvergenceMonitor(policy, clock=lambda: now, started_at=0.0)

    # First verified solution in Phase 1 sets last_improved_at = 10.0.
    imp1, sig1 = monitor.observe_live_best(
        tier_key=(0, 0),
        score=300_000_000,
        tiebreak=(250_000_000, 16),
        operating_cost_vnd=250_000_000,
        served_count=165,
        active_routes=16,
        phase="P1_CONSTRUCT",
    )
    assert imp1 and sig1
    assert monitor.state.last_improved_at == 10.0

    # Micro (<0.1%) drop with no fewer routes and no lower operating cost must NOT falsely reset last_improved_at.
    now = 35.0
    imp2, sig2 = monitor.observe_live_best(
        tier_key=(0, 0),
        score=299_900_000,
        tiebreak=(250_000_000, 16),
        operating_cost_vnd=250_000_000,
        served_count=165,
        active_routes=16,
        phase="P1_CONSTRUCT",
    )
    assert imp2 and not sig2
    assert monitor.state.last_improved_at == 10.0

    # Transitioning to ALNS with a worse candidate must NOT overwrite incumbent or reset last_improved_at.
    now = 42.0
    imp_worse, sig_worse = monitor.observe_live_best(
        tier_key=(0, 0),
        score=305_000_000,
        tiebreak=(252_000_000, 17),
        operating_cost_vnd=252_000_000,
        served_count=165,
        active_routes=17,
        phase="ALNS",
    )
    assert not imp_worse and not sig_worse
    assert monitor.state.last_improved_at == 10.0

    # Real >=0.1% score gain driven by lower calendar/late penalty without lower direct cost sets SCHEDULE_PENALTY_IMPROVED.
    now = 55.0
    imp3, sig3 = monitor.observe_live_best(
        tier_key=(0, 0),
        score=285_000_000,
        tiebreak=(252_000_000, 16),
        operating_cost_vnd=252_000_000,
        served_count=165,
        active_routes=16,
        phase="ALNS",
    )
    assert imp3 and sig3
    assert monitor.state.last_improved_at == 55.0
    assert monitor.state.last_reset_reason == "SCHEDULE_PENALTY_IMPROVED"
    assert monitor.state.lowest_operating_cost_vnd == 250_000_000


@pytest.mark.parametrize("order_count,has_savings_plan", [(12, True), (50, True), (50, False)])
def test_staged_convergence_starts_alns_without_restarting_savings(
    monkeypatch, order_count, has_savings_plan,
):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent, Lock
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-{i}",
            "order_number": f"ORD-{i}",
            "source_order_id": f"ord-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-{i}", "order_id": f"ord-{i}"})],
        })
        for i in range(order_count)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "use_savings_initialization": True,
        "convergence_patience_seconds": 0.35,
        "safety_limit_seconds": 15,
        "hybrid_seed_count": 0,
    })

    plan = _mock_plan("staged-slots", "SUCCESS", 100_000, [o.id for o in orders])
    handoffs = []
    alns_starts = []
    submitted = []
    starts = []
    lock = Lock()
    cold_alns = []
    elapsed_without_plan = False
    real_wait = ms_module.concurrent.futures.wait

    class _FakeManager:
        def Queue(self):
            return queue_mod.Queue()

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            constructing = bool(kwargs.get("construction_only", False))
            if not constructing:
                alns_starts.append((kwargs.get("small_neighborhood", False), args[3], args[4]))
                handoffs.append((args[4], args[6].is_set(), hasattr(self, "_straggler")))
            with lock:
                submitted.append((constructing, seed))
                if constructing:
                    starts.append((args[4], args[3]))
            if constructing and not has_savings_plan:
                fut.set_result((seed, None, None, [], "No Savings plan"))
                return fut
            # Keep one Savings worker active to prove ALNS can use a freed slot.
            if constructing and seed == 1:
                self._straggler = (fut, seed)
                return fut
            if not constructing and hasattr(self, "_straggler"):
                strag_fut, strag_seed = self._straggler
                del self._straggler
                strag_fut.set_result((strag_seed, plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
            if not constructing and not has_savings_plan and not elapsed_without_plan:
                cold_alns.append((fut, seed, args[6]))
                return fut
            fut.set_result((seed, plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
            return fut

        def shutdown(self, **_kwargs):
            pass

    def wait_for_workers(fs, timeout=None, return_when=None):
        nonlocal elapsed_without_plan
        if cold_alns and not elapsed_without_plan:
            sleep(0.5)  # Exceed the 0.35s patience before any ALNS worker has a plan.
            elapsed_without_plan = True
            return set(), set(fs)
        for fut, seed, stop in cold_alns:
            if not fut.done():
                assert not stop.is_set(), "ALNS stopped before finding its first verified plan"
                fut.set_result((seed, plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
        return real_wait(fs, timeout=timeout, return_when=return_when)

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 6)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.concurrent.futures, "wait", wait_for_workers)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module, "is_fully_served", lambda p, *_a, **_k: p.status == "SUCCESS")

    batch = ms_module.MultiStartFleetOptimizer(request).solve(max_candidates=1)
    assert batch.candidates
    phase1_seeds = [seed for constructing, seed in submitted if constructing]
    assert phase1_seeds == [0, 1, 2, 3, 4]
    assert all(start is None and 0 < budget <= (32 if order_count >= 50 else 15) for start, budget in starts)
    warm, stopped, pending_build = handoffs[0]
    assert not stopped
    if has_savings_plan:
        assert warm and warm["routes"] and pending_build
    else:
        assert warm is None and not pending_build
    if order_count >= 50:
        assert alns_starts and not any(small for small, _, _ in alns_starts)
        if has_savings_plan:
            assert all(warm and warm["routes"] for _, _, warm in alns_starts)
    else:
        assert not any(small for small, _, _ in alns_starts)


def test_staged_convergence_waits_for_complete_savings_before_handoff(monkeypatch):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-{i}",
            "order_number": f"ORD-{i}",
            "source_order_id": f"ord-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-{i}", "order_id": f"ord-{i}"})],
        })
        for i in range(10)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 86400,
        "use_savings_initialization": True,
        "convergence_patience_seconds": 0.6,
        "safety_limit_seconds": 15,
        "hybrid_seed_count": 2,
    })
    partial_plan = _mock_plan("partial", "PARTIAL", 150_000, [o.id for o in orders[:-1]])
    partial_plan = partial_plan.model_copy(update={"unassigned_orders": [
        {"order_id": orders[-1].id, "order_number": orders[-1].order_number or orders[-1].id, "reason_code": "DEFERRED", "reason_message": "wait"}
    ]})
    full_plan = _mock_plan("full", "SUCCESS", 100_000, [o.id for o in orders])
    alns_warm_plans = []
    submitted_phases = []
    pending_straggler = []
    real_wait = ms_module.concurrent.futures.wait

    class _FakeManager:
        def Queue(self):
            return queue_mod.Queue()

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            constructing = bool(kwargs.get("construction_only", False))
            submitted_phases.append((constructing, seed))
            if constructing:
                if seed == 0:
                    fut.set_result((seed, partial_plan.model_dump(), {"selection_score_vnd": 150_000, "active_route_count": 1}, [], None))
                else:
                    pending_straggler.append((fut, seed))
            else:
                alns_warm_plans.append(args[4])
                fut.set_result((seed, full_plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
            return fut

        def shutdown(self, **_kwargs):
            pass

    wait_calls = 0

    def fake_wait(fs, timeout=None, return_when=None):
        nonlocal wait_calls
        wait_calls += 1
        if wait_calls == 2 and pending_straggler:
            # First wait saw only seed 0 (partial); second wait completes seed 1 (full).
            assert submitted_phases == [(True, 0), (True, 1)]
            fut, s = pending_straggler.pop(0)
            fut.set_result((s, full_plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
        return real_wait(fs, timeout=timeout, return_when=return_when)

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 2)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.concurrent.futures, "wait", fake_wait)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module, "_rolling_plan", lambda _req, plan: plan)

    batch = ms_module.MultiStartFleetOptimizer(request).solve(max_candidates=1)
    assert batch.candidates
    assert wait_calls >= 2
    assert alns_warm_plans
    assert alns_warm_plans[0] is not None
    assert not alns_warm_plans[0]["unassigned_orders"]


def test_convergence_monitor_freeze_preserves_last_improved_and_history():
    from app.convergence import ConvergenceMonitor, resolve_convergence_policy

    now = 0.0
    policy = resolve_convergence_policy(
        order_count=60, item_count=120, physical_vehicle_count=10,
        stop_mode="CONVERGENCE", requested_patience_seconds=80.0,
    )
    monitor = ConvergenceMonitor(policy, clock=lambda: now, started_at=0.0, rolling_cost_only=True)
    now = 73.12
    monitor.observe_live_best(
        tier_key=(0, 0), score=530_733_364, tiebreak=(455_319_669, 25),
        operating_cost_vnd=455_319_669, served_count=248, active_routes=25, is_complete=True, verified=True,
    )
    assert len(monitor.state.score_history) == 1
    now = 153.30
    monitor.freeze_stagnation(at=now)
    assert monitor.state.stagnant_sec == 80.18
    now = 193.42
    monitor.observe_live_best(
        tier_key=(0, 0), score=503_639_882, tiebreak=(422_814_128, 22),
        operating_cost_vnd=422_814_128, served_count=248, active_routes=22,
        is_complete=True, verified=True, record_history=False,
    )
    assert monitor.state.stagnant_sec == 80.18
    assert monitor.state.last_improved_at == 73.12
    assert len(monitor.state.score_history) == 1
    assert monitor.state.best_score == 503_639_882


def test_completed_progress_records_final_plan_without_restarting_search_clock():
    from app.convergence import snapshot_progress_from_batch

    now = 156.78
    policy = resolve_convergence_policy(order_count=244, item_count=1217, physical_vehicle_count=30)
    monitor = ConvergenceMonitor(policy, clock=lambda: now, started_at=0.0, rolling_cost_only=True)
    monitor.observe_live_best(
        tier_key=(0, 0), score=484_950_628, operating_cost_vnd=474_453_010,
        served_count=244, active_routes=28,
    )
    now = 236.82
    monitor.freeze_stagnation()
    now = 275.12
    monitor.state.best_score = 448_342_826
    monitor.record_operating_cost(244, 438_342_826, leader=True)
    candidate = FleetOptimizationCandidate.model_construct()

    progress = snapshot_progress_from_batch(monitor=monitor, candidates=[candidate], stop_reason="CONVERGED")

    assert progress["stagnant_sec"] == 80.04
    assert progress["last_improved_at"] == 156.78
    assert [point["operating_cost_vnd"] for point in progress["score_history"]] == [474_453_010, 438_342_826]
    assert progress["score_history"][-1]["elapsed_sec"] == 275.12
    repeated = snapshot_progress_from_batch(monitor=monitor, candidates=[candidate], stop_reason="CONVERGED")
    assert repeated["score_history"] == progress["score_history"]


def test_staged_convergence_keeps_finding_phase_until_first_verified_then_activates_alns_patience(monkeypatch):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-{i}",
            "order_number": f"ORD-{i}",
            "source_order_id": f"ord-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-{i}", "order_id": f"ord-{i}"})],
        })
        for i in range(10)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 86400,
        "use_savings_initialization": True,
        "convergence_patience_seconds": 1.5,
        "safety_limit_seconds": 30,
        "hybrid_seed_count": 2,
    })
    full_plan = _mock_plan("full", "SUCCESS", 100_000, [o.id for o in orders])
    emitted: list[dict] = []
    live_queue = queue_mod.Queue()
    alns_futs: list[tuple[Future, int]] = []
    checked_cold = False
    real_wait = ms_module.concurrent.futures.wait

    class _FakeManager:
        def Queue(self):
            return live_queue

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            constructing = bool(kwargs.get("construction_only", False))
            if constructing:
                fut.set_result((seed, None, None, [], "No Savings plan"))
            else:
                alns_futs.append((fut, seed))
            return fut

        def shutdown(self, **_kwargs):
            pass

    step = 0

    def fake_wait(fs, timeout=None, return_when=None):
        nonlocal step, checked_cold
        step += 1
        if alns_futs and step == 2:
            # Cold ALNS running with no verified plan yet -> keep running so periodic telemetry emits too.
            sleep(1.6)
            return set(), set(fs)
        if alns_futs and step >= 3:
            if not checked_cold:
                # Verify cold telemetry never activates stagnation or ALNS phase before first verified plan.
                cold_events = [p for p in emitted if p.get("phase") not in ("INITIALIZING", "P1_CONSTRUCT")]
                assert len(cold_events) >= 2
                assert all(p.get("phase") == "FINDING_FIRST_SOLUTION" for p in cold_events)
                assert all(float(p.get("patience_sec") or 0.0) == 0.0 for p in cold_events)
                assert all(not p.get("has_verified_solution") for p in cold_events)
                checked_cold = True
            for fut, s in alns_futs:
                if not fut.done():
                    fut.set_result((s, full_plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
            sleep(0.25)
        return real_wait(fs, timeout=timeout, return_when=return_when)

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 2)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.concurrent.futures, "wait", fake_wait)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module, "_rolling_plan", lambda _req, plan: plan)

    batch = ms_module.MultiStartFleetOptimizer(
        request, progress_callback=lambda p: emitted.append(dict(p)),
    ).solve(max_candidates=1)
    assert batch.candidates
    assert batch.stop_reason == "CONVERGED"
    alns_events = [p for p in emitted if p.get("has_verified_solution") and p.get("phase") == "ALNS"]
    assert alns_events
    assert alns_events[-1]["patience_sec"] == 1.5


def test_staged_convergence_stops_at_first_verified_timeout(monkeypatch):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent
    import app.multi_start as ms_module

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-{i}",
            "order_number": f"ORD-{i}",
            "source_order_id": f"ord-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-{i}", "order_id": f"ord-{i}"})],
        })
        for i in range(10)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 86400,
        "use_savings_initialization": True,
        "convergence_patience_seconds": 80.0,
        "safety_limit_seconds": 60,
        "first_verified_timeout_seconds": 0.55,
        "hybrid_seed_count": 2,
    })
    emitted: list[dict] = []
    alns_futs: list[tuple[Future, int, ThreadEvent]] = []
    real_wait = ms_module.concurrent.futures.wait

    class _FakeManager:
        def Queue(self):
            return queue_mod.Queue()

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            constructing = bool(kwargs.get("construction_only", False))
            if constructing:
                fut.set_result((seed, None, None, [], "No Savings plan"))
            else:
                alns_futs.append((fut, seed, args[6]))
            return fut

        def shutdown(self, **_kwargs):
            pass

    def fake_wait(fs, timeout=None, return_when=None):
        sleep(0.15)
        for fut, s, ev in alns_futs:
            if not fut.done() and ev.is_set():
                fut.set_result((s, None, None, [], "Stopped cleanly"))
        return real_wait(fs, timeout=min(timeout or 0.1, 0.1), return_when=return_when)

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 2)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.concurrent.futures, "wait", fake_wait)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))

    batch = ms_module.MultiStartFleetOptimizer(
        request, progress_callback=lambda p: emitted.append(dict(p)),
    ).solve(max_candidates=1)
    assert not batch.candidates
    assert batch.stop_reason == "SAFETY_LIMIT"
    assert batch.no_plan_status == "TIMEOUT"
    assert all(p.get("phase") != "POLISHING_3D" for p in emitted)
    assert any(p.get("phase") == "FINALIZING" for p in emitted)


def test_staged_convergence_waits_for_p1_quorum_and_launches_fresh_explorer_for_large_fleet(monkeypatch):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-{i}",
            "order_number": f"ORD-{i}",
            "source_order_id": f"ord-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-{i}", "order_id": f"ord-{i}"})],
        })
        for i in range(80)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 86400,
        "use_savings_initialization": True,
        "convergence_patience_seconds": 15.5,
        "safety_limit_seconds": 60,
        "hybrid_seed_count": 3,
    })
    slow_plan = _mock_plan("p1-slow", "SUCCESS", 180_000, [o.id for o in orders])
    better_p1_plan = _mock_plan("p1-better", "SUCCESS", 110_000, [o.id for o in orders])
    p1_futs: list[tuple[Future, int]] = []
    alns_starts: list[tuple[int, dict | None]] = []
    real_wait = ms_module.concurrent.futures.wait

    class _FakeManager:
        def Queue(self):
            return queue_mod.Queue()

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            constructing = bool(kwargs.get("construction_only", False))
            if constructing:
                if seed in (0, 1):
                    fut.set_result((seed, slow_plan.model_dump(), {"selection_score_vnd": 180_000, "active_route_count": 1}, [], None))
                else:
                    p1_futs.append((fut, seed))
            else:
                alns_starts.append((seed, args[4]))
                fut.set_result((seed, better_p1_plan.model_dump(), {"selection_score_vnd": 100_000, "active_route_count": 1}, [], None))
            return fut

        def shutdown(self, **_kwargs):
            pass

    wait_round = 0

    def fake_wait(fs, timeout=None, return_when=None):
        nonlocal wait_round
        wait_round += 1
        if wait_round == 2 and p1_futs:
            # Two P1 workers finished, 3rd still running: handoff must NOT happen yet!
            assert not alns_starts
            fut, s = p1_futs.pop(0)
            fut.set_result((s, better_p1_plan.model_dump(), {"selection_score_vnd": 110_000, "active_route_count": 1}, [], None))
        return real_wait(fs, timeout=timeout, return_when=return_when)

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 6)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.concurrent.futures, "wait", fake_wait)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module, "_rolling_plan", lambda _req, plan: plan)

    batch = ms_module.MultiStartFleetOptimizer(request).solve(max_candidates=1)
    assert batch.candidates
    # Handoff waited for the 3rd P1 worker's better plan AND kept 1 of 3 ALNS slots as a fresh explorer.
    assert len(alns_starts) >= 3
    first_three = alns_starts[:3]
    assert first_three[0][1] is not None and first_three[0][1]["total_cost_vnd"] == 110_000
    assert first_three[1][1] is not None and first_three[1][1]["total_cost_vnd"] == 110_000
    assert first_three[2][1] is None


def test_rolling_multi_day_horizon_activates_fleet_diversification_modes(monkeypatch):
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    wide_vehicles = [
        v.model_copy(update={"service_day_index": 0, "available_start_sec": 28_800, "available_end_sec": 579_600})
        for v in base.vehicles
    ]
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-div-{i}",
            "order_number": f"ODIV-{i}",
            "source_order_id": f"ord-div-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-div-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-div-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-div-{i}", "order_id": f"ord-div-{i}"})],
        })
        for i in range(80)
    ]
    n_nodes = len(wide_vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "vehicles": wide_vehicles,
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 115_200,
    })

    captured_modes: dict[int, str] = {}
    mock_plan = _mock_plan("div-mock", "SUCCESS", 100_000, [o.id for o in orders])

    class FakeHybridOptimizer:
        def __init__(self, req, **kwargs):
            captured_modes[int(kwargs["random_seed"])] = kwargs["diversification_mode"]
            self.time_limit_sec = kwargs.get("time_budget_seconds")

        def solve(self, hard_deadline=None):
            return mock_plan

    monkeypatch.setattr(ms_module, "PackingAwareHybridALNSOptimizer", FakeHybridOptimizer)
    monkeypatch.setattr(ms_module, "_can_seed_run_daytime_only", lambda _req: False)
    monkeypatch.setattr(ms_module, "is_fully_served", lambda *_a, **_k: True)

    req_dict = request.model_dump()
    for s in (3, 4, 5):
        ms_module._solve_hybrid_worker_bundle(
            req_dict, req_dict, seed=s, time_budget=30.0, warm_plan=mock_plan.model_dump(),
        )

    assert captured_modes == {
        3: "economic_diverse",
        4: "fleet_parallel",
        5: "standard",
    }


def test_staged_p1_budget_gives_full_headroom_for_three_seed_large_fleet(monkeypatch):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-b-{i}",
            "order_number": f"OB-{i}",
            "source_order_id": f"ord-b-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"pb-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"db-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"kb-{i}", "order_id": f"ord-b-{i}"})],
        })
        for i in range(200)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 115_200,
        "use_savings_initialization": True,
        "convergence_patience_seconds": 15.5,
        "safety_limit_seconds": 180,
        "hybrid_seed_count": 3,
    })
    ok_plan = _mock_plan("p1-200", "SUCCESS", 120_000, [o.id for o in orders])
    p1_budgets: list[tuple[int, float | None]] = []

    class _FakeManager:
        def Queue(self):
            return queue_mod.Queue()

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            budget = args[3]
            if kwargs.get("construction_only", False):
                p1_budgets.append((seed, budget))
            fut.set_result((seed, ok_plan.model_dump(), {"selection_score_vnd": 120_000, "active_route_count": 1}, [], None))
            return fut

        def shutdown(self, **_kwargs):
            pass

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 6)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module, "_rolling_plan", lambda _req, plan: plan)

    batch = ms_module.MultiStartFleetOptimizer(request).solve(max_candidates=1)
    assert batch.candidates
    assert p1_budgets == [(0, 48.0), (1, 48.0), (2, 48.0)]


def test_rolling_partial_savings_stays_in_handoff_until_alns_reaches_full_orders(monkeypatch):
    import queue as queue_mod
    from concurrent.futures import Future
    from threading import Event as ThreadEvent
    import app.multi_start as ms_module
    from test_multi_start import _mock_plan

    base = comparison_request()
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-{i}",
            "order_number": f"ORD-{i}",
            "source_order_id": f"ord-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"p-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"d-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"pkg-{i}", "order_id": f"ord-{i}"})],
        })
        for i in range(6)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 86400,
        "rolling_required_order_ids": ["ord-0", "ord-1", "ord-2"],
        "use_savings_initialization": True,
        "convergence_patience_seconds": 4.0,
        "safety_limit_seconds": 40,
        "hybrid_seed_count": 2,
    })
    partial_p1 = _mock_plan("partial", "PARTIAL", 120_000, [o.id for o in orders[:-1]], unassigned_count=1)
    full_alns = _mock_plan("full", "SUCCESS", 140_000, [o.id for o in orders])
    emitted: list[dict] = []
    live_queue = queue_mod.Queue()
    alns_futs: list[tuple[Future, int]] = []
    checked_handoff = False
    real_wait = ms_module.concurrent.futures.wait

    class _FakeManager:
        def Queue(self):
            return live_queue

        def Event(self):
            return ThreadEvent()

        def shutdown(self):
            pass

    class _FakeCtx:
        def Manager(self):
            return _FakeManager()

    class ProcessPoolExecutor:
        def __init__(self, max_workers, **_kwargs):
            self.max_workers = max_workers

        def submit(self, fn, *args, **kwargs):
            fut = Future()
            seed = args[2]
            if kwargs.get("construction_only", False):
                fut.set_result((seed, partial_p1.model_dump(), {"selection_score_vnd": 120_000, "active_route_count": 1}, [], None))
            else:
                alns_futs.append((fut, seed))
            return fut

        def shutdown(self, **_kwargs):
            pass

    step = 0

    def fake_wait(fs, timeout=None, return_when=None):
        nonlocal step, checked_handoff
        step += 1
        if alns_futs and step == 2:
            sleep(0.5)
            return set(), set(fs)
        if alns_futs and step >= 3:
            if not checked_handoff:
                post_p1 = [p for p in emitted if p.get("phase") not in ("INITIALIZING", "P1_CONSTRUCT")]
                assert post_p1
                assert all(p.get("phase") == "CONSTRUCTION_HANDOFF" for p in post_p1)
                assert all(float(p.get("patience_sec") or 0.0) == 0.0 for p in post_p1)
                checked_handoff = True
            for fut, s in alns_futs:
                if not fut.done():
                    fut.set_result((s, full_alns.model_dump(), {"selection_score_vnd": 140_000, "active_route_count": 1}, [], None))
            sleep(0.25)
        return real_wait(fs, timeout=timeout, return_when=return_when)

    monkeypatch.setattr(ms_module.os, "cpu_count", lambda: 2)
    monkeypatch.setattr(ms_module.multiprocessing, "get_context", lambda *_a, **_k: _FakeCtx())
    monkeypatch.setattr(ms_module.concurrent.futures, "ProcessPoolExecutor", ProcessPoolExecutor)
    monkeypatch.setattr(ms_module.concurrent.futures, "wait", fake_wait)
    monkeypatch.setattr(ms_module.MultiStartFleetOptimizer, "_direct_benchmark", lambda self: (None, None))
    monkeypatch.setattr(ms_module, "solve_cross_seed_set_partitioning", lambda *_a, **_k: None)
    monkeypatch.setattr(ms_module, "_rolling_plan", lambda _req, plan: plan)

    batch = ms_module.MultiStartFleetOptimizer(
        request, progress_callback=lambda p: emitted.append(dict(p)),
    ).solve(max_candidates=1)
    assert batch.candidates
    alns_events = [p for p in emitted if p.get("phase") == "ALNS"]
    assert alns_events
    assert all(p.get("served_count") == 6 for p in alns_events)


def test_resolve_convergence_policy_clamps_implicit_min_explore_when_patience_lowered():
    policy = resolve_convergence_policy(
        order_count=100,
        item_count=340,
        physical_vehicle_count=14,
        stop_mode="CONVERGENCE",
        requested_max_time_seconds=3600,
        requested_patience_seconds=40.0,
        requested_min_explore_seconds=None,
    )
    assert policy.patience_seconds == 40.0
    assert policy.min_explore_seconds <= 40.0

    explicit_explore = resolve_convergence_policy(
        order_count=100,
        item_count=340,
        physical_vehicle_count=14,
        stop_mode="CONVERGENCE",
        requested_max_time_seconds=3600,
        requested_patience_seconds=25.0,
        requested_min_explore_seconds=12.0,
    )
    assert explicit_explore.patience_seconds == 25.0
    assert explicit_explore.min_explore_seconds == 12.0


