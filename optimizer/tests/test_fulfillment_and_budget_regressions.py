"""Regression tests for full fulfillment recovery, item-weighted spatial audit, and strict solver deadlines."""

from __future__ import annotations

import time
from typing import Dict, List

import pytest

from app import alns_engine
from app.hybrid_alns.models import (
    CargoItem as HybridCargoItem,
    CostPolicy as HybridCostPolicy,
    DriverOption as HybridDriverOption,
    FleetVehicle as HybridVehicle,
    LocationPoint as HybridLocationPoint,
    OrderPair as HybridOrderPair,
)
from app.hybrid_alns.solver import solve_hybrid_alns
from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from app.models import (
    CargoItem,
    CostPolicy,
    DemoStackingPolicy,
    DriverOption,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    RouteCostBreakdown,
    ScheduledStop,
    SpatialValidationResult,
    UnassignedOrder,
)
from benchmarks.algorithm_comparison.common import convert_request_to_hybrid
from test_benchmark_contract import comparison_request


def _independent_request(
    *,
    num_orders: int,
    num_vehicles: int,
    items_per_order: List[int],
    vehicle_dims: List[tuple] | None = None,
    vehicle_costs: List[int] | None = None,
    service_days: List[int] | None = None,
) -> FleetOptimizationRequest:
    base = comparison_request()
    depot = base.vehicles[0].depot
    vehicles = []
    drivers = []
    for v_idx in range(num_vehicles):
        l_cm, w_cm, h_cm, max_kg = (
            vehicle_dims[v_idx] if vehicle_dims else (600.0, 220.0, 210.0, 5000.0)
        )
        fixed_cost = vehicle_costs[v_idx] if vehicle_costs else 100_000
        day = service_days[v_idx] if service_days else 0
        vehicles.append(
            base.vehicles[0].model_copy(
                update={
                    "id": f"veh-{v_idx}",
                    "plate_number": f"29A-{10000 + v_idx}",
                    "length_cm": l_cm,
                    "width_cm": w_cm,
                    "height_cm": h_cm,
                    "payload_limit_kg": max_kg,
                    "fixed_operating_cost_vnd": fixed_cost,
                    "service_day_index": day,
                }
            )
        )
        drivers.append(
            base.drivers[0].model_copy(
                update={
                    "id": f"drv-{v_idx}",
                    "service_day_index": day,
                }
            )
        )

    orders = []
    template_order = base.orders[0]
    template_item = template_order.items[0]
    for o_idx in range(num_orders):
        oid = f"ord-{o_idx}"
        n_items = items_per_order[o_idx]
        items = [
            template_item.model_copy(
                update={
                    "id": f"{oid}-item-{k}",
                    "order_id": oid,
                    "length_cm": 30.0,
                    "width_cm": 30.0,
                    "height_cm": 20.0,
                    "weight_kg": 10.0,
                    "can_rotate": False,
                }
            )
            for k in range(n_items)
        ]
        orders.append(
            template_order.model_copy(
                update={
                    "id": oid,
                    "order_number": oid,
                    "source_order_id": None,
                    "split_group_id": None,
                    "pickup_location": depot.model_copy(update={"id": f"p-{o_idx}"}),
                    "delivery_location": depot.model_copy(update={"id": f"d-{o_idx}"}),
                    "items": items,
                }
            )
        )

    n_loc = num_vehicles + 2 * num_orders
    return FleetOptimizationRequest(
        job_id="regression-check",
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=base.policy,
        distance_matrix_meters=[[0 if i == j else 1000 for j in range(n_loc)] for i in range(n_loc)],
        duration_matrix_seconds=[[0 if i == j else 60 for j in range(n_loc)] for i in range(n_loc)],
        search_time_seconds=5,
        max_time_seconds=30,
    )


def _pair_stops_for(engine: PackingAwareHybridALNSOptimizer, order_idx: int) -> List[ScheduledStop]:
    order = engine.orders[order_idx]
    item_ids = [it.id for it in order.items]
    return [
        ScheduledStop(
            sequence=1,
            stop_type="PICKUP",
            location_id=order.pickup_location.id,
            location_name=order.pickup_location.name,
            order_id=order.id,
            allocation_id=order.id,
            latitude=order.pickup_location.latitude,
            longitude=order.pickup_location.longitude,
            arrival_time_sec=3600,
            departure_time_sec=3660,
            items_loaded=list(item_ids),
            items_unloaded=[],
        ),
        ScheduledStop(
            sequence=2,
            stop_type="DELIVERY",
            location_id=order.delivery_location.id,
            location_name=order.delivery_location.name,
            order_id=order.id,
            allocation_id=order.id,
            latitude=order.delivery_location.latitude,
            longitude=order.delivery_location.longitude,
            arrival_time_sec=3720,
            departure_time_sec=3780,
            items_loaded=[],
            items_unloaded=list(item_ids),
        ),
    ]


@pytest.mark.parametrize(
    ("allowed_orientations", "expected_rotation"),
    [(None, True), (["LWH"], False)],
)
def test_exact_route_reuses_final_spatial_validation(
    monkeypatch, allowed_orientations, expected_rotation
):
    request = _independent_request(num_orders=1, num_vehicles=1, items_per_order=[1])
    request.orders[0].items[0].allowed_orientations = allowed_orientations
    engine = PackingAwareHybridALNSOptimizer(request, time_budget_seconds=5.0)
    route = _pair_stops_for(engine, 0)
    rotations = []
    validate = alns_engine.validate_stop_actions

    def track(policy, vehicle, actions, **kwargs):
        rotations.append(actions[0].items_to_load[0].can_rotate)
        return validate(policy, vehicle, actions, **kwargs)

    monkeypatch.setattr(alns_engine, "validate_stop_actions", track)
    assert engine._validate_exact_route(0, route, max_time_seconds=1.0)
    response = engine._build_final_response([route], [], include_benchmarks=False)

    assert response.status == "SUCCESS"
    assert rotations == [expected_rotation]

    route[0] = route[0].model_copy(update={"location_name": "Updated pickup"})
    response = engine._build_final_response([route], [], include_benchmarks=False)
    assert response.status == "SUCCESS"
    pickup = response.routes[0].spatial_validation.step_states[0]
    assert pickup.action_description == "Stop 1 (PICKUP) - Updated pickup"


