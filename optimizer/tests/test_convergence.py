from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
from uuid import uuid4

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


def test_fleet_job_stop_vs_cancel_endpoints(monkeypatch):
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


def test_schedule_demo_jobs_and_replan_stop_endpoints(tmp_path, monkeypatch):
    monkeypatch.setenv("TMS_SCHEDULE_DEMO_SESSION_DIR", str(tmp_path))
    client = TestClient(main_module.app)

    # In CONVERGENCE mode without explicit search_time_seconds, _daily_request leaves effective_search_sec=None
    replay = schedule_demo.load_replay("200")
    indexes = {o.id: len(replay.request.vehicles) + 2 * i for i, o in enumerate(replay.request.orders)}
    seen_calls = []

    def spy_caps(**kwargs):
        seen_calls.append(kwargs.get("effective_search_seconds"))
        return 100, 1000

    monkeypatch.setattr(schedule_demo, "compute_fleet_scaled_rolling_caps", spy_caps)
    schedule_demo._daily_request(
        replay, 1, (), replay.request.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(stop_mode="CONVERGENCE", max_time_seconds=3600, search_time_seconds=None),
        monotonic() + 3600,
    )
    assert seen_calls == [None]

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
