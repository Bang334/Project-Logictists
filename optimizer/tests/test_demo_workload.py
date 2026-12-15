from dataclasses import replace
from time import perf_counter

from app.demo_workload import (
    DemoWorkload,
    balanced_demo_plan_index,
    economy_demo_plan_index,
    measure_demo_workload,
)
from app.models import (
    DriverOption, FleetOptimizationRequest, FleetOptimizationResponse, OptimizedRoute,
    OrderPair, ScheduledStop,
)


def test_balance_keeps_coverage_and_lateness_and_accepts_exact_cost_ceiling():
    baseline = DemoWorkload(36, 30, 100, frozenset({("order", "item")}), 0, 0)
    better = replace(baseline, peak_driving_sec=26)
    plans = [
        (FleetOptimizationResponse.model_construct(total_cost_vnd=cost), workload)
        for cost, workload in [
            (100, baseline),
            (106, better),
            (105, replace(better, covered_items=frozenset({("order", "other")}))),
            (105, replace(better, late_orders=1, late_sec=1)),
            (105, better),
            (100, replace(baseline, delivered_p90_sec=80)),
        ]
    ]
    assert balanced_demo_plan_index(plans) == 4
    assert balanced_demo_plan_index(plans[:4]) is None


def test_workload_counts_physical_drivers_and_ignores_loading_at_transfer_hub():
    request = FleetOptimizationRequest.model_construct(
        drivers=[
            DriverOption.model_construct(id="slot-1", source_driver_id="a", initial_weekly_driving_sec=8),
            DriverOption.model_construct(id="slot-2", source_driver_id="a", initial_weekly_driving_sec=8),
            DriverOption.model_construct(id="slot-3", source_driver_id="b"),
        ],
        orders=[OrderPair.model_construct(id="order", delivery_window_end_sec=30)],
    )
    inbound = ScheduledStop.model_construct(
        order_id="order", allocation_id="order::transfer:in", stop_type="DELIVERY",
        arrival_time_sec=20, departure_time_sec=21, items_unloaded=["item::transfer:in"],
    )
    outbound = inbound.model_copy(update={
        "allocation_id": "order::transfer:out", "arrival_time_sec": 31, "departure_time_sec": 35,
        "items_unloaded": ["item::transfer:out"],
    })
    plan = FleetOptimizationResponse.model_construct(routes=[
        OptimizedRoute.model_construct(driver_id="slot-1", total_driving_sec=20, stops=[inbound]),
        OptimizedRoute.model_construct(driver_id="slot-2", total_driving_sec=10, stops=[]),
        OptimizedRoute.model_construct(driver_id="slot-3", total_driving_sec=11, stops=[outbound]),
    ])
    assert measure_demo_workload(request, plan) == DemoWorkload(
        38, 38, 35, frozenset({("order", "item")}), 1, 1,
    )


def test_rebalance_moves_an_order_to_an_idle_compatible_crew():
    from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
    from app.multi_start import _rolling_plan
    from test_benchmark_contract import comparison_request

    request = comparison_request()
    vehicle = request.vehicles[0].model_copy(update={
        "fixed_operating_cost_vnd": 0, "return_to_depot": False,
    })
    request.vehicles = [vehicle, vehicle.model_copy(update={"id": "v2", "plate_number": "TEST2"})]
    request.drivers.append(request.drivers[0].model_copy(update={"id": "driver2"}))
    request.orders = [
        order.model_copy(update={
            "split_group_id": None, "source_order_id": None,
            "pickup_location": order.pickup_location.model_copy(update={"latitude": 10.01 + index * 0.02}),
            "delivery_location": order.delivery_location.model_copy(update={"latitude": 10.02 + index * 0.02}),
        })
        for index, order in enumerate(request.orders)
    ]
    request.distance_matrix_meters = [[0 if i == j else 1000 for j in range(6)] for i in range(6)]
    request.duration_matrix_seconds = [[0 if i == j else 600 for j in range(6)] for i in range(6)]
    request.rolling_next_dispatch_sec = 86_400
    optimizer = PackingAwareHybridALNSOptimizer(request, max_iterations=0, include_benchmarks=False)
    stops = [
        ScheduledStop(
            sequence=index * 2 + offset, location_id=point.id, location_name=point.name,
            latitude=point.latitude, longitude=point.longitude, stop_type=action,
            order_id=order.id, arrival_time_sec=0, departure_time_sec=0,
            items_loaded=[order.items[0].id] if action == "PICKUP" else [],
            items_unloaded=[order.items[0].id] if action == "DELIVERY" else [],
        )
        for index, order in enumerate(request.orders)
        for offset, (action, point) in enumerate(
            [("PICKUP", order.pickup_location), ("DELIVERY", order.delivery_location)], start=1,
        )
    ]
    reference = optimizer._build_final_response([stops, []], [], include_benchmarks=False)
    assert len(reference.routes) == 1
    balanced = optimizer.try_rebalance_verified_plan(reference, perf_counter() + 5)
    assert balanced is not None
    assert _rolling_plan(request, balanced) is not None
    assert len({route.driver_id for route in balanced.routes}) == 2
    assert balanced_demo_plan_index([
        (plan, measure_demo_workload(request, plan)) for plan in [reference, balanced]
    ]) == 1