def test_empty_timeout_audit_candidate_does_not_suppress_routed_partial(monkeypatch):
    req = _independent_request(num_orders=2, num_vehicles=2, items_per_order=[1, 1])
    engine = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=5.0, random_seed=0)

    cand0_routes = [_pair_stops_for(engine, 0) + _pair_stops_for(engine, 1), []]
    cand1_routes = [_pair_stops_for(engine, 0), _pair_stops_for(engine, 1)]
    engine._ils_elite_routes_pool = [
        ((0, 0, 0, 0, 0, 0), cand0_routes, []),
        ((0, 1, 0, 0, 0, 0), cand1_routes, []),
    ]

    monkeypatch.setattr(engine, "_audited_cycle_checkpoint", lambda *a, **kw: None)
    monkeypatch.setattr(engine, "_build_hybrid_initial_solution", lambda *a, **kw: None)
    monkeypatch.setattr(engine, "_polish_audited_response", lambda resp, *a, **kw: resp)
    monkeypatch.setattr(engine, "_optimize_production_vehicles", lambda *a, **kw: None)

    valid_route_0 = OptimizedRoute(
        route_id=engine.vehicles[0].id,
        vehicle_id=engine.vehicles[0].id,
        plate_number=engine.vehicles[0].plate_number,
        vehicle_length_cm=engine.vehicles[0].length_cm,
        vehicle_width_cm=engine.vehicles[0].width_cm,
        vehicle_height_cm=engine.vehicles[0].height_cm,
        start_time_sec=3540,
        end_time_sec=3840,
        total_distance_km=2.0,
        total_duration_minutes=5.0,
        stops=_pair_stops_for(engine, 0),
        spatial_validation=SpatialValidationResult(is_valid=True),
        cost=RouteCostBreakdown(
            base_fuel_cost_vnd=30_000,
            load_fuel_surcharge_vnd=5_000,
            fuel_cost_vnd=35_000,
            cargo_holding_cost_vnd=15_000,
            late_delivery_penalty_vnd=0,
            cargo_distance_ton_km=0.2,
            cargo_time_ton_hours=0.1,
            vehicle_fixed_cost_vnd=100_000,
            driver_fixed_salary_allocation_vnd=0,
            driver_trip_pay_vnd=0,
            total_cost_vnd=150_000,
        ),
    )

    def fake_build_final(routes_stops, unassigned_ids, **kwargs):
        if len(routes_stops[0]) == 4:
            return FleetOptimizationResponse(
                job_id=req.job_id,
                status="TIMEOUT",
                routes=[],
                unassigned_orders=[
                    UnassignedOrder(
                        order_id=o.id,
                        order_number=o.order_number,
                        reason_code="TIMEOUT",
                        reason_message="Hết thời gian kiểm tra.",
                    )
                    for o in engine.orders
                ],
            )
        return FleetOptimizationResponse(
            job_id=req.job_id,
            status="PARTIAL",
            total_distance_km=2.0,
            total_duration_minutes=5.0,
            total_cost_vnd=150_000,
            routes=[valid_route_0],
            unassigned_orders=[
                UnassignedOrder(
                    order_id=engine.orders[1].id,
                    order_number=engine.orders[1].order_number,
                    reason_code="UNASSIGNED",
                    reason_message="Không đủ chỗ.",
                )
            ],
        )

    monkeypatch.setattr(engine, "_build_final_response", fake_build_final)
    result = engine.solve()
    assert result.status == "PARTIAL"
    assert len(result.routes) == 1
    assert [u.order_id for u in result.unassigned_orders] == [engine.orders[1].id]


def test_audited_cycle_checkpoint_handles_surplus_slots_and_filters_small_vehicles(monkeypatch):
    # 4 resource pairs for 2 orders (surplus multi-day slots), >= 10 * orders items (20 items)
    req = _independent_request(
        num_orders=2,
        num_vehicles=4,
        items_per_order=[15, 5],
        vehicle_dims=[
            (100.0, 100.0, 200.0, 5000.0),  # veh-0 too small for 15 items (30,000 cm2)
            (400.0, 200.0, 200.0, 5000.0),  # veh-1 large enough
            (100.0, 100.0, 200.0, 5000.0),  # veh-2 too small
            (400.0, 200.0, 200.0, 5000.0),  # veh-3 large enough
        ],
        vehicle_costs=[10_000, 50_000, 10_000, 50_000],
        service_days=[0, 0, 1, 1],
    )
    engine = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=5.0, random_seed=0)
    routes, missing = engine._conservative_cycle_construction(
        [engine.orders[0].id, engine.orders[1].id],
        time.perf_counter() + 3.0,
        [0, 1, 2, 3],
    )
    assert not missing
    # Oversized 15-item order must NOT be placed on small veh-0 or veh-2
    assert any(s.order_id == engine.orders[0].id for s in routes[1] + routes[3])
    assert not any(s.order_id == engine.orders[0].id for s in routes[0] + routes[2])

    # Even if construction + native search produce nothing, surplus-slot checkpoint recovers 100%
    monkeypatch.setattr(engine, "_build_hybrid_initial_solution", lambda *a, **kw: None)
    result = engine.solve()
    assert result.status == "SUCCESS"
    assert not result.unassigned_orders


def test_build_final_response_allocates_weighted_budget_to_dense_route(monkeypatch):
    req = _independent_request(num_orders=2, num_vehicles=2, items_per_order=[2, 45])
    engine = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=8.0, random_seed=0)
    routes_stops = [_pair_stops_for(engine, 0), _pair_stops_for(engine, 1)]

    recorded_budgets: Dict[int, float] = {}

    def spy_validate(vehicle_index, actions, max_time_seconds=None):
        recorded_budgets[vehicle_index] = float(max_time_seconds or 0.0)
        return SpatialValidationResult(is_valid=True, step_states=[])

    monkeypatch.setattr(engine, "_validate_spatial_actions", spy_validate)
    res = engine._build_final_response(
        routes_stops,
        [],
        include_benchmarks=False,
        spatial_time_budget_seconds=3.2,
    )
    assert res.status == "SUCCESS"
    assert recorded_budgets[1] > 1.5
    assert recorded_budgets[1] > recorded_budgets[0]


def test_solve_hybrid_alns_respects_tight_budget_with_complete_warm_start(monkeypatch):
    import app.hybrid_alns.solver as solver_mod
    from app.hybrid_alns.greedy_insertion import solve_greedy

    # 20 orders x 8 items = 160 items where an un-deadlined solve_greedy rerun would overrun
    positions = [0] + [1 + i for i in range(40)]
    locs = [HybridLocationPoint(id=f"n{i}", name=f"N{i}", latitude=10.0, longitude=106.0) for i in positions]
    vehicles = [
        HybridVehicle(
            id=f"v{k}",
            plate_number=f"29B-00{k}",
            depot=locs[0],
            length_cm=600.0,
            width_cm=220.0,
            height_cm=210.0,
            payload_limit_kg=6000.0,
            fuel_consumption_liters_per_100_km=12.0,
            fixed_operating_cost_vnd=120_000,
        )
        for k in range(4)
    ]
    drivers = [
        HybridDriverOption(id=f"d{k}", full_name=f"D{k}", fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=0)
        for k in range(4)
    ]
    orders = [
        HybridOrderPair(
            id=f"o{i}",
            order_number=f"o{i}",
            pickup_location=locs[1 + 2 * i],
            delivery_location=locs[2 + 2 * i],
            pickup_window_end_sec=28800,
            delivery_window_end_sec=43200,
            service_time_sec=30,
            items=[
                HybridCargoItem(
                    id=f"o{i}-c{j}",
                    order_id=f"o{i}",
                    length_cm=35.0,
                    width_cm=35.0,
                    height_cm=20.0,
                    weight_kg=5.0,
                )
                for j in range(8)
            ],
        )
        for i in range(20)
    ]
    matrix = [[abs(x - y) * 500 for y in positions] for x in positions]
    dur = [[abs(x - y) * 30 for y in positions] for x in positions]
    node_map = {loc.id: idx for idx, loc in enumerate(locs)}
    policy = HybridCostPolicy(fuel_price_per_liter_vnd=22000, monthly_working_minutes=10560)

    warm = solve_greedy(
        vehicles,
        drivers,
        orders,
        policy,
        matrix,
        dur,
        node_map,
    )
    assert not warm.unassigned_orders

    def fail_greedy(*args, **kwargs):
        raise AssertionError("solve_greedy should not be recomputed when complete warm start is given")

    monkeypatch.setattr(solver_mod, "solve_greedy", fail_greedy)

    t0 = time.perf_counter()
    sol = solve_hybrid_alns(
        vehicles,
        drivers,
        orders,
        policy,
        matrix,
        dur,
        node_map,
        time_limit_sec=1.5,
        post_audit_reserve_sec=0.3,
        max_iterations=50,
        random_seed=0,
        initial_solution=warm,
        search_profile="historical_portfolio",
    )
    elapsed = time.perf_counter() - t0
    assert elapsed <= 2.5
    assert not sol.unassigned_orders


