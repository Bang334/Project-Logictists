"""Async fleet results must contain the same unloading evidence as published routes."""

import time
from uuid import uuid4

from fastapi.testclient import TestClient

from app.main import app
from test_benchmark_contract import comparison_request


def test_async_fleet_publishes_one_clear_path_per_unload():
    job_id = f"unload-{uuid4().hex}"
    request = comparison_request().model_copy(update={
        "job_id": job_id, "stop_mode": "CONVERGENCE",
        "safety_limit_seconds": 10, "max_time_seconds": 10,
    })
    with TestClient(app) as client:
        response = client.post("/optimize-fleet/jobs", json=request.model_dump(mode="json"))
        assert response.status_code == 202
        deadline = time.monotonic() + 25
        while True:
            poll = client.get(f"/optimize-fleet/jobs/{job_id}")
            assert poll.status_code == 200
            job = poll.json()
            if job["status"] in {"SUCCEEDED", "FAILED", "CANCELLED"}:
                break
            assert time.monotonic() < deadline, job["status"]
            time.sleep(0.1)
    assert job["status"] == "SUCCEEDED", job.get("error")
    assert job["result"]["candidates"]
    for candidate in job["result"]["candidates"]:
        unloaded = []
        for route in candidate["result"]["routes"]:
            assert route["spatial_validation"]["is_valid"]
            for step in route["spatial_validation"]["step_states"]:
                paths = step["unload_paths"]
                assert [path["item_id"] for path in paths] == step["unload_sequence"]
                assert all(path["is_clear"] and path["points"] for path in paths)
                unloaded.extend(step["unload_sequence"])
        assert sorted(unloaded) == sorted(item.id for order in request.orders for item in order.items)
