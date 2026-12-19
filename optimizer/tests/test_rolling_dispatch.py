from threading import Event

import pytest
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
    assert plan.benchmarks is not None
    direct = plan.benchmarks.direct_dedicated
    if direct.is_feasible:
        assert {stop.order_id for route in direct.routes for stop in route.stops
                if stop.stop_type == "DELIVERY"} == {"old", "same-corridor"}
    else:
        assert direct.violations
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


@pytest.mark.parametrize(("reason", "with_deferred"), [
    ("FIXED_CEILING", False), ("USER_STOP", True), ("CONVERGED", True),
])
def test_rolling_dispatch_applies_cross_seed_set_partitioning(monkeypatch, reason, with_deferred):
    base = comparison_request()
    orders = [
        OrderPair.model_validate({
            **base.orders[0].model_dump(),
            "id": f"r-ord-{i}",
            "order_number": f"R-ORD-{i}",
            "source_order_id": None,
            "split_group_id": None,
            "ordered_at_sec": -86400 + i * 60,
            "items": [{**base.orders[0].items[0].model_dump(), "id": f"r-box-{i}", "order_id": f"r-ord-{i}"}],
        })
        for i in range(9 if with_deferred else 8)
    ]
    vehicles = [
        base.vehicles[0].model_copy(update={
            "id": f"r-veh-{v}", "source_vehicle_id": f"r-veh-{v}", "plate_number": f"51C-9000{v}",
            "available_start_sec": 0, "available_end_sec": 36000, "service_day_index": 0,
        })
        for v in range(2)
    ]
    drivers = [
        base.drivers[0].model_copy(update={
            "id": f"r-drv-{v}", "source_driver_id": f"r-drv-{v}",
            "available_end_sec": 36000, "service_day_index": 0,
        })
        for v in range(2)
    ]
    n_nodes = len(vehicles) + 2 * len(orders)
    request = base.model_copy(update={
        "orders": orders, "vehicles": vehicles, "drivers": drivers,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
        "rolling_next_dispatch_sec": 86400, "rolling_required_order_ids": [],
        "max_time_seconds": 30, "search_time_seconds": 15, "hybrid_seed_count": 2,
    })

    # Build two complete plans with complementary cheap/expensive halves so CP-SAT can recombine them.
    from app.models import (
        FleetOptimizationResponse, OptimizedRoute, RouteCostBreakdown, ScheduledStop, SpatialValidationResult,
    )

    def make_route(v_idx: int, ord_slice: list[OrderPair], fuel_cost: int) -> OptimizedRoute:
        stops = []
        t = 60
        seq = 1
        for o in ord_slice:
            stops.append(ScheduledStop(
                sequence=seq, order_id=o.id, allocation_id=o.id, stop_type="PICKUP",
                location_id=o.pickup_location.id, location_name=o.pickup_location.name,
                latitude=o.pickup_location.latitude, longitude=o.pickup_location.longitude,
                arrival_time_sec=t, departure_time_sec=t + 60,
                travel_time_sec=60, waiting_time_sec=0, service_time_sec=60,
                items_loaded=[o.items[0].id], items_unloaded=[],
            ))
            seq += 1
            t += 120
            stops.append(ScheduledStop(
                sequence=seq, order_id=o.id, allocation_id=o.id, stop_type="DELIVERY",
                location_id=o.delivery_location.id, location_name=o.delivery_location.name,
                latitude=o.delivery_location.latitude, longitude=o.delivery_location.longitude,
                arrival_time_sec=t, departure_time_sec=t + 60,
                travel_time_sec=60, waiting_time_sec=0, service_time_sec=60,
                items_loaded=[], items_unloaded=[o.items[0].id],
            ))
            seq += 1
            t += 120
        v = vehicles[v_idx]
        d = drivers[v_idx]
        cost = RouteCostBreakdown(
            base_fuel_cost_vnd=fuel_cost,
            load_fuel_surcharge_vnd=0,
            fuel_cost_vnd=fuel_cost,
            vehicle_fixed_cost_vnd=100_000,
            driver_fixed_salary_allocation_vnd=50_000,
            driver_trip_pay_vnd=50_000,
            cargo_holding_cost_vnd=0,
            cargo_distance_ton_km=1.0,
            cargo_time_ton_hours=0.1,
            total_cost_vnd=fuel_cost + 200_000,
        )
        return OptimizedRoute(
            route_id=v.id, vehicle_id=v.id, plate_number=v.plate_number,
            vehicle_length_cm=v.length_cm, vehicle_width_cm=v.width_cm,
            driver_id=d.id, driver_name=d.full_name, service_day_index=0,
            start_time_sec=0, end_time_sec=stops[-1].departure_time_sec, total_distance_km=10.0,
            total_duration_minutes=round(stops[-1].departure_time_sec / 60.0, 2), total_driving_sec=600,
            stops=stops, cost=cost,
            spatial_validation=SpatialValidationResult(is_valid=True),
        )

    plan_seed0 = FleetOptimizationResponse(
        job_id=request.job_id, status="SUCCESS",
        routes=[make_route(0, orders[:4], 100_000), make_route(1, list(reversed(orders[4:8])), 900_000)],
        total_cost_vnd=1_400_000, total_distance_km=20.0,
    )
    plan_seed1 = FleetOptimizationResponse(
        job_id=request.job_id, status="SUCCESS",
        routes=[make_route(0, list(reversed(orders[:4])), 900_000), make_route(1, orders[4:8], 100_000)],
        total_cost_vnd=1_400_000, total_distance_km=20.0,
    )

    def fake_worker(_req, _obj_req, seed, _budget, _warm=None, _dl=None):
        chosen = plan_seed0 if seed == 0 else plan_seed1
        obj = multi_start.apply_planning_objective(request, chosen)
        return seed, chosen.model_dump(), obj.model_dump(), [], None

    from concurrent.futures import ThreadPoolExecutor

    if reason == "FIXED_CEILING":
        monkeypatch.setattr(multi_start.concurrent.futures, "ProcessPoolExecutor", ThreadPoolExecutor)
        monkeypatch.setattr(multi_start, "_run_hybrid_seed_worker", fake_worker)
        monkeypatch.setattr(multi_start, "PackingAwareILSOptimizer", object)

    stop_event = Event()
    phases = []
    matches = []
    if reason != "FIXED_CEILING":
        request = request.model_copy(update={
            "stop_mode": "CONVERGENCE", "search_time_seconds": None, "safety_limit_seconds": 15,
            "convergence_patience_seconds": 0.5, "convergence_min_explore_seconds": 0.5,
            "hybrid_seed_count": 3,
        })

        def pool_worker(req, obj, seed, budget, _warm, _deadline, worker_stop, *_args, **_kwargs):
            if seed < 2:
                return fake_worker(req, obj, seed, budget)
            worker_stop.wait(timeout=5)
            return seed, None, None, [], None

        monkeypatch.setattr(multi_start, "_run_hybrid_pool_worker", pool_worker)
        if reason == "USER_STOP":
            layouts = set()

            def stop_after_both_seeds(req, plan):
                checked = _rolling_plan(req, plan)
                if checked:
                    layouts.add(tuple(route.stops[0].order_id for route in checked.routes))
                    if len(layouts) == 2:
                        stop_event.set()
                return checked

            monkeypatch.setattr(multi_start, "_rolling_plan", stop_after_both_seeds)

        from app import driver_matcher
        original_match = driver_matcher.linear_sum_assignment

        def track_hungarian(costs):
            if phases and phases[-1] == "CROSS_SEED_RECOMBINATION":
                matches.append(costs.shape)
            return original_match(costs)

        monkeypatch.setattr(driver_matcher, "linear_sum_assignment", track_hungarian)

    opt = multi_start.MultiStartFleetOptimizer(
        request, stop_event=stop_event, progress_callback=lambda payload: phases.append(payload.get("phase")),
    )
    if reason != "FIXED_CEILING":
        opt._allow_process_pool = False
    batch = opt.solve(max_candidates=3)
    if reason != "FIXED_CEILING":
        assert batch.stop_reason == reason
        assert matches
    assert batch.candidates
    assert batch.candidates[0].rank == 1 and batch.candidates[0].is_best_found is True
    assert batch.candidates[0].search_strategy == "Packing-aware Cross-Seed CP-SAT"
    assert batch.candidates[0].result.total_cost_vnd < plan_seed0.total_cost_vnd
    assert sorted(
        [s.order_id for s in r.stops if s.stop_type == "DELIVERY"]
        for r in batch.candidates[0].result.routes
    ) == [[o.id for o in orders[:4]], [o.id for o in orders[4:8]]]
    assert [o.order_id for o in batch.candidates[0].result.unassigned_orders] == (
        [orders[8].id] if with_deferred else []
    )
    if reason == "FIXED_CEILING":
        assert opt.last_cross_seed_telemetry is not None
        assert opt.last_cross_seed_telemetry["accepted"] is True
        assert opt.last_cross_seed_telemetry["complete_seed_count"] == 2
