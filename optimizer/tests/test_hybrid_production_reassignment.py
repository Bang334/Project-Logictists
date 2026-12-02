"""Final vehicle changes must respect the confirmed company objective."""
from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from test_benchmark_contract import comparison_request


def test_cheaper_operating_assignment_cannot_replace_better_company_plan():
    request = comparison_request()
    vehicle = request.vehicles[0]
    request.vehicles = [vehicle.model_copy(update={
        "id": f"v-{i}", "source_vehicle_id": f"physical-{i}",
        "depot": vehicle.depot.model_copy(update={"id": f"depot-{i}"}),
        "available_start_sec": 28800, "available_end_sec": 61200,
        "fixed_operating_cost_vnd": 1000 if i == 0 else 0,
        "fuel_consumption_liters_per_100_km": 1 if i == 0 else 150,
    }) for i in range(2)]
    request.drivers = [request.drivers[0].model_copy(update={
        "id": f"driver-{i}", "source_driver_id": f"driver-{i}",
        "fixed_salary_monthly_vnd": 1_000_000_000,
    }) for i in range(2)]
    positions = [10000, 100, 0, 0, 0, 0]
    request.distance_matrix_meters = [[abs(a-b) for b in positions] for a in positions]
    request.duration_matrix_seconds = [[abs(a-b)//10 for b in positions] for a in positions]
    for order in request.orders:
        order.source_order_id = order.id
        order.split_group_id = None
    engine = PackingAwareHybridALNSOptimizer(request, include_benchmarks=False)
    stops = []
    for order in engine.orders:
        valid, stops = engine._can_insert_order(0, stops, order, len(stops), len(stops)+1)
        assert valid
    routes = [stops, []]
    reassigned = engine._try_vehicle_reassignment(routes, [])
    assert reassigned is not None
    original_key = engine._rank_candidate_for_audit(routes, [])
    changed_key = engine._rank_candidate_for_audit(reassigned[1], [])
    assert changed_key[-2] < original_key[-2], "Operating cost really falls"
    assert changed_key > original_key, "Calendar salary removes that apparent saving"
    assert engine._production_vehicle_reassignment(routes, []) is None


def test_company_improving_vehicle_change_is_retained(monkeypatch):
    engine = PackingAwareHybridALNSOptimizer(comparison_request(), include_benchmarks=False)
    routes, missing = engine._repair_greedy_insert([[]], [o.id for o in engine.orders], randomize=False)
    assert not missing
    candidate = (1, routes, [])
    monkeypatch.setattr(engine, "_try_vehicle_reassignment", lambda *args: candidate)
    ranks = iter([(0, 0, 1, 10, 10, 1), (0, 0, 1, 20, 20, 1)])
    monkeypatch.setattr(engine, "_rank_candidate_for_audit", lambda *args: next(ranks))
    assert engine._production_vehicle_reassignment(routes, []) is candidate


def test_initial_matching_keeps_cost_preference_when_an_unused_driver_exists():
    request = comparison_request()
    request.vehicles = [request.vehicles[0].model_copy(update={"id": f"v-{i}"}) for i in range(2)]
    request.drivers = [request.drivers[0].model_copy(update={
        "id": f"driver-{i}", "trip_base_pay_vnd": i * 100000,
    }) for i in range(2)]
    size = len(request.vehicles) + len(request.orders)*2
    request.distance_matrix_meters = [[0]*size for _ in range(size)]
    request.duration_matrix_seconds = [[0]*size for _ in range(size)]
    engine = PackingAwareHybridALNSOptimizer(request)
    assert engine._matched_vehicle_driver_indices() == [(0, 0), (1, 1)]


def test_initial_matching_can_still_augment_to_cover_every_vehicle(monkeypatch):
    import app.hybrid_alns_engine as module
    request = comparison_request()
    request.vehicles = [request.vehicles[0].model_copy(update={
        "id": f"v-{i}", "payload_limit_kg": 1000+i,
    }) for i in range(3)]
    request.drivers = [request.drivers[0].model_copy(update={
        "id": f"driver-{i}", "license_class": f"L{i}",
    }) for i in range(3)]
    size = len(request.vehicles) + len(request.orders)*2
    request.distance_matrix_meters = [[0]*size for _ in range(size)]
    request.duration_matrix_seconds = [[0]*size for _ in range(size)]
    # A graph that requires an alternating path even with the free-first rule.
    eligible = {1000: {"L0", "L1"}, 1001: {"L1", "L2"}, 1002: {"L0", "L1"}}
    monkeypatch.setattr(module, "can_driver_drive_vehicle", lambda license, payload, _: license in eligible[payload])
    engine = PackingAwareHybridALNSOptimizer(request)
    pairs = engine._matched_vehicle_driver_indices()
    assert len(pairs) == 3
    assert len({driver for _, driver in pairs}) == 3
    assert all(request.drivers[d].license_class in eligible[request.vehicles[v].payload_limit_kg] for v, d in pairs)


def test_driver_shortage_keeps_the_only_chilled_vehicle():
    request = comparison_request()
    request.vehicles = [
        request.vehicles[0].model_copy(update={
            "id": f"v-{i}", "temperature_mode": "CHILLED" if i == 4 else "DRY",
        })
        for i in range(5)
    ]
    request.drivers = [
        request.drivers[0].model_copy(update={"id": f"driver-{i}"})
        for i in range(2)
    ]
    request.orders[0].items[0].required_temperature = "CHILLED"
    request.orders[1].items[0].required_temperature = "DRY"
    for order in request.orders:
        order.source_order_id = order.id
        order.split_group_id = None
        order.items[0].order_id = order.id
    size = len(request.vehicles) + len(request.orders) * 2
    request.distance_matrix_meters = [[0] * size for _ in range(size)]
    request.duration_matrix_seconds = [[0] * size for _ in range(size)]
    for vehicles in (request.vehicles, list(reversed(request.vehicles))):
        engine = PackingAwareHybridALNSOptimizer(
            request.model_copy(update={"vehicles": vehicles}),
            time_budget_seconds=2,
            include_benchmarks=False,
        )
        pairs = engine._matched_vehicle_driver_indices()
        assert len(pairs) == 2
        assert len({driver_index for _, driver_index in pairs}) == 2
        assert "v-4" in {vehicles[vehicle_index].id for vehicle_index, _ in pairs}
        result = engine.solve()
        assert not result.unassigned_orders
        assert len({route.driver_id for route in result.routes}) == len(result.routes) == 2
        assert any(
            route.vehicle_id == "v-4"
            and any(stop.order_id == request.orders[0].id for stop in route.stops)
            for route in result.routes
        )


def test_optimize_production_vehicles_returns_valid_search_state_when_improved():
    request = comparison_request()
    vehicle = request.vehicles[0]
    request.vehicles = [vehicle.model_copy(update={
        "id": f"v-{i}", "source_vehicle_id": f"physical-{i}",
        "depot": vehicle.depot.model_copy(update={"id": f"depot-{i}"}),
        "fixed_operating_cost_vnd": 500_000 if i == 0 else 50_000,
    }) for i in range(2)]
    request.drivers = [request.drivers[0].model_copy(update={
        "id": f"driver-{i}", "source_driver_id": f"driver-{i}",
    }) for i in range(2)]
    size = len(request.vehicles) + len(request.orders) * 2
    request.distance_matrix_meters = [[0 if i == j else 100 for j in range(size)] for i in range(size)]
    request.duration_matrix_seconds = [[0 if i == j else 10 for j in range(size)] for i in range(size)]
    for order in request.orders:
        order.source_order_id = order.id
        order.split_group_id = None
    engine = PackingAwareHybridALNSOptimizer(request, include_benchmarks=False)
    stops = []
    for order in engine.orders:
        valid, stops = engine._can_insert_order(0, stops, order, len(stops), len(stops) + 1)
        assert valid
    routes = [stops, []]
    optimized = engine._optimize_production_vehicles(routes, [])
    assert optimized is not None
    cost, new_routes, new_unassigned = optimized
    assert isinstance(cost, int)
    assert not new_unassigned
    assert not new_routes[0] and new_routes[1]


def test_later_day_cheap_vehicle_is_compacted_onto_earlier_day_idle_vehicle_to_save_calendar_salary():
    request = comparison_request()
    vehicle = request.vehicles[0]
    # Day 0 has a cheaper B2 truck (busy with order 0) and a slightly more expensive C truck (idle).
    # Day 1 has a copy of the cheaper B2 truck (busy with order 1).
    request.vehicles = [
        vehicle.model_copy(update={
            "id": "v-b2-day0", "source_vehicle_id": "phys-b2", "service_day_index": 0,
            "depot": vehicle.depot.model_copy(update={"id": "depot-0"}),
            "available_start_sec": 28800, "available_end_sec": 64800,
            "payload_limit_kg": 2450.0,
            "fixed_operating_cost_vnd": 80_000,
            "fuel_consumption_liters_per_100_km": 12.5,
        }),
        vehicle.model_copy(update={
            "id": "v-c-day0", "source_vehicle_id": "phys-c", "service_day_index": 0,
            "depot": vehicle.depot.model_copy(update={"id": "depot-1"}),
            "available_start_sec": 28800, "available_end_sec": 64800,
            "payload_limit_kg": 5200.0,
            "fixed_operating_cost_vnd": 120_000,
            "fuel_consumption_liters_per_100_km": 18.5,
        }),
        vehicle.model_copy(update={
            "id": "v-b2-day1", "source_vehicle_id": "phys-b2", "service_day_index": 1,
            "depot": vehicle.depot.model_copy(update={"id": "depot-2"}),
            "available_start_sec": 86400 + 28800, "available_end_sec": 86400 + 64800,
            "payload_limit_kg": 2450.0,
            "fixed_operating_cost_vnd": 80_000,
            "fuel_consumption_liters_per_100_km": 12.5,
        }),
    ]
    base_driver = request.drivers[0]
    request.drivers = [
        base_driver.model_copy(update={
            "id": f"drv-b2-day{day}", "source_driver_id": "phys-drv-b2",
            "service_day_index": day, "license_class": "B2",
            "fixed_salary_monthly_vnd": 9_500_000, "trip_base_pay_vnd": 110_000, "per_km_pay_vnd": 900,
        })
        for day in (0, 1)
    ] + [
        base_driver.model_copy(update={
            "id": f"drv-c-day{day}", "source_driver_id": "phys-drv-c",
            "service_day_index": day, "license_class": "C",
            "fixed_salary_monthly_vnd": 13_000_000, "trip_base_pay_vnd": 170_000, "per_km_pay_vnd": 1200,
        })
        for day in (0, 1)
    ]
    size = len(request.vehicles) + len(request.orders) * 2
    request.distance_matrix_meters = [[0 if i == j else 1000 for j in range(size)] for i in range(size)]
    request.duration_matrix_seconds = [[0 if i == j else 60 for j in range(size)] for i in range(size)]
    for order in request.orders:
        order.source_order_id = order.id
        order.split_group_id = None
        order.pickup_window_start_sec = 0
        order.pickup_window_end_sec = 86400 * 2
        order.delivery_window_start_sec = 0
        order.delivery_window_end_sec = 86400 * 2

    engine = PackingAwareHybridALNSOptimizer(request, include_benchmarks=False)
    ok0, stops0 = engine._can_insert_order(0, [], engine.orders[0], 0, 1)
    ok2, stops2 = engine._can_insert_order(2, [], engine.orders[1], 0, 1)
    assert ok0 and ok2
    # Start with order 0 on Day 0 B2 truck, Day 0 C truck idle, and order 1 on Day 1 B2 truck
    routes = [stops0, [], stops2]
    optimized = engine._optimize_production_vehicles(routes, [])
    assert optimized is not None
    _, new_routes, new_unassigned = optimized
    assert not new_unassigned
    assert new_routes[0] and new_routes[1] and not new_routes[2], (
        "Route on Day 1 B2 truck must move to idle Day 0 C truck to eliminate Day 1 calendar payroll"
    )


def test_solve_runs_vehicle_reassignment_even_after_search_deadline_expires(monkeypatch):
    import app.hybrid_alns_engine as hybrid_module
    from app.hybrid_alns_engine import (
        HybridOptimizationSolution,
        HybridOptimizedRoute,
        HybridRouteCostBreakdown,
        HybridScheduledStop,
    )

    request = comparison_request()
    vehicle = request.vehicles[0]
    request.vehicles = [
        vehicle.model_copy(update={
            "id": f"v-{i}",
            "source_vehicle_id": f"physical-{i}",
            "depot": vehicle.depot.model_copy(update={"id": f"depot-{i}"}),
            "fixed_operating_cost_vnd": 500_000 if i == 0 else 50_000,
        })
        for i in range(2)
    ]
    request.drivers = [
        request.drivers[0].model_copy(update={
            "id": f"driver-{i}",
            "source_driver_id": f"driver-{i}",
        })
        for i in range(2)
    ]
    size = len(request.vehicles) + len(request.orders) * 2
    request.distance_matrix_meters = [[0 if i == j else 100 for j in range(size)] for i in range(size)]
    request.duration_matrix_seconds = [[0 if i == j else 10 for j in range(size)] for i in range(size)]
    for order in request.orders:
        order.source_order_id = order.id
        order.split_group_id = None

    engine = PackingAwareHybridALNSOptimizer(
        request,
        time_budget_seconds=3.0,
        include_benchmarks=False,
        should_split_orders=False,
    )

    clock = [1000.0]
    monkeypatch.setattr(hybrid_module.time, "perf_counter", lambda: clock[0])

    def build_on_expensive_v0(vehicles, drivers, orig_indices, pickup_keys, delivery_keys, search_deadline=None):
        orders, _, _ = engine._hybrid_model_context
        stops = []
        seq = 1
        cur_t = vehicles[0].available_start_sec
        for order in orders:
            stops.append(
                HybridScheduledStop(
                    sequence=seq,
                    stop_type="PICKUP",
                    location_id=pickup_keys[order.id],
                    location_name=order.pickup_location.name,
                    order_id=order.id,
                    order_number=order.order_number,
                    arrival_time_sec=cur_t,
                    departure_time_sec=cur_t,
                    current_weight_kg=sum(it.weight_kg for it in order.items),
                    items_loaded=[it.id for it in order.items],
                    items_unloaded=[],
                )
            )
            seq += 1
            cur_t += 10
            stops.append(
                HybridScheduledStop(
                    sequence=seq,
                    stop_type="DELIVERY",
                    location_id=delivery_keys[order.id],
                    location_name=order.delivery_location.name,
                    order_id=order.id,
                    order_number=order.order_number,
                    arrival_time_sec=cur_t,
                    departure_time_sec=cur_t,
                    current_weight_kg=0.0,
                    items_loaded=[],
                    items_unloaded=[it.id for it in order.items],
                )
            )
            seq += 1
            cur_t += 10
        # Advance virtual clock past search_deadline (1002.0) while leaving 0.9s before solve_deadline (1003.0)
        clock[0] = 1002.1
        return HybridOptimizationSolution(
            solver_name="hybrid",
            execution_time_sec=0.0,
            routes=[
                HybridOptimizedRoute(
                    vehicle=vehicles[0],
                    driver=drivers[0],
                    stops=stops,
                    total_distance_km=0.1,
                    total_duration_minutes=1.0,
                    cost_breakdown=HybridRouteCostBreakdown(),
                )
            ],
            unassigned_orders=[],
            real_economic_cost_vnd=0,
            penalized_objective_vnd=0,
            total_distance_km=0.1,
            fulfillment_rate=100.0,
            is_spatial_valid=True,
            is_temporally_valid=True,
            is_contract_valid=True,
            solution_audited=False,
            random_seed=0,
        )

    observed_deadlines = []
    real_optimize = engine._optimize_production_vehicles

    def spy_optimize(routes, unassigned, deadline=None):
        observed_deadlines.append((clock[0], deadline))
        return real_optimize(routes, unassigned, deadline)

    monkeypatch.setattr(engine, "_build_hybrid_initial_solution", build_on_expensive_v0)
    monkeypatch.setattr(engine, "_optimize_production_vehicles", spy_optimize)
    monkeypatch.setattr(engine, "_audited_cycle_checkpoint", lambda *args, **kwargs: None)

    response = engine.solve()

    assert observed_deadlines, "_optimize_production_vehicles should run after search_deadline expires"
    assert observed_deadlines[0][1] is not None and observed_deadlines[0][1] > observed_deadlines[0][0]
    assert response.status == "SUCCESS"
    assert not response.unassigned_orders
    assert [route.vehicle_id for route in response.routes] == ["physical-1"]


def test_matched_vehicle_driver_indices_prioritizes_scarce_specialized_vehicle_over_many_dry_orders():
    base = comparison_request()
    dry_vehicles = [
        base.vehicles[0].model_copy(
            update={
                "id": f"dry-{i}",
                "source_vehicle_id": f"dry-{i}",
                "plate_number": f"51C-DRY{i}",
                "temperature_mode": "DRY",
            }
        )
        for i in range(5)
    ]
    chilled_vehicle = base.vehicles[0].model_copy(
        update={
            "id": "chilled-last",
            "source_vehicle_id": "chilled-last",
            "plate_number": "51C-COLD",
            "temperature_mode": "CHILLED",
        }
    )
    vehicles = [*dry_vehicles, chilled_vehicle]
    drivers = [
        base.drivers[0].model_copy(update={"id": f"drv-{i}", "source_driver_id": f"drv-{i}"})
        for i in range(2)
    ]
    dry_orders = []
    for i in range(20):
        order = base.orders[0].model_copy(deep=True)
        order.id = f"ord-dry-{i}"
        order.source_order_id = order.id
        order.order_number = f"DRY-{i}"
        order.split_group_id = None
        order.items[0].id = f"item-dry-{i}"
        order.items[0].order_id = order.id
        order.items[0].required_temperature = "DRY"
        dry_orders.append(order)
    chilled_order = base.orders[0].model_copy(deep=True)
    chilled_order.id = "ord-chilled-only"
    chilled_order.source_order_id = chilled_order.id
    chilled_order.order_number = "COLD-1"
    chilled_order.split_group_id = None
    chilled_order.items[0].id = "item-chilled-only"
    chilled_order.items[0].order_id = chilled_order.id
    chilled_order.items[0].required_temperature = "CHILLED"

    orders = [*dry_orders, chilled_order]
    size = len(vehicles) + 2 * len(orders)
    request = base.model_copy(
        update={
            "vehicles": vehicles,
            "drivers": drivers,
            "orders": orders,
            "distance_matrix_meters": [[0] * size for _ in range(size)],
            "duration_matrix_seconds": [[0] * size for _ in range(size)],
        }
    )
    engine = PackingAwareHybridALNSOptimizer(
        request,
        time_budget_seconds=2,
        include_benchmarks=False,
    )
    pairs = engine._matched_vehicle_driver_indices()
    selected_vehicle_ids = {vehicles[v_idx].id for v_idx, _ in pairs}
    assert len(pairs) == 2
    assert "chilled-last" in selected_vehicle_ids


def test_branch_driver_shortage_prevents_driver_matcher_overflow():
    from app.alns_engine import ALNSFleetOptimizer
    from app.ils_engine import PackingAwareILSOptimizer

    base = comparison_request()
    # 3 trucks in NTR with only 2 NTR drivers, plus 1 idle truck & driver in HAN.
    vehicles = [
        base.vehicles[0].model_copy(
            update={
                "id": f"ntr-{i}#d0",
                "source_vehicle_id": f"ntr-{i}",
                "plate_number": f"79C-00{i}",
                "crew_branch_id": "BRANCH-NTR",
                "length_cm": 300.0,
                "width_cm": 180.0,
                "height_cm": 180.0,
                "payload_limit_kg": 1000.0,
            }
        )
        for i in range(3)
    ] + [
        base.vehicles[0].model_copy(
            update={
                "id": "han-0#d0",
                "source_vehicle_id": "han-0",
                "plate_number": "29C-000",
                "crew_branch_id": "BRANCH-HAN",
            }
        )
    ]
    drivers = [
        base.drivers[0].model_copy(
            update={
                "id": f"ntr-drv-{i}#d0",
                "source_driver_id": f"ntr-drv-{i}",
                "crew_branch_id": "BRANCH-NTR",
            }
        )
        for i in range(2)
    ] + [
        base.drivers[0].model_copy(
            update={
                "id": "han-drv-0#d0",
                "source_driver_id": "han-drv-0",
                "crew_branch_id": "BRANCH-HAN",
            }
        )
    ]
    orders = []
    for i in range(3):
        order = base.orders[0].model_copy(deep=True)
        order.id = f"ord-ntr-{i}"
        order.order_number = f"NTR-{i}"
        order.source_order_id = order.id
        order.split_group_id = None
        order.allowed_source_vehicle_ids = [f"ntr-{j}" for j in range(3)]
        order.pickup_window_start_sec = 28_800
        order.pickup_window_end_sec = 30_600
        order.delivery_window_start_sec = 28_800
        order.delivery_window_end_sec = 32_400
        order.items = [
            order.items[0].model_copy(
                update={
                    "id": f"item-ntr-{i}",
                    "order_id": order.id,
                    "length_cm": 280.0,
                    "width_cm": 160.0,
                    "height_cm": 160.0,
                    "weight_kg": 900.0,
                }
            )
        ]
        orders.append(order)

    size = len(vehicles) + 2 * len(orders)
    request = base.model_copy(
        update={
            "vehicles": vehicles,
            "drivers": drivers,
            "orders": orders,
            "distance_matrix_meters": [[0 if a == b else 10_000 for b in range(size)] for a in range(size)],
            "duration_matrix_seconds": [[0 if a == b else 1_800 for b in range(size)] for a in range(size)],
        }
    )

    alns = ALNSFleetOptimizer(request, max_iterations=1, time_budget_seconds=2.0, should_split_orders=False)
    assert alns._can_activate_vehicle([[], [], [], []], 0) is True
    routes_2_ntr = [[], [], [], []]
    for v_idx in (0, 1):
        ok, stops = alns._can_insert_order(v_idx, [], alns.orders[v_idx], 0, 1)
        assert ok
        routes_2_ntr[v_idx] = stops
    assert alns._can_activate_vehicle(routes_2_ntr, 2) is False

    # Salvage must not force the 3rd NTR route and crash DriverMatcher.
    salvaged_res = alns._build_final_response(routes_2_ntr, [orders[2].id], include_benchmarks=False)
    assert salvaged_res.status == "PARTIAL"
    assert len(salvaged_res.routes) == 2
    assert [u.order_id for u in salvaged_res.unassigned_orders] == [orders[2].id]

    for cls in (ALNSFleetOptimizer, PackingAwareILSOptimizer, PackingAwareHybridALNSOptimizer):
        res = cls(request, time_budget_seconds=2.0, should_split_orders=False).solve() if cls is ALNSFleetOptimizer else cls(
            request, time_budget_seconds=2.0, include_benchmarks=False, should_split_orders=False
        ).solve()
        assert res.status == "PARTIAL"
        assert len(res.routes) == 2
        assert len({r.driver_id for r in res.routes}) == 2
        assert len(res.unassigned_orders) == 1


def test_build_final_response_recovers_honestly_when_driver_matcher_rejects_route(monkeypatch):
    from app.alns_engine import ALNSFleetOptimizer

    base = comparison_request()
    for o in base.orders:
        o.source_order_id = o.id
        o.split_group_id = None
    vehicles = [
        base.vehicles[0].model_copy(update={"id": f"v-{i}", "source_vehicle_id": f"v-{i}"})
        for i in range(2)
    ]
    drivers = [
        base.drivers[0].model_copy(update={"id": "drv-0", "source_driver_id": "drv-0"})
    ]
    size = len(vehicles) + 2 * len(base.orders)
    req = base.model_copy(
        update={
            "vehicles": vehicles,
            "drivers": drivers,
            "distance_matrix_meters": [[0] * size for _ in range(size)],
            "duration_matrix_seconds": [[0] * size for _ in range(size)],
        }
    )
    engine = ALNSFleetOptimizer(req, time_budget_seconds=2.0, should_split_orders=False)
    ok0, s0 = engine._can_insert_order(0, [], engine.orders[0], 0, 1)
    ok1, s1 = engine._can_insert_order(1, [], engine.orders[1], 0, 1)
    assert ok0 and ok1
    # Directly pass 2 active routes to _build_final_response with only 1 driver in request.
    res = engine._build_final_response([s0, s1], [], include_benchmarks=False)
    assert res.status == "PARTIAL"
    assert len(res.routes) == 1
    assert len(res.unassigned_orders) == 1


def test_matched_vehicle_driver_indices_prefers_heavier_truck_for_overnight_and_shortage():
    base = comparison_request()
    light_veh = base.vehicles[0].model_copy(
        update={
            "id": "v-light",
            "source_vehicle_id": "v-light",
            "plate_number": "79C-1700",
            "payload_limit_kg": 1700.0,
            "length_cm": 330.0,
            "width_cm": 170.0,
            "height_cm": 175.0,
            "available_end_sec": 579600,
        }
    )
    mid_veh = base.vehicles[0].model_copy(
        update={
            "id": "v-mid",
            "source_vehicle_id": "v-mid",
            "plate_number": "79C-4200",
            "payload_limit_kg": 4200.0,
            "length_cm": 510.0,
            "width_cm": 208.0,
            "height_cm": 220.0,
            "available_end_sec": 579600,
        }
    )
    heavy_veh = base.vehicles[0].model_copy(
        update={
            "id": "v-heavy",
            "source_vehicle_id": "v-heavy",
            "plate_number": "79C-15000",
            "payload_limit_kg": 15000.0,
            "length_cm": 1200.0,
            "width_cm": 240.0,
            "height_cm": 260.0,
            "available_end_sec": 579600,
        }
    )
    vehicles = [light_veh, mid_veh, heavy_veh]
    drivers = [
        base.drivers[0].model_copy(
            update={
                "id": "drv-day",
                "source_driver_id": "drv-day",
                "license_class": "C",
                "allows_overnight": False,
                "available_end_sec": 61200,
                "trip_base_pay_vnd": 80000,
            }
        ),
        base.drivers[0].model_copy(
            update={
                "id": "drv-ov",
                "source_driver_id": "drv-ov",
                "license_class": "C",
                "allows_overnight": True,
                "available_end_sec": 579600,
                "trip_base_pay_vnd": 90000,
            }
        ),
    ]
    for o in base.orders:
        o.source_order_id = o.id
        o.split_group_id = None
        for it in o.items:
            it.order_id = o.id
            it.weight_kg = min(it.weight_kg, 200.0)
            it.length_cm = min(it.length_cm, 100.0)
            it.width_cm = min(it.width_cm, 80.0)
            it.height_cm = min(it.height_cm, 80.0)
    size = len(vehicles) + 2 * len(base.orders)
    req = base.model_copy(
        update={
            "vehicles": vehicles,
            "drivers": drivers,
            "distance_matrix_meters": [[0] * size for _ in range(size)],
            "duration_matrix_seconds": [[0] * size for _ in range(size)],
        }
    )
    engine = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=2.0, include_benchmarks=False)
    pairs = engine._matched_vehicle_driver_indices()
    paired = {vehicles[vi].id: drivers[di].id for vi, di in pairs}
    assert "v-light" not in paired
    assert paired["v-heavy"] == "drv-ov"
    assert paired["v-mid"] == "drv-day"