def test_economy_index_picks_lowest_cost_even_when_not_first():
    cheaper = DemoWorkload(47, 43, 200, frozenset({("o1", "i1")}), 0, 0)
    more_balanced = DemoWorkload(42, 41, 150, frozenset({("o1", "i1")}), 0, 0)
    too_expensive = DemoWorkload(30, 28, 120, frozenset({("o1", "i1")}), 0, 0)
    plans = [
        (FleetOptimizationResponse.model_construct(total_cost_vnd=103), more_balanced),
        (FleetOptimizationResponse.model_construct(total_cost_vnd=100), cheaper),
        (FleetOptimizationResponse.model_construct(total_cost_vnd=110), too_expensive),
    ]
    econ = economy_demo_plan_index(plans)
    assert econ == 1
    assert balanced_demo_plan_index(plans, reference_index=econ) == 0
    assert balanced_demo_plan_index(plans) == 0


def test_rebalance_prefers_driver_with_lower_initial_weekly_driving():
    from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
    from test_benchmark_contract import comparison_request

    request = comparison_request()
    vehicle = request.vehicles[0].model_copy(update={
        "fixed_operating_cost_vnd": 0, "return_to_depot": False, "crew_branch_id": "crew-1",
    })
    request.vehicles = [
        vehicle,
        vehicle.model_copy(update={"id": "v2", "plate_number": "TEST2", "crew_branch_id": "crew-2"}),
        vehicle.model_copy(update={"id": "v3", "plate_number": "TEST3", "crew_branch_id": "crew-3"}),
    ]
    base_driver = request.drivers[0].model_copy(update={"crew_branch_id": "crew-1"})
    request.drivers = [
        base_driver,
        base_driver.model_copy(update={
            "id": "driver-busy-week", "initial_weekly_driving_sec": 30_000, "crew_branch_id": "crew-2",
        }),
        base_driver.model_copy(update={
            "id": "driver-fresh-week", "initial_weekly_driving_sec": 0, "crew_branch_id": "crew-3",
        }),
    ]
    request.orders = [
        order.model_copy(update={
            "split_group_id": None, "source_order_id": None,
            "pickup_location": order.pickup_location.model_copy(update={"latitude": 10.01 + index * 0.02}),
            "delivery_location": order.delivery_location.model_copy(update={"latitude": 10.02 + index * 0.02}),
        })
        for index, order in enumerate(request.orders)
    ]
    request.distance_matrix_meters = [[0 if i == j else 1000 for j in range(7)] for i in range(7)]
    request.duration_matrix_seconds = [[0 if i == j else 600 for j in range(7)] for i in range(7)]
    request.rolling_next_dispatch_sec = 86_400
    optimizer = PackingAwareHybridALNSOptimizer(request, max_iterations=0, include_benchmarks=False)
    stops = [
        ScheduledStop(
            sequence=index * 2 + offset, location_id=point.id, location_name=point.name,
            latitude=point.latitude, longitude=point.longitude, stop_type=action,
            order_id=order.id, arrival_time_sec=0, departure_time_sec=0,
            items_loaded=[order.items[0].id] if action == "PICKUP" else [],
            items_unloaded=[order.items[0].id] if action == "DELIVERY" else [],
        )
        for index, order in enumerate(request.orders)
        for offset, (action, point) in enumerate(
            [("PICKUP", order.pickup_location), ("DELIVERY", order.delivery_location)], start=1,
        )
    ]
    reference = optimizer._build_final_response([stops, [], []], [], include_benchmarks=False)
    balanced = optimizer.try_rebalance_verified_plan(reference, perf_counter() + 5)
    assert balanced is not None
    assert "driver-fresh-week" in {route.driver_id for route in balanced.routes}


def test_balance_rejects_negligible_peak_drop_with_worse_p90():
    baseline = DemoWorkload(100_000, 90_000, 200_000, frozenset({("o1", "i1")}), 0, 0)
    fake_peak = replace(baseline, peak_driving_sec=99_999, p90_driving_sec=91_000)
    real_p90_drop = replace(baseline, p90_driving_sec=75_000)
    plans = [
        (FleetOptimizationResponse.model_construct(total_cost_vnd=100), baseline),
        (FleetOptimizationResponse.model_construct(total_cost_vnd=101), fake_peak),
        (FleetOptimizationResponse.model_construct(total_cost_vnd=103), real_p90_drop),
    ]
    assert balanced_demo_plan_index(plans) == 2
    assert balanced_demo_plan_index(plans[:2]) is None



def test_rolling_balance_keeps_other_candidates_in_contract_order(monkeypatch):
    from app import demo_workload
    from app.models import FleetOptimizationCandidate

    workload = DemoWorkload(36, 30, 100, frozenset({("order", "item")}), 0, 0)
    rows = [(100, 110, 36), (105, 115, 25), (102, 109, 36)]
    candidates = []
    for rank, (cost, score, peak) in enumerate(rows, start=1):
        plan = FleetOptimizationResponse.model_construct(total_cost_vnd=cost)
        candidates.append(FleetOptimizationCandidate(
            rank=rank, search_strategy=str(peak), solver_objective=score,
            is_best_found=rank == 1, result=plan,
        ))
    monkeypatch.setattr(demo_workload, "measure_demo_workload", lambda _, plan:
                        replace(workload, peak_driving_sec=25) if plan.total_cost_vnd == 105 else workload)
    request = FleetOptimizationRequest.model_construct(planning_mode="BALANCED", rolling_next_dispatch_sec=86400)
    ranked = demo_workload.annotate_batch_candidates(request, candidates)
    assert [candidate.solver_objective for candidate in ranked] == [115, 109, 110]
    assert [candidate.comparison_role for candidate in ranked] == ["BALANCED", None, "ECONOMY"]
    assert [candidate.rank for candidate in ranked] == [1, 2, 3]
    assert [candidate.is_best_found for candidate in ranked] == [True, False, False]
