from fastapi.testclient import TestClient

from app.main import app
from app.models import FleetOptimizationBatchResponse, OrderPair
from app import multi_start
from app.multi_start import _rolling_plan
from test_benchmark_contract import comparison_request


def test_rolling_dispatch_combines_a_later_order_without_requiring_every_candidate(monkeypatch):
    base = comparison_request()
    orders = [
        OrderPair.model_validate({
            **base.orders[i % 2].model_dump(),
            "id": label, "order_number": label, "source_order_id": None, "split_group_id": None,
            "ordered_at_sec": -172800 + i * 900,
            "items": [{**base.orders[i % 2].items[0].model_dump(), "id": label + "-box", "order_id": label}],
        })
        for i, label in enumerate(("old", "long", "same-corridor"))
    ]
    times = [[0 if i == j else (7200 if 3 in (i, j) or 4 in (i, j) else 30)
              for j in range(7)] for i in range(7)]
    request = base.model_copy(update={
        "vehicles": [base.vehicles[0].model_copy(update={"available_start_sec": 0, "available_end_sec": 1100})],
        "drivers": [base.drivers[0].model_copy(update={"available_end_sec": 1100})],
        "orders": orders, "duration_matrix_seconds": times,
        "distance_matrix_meters": [[v * 10 for v in row] for row in times],
        "rolling_next_dispatch_sec": 86400, "rolling_required_order_ids": ["old"], "max_time_seconds": 8,
        "policy": base.policy.model_copy(update={
            "delivery_grace_days": 0, "late_delivery_penalty_mode": "FIXED_PER_DAY",
            "late_delivery_penalty_value": 50000,
        }),
    })
    with TestClient(app) as client:
        response = client.post('/optimize-fleet/candidates', json=request.model_dump(mode='json'))
    assert response.status_code == 200, response.text
    batch = FleetOptimizationBatchResponse.model_validate(response.json())
    assert batch.candidates, batch
    plan = batch.candidates[0].result
    assert plan.status == "PARTIAL"
    assert [row.order_id for row in plan.unassigned_orders] == ["long"]
    assert plan.deferred_late_penalty_estimate_vnd > 0
    route, = plan.routes
    assert route.end_time_sec <= 1100
    assert {item for stop in route.stops for item in stop.items_unloaded} == {"old-box", "same-corridor-box"}
    assert _rolling_plan(request.model_copy(update={"rolling_required_order_ids": ["long"]}), plan) is None

    vehicles = [
        request.vehicles[0].model_copy(update={"id": f"vehicle-{index}"})
        for index in range(4)
    ]
    batch_request = request.model_copy(update={
        "vehicles": vehicles, "hybrid_seed_count": 1,
        **request.matrix_payload_for_nodes([0, 0, 0, 0, *range(1, 7)]),
    })
    alternatives = []
    for index, vehicle in enumerate(vehicles):
        alternate = plan.model_copy(deep=True)
        alternate.routes[0].route_id = alternate.routes[0].vehicle_id = vehicle.id
        alternate.total_cost_vnd += index * 1_000_000
        alternatives.append(alternate)
    invalid = alternatives[0].model_copy(deep=True)
    invalid.routes[0].stops[-1].items_unloaded = []
    primary = alternatives[-1]
    object.__setattr__(primary, "_audited_alternatives", [invalid, *reversed(alternatives[:3]), alternatives[0]])

    class AuditedSeed:
        def __init__(self, *args, **kwargs):
            pass

        def solve(self, **kwargs):
            return primary

    monkeypatch.setattr(multi_start, "PackingAwareHybridALNSOptimizer", AuditedSeed)
    with TestClient(app) as client:
        response = client.post('/optimize-fleet/candidates', json=batch_request.model_dump(mode='json'))
    assert response.status_code == 200, response.text
    candidates = FleetOptimizationBatchResponse.model_validate(response.json()).candidates
    assert [candidate.rank for candidate in candidates] == [1, 2, 3]
    assert [candidate.is_best_found for candidate in candidates] == [True, False, False]
    assert [candidate.result.routes[0].vehicle_id for candidate in candidates] == [
        vehicle.id for vehicle in vehicles[:3]
    ]
    assert all(candidate.result.status == "PARTIAL" for candidate in candidates)

    # The same trace with a missing final package cannot pass the audit.
    route.stops[-1].items_unloaded = []
    assert _rolling_plan(request, plan) is None