def test_default_request_enables_3d_any_customer_stacking_and_standard_upper_tier():
    default_item = CargoItem(
        id="def", order_id="o1", length_cm=40, width_cm=40, height_cm=20, weight_kg=10
    )
    assert default_item.cargo_kind == "STANDARD"
    assert default_item.allow_upper_tier is True

    fragile_item = CargoItem(
        id="frg",
        order_id="o1",
        length_cm=40,
        width_cm=40,
        height_cm=20,
        weight_kg=10,
        cargo_kind="FRAGILE",
    )
    assert fragile_item.allow_upper_tier is False

    protected_item = CargoItem(
        id="prt",
        order_id="o1",
        length_cm=40,
        width_cm=40,
        height_cm=20,
        weight_kg=10,
        no_top_load_requested=True,
    )
    assert protected_item.allow_upper_tier is False

    depot = LocationPoint(id="depot", name="Depot", latitude=10.76, longitude=106.66)
    locs = [
        LocationPoint(id=k, name=k, latitude=10.76 + i * 0.01, longitude=106.66)
        for i, k in enumerate(["p_base", "p_top", "d_top", "d_base"])
    ]
    vehicle = FleetVehicle(
        id="v1",
        plate_number="51C-33333",
        depot=depot,
        length_cm=110,
        width_cm=110,
        height_cm=120,
        payload_limit_kg=1000,
        fuel_consumption_liters_per_100_km=12,
        fixed_operating_cost_vnd=500_000,
    )
    driver = DriverOption(
        id="drv1",
        full_name="Driver 1",
        fixed_salary_monthly_vnd=0,
        trip_base_pay_vnd=100_000,
        per_km_pay_vnd=2_000,
    )
    orders = [
        OrderPair(
            id="o-base",
            order_number="ORD-BASE",
            pickup_location=locs[0],
            delivery_location=locs[3],
            pickup_window_start_sec=0,
            pickup_window_end_sec=1000,
            delivery_window_start_sec=3000,
            delivery_window_end_sec=10000,
            pickup_service_time_sec=60,
            delivery_service_time_sec=60,
            items=[
                CargoItem(
                    id="base-box",
                    order_id="o-base",
                    customer_id="cust-A",
                    length_cm=100,
                    width_cm=100,
                    height_cm=30,
                    weight_kg=100,
                    allow_upper_tier=False,
                    max_top_load_g=29000,
                )
            ],
        ),
        OrderPair(
            id="o-top",
            order_number="ORD-TOP",
            pickup_location=locs[1],
            delivery_location=locs[2],
            pickup_window_start_sec=0,
            pickup_window_end_sec=3000,
            delivery_window_start_sec=0,
            delivery_window_end_sec=2800,
            pickup_service_time_sec=60,
            delivery_service_time_sec=60,
            items=[
                CargoItem(
                    id="top-box",
                    order_id="o-top",
                    customer_id="cust-B",
                    length_cm=60,
                    width_cm=60,
                    height_cm=20,
                    weight_kg=15,
                )
            ],
        ),
    ]
    dist = [[0 if i == j else 3000 for j in range(5)] for i in range(5)]
    dur = [[0 if i == j else 300 for j in range(5)] for i in range(5)]
    policy = CostPolicy(fuel_price_per_liter_vnd=23000, monthly_working_minutes=10560)

    # Omitting demo_stacking activates 3D default (3 tiers, 5.0cm, ANY_CUSTOMER)
    req_default_3d = FleetOptimizationRequest(
        job_id="default-3d-check",
        vehicles=[vehicle],
        drivers=[driver],
        orders=orders,
        policy=policy,
        max_time_seconds=8,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    assert req_default_3d.demo_stacking == DemoStackingPolicy(
        max_tiers=3, lift_clearance_cm=5.0, owner_mode="ANY_CUSTOMER"
    )
    res_3d = PackingAwareHybridALNSOptimizer(
        req_default_3d, time_budget_seconds=4.0, random_seed=0
    ).solve()
    assert res_3d.status == "SUCCESS"
    assert not res_3d.unassigned_orders
    placed_all = [
        p
        for r in res_3d.routes
        for st in r.spatial_validation.step_states
        for p in st.placed_items
    ]
    assert any(
        p.item_id == "top-box" and p.z == 30.0 and p.support_item_id == "base-box"
        for p in placed_all
    )

    # Explicit demo_stacking=None opts out to 2D non-stacking
    req_2d_opt_out = FleetOptimizationRequest(
        job_id="explicit-2d-opt-out",
        vehicles=[vehicle],
        drivers=[driver],
        orders=orders,
        demo_stacking=None,
        policy=policy,
        max_time_seconds=8,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    assert req_2d_opt_out.demo_stacking is None
    res_2d = PackingAwareHybridALNSOptimizer(
        req_2d_opt_out, time_budget_seconds=4.0, random_seed=0
    ).solve()
    assert res_2d.status == "PARTIAL"
    assert len(res_2d.unassigned_orders) == 1


def test_hybrid_alns_solver_skips_greedy_at_50_orders_with_initial_solution(monkeypatch):
    import app.hybrid_alns.solver as solver_mod
    from app.hybrid_alns.greedy_insertion import solve_greedy

    req = _independent_request(
        num_orders=50,
        num_vehicles=4,
        items_per_order=[1] * 50,
        service_days=[0, 0, 1, 1],
    )
    for v in req.vehicles[:2]:
        v.available_start_sec = 0
        v.available_end_sec = 36_000
    for v in req.vehicles[2:]:
        v.available_start_sec = 86_400
        v.available_end_sec = 86_400 + 36_000
    for o in req.orders[25:]:
        o.pickup_window_start_sec = 86_400
        o.pickup_window_end_sec = 86_400 + 28_800
        o.delivery_window_start_sec = 86_400
        o.delivery_window_end_sec = 86_400 + 36_000
    vehicles, drivers, orders, policy, dist, dur, node_map = convert_request_to_hybrid(req)

    warm = solve_greedy(vehicles, drivers, orders, policy, dist, dur, node_map)
    assert not warm.unassigned_orders
    assert len(warm.routes) >= 2

    def fail_greedy(*_args, **_kwargs):
        raise AssertionError("solve_greedy must be skipped for >= 50 orders with complete warm start")

    monkeypatch.setattr(solver_mod, "solve_greedy", fail_greedy)

    sol = solve_hybrid_alns(
        vehicles,
        drivers,
        orders,
        policy,
        dist,
        dur,
        node_map,
        time_limit_sec=9.0,
        post_audit_reserve_sec=0.5,
        max_iterations=1,
        random_seed=0,
        initial_solution=warm,
        search_profile="historical_portfolio",
    )
    assert not sol.unassigned_orders


def test_rolling_last_order_is_inserted_before_destroy_and_survives_cheaper_partial_move(monkeypatch):
    from app.hybrid_alns.solver import HybridALNSSolver
    from app.hybrid_alns.greedy_insertion import solve_greedy

    request = _independent_request(num_orders=50, num_vehicles=4, items_per_order=[1] * 50)
    vehicles, drivers, orders, policy, dist, dur, node_map = convert_request_to_hybrid(request)
    warm = solve_greedy(vehicles, drivers, orders[:-1], policy, dist, dur, node_map)
    assert not warm.unassigned_orders
    warm.unassigned_orders = [orders[-1].id]
    solver = HybridALNSSolver(
        vehicles, drivers, orders, policy, dist, dur, node_map,
        time_limit_sec=8.0, max_iterations=1, initial_solution=warm,
        has_verified_plan=True, is_rolling=True,
    )
    observed = []

    def failed_repair(routes, pending, removed, operator, deadline):
        observed.append(list(pending))
        return routes, list(removed)

    monkeypatch.setattr(solver, '_repair_alns_move', failed_repair)
    result = solver.solve()
    assert observed == [[]]
    assert not result.unassigned_orders
    assert result.solution_audited and result.is_spatial_valid and result.is_temporally_valid


def test_rolling_partial_verified_warm_start_enters_alns_without_reconstructing(monkeypatch):
    from app.hybrid_alns import solver as solver_mod
    from app.hybrid_alns.greedy_insertion import solve_greedy

    request = _independent_request(num_orders=50, num_vehicles=4, items_per_order=[1] * 50)
    vehicles, drivers, orders, policy, dist, dur, node_map = convert_request_to_hybrid(request)
    warm = solve_greedy(vehicles, drivers, orders[:10], policy, dist, dur, node_map)
    assert warm.routes and not warm.unassigned_orders
    warm.unassigned_orders = [order.id for order in orders[10:]]

    def no_rebuild(*args, **kwargs):
        raise AssertionError('A verified rolling seed must go directly to ALNS')

    monkeypatch.setattr(solver_mod, 'solve_greedy', no_rebuild)
    monkeypatch.setattr(solver_mod.HybridALNSSolver, '_construct_structured_solutions', no_rebuild)
    solver = solver_mod.HybridALNSSolver(
        vehicles, drivers, orders, policy, dist, dur, node_map,
        time_limit_sec=5.0, max_iterations=1, initial_solution=warm,
        has_verified_plan=True, is_rolling=True,
    )
    repair_calls = []
    original_repair = solver._repair_alns_move

    def record_repair(*args, **kwargs):
        repair_calls.append(True)
        return original_repair(*args, **kwargs)

    monkeypatch.setattr(solver, '_repair_alns_move', record_repair)
    result = solver.solve()
    assert repair_calls
    assert result.routes


def test_50_orders_uses_75pct_savings_budget_and_skips_span_append(monkeypatch):
    import app.hybrid_alns_engine as engine_mod

    req = _independent_request(
        num_orders=50,
        num_vehicles=4,
        items_per_order=[1] * 50,
        service_days=[0, 0, 1, 1],
    )
    req.demo_stacking = None
    engine = PackingAwareHybridALNSOptimizer(
        req, time_budget_seconds=30.0, should_split_orders=False, include_benchmarks=False
    )
    vehicles, drivers, hybrid_orders, *_ = convert_request_to_hybrid(req)
    pickup_keys = {o.id: o.pickup_location.id for o in hybrid_orders}
    delivery_keys = {o.id: o.delivery_location.id for o in hybrid_orders}

    # Build a valid 2-day Savings result (day 0 + day 1 -> sav_span == 2) without missing orders.
    day0_stops = []
    for o in engine.orders[:25]:
        p, d = engine._stop_templates_by_order_id[o.id]
        day0_stops.extend([p.model_copy(), d.model_copy()])
    day1_stops = []
    for o in engine.orders[25:]:
        p, d = engine._stop_templates_by_order_id[o.id]
        day1_stops.extend([p.model_copy(), d.model_copy()])
    sched0 = engine._schedule_stops(0, day0_stops)
    sched2 = engine._schedule_stops(2, day1_stops)
    assert sched0 is not None and sched2 is not None
    canned_routes = [sched0[0], [], sched2[0], []]

    captured = {}

    def fake_savings(_eng, _veh_indices, deadline, **_kwargs):
        captured["savings_budget"] = deadline - time.perf_counter()
        return canned_routes, []

    monkeypatch.setattr(engine_mod, "build_savings_routes", fake_savings)
    monkeypatch.setattr(
        engine,
        "_append_delivery_cycles",
        lambda *_a, **_k: (_ for _ in ()).throw(
            AssertionError("_append_delivery_cycles must not run solely due to sav_span > 1")
        ),
    )
    greedy_construction_calls = []
    orig_greedy = engine._repair_greedy_insert

    def spy_greedy(routes_stops, pending_ids, *args, **kwargs):
        if pending_ids:
            greedy_construction_calls.append((sum(bool(r) for r in routes_stops), len(pending_ids)))
        return orig_greedy(routes_stops, pending_ids, *args, **kwargs)

    monkeypatch.setattr(engine, "_repair_greedy_insert", spy_greedy)
    from app.ils_engine import PackingAwareILSOptimizer

    monkeypatch.setattr(engine, "_consolidate_delivery_cycles", lambda routes, *_a: routes)
    monkeypatch.setattr(engine, "_consolidate_across_routes", lambda routes, *_a: routes)
    monkeypatch.setattr(engine, "_compress_service_days", lambda routes, *_a: routes)
    monkeypatch.setattr(engine, "_optimize_production_vehicles", lambda *_a: None)
    monkeypatch.setattr(engine, "_production_vehicle_reassignment", lambda *_a: None)
    monkeypatch.setattr(PackingAwareILSOptimizer, "_best_relocation", lambda *_a, **_k: None)
    monkeypatch.setattr(engine, "_try_route_elimination", lambda *_a, **_k: None)
    monkeypatch.setattr(engine, "_try_order_swap_1_1", lambda *_a, **_k: None)
    monkeypatch.setattr(engine, "_try_vehicle_reassignment", lambda *_a, **_k: None)
    monkeypatch.setattr(engine, "_destroy_random", lambda routes, *_a, **_k: (routes, []))

    search_deadline = time.perf_counter() + 20.0
    sol = engine._build_hybrid_initial_solution(
        vehicles,
        drivers,
        [0, 1, 2, 3],
        pickup_keys,
        delivery_keys,
        search_deadline=search_deadline,
    )
    assert sol is not None
    assert not sol.unassigned_orders
    assert greedy_construction_calls == []
    # 75% of 20s == 15s (exceeds old 42% cap of 12s).
    assert 13.5 <= captured["savings_budget"] <= 15.5


def test_below_50_orders_keeps_greedy_initial_construction(monkeypatch):
    import app.hybrid_alns_engine as engine_mod

    req = _independent_request(num_orders=49, num_vehicles=4, items_per_order=[1] * 49)
    req.demo_stacking = None
    engine = PackingAwareHybridALNSOptimizer(
        req, time_budget_seconds=2.0, should_split_orders=False, include_benchmarks=False
    )
    vehicles, drivers, hybrid_orders, *_ = convert_request_to_hybrid(req)
    pickup_keys = {o.id: o.pickup_location.id for o in hybrid_orders}
    delivery_keys = {o.id: o.delivery_location.id for o in hybrid_orders}

    monkeypatch.setattr(
        engine_mod,
        "build_savings_routes",
        lambda *_a, **_k: (_ for _ in ()).throw(
            AssertionError("build_savings_routes must not run for < 50 orders")
        ),
    )
    greedy_calls = []
    orig_greedy = engine._repair_greedy_insert

    def spy_greedy(*args, **kwargs):
        greedy_calls.append(True)
        return orig_greedy(*args, **kwargs)

    monkeypatch.setattr(engine, "_repair_greedy_insert", spy_greedy)
    sol = engine._build_hybrid_initial_solution(
        vehicles,
        drivers,
        [0, 1, 2, 3],
        pickup_keys,
        delivery_keys,
        search_deadline=time.perf_counter() + 1.5,
    )
    assert sol is not None
    assert greedy_calls


def test_multiple_pending_rolling_orders_complete_before_alns_iteration_one(monkeypatch):
    from app.hybrid_alns.solver import HybridALNSSolver
    from app.hybrid_alns.greedy_insertion import solve_greedy

    request = _independent_request(num_orders=50, num_vehicles=4, items_per_order=[1] * 50)
    vehicles, drivers, orders, policy, dist, dur, node_map = convert_request_to_hybrid(request)
    warm = solve_greedy(vehicles, drivers, orders[:-3], policy, dist, dur, node_map)
    assert not warm.unassigned_orders
    warm.unassigned_orders = [order.id for order in orders[-3:]]
    solver = HybridALNSSolver(
        vehicles,
        drivers,
        orders,
        policy,
        dist,
        dur,
        node_map,
        time_limit_sec=10.0,
        max_iterations=1,
        initial_solution=warm,
        has_verified_plan=True,
        is_rolling=True,
    )
    observed = []

    def record_repair(routes, pending, removed, operator, deadline):
        observed.append(list(pending))
        return routes, list(removed)

    monkeypatch.setattr(solver, "_repair_alns_move", record_repair)
    result = solver.solve()
    assert observed == [[]]
    assert not result.unassigned_orders
    assert result.solution_audited and result.is_spatial_valid and result.is_temporally_valid


def test_first_alns_iteration_completes_two_volume_overflows_at_112_sources():
    from app.hybrid_alns.greedy_insertion import solve_greedy
    from app.hybrid_alns.solver import HybridALNSSolver
    from app.request_preprocessor import balanced_split_seed, find_oversized_splittable_order_ids

    req = _independent_request(num_orders=112, num_vehicles=8, items_per_order=[1] * 110 + [10, 9],
                               vehicle_dims=[(820, 235, 230, 8000)] * 8)
    for n, order in enumerate(req.orders[:110]):
        order.allowed_source_vehicle_ids = [req.vehicles[n % 6].id]
    for order, start in zip(req.orders[-2:], (124, 134)):
        order.allowed_source_vehicle_ids = [v.id for v in req.vehicles[-2:]]
        for n, item in enumerate(order.items):
            item.length_cm = start + n
            item.width_cm = 190 + n % 4 if start == 124 else 194 + n % 5
            item.height_cm = 192 + n % 5 if start == 124 else 188 + 3 * (n % 4)
    held, _ = find_oversized_splittable_order_ids(req)
    assert held == {o.id for o in req.orders[-2:]}
    expanded = balanced_split_seed(req, held, time.perf_counter() + 5)
    assert expanded is not None
    vehicles, drivers, orders, policy, dist, dur, nodes = convert_request_to_hybrid(expanded)
    warm = solve_greedy(vehicles, drivers, orders[:110], policy, dist, dur, nodes)
    assert not warm.unassigned_orders
    warm.unassigned_orders = [o.id for o in orders[110:]]
    assert len(warm.unassigned_orders) == 4
    solver = HybridALNSSolver(
        vehicles, drivers, orders, policy, dist, dur, nodes, time_limit_sec=60,
        max_iterations=1, initial_solution=warm, has_verified_plan=True, is_rolling=True,
    )
    result = solver.solve()
    assert not result.unassigned_orders
    assert result.solution_audited and result.is_spatial_valid and result.is_temporally_valid
    expected = sorted(i.id for o in req.orders for i in o.items)
    assert sorted(i for r in result.routes for s in r.stops for i in s.items_loaded) == expected
    assert sorted(i for r in result.routes for s in r.stops for i in s.items_unloaded) == expected


def test_complete_pending_orders_ruins_blockers_when_direct_insert_fails(monkeypatch):
    from app.hybrid_alns.solver import HybridALNSSolver
    from app.hybrid_alns.greedy_insertion import solve_greedy

    # Truck 0 (400kg) holds two 200kg orders; pending order (200kg) is restricted to Truck 0 only,
    # and overlapping pickup [0, 200] + late delivery [2000, 3600] prevent sequential trips on Truck 0.
    # Pass 1 cannot place pending on Truck 0 or Truck 1; Pass 2 must shift one 200kg order
    # to idle Truck 1 and place the pending order on Truck 0 so all orders are complete before loop.
    request = _independent_request(num_orders=3, num_vehicles=2, items_per_order=[1] * 3)
    vehicles = [
        v.model_copy(update={"payload_limit_kg": 400.0})
        for v in request.vehicles
    ]
    base_v0_id = vehicles[0].source_vehicle_id or vehicles[0].id
    orders = [
        request.orders[0].model_copy(update={
            "pickup_window_start_sec": 0,
            "pickup_window_end_sec": 200,
            "delivery_window_start_sec": 2_000,
            "delivery_window_end_sec": 3_600,
            "items": [request.orders[0].items[0].model_copy(update={"weight_kg": 200.0})],
        }),
        request.orders[1].model_copy(update={
            "pickup_window_start_sec": 0,
            "pickup_window_end_sec": 200,
            "delivery_window_start_sec": 2_000,
            "delivery_window_end_sec": 3_600,
            "items": [request.orders[1].items[0].model_copy(update={"weight_kg": 200.0})],
        }),
        request.orders[2].model_copy(update={
            "allowed_source_vehicle_ids": [base_v0_id],
            "pickup_window_start_sec": 0,
            "pickup_window_end_sec": 200,
            "delivery_window_start_sec": 2_000,
            "delivery_window_end_sec": 3_600,
            "items": [request.orders[2].items[0].model_copy(update={"weight_kg": 200.0})],
        }),
    ]
    full_req = request.model_copy(update={"vehicles": vehicles, "orders": orders})
    h_veh, h_drv, h_ord, policy, dist, dur, node_map = convert_request_to_hybrid(full_req)
    warm = solve_greedy(h_veh[:1], h_drv[:1], h_ord[:2], policy, dist, dur, node_map)
    assert len(warm.routes) == 1 and not warm.unassigned_orders
    warm.unassigned_orders = [h_ord[2].id]
    solver = HybridALNSSolver(
        h_veh,
        h_drv,
        h_ord,
        policy,
        dist,
        dur,
        node_map,
        time_limit_sec=6.0,
        max_iterations=1,
        initial_solution=warm,
        has_verified_plan=True,
        is_rolling=True,
    )
    observed = []

    def record_repair(routes, pending, removed, operator, deadline):
        observed.append(list(pending))
        return routes, list(removed)

    monkeypatch.setattr(solver, "_repair_alns_move", record_repair)
    result = solver.solve()
    assert observed == [[]]
    assert not result.unassigned_orders


def _make_single_order_stub_route(req, order_idx: int = 0):
    from app.models import OptimizedRoute, ScheduledStop, SpatialValidationResult

    v = req.vehicles[0]
    order = req.orders[order_idx]
    return OptimizedRoute(
        route_id=v.id,
        vehicle_id=v.id,
        plate_number=v.plate_number,
        vehicle_length_cm=v.length_cm,
        vehicle_width_cm=v.width_cm,
        service_day_index=v.service_day_index,
        start_time_sec=0,
        end_time_sec=100,
        total_distance_km=1.0,
        total_duration_minutes=1.0,
        spatial_validation=SpatialValidationResult(is_valid=True, step_states=[]),
        stops=[
            ScheduledStop(
                sequence=1,
                stop_type="PICKUP",
                location_id=order.pickup_location.id,
                location_name=order.pickup_location.name,
                latitude=order.pickup_location.latitude,
                longitude=order.pickup_location.longitude,
                order_id=order.id,
                arrival_time_sec=10,
                departure_time_sec=20,
                items_loaded=[order.items[0].id],
            ),
            ScheduledStop(
                sequence=2,
                stop_type="DELIVERY",
                location_id=order.delivery_location.id,
                location_name=order.delivery_location.name,
                latitude=order.delivery_location.latitude,
                longitude=order.delivery_location.longitude,
                order_id=order.id,
                arrival_time_sec=30,
                departure_time_sec=40,
                items_unloaded=[order.items[0].id],
            ),
        ],
    )


def test_rolling_split_repair_keeps_every_package_when_repartitioning():
    from app.multi_start import _joint_split_seed, _is_plan_complete_for_request
    from app.residual_order_split import partition_phase1_request

    req = _independent_request(num_orders=5, num_vehicles=3, items_per_order=[1, 1, 1, 6, 6])
    req.rolling_next_dispatch_sec = 86400
    for order, vehicle in zip(req.orders[:3], req.vehicles):
        order.allowed_source_vehicle_ids = [vehicle.id]
    for order in req.orders[3:]:
        for item in order.items:
            item.length_cm, item.width_cm, item.height_cm = 185, 205, 195
    held = {o.id for o in req.orders[3:]}
    base, _ = partition_phase1_request(req, held)
    warm = PackingAwareHybridALNSOptimizer(
        base, construction_only=True, include_benchmarks=False, should_split_orders=False,
        time_budget_seconds=5,
    ).solve()
    assert len(warm.routes) == 3
    first = _joint_split_seed(req, warm, held, 3, time.perf_counter() + 6, None)
    assert first is not None and _is_plan_complete_for_request(req, first[1])
    assert len(first[0].orders) == 9
    before = first[1].model_dump()
    next_move = _joint_split_seed(req, first[1], held, 7, time.perf_counter() + 6, None)
    assert next_move is not None and _is_plan_complete_for_request(req, next_move[1])
    assert sorted(len(o.items) for o in next_move[0].orders if o.split_group_id) == [2, 2, 2, 3, 3]
    assert next_move[1].planning_objective.selection_score_vnd < first[1].planning_objective.selection_score_vnd
    assert first[1].model_dump() == before
    expired = _joint_split_seed(req, first[1], held, 7, time.perf_counter() - 1, None)
    assert expired is not None and expired[1] is first[1]


def test_volume_seed_keeps_every_unplaced_package_pending_at_savings_handoff():
    from app.multi_start import _joint_split_seed

    req = _independent_request(num_orders=3, num_vehicles=2, items_per_order=[1, 2, 2])
    req.rolling_next_dispatch_sec = 86400
    for order in req.orders[1:]:
        for item in order.items:
            item.length_cm, item.width_cm, item.height_cm = 400, 200, 200
    warm = FleetOptimizationResponse(
        job_id=req.job_id, status="SUCCESS", routes=[_make_single_order_stub_route(req)]
    )
    prepared = _joint_split_seed(req, warm, {o.id for o in req.orders[1:]}, 0, time.perf_counter() + 8, None)
    assert prepared is not None
    expanded, pending = prepared
    assert warm.status == "SUCCESS" and not warm.unassigned_orders
    assert pending.status == "PARTIAL"
    ids = {u.order_id for u in pending.unassigned_orders}
    assert len(ids) == 4
    assert sorted(i.id for o in expanded.orders if o.id in ids for i in o.items) == sorted(
        i.id for o in req.orders[1:] for i in o.items
    )


def test_joint_split_seed_rolling_skips_deferred_orders_and_respects_deadline(monkeypatch):
    from types import SimpleNamespace
    from app import multi_start as ms_mod
    from app.models import FleetOptimizationResponse

    base = _independent_request(num_orders=3, num_vehicles=2, items_per_order=[1, 2, 1])
    big_items = [
        base.orders[1].items[0].model_copy(update={"weight_kg": 450.0}),
        base.orders[1].items[1].model_copy(update={"weight_kg": 450.0}),
    ]
    orders = [
        base.orders[0],
        base.orders[1].model_copy(update={"items": big_items}),
        base.orders[2],
    ]
    rolling_req = base.model_copy(
        update={
            "orders": orders,
            "rolling_next_dispatch_sec": 86_400,
            "rolling_required_order_ids": [orders[0].id],
        }
    )
    stub_route = _make_single_order_stub_route(rolling_req, 0)
    plan = FleetOptimizationResponse(
        job_id=rolling_req.job_id,
        status="PARTIAL",
        routes=[stub_route],
        unassigned_orders=[],
        total_distance_km=1.0,
        total_duration_minutes=1.0,
        total_cost_vnd=10_000,
    )
    recorded_allow: list[bool] = []
    presplit_calls: list[dict] = []
    insertion_deadlines = []

    def fake_assign(full, cur_plan, *, holdout_order_ids, allow_non_oversized_unassigned, **_kw):
        insertion_deadlines.append(_kw["deadline"])
        recorded_allow.append(allow_non_oversized_unassigned)
        return (
            cur_plan,
            full,
            SimpleNamespace(
                split_order_ids=set(),
                rolled_back_order_ids=tuple(sorted(holdout_order_ids)) + (orders[2].id,),
            ),
        )

    def fake_presplit(req, *, force_split_order_ids=(), target_order_ids=(), deadline=None, **_kw):
        presplit_calls.append(
            {
                "force": set(force_split_order_ids),
                "target": set(target_order_ids),
                "deadline": deadline,
            }
        )
        return SimpleNamespace(request=req)

    monkeypatch.setattr(ms_mod, "assign_residual_orders_dynamically", fake_assign)
    monkeypatch.setattr(ms_mod, "split_orders_within_deadline", fake_presplit)

    out_ok = ms_mod._joint_split_seed(
        rolling_req,
        plan,
        holdouts={orders[1].id},
        seed=0,
        deadline=time.perf_counter() + 10.0,
        should_stop=None,
    )
    assert out_ok is not None
    assert recorded_allow == [False, False]
    assert len(presplit_calls) == 1
    assert presplit_calls[0]["force"] == {orders[1].id}
    assert orders[2].id not in presplit_calls[0]["force"]

    # Simulate insertion consuming its entire allowance. Even then the rolling
    # worker must still have time to hand split parts to ALNS.
    with monkeypatch.context() as clock:
        now = [100.0]
        clock.setattr(ms_mod.time, "perf_counter", lambda: now[0])

        def exhaust_insert_budget(*args, **kwargs):
            now[0] = kwargs["deadline"]
            return fake_assign(*args, **kwargs)

        clock.setattr(ms_mod, "assign_residual_orders_dynamically", exhaust_insert_budget)
        presplit_calls.clear()
        ms_mod._joint_split_seed(rolling_req, plan, {orders[1].id}, 1, 110.0, None)
        assert len(presplit_calls) == 1
        assert insertion_deadlines[-1] < presplit_calls[0]["deadline"] <= 110.0
        assert presplit_calls[0]["target"] == {orders[1].id}

    presplit_calls.clear()
    out_expired = ms_mod._joint_split_seed(
        rolling_req,
        plan,
        holdouts={orders[1].id},
        seed=0,
        deadline=time.perf_counter() - 0.1,
        should_stop=None,
    )
    assert out_expired is not None
    assert presplit_calls == []


def test_solve_hybrid_worker_bundle_forwards_verified_rolling_partial_live_updates(monkeypatch):
    from multiprocessing import Queue
    from app import multi_start as ms_mod
    from app.models import FleetOptimizationResponse

    base = _independent_request(num_orders=3, num_vehicles=1, items_per_order=[1, 1, 1])
    rolling_req = base.model_copy(
        update={
            "rolling_next_dispatch_sec": 86_400,
            "rolling_required_order_ids": [base.orders[0].id],
        }
    )

    class FakeHybridOptimizer:
        def __init__(self, req, **_kwargs):
            self.req = req
            self.cb = _kwargs.get("progress_callback")

        def solve(self, **_kwargs):
            if self.cb is not None:
                self.cb(
                    {
                        "verified": True,
                        "phase": "ALNS",
                        "served_count": 2,
                        "unassigned_count": 1,
                        "served_source_count": 2,
                        "unassigned_source_count": 1,
                        "missing_required_count": 0,
                        "est_sel_score": 120_000,
                        "est_cost_vnd": 120_000,
                        "active_routes": 1,
                    }
                )
            return FleetOptimizationResponse(
                job_id=self.req.job_id,
                status="PARTIAL",
                routes=[],
                unassigned_orders=[],
                total_distance_km=0.0,
                total_duration_minutes=0.0,
                total_cost_vnd=120_000,
            )

    monkeypatch.setattr(ms_mod, "PackingAwareHybridALNSOptimizer", FakeHybridOptimizer)
    monkeypatch.setattr(ms_mod, "_joint_split_seed", lambda full, plan, *_a, **_kw: (full, plan))
    monkeypatch.setattr(
        ms_mod,
        "apply_planning_objective",
        lambda _req, resp: type("Obj", (), {"selection_score_vnd": resp.total_cost_vnd, "extra_order_trips": 0})(),
    )
    monkeypatch.setattr(ms_mod, "_rolling_plan", lambda _req, resp: resp)

    seed_route = _make_single_order_stub_route(rolling_req, 0)
    seed_plan = FleetOptimizationResponse(
        job_id=rolling_req.job_id,
        status="PARTIAL",
        routes=[seed_route],
        unassigned_orders=[],
        total_distance_km=1.0,
        total_duration_minutes=1.0,
        total_cost_vnd=150_000,
    )
    progress_q: Queue = Queue()
    ms_mod._solve_hybrid_worker_bundle(
        rolling_req.model_dump(mode="json"),
        rolling_req.model_dump(mode="json"),
        0,
        5.0,
        seed_plan.model_dump(mode="json"),
        progress_queue=progress_q,
        joint_holdouts=(rolling_req.orders[1].id,),
    )
    emitted = []
    while not progress_q.empty():
        emitted.append(progress_q.get_nowait())
    verified_events = [e for e in emitted if e.get("verified") is True and e.get("joint") is True]
    assert verified_events
    assert verified_events[0]["served_count"] == 2
    assert verified_events[0]["unassigned_count"] == 1


def test_build_final_response_keeps_better_partial_rolling_candidate_over_polish_checkpoint(monkeypatch):
    from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
    from app.models import SpatialValidationResult

    base = _independent_request(num_orders=3, num_vehicles=2, items_per_order=[1, 1, 1])
    rolling_req = base.model_copy(
        update={
            "rolling_next_dispatch_sec": 86_400,
            "rolling_required_order_ids": [base.orders[0].id],
        }
    )
    engine = PackingAwareHybridALNSOptimizer(rolling_req, include_benchmarks=False)
    monkeypatch.setattr(
        engine,
        "_validate_spatial_actions",
        lambda *_a, **_kw: SpatialValidationResult(is_valid=True, step_states=[]),
    )

    p0, d0 = engine._stop_templates_by_order_id[rolling_req.orders[0].id]
    p1, d1 = engine._stop_templates_by_order_id[rolling_req.orders[1].id]
    partial_checkpoint = engine._build_final_response(
        [[p0, d0], []],
        [rolling_req.orders[1].id, rolling_req.orders[2].id],
        include_benchmarks=False,
        allow_route_salvage=False,
    )
    assert len(partial_checkpoint.unassigned_orders) == 2

    improved = engine._build_final_response(
        [[p0, d0], [p1, d1]],
        [rolling_req.orders[2].id],
        include_benchmarks=False,
        polish_checkpoint=(time.perf_counter() + 10.0, partial_checkpoint),
        allow_route_salvage=False,
    )
    assert len(improved.routes) == 2
    assert [u.order_id for u in improved.unassigned_orders] == [rolling_req.orders[2].id]


def test_hybrid_alns_sanitize_split_groups_cleans_partial_split_fragments():
    from app.hybrid_alns.solver import HybridALNSSolver

    base = _independent_request(num_orders=2, num_vehicles=1, items_per_order=[1, 1])
    split_orders = [
        base.orders[0].model_copy(
            update={"id": "ord-1::split:1", "source_order_id": "ord-1", "split_group_id": "grp-1"}
        ),
        base.orders[1].model_copy(
            update={"id": "ord-1::split:2", "source_order_id": "ord-1", "split_group_id": "grp-1"}
        ),
    ]
    req = base.model_copy(update={"orders": split_orders, "rolling_next_dispatch_sec": 86_400})
    h_veh, h_drv, h_ord, policy, dist, dur, node_map = convert_request_to_hybrid(req)
    solver = HybridALNSSolver(
        h_veh, h_drv, h_ord, policy, dist, dur, node_map, time_limit_sec=2.0, is_rolling=True
    )
    p1, d1 = solver._make_stops(h_ord[0])
    routes = [[p1, d1]]
    cleaned_routes, cleaned_unassigned = solver._sanitize_split_groups(routes, ["ord-1::split:2"])
    assert cleaned_routes == [[]]
    assert set(cleaned_unassigned) == {"ord-1::split:1", "ord-1::split:2"}


def test_rolling_live_checkpoint_survives_windows_reader_lock(tmp_path, monkeypatch):
    from app import plan_backup
    from app.models import FleetOptimizationResponse

    monkeypatch.setattr(plan_backup, "_BACKUP_ROOT", tmp_path)
    request = _independent_request(num_orders=1, num_vehicles=1, items_per_order=[1]).model_copy(
        update={"job_id": "live-reader", "rolling_next_dispatch_sec": 86400},
    )
    plan = FleetOptimizationResponse(
        job_id=request.job_id, status="SUCCESS", routes=[_make_single_order_stub_route(request)],
        total_distance_km=1.0, total_duration_minutes=1.0, total_cost_vnd=5000,
    )
    key = "hybrid-seed-3-live"
    old = plan_backup.save_verified_plan_backup(request, strategy_key=key, strategy_label="live", plan=plan)
    assert old is not None
    replace = plan_backup.os.replace

    def locked(source, target):
        if target == old:
            error = PermissionError("reader holds old checkpoint")
            error.winerror = 5
            raise error
        replace(source, target)

    monkeypatch.setattr(plan_backup.os, "replace", locked)
    better = plan.model_copy(update={"total_cost_vnd": 4000})
    new = plan_backup.save_verified_plan_backup(request, strategy_key=key, strategy_label="live", plan=better)
    assert new is not None and new != old and old.exists()
    loaded = plan_backup.load_verified_plan_backups(request, worker="hybrid-seed-3")
    assert sorted(entry[2].total_cost_vnd for entry in loaded) == [4000, 5000]
    assert not plan_backup.load_verified_plan_backups(request, worker="hybrid-seed-30")


def test_backup_request_allows_parent_to_load_joint_split_live_backups(monkeypatch):
    from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
    from app.models import SpatialValidationResult
    from app.plan_backup import cleanup_verified_plan_backups, load_verified_plan_backups, save_verified_plan_backup

    raw_req = _independent_request(num_orders=2, num_vehicles=2, items_per_order=[1, 1])
    raw_req = raw_req.model_copy(
        update={
            "job_id": "backup-joint-test",
            "rolling_next_dispatch_sec": 86_400,
            "rolling_required_order_ids": [raw_req.orders[0].id],
        }
    )
    split_orders = [
        raw_req.orders[0].model_copy(
            update={"id": "ord-0::split:1", "source_order_id": raw_req.orders[0].id, "split_group_id": "g0"}
        ),
        raw_req.orders[1].model_copy(
            update={"id": "ord-0::split:2", "source_order_id": raw_req.orders[0].id, "split_group_id": "g0"}
        ),
    ]
    expanded_req = raw_req.model_copy(update={"orders": split_orders})
    cleanup_verified_plan_backups(raw_req)
    try:
        engine = PackingAwareHybridALNSOptimizer(
            expanded_req,
            include_benchmarks=False,
            backup_request=raw_req,
        )
        monkeypatch.setattr(
            engine,
            "_validate_spatial_actions",
            lambda *_a, **_kw: SpatialValidationResult(is_valid=True, step_states=[]),
        )
        p0, d0 = engine._stop_templates_by_order_id["ord-0::split:1"]
        p1, d1 = engine._stop_templates_by_order_id["ord-0::split:2"]
        plan = engine._build_final_response([[p0, d0], [p1, d1]], [], include_benchmarks=False)
        assert plan.status == "SUCCESS" and len(plan.routes) == 2
        saved = save_verified_plan_backup(
            engine._backup_request,
            strategy_key="hybrid-seed-0-live",
            strategy_label="live",
            plan=plan,
        )
        assert saved is not None
        loaded = load_verified_plan_backups(raw_req)
        assert len(loaded) == 1
        assert loaded[0][0] == "hybrid-seed-0-live"
    finally:
        cleanup_verified_plan_backups(raw_req)



def test_spatial_cache_shallow_clone_isolates_step_metadata():
    from app.models import CargoItem, StopAction, VehicleFloor
    from app.spatial_cache import SpatialValidationCache
    from app.stacking import validate_stop_actions

    cache = SpatialValidationCache(max_entries=8)
    vehicle = VehicleFloor(
        id="v1",
        plate_number="51A-0001",
        length_cm=400.0,
        width_cm=200.0,
        height_cm=200.0,
        payload_limit_kg=5000.0,
    )
    item = CargoItem(
        id="i1", order_id="o1", length_cm=50.0, width_cm=50.0, height_cm=50.0, weight_kg=10.0
    )
    actions_a = [
        StopAction(stop_id="loc-a", sequence=1, stop_type="PICKUP", address="Addr A", items_to_load=[item]),
        StopAction(stop_id="loc-b", sequence=2, stop_type="DELIVERY", address="Addr B", items_to_unload=["i1"]),
    ]
    actions_b = [
        StopAction(stop_id="loc-c", sequence=1, stop_type="PICKUP", address="Addr C", items_to_load=[item]),
        StopAction(stop_id="loc-d", sequence=2, stop_type="DELIVERY", address="Addr D", items_to_unload=["i1"]),
    ]
    res = validate_stop_actions(None, vehicle, actions_a)
    assert res.is_valid
    key = cache.build_key(None, vehicle, actions_a)
    cache.put(key, res, max_search_nodes=300, max_time_seconds=1.0, actions=actions_a)
    hit_b = cache.get(key, actions_b, max_search_nodes=300, max_time_seconds=1.0)
    assert hit_b is not None
    assert hit_b.step_states[0].stop_id == "loc-c"
    assert hit_b.step_states[1].stop_id == "loc-d"
    hit_b.step_states[0].stop_id = "mutated"

    hit_a = cache.get(key, actions_a, max_search_nodes=300, max_time_seconds=1.0)
    assert hit_a is not None
    assert hit_a.step_states[0].stop_id == "loc-a"


def test_order_pair_cached_totals_and_spatial_corridor_bounds():
    from app.hybrid_alns.models import CargoItem as HaCargoItem, LocationPoint, OrderPair
    from app.models import PlacedItem, VehicleFloor
    from app.spatial_validator import SpatialValidator

    item1 = HaCargoItem(id="c1", order_id="ord1", length_cm=100.0, width_cm=50.0, height_cm=50.0, weight_kg=25.0)
    item2 = HaCargoItem(id="c2", order_id="ord1", length_cm=100.0, width_cm=100.0, height_cm=100.0, weight_kg=15.0)
    loc = LocationPoint(id="l1")
    pair = OrderPair(id="ord1", order_number="ORD-1", pickup_location=loc, delivery_location=loc, items=[item1])
    assert pair.total_weight_kg == 25.0
    assert abs(pair.total_volume_m3 - 0.25) < 1e-9
    pair.items.append(item2)
    assert pair.total_weight_kg == 40.0
    assert abs(pair.total_volume_m3 - 1.25) < 1e-9

    validator = SpatialValidator(
        VehicleFloor(
            id="v1", plate_number="51A", length_cm=300.0, width_cm=200.0, height_cm=200.0, payload_limit_kg=5000.0
        )
    )
    target = PlacedItem(
        item_id="t", order_id="o1", x=0.0, y=0.0, length_cm=50.0, width_cm=50.0, height_cm=50.0, weight_kg=10.0
    )
    blocker = PlacedItem(
        item_id="b", order_id="o2", x=100.0, y=0.0, length_cm=50.0, width_cm=60.0, height_cm=50.0, weight_kg=10.0
    )
    path = validator._find_translation_path_to_door(target, [blocker])
    assert path is not None
    wall = PlacedItem(
        item_id="w", order_id="o3", x=100.0, y=0.0, length_cm=50.0, width_cm=200.0, height_cm=50.0, weight_kg=10.0
    )
    assert validator._find_translation_path_to_door(target, [wall]) is None
