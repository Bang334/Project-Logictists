import time

import pytest
from fastapi.testclient import TestClient

from app import main
from test_benchmark_contract import comparison_request


@pytest.mark.parametrize("financial_penalty", [False, True])
def test_fixed_budget_fleet_job_reports_cost_with_lateness(financial_penalty):
    request = comparison_request()
    request.max_time_seconds = 5
    request.stop_mode = "FIXED_CEILING"
    request.policy.delivery_grace_days = 0
    request.policy.late_delivery_penalty_mode = "FIXED_PER_DAY" if financial_penalty else "NONE"
    request.policy.late_delivery_penalty_value = 100_000 if financial_penalty else 0
    for order in request.orders:
        order.ordered_at_sec = -7 * 86_400
    with TestClient(main.app) as api:
        started = api.post("/optimize-fleet/jobs?max_candidates=1", json=request.model_dump(mode="json"))
        assert started.status_code == 202
        deadline = time.monotonic() + 25
        while True:
            snapshot = api.get(f"/optimize-fleet/jobs/{request.job_id}").json()
            if snapshot["status"] != "RUNNING" or time.monotonic() >= deadline:
                break
            time.sleep(0.05)

    assert snapshot["status"] == "SUCCEEDED"
    progress = snapshot["progress"]
    plan = snapshot["result"]["candidates"][0]["result"]
    assert progress["phase"] == "COMPLETED"
    assert progress["operating_cost_basis"] == "ROUTES"
    assert progress["best_operating_cost_vnd"] == plan["total_cost_vnd"]
    costs = progress["best_cost_with_lateness"]
    assert costs["late_penalty_vnd"] > 0
    if financial_penalty:
        assert costs["total_vnd"] == plan["total_cost_vnd"]
        assert costs["operational_late_penalty_vnd"] == 0
        assert costs["late_penalty_vnd"] == sum(route["cost"]["late_delivery_penalty_vnd"] for route in plan["routes"])
    else:
        assert costs["total_vnd"] == plan["total_cost_vnd"] + costs["late_penalty_vnd"]
        assert costs["late_penalty_vnd"] == plan["planning_objective"]["operational_late_penalty_vnd"]


def test_replaced_worker_cannot_update_or_finalize_the_new_attempt(monkeypatch):
    request = comparison_request()
    job_id = request.job_id
    scheduled = []

    class DeferredThread:
        def __init__(self, *, target, args, **kwargs):
            self.run = lambda: target(*args)

        def start(self):
            scheduled.append(self.run)

    class ReplacedSolver:
        def __init__(self, request, *, cancel_event, progress_callback, **kwargs):
            self.cancel = cancel_event
            self.progress = progress_callback

        def solve(self, **kwargs):
            main.start_fleet_job(request)
            assert self.cancel.is_set()
            self.progress({"phase": "OLD_ATTEMPT"})
            raise RuntimeError("Replaced worker exited")

    monkeypatch.setattr(main, "_FLEET_JOBS", {})
    monkeypatch.setattr(main, "_ACTIVE_JOB_EVENTS", {})
    monkeypatch.setattr(main, "_ACTIVE_JOB_STOP_EVENTS", {})
    monkeypatch.setattr(main.threading, "Thread", DeferredThread)
    monkeypatch.setattr(main, "MultiStartFleetOptimizer", ReplacedSolver)
    main.start_fleet_job(request)

    scheduled[0]()

    assert len(scheduled) == 2
    new_attempt = main.get_fleet_job(job_id)
    assert new_attempt["status"] == "RUNNING"
    assert new_attempt["progress"]["phase"] == "INITIALIZING"
    assert main._ACTIVE_JOB_STOP_EVENTS.get(job_id) is not None
    assert main.cancel_fleet_job(job_id)["cancelled"] is True
    assert main.get_fleet_job(job_id)["status"] == "CANCEL_REQUESTED"
