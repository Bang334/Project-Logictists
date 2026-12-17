import time

from app.hybrid_alns.models import (
    CargoItem as HybridCargoItem,
    CostPolicy as HybridPolicy,
    DriverOption as HybridDriver,
    FleetVehicle as HybridVehicle,
    LocationPoint as HybridLocation,
    OrderPair as HybridOrder,
)
from app.hybrid_alns.savings_constructor import build_savings_routes
from app.hybrid_alns.solver import HybridALNSSolver
from app.hybrid_alns_engine import PackingAwareHybridALNSOptimizer
from app.interprovincial import InsertionTimeline
from app.models import ScheduledStop
from test_benchmark_contract import comparison_request


def test_insertion_distance_matches_full_route_for_open_and_fixed_ends():
    engine = PackingAwareHybridALNSOptimizer(comparison_request(), time_budget_seconds=5)
    ok, base = engine._can_insert_order(0, [], engine.orders[0], 0, 1)
    assert ok
    order = engine.orders[1]
    for end in (None, 0, engine.order_node_indices[engine.orders[0].id][1]):
        engine._end_node_index_by_vehicle[0] = end
        for stops in ([], base):
            for p in range(len(stops) + 1):
                for d in range(p + 1, len(stops) + 2):
                    delta = engine._estimate_insertion_delta_km(0, stops, order, p, d)
                    trial = list(stops)
                    trial.insert(p, base[0].model_copy(update={"order_id": order.id, "allocation_id": order.id}))
                    trial.insert(d, base[1].model_copy(update={"order_id": order.id, "allocation_id": order.id}))
                    actual = engine._calc_route_distance_km(0, trial) - engine._calc_route_distance_km(0, stops)
                    assert abs(delta - actual) < 1e-8


def test_insertion_scan_matches_full_schedule_after_changing_positions():
    engine = PackingAwareHybridALNSOptimizer(comparison_request(), time_budget_seconds=5)
    ok, base = engine._can_insert_order(0, [], engine.orders[0], 0, 1)
    assert ok
    scan = InsertionTimeline()
    accepted = 0
    for pickup, delivery in [(1, 2), (1, 3), (0, 2), (2, 3), (1, 2)]:
        args = (0, base, engine.orders[1], pickup, delivery)
        valid, raw = engine._can_insert_order(*args, check_packing=False)
        fast, actual = engine._can_insert_order(*args, check_packing=False, insertion_timeline=scan)
        assert fast == valid
        if valid:
            accepted += 1
            assert actual == engine._schedule_stops(0, raw)[0]
            actual[0].current_weight_kg = -1
    assert accepted >= 2


def test_daily_savings_builds_committed_chain_before_waiting_orders(monkeypatch):
    request = comparison_request()
    for order in request.orders:
        order.split_group_id = None
        order.source_order_id = order.id
    request.rolling_required_order_ids = [request.orders[1].id]
    request.rolling_next_dispatch_sec = 86400
    engine = PackingAwareHybridALNSOptimizer(request, time_budget_seconds=30, construction_only=True)
    observed = []
    append = engine._append_delivery_cycles

    def inspect(routes, *args, **kwargs):
        observed.append((set(engine._assigned_order_ids(routes)), [o.id for o in kwargs["orders_override"]]))
        return append(routes, *args, **kwargs)

    monkeypatch.setattr(engine, "_append_delivery_cycles", inspect)
    plan = engine.solve()
    assert observed == [({"part-1"}, ["part-0"])]
    assert {s.order_id for r in plan.routes for s in r.stops if s.stop_type == "DELIVERY"} == {"part-0", "part-1"}


def test_construction_worker_builds_and_audits_savings_without_search(monkeypatch):
    from app import hybrid_alns_engine, multi_start

    request = comparison_request()
    calls = []

    def record_savings(engine, vehicle_indices, deadline, **options):
        calls.append(engine.random_seed)
        return build_savings_routes(engine, vehicle_indices, deadline, **options)

    def unexpected_search(*args, **kwargs):
        raise AssertionError("Savings construction ran a separate search or modified a built plan")

    monkeypatch.setattr(hybrid_alns_engine, "build_savings_routes", record_savings)
    monkeypatch.setattr(hybrid_alns_engine, "solve_hybrid_alns", unexpected_search)
    monkeypatch.setattr(multi_start, "_extract_safe_ortools_seed_pool", unexpected_search)
    for method in (
        "_warm_start_state", "_destroy", "_polish_construction_routes", "_audited_cycle_checkpoint",
        "_optimize_production_vehicles", "_polish_audited_response", "_rescue_spatial_failed_route",
    ):
        monkeypatch.setattr(PackingAwareHybridALNSOptimizer, method, unexpected_search)

    payload = request.model_dump()
    _, plan, _, _, error = multi_start._solve_hybrid_worker_bundle(
        payload, payload, 0, 5, construction_only=True,
    )
    assert error is None and plan and plan["routes"]
    _, independent_plan, _, _, error = multi_start._solve_hybrid_worker_bundle(
        payload, payload, 1, 5, warm_plan=plan, construction_only=True,
    )
    assert error is None and independent_plan and independent_plan["routes"]
    assert calls == [0, 1]
    expected_items = sorted(item.id for order in request.orders for item in order.items)
    for result in (plan, independent_plan):
        assert not result["unassigned_orders"]
        assert all(route["spatial_validation"]["is_valid"] for route in result["routes"])
        unloaded_items = sorted(
            item_id for route in result["routes"] for stop in route["stops"] for item_id in stop["items_unloaded"]
        )
        assert unloaded_items == expected_items


def test_savings_constructor_chains_corridor_orders_and_reuses_day0_physical_vehicle():
    base = comparison_request()
    veh0 = base.vehicles[0].model_copy(
        update={
            "id": "vA-day0",
            "source_vehicle_id": "phys-A",
            "plate_number": "A-001",
            "service_day_index": 0,
            "available_start_sec": 0,
            "available_end_sec": 36_000,
        }
    )
    veh1 = veh0.model_copy(
        update={"id": "vB-day0", "source_vehicle_id": "phys-B", "plate_number": "B-002"}
    )
    veh2 = veh0.model_copy(
        update={
            "id": "vA-day1",
            "source_vehicle_id": "phys-A",
            "service_day_index": 1,
            "available_start_sec": 86_400,
            "available_end_sec": 86_400 + 36_000,
        }
    )
    veh3 = veh1.model_copy(
        update={
            "id": "vB-day1",
            "source_vehicle_id": "phys-B",
            "service_day_index": 1,
            "available_start_sec": 86_400,
            "available_end_sec": 86_400 + 36_000,
        }
    )
    drv0 = base.drivers[0].model_copy(
        update={"id": "dA-day0", "source_driver_id": "drv-A", "service_day_index": 0}
    )
    drv1 = drv0.model_copy(update={"id": "dB-day0", "source_driver_id": "drv-B"})
    drv2 = drv0.model_copy(update={"id": "dA-day1", "service_day_index": 1})
    drv3 = drv1.model_copy(update={"id": "dB-day1", "service_day_index": 1})

    tpl = base.orders[0]
    orders = [
        tpl.model_copy(
            update={
                "id": "ord-d0",
                "order_number": "ORD-0",
                "source_order_id": "ord-d0",
                "split_group_id": None,
                "pickup_window_start_sec": 0,
                "pickup_window_end_sec": 10_000,
                "delivery_window_start_sec": 0,
                "delivery_window_end_sec": 20_000,
                "pickup_location": tpl.pickup_location.model_copy(update={"id": "p0"}),
                "delivery_location": tpl.delivery_location.model_copy(update={"id": "d0"}),
                "items": [tpl.items[0].model_copy(update={"id": "pkg-0", "order_id": "ord-d0"})],
            }
        ),
        tpl.model_copy(
            update={
                "id": "ord-d1",
                "order_number": "ORD-1",
                "source_order_id": "ord-d1",
                "split_group_id": None,
                "pickup_window_start_sec": 86_400,
                "pickup_window_end_sec": 86_400 + 10_000,
                "delivery_window_start_sec": 86_400,
                "delivery_window_end_sec": 86_400 + 20_000,
                "pickup_location": tpl.pickup_location.model_copy(update={"id": "p1"}),
                "delivery_location": tpl.delivery_location.model_copy(update={"id": "d1"}),
                "items": [tpl.items[0].model_copy(update={"id": "pkg-1", "order_id": "ord-d1"})],
            }
        ),
    ]
    n_nodes = 4 + 2 * len(orders)
    req = base.model_copy(
        update={
            "demo_stacking": None,
            "vehicles": [veh0, veh1, veh2, veh3],
            "drivers": [drv0, drv1, drv2, drv3],
            "orders": orders,
            "distance_matrix_meters": [[0 if i == j else 1_000 for j in range(n_nodes)] for i in range(n_nodes)],
            "duration_matrix_seconds": [[0 if i == j else 100 for j in range(n_nodes)] for i in range(n_nodes)],
        }
    )
    engine = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=5.0, should_split_orders=False)
    routes, missing = build_savings_routes(engine, [0, 1, 2, 3], time.perf_counter() + 4.0)
    assert missing == []
    used_phys = {
        engine.vehicles[idx].source_vehicle_id
        for idx, route in enumerate(routes)
        if route
    }
    # Day 1 route must reuse Day 0 active physical truck -> only 1 physical truck total.
    assert len(used_phys) == 1


def test_optimize_production_vehicles_consolidates_duplicate_physical_trucks():
    base = comparison_request()
    veh0 = base.vehicles[0].model_copy(
        update={"id": "vA-day0", "source_vehicle_id": "phys-A", "plate_number": "A-001", "service_day_index": 0}
    )
    veh1 = veh0.model_copy(
        update={"id": "vB-day0", "source_vehicle_id": "phys-B", "plate_number": "B-002", "service_day_index": 0}
    )
    veh2 = veh0.model_copy(
        update={
            "id": "vA-day1",
            "source_vehicle_id": "phys-A",
            "service_day_index": 1,
            "available_start_sec": 86_400,
            "available_end_sec": 86_400 + 36_000,
        }
    )
    veh3 = veh1.model_copy(
        update={
            "id": "vB-day1",
            "source_vehicle_id": "phys-B",
            "service_day_index": 1,
            "available_start_sec": 86_400,
            "available_end_sec": 86_400 + 36_000,
        }
    )
    drv0 = base.drivers[0].model_copy(update={"id": "dA-day0", "source_driver_id": "drv-A", "service_day_index": 0})
    drv1 = drv0.model_copy(update={"id": "dB-day0", "source_driver_id": "drv-B", "service_day_index": 0})
    drv2 = drv0.model_copy(update={"id": "dA-day1", "service_day_index": 1})
    drv3 = drv1.model_copy(update={"id": "dB-day1", "service_day_index": 1})

    tpl = base.orders[0]
    orders = [
        tpl.model_copy(
            update={
                "id": "ord-0",
                "order_number": "ORD-0",
                "source_order_id": "ord-0",
                "split_group_id": None,
                "pickup_window_start_sec": 0,
                "pickup_window_end_sec": 10_000,
                "delivery_window_start_sec": 0,
                "delivery_window_end_sec": 20_000,
                "items": [tpl.items[0].model_copy(update={"id": "pkg-0", "order_id": "ord-0"})],
            }
        ),
        tpl.model_copy(
            update={
                "id": "ord-1",
                "order_number": "ORD-1",
                "source_order_id": "ord-1",
                "split_group_id": None,
                "pickup_window_start_sec": 86_400,
                "pickup_window_end_sec": 86_400 + 10_000,
                "delivery_window_start_sec": 86_400,
                "delivery_window_end_sec": 86_400 + 20_000,
                "pickup_location": tpl.pickup_location.model_copy(update={"id": "p1"}),
                "delivery_location": tpl.delivery_location.model_copy(update={"id": "d1"}),
                "items": [tpl.items[0].model_copy(update={"id": "pkg-1", "order_id": "ord-1"})],
            }
        ),
    ]
    n_nodes = 4 + 2 * len(orders)
    req = base.model_copy(
        update={
            "demo_stacking": None,
            "vehicles": [veh0, veh1, veh2, veh3],
            "drivers": [drv0, drv1, drv2, drv3],
            "orders": orders,
            "distance_matrix_meters": [[0 if i == j else 1_000 for j in range(n_nodes)] for i in range(n_nodes)],
            "duration_matrix_seconds": [[0 if i == j else 100 for j in range(n_nodes)] for i in range(n_nodes)],
        }
    )
    engine = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=5.0, should_split_orders=False)
    s0 = engine._schedule_stops(0, list(engine._stop_templates_by_order_id["ord-0"]))[0]
    s3 = engine._schedule_stops(3, list(engine._stop_templates_by_order_id["ord-1"]))[0]
    # Deliberately place Day 0 on phys-A and Day 1 on phys-B; optimizer must collapse onto phys-A.
    result = engine._optimize_production_vehicles([s0, [], [], s3], [], time.perf_counter() + 2.0)
    assert result is not None
    used_phys = {
        engine.vehicles[idx].source_vehicle_id
        for idx, route in enumerate(result[1])
        if route
    }
    assert len(used_phys) == 1


def test_hybrid_cross_exchange_finds_swap_across_many_active_routes():
    depot = HybridLocation(id="depot", name="Depot", latitude=16.05, longitude=108.20)
    vehicles = [
        HybridVehicle(
            id=f"v-{i}",
            plate_number=f"43C-{i:03d}",
            length_cm=400,
            width_cm=200,
            height_cm=200,
            payload_limit_kg=5_000,
            depot=depot,
            fuel_consumption_liters_per_100_km=15.0,
            fixed_operating_cost_vnd=100_000,
            available_start_sec=0,
            available_end_sec=36_000,
        )
        for i in range(5)
    ]
    drivers = [
        HybridDriver(id=f"d-{i}", full_name=f"Driver {i}", license_class="C")
        for i in range(5)
    ]
    # Build 6 orders across 2 distant zones (North vs South) + middle routes 1..3 so active_indices == 5 (> 3).
    zone_coords = [
        ("n0", 16.06, 108.20),
        ("n1", 16.07, 108.20),
        ("m1", 16.12, 108.20),
        ("m2", 16.14, 108.20),
        ("m3", 16.16, 108.20),
        ("s0", 16.40, 108.20),
        ("s1", 16.41, 108.20),
    ]
    orders = []
    node_id_to_index = {"depot": 0}
    coords = [(16.05, 108.20)]
    for tag, lat, lng in zone_coords:
        p_id = f"p-{tag}"
        d_id = f"d-{tag}"
        node_id_to_index[p_id] = len(coords)
        coords.append((lat, lng))
        node_id_to_index[d_id] = len(coords)
        coords.append((lat + 0.001, lng + 0.001))
        orders.append(
            HybridOrder(
                id=f"ord-{tag}",
                order_number=f"ORD-{tag}",
                pickup_location=HybridLocation(id=p_id, name=p_id, latitude=lat, longitude=lng),
                delivery_location=HybridLocation(id=d_id, name=d_id, latitude=lat + 0.001, longitude=lng + 0.001),
                items=[HybridCargoItem(id=f"item-{tag}", order_id=f"ord-{tag}", length_cm=40, width_cm=40, height_cm=40, weight_kg=10)],
                pickup_window_start_sec=0,
                pickup_window_end_sec=30_000,
                delivery_window_start_sec=0,
                delivery_window_end_sec=35_000,
            )
        )
    n = len(coords)
    dist = [[0.0] * n for _ in range(n)]
    dur = [[0.0] * n for _ in range(n)]
    for a in range(n):
        for b in range(n):
            km = (abs(coords[a][0] - coords[b][0]) + abs(coords[a][1] - coords[b][1])) * 111_000
            dist[a][b] = km
            dur[a][b] = km / 10.0

    policy = HybridPolicy(fuel_price_per_liter_vnd=23_500, demo_stacking=None)
    solver = HybridALNSSolver(
        vehicles, drivers, orders, policy, dist, dur, node_id_to_index, time_limit_sec=5.0
    )
    # Mix North & South across route 0 [ord-n0, ord-s1] and route 4 [ord-s0, ord-n1] -> swapping s1 <-> n1 saves huge distance.
    routes = [[] for _ in range(5)]
    route_orders = {
        0: ["ord-n0", "ord-s1"],
        1: ["ord-m1"],
        2: ["ord-m2"],
        3: ["ord-m3"],
        4: ["ord-s0", "ord-n1"],
    }
    for r_idx, oids in route_orders.items():
        stops = [s for oid in oids for s in solver._make_stops(solver.order_by_id[oid])]
        routes[r_idx] = solver._evaluate_route(r_idx, stops).stops

    old_cost = solver._plan_cost(routes, [])
    exchanged = solver._best_order_exchange(routes, [], time.perf_counter() + 2.0)
    assert exchanged is not None
    assert exchanged[0] < old_cost


def test_savings_seed_lambdas_diversify_overlap_and_share_fit_cache():
    from app.hybrid_alns.savings_constructor import _seed_lambdas

    req = comparison_request().model_copy(update={"demo_stacking": None})
    prefer_flags = set()
    params = set()
    for seed in range(10):
        eng = PackingAwareHybridALNSOptimizer(
            req, time_budget_seconds=5.0, random_seed=seed, should_split_orders=False,
        )
        lam_seq, lam_ovl, pref_ovl = _seed_lambdas(eng)
        prefer_flags.add(pref_ovl)
        params.add((round(lam_seq, 3), round(lam_ovl, 3), pref_ovl))
    assert prefer_flags == {True, False}
    assert len(params) >= 8

    eng = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=5.0, random_seed=0, should_split_orders=False)
    shared_fit_cache = {}
    rts1, miss1 = build_savings_routes(
        eng, [0], time.perf_counter() + 3.0, fit_cache=shared_fit_cache, prefer_overlap_override=False, order_sort_variant=2,
    )
    rts2, miss2 = build_savings_routes(
        eng, [0], time.perf_counter() + 3.0, fit_cache=shared_fit_cache, lambda_seq_override=0.82, lambda_ovl_override=0.94,
    )
    assert miss1 == [] and any(rts1)
    assert miss2 == [] and any(rts2)


def test_savings_prefers_local_vehicle_over_cheaper_remote_and_supports_lifo_overlap():
    from app.models import (
        CargoItem,
        CostPolicy,
        DriverOption,
        FleetOptimizationRequest,
        FleetVehicle,
        LocationPoint,
        OrderPair,
    )

    dn_depot = LocationPoint(id="dep-dn", name="DN", latitude=16.0544, longitude=108.2022, province_code="DN")
    hn_depot = LocationPoint(id="dep-hn", name="HN", latitude=21.0285, longitude=105.8542, province_code="HN")
    v_dn_cheap = FleetVehicle(
        id="veh-dn::day:0",
        source_vehicle_id="veh-dn",
        crew_branch_id="dn",
        service_day_index=0,
        plate_number="43C-CHEAP",
        length_cm=600.0,
        width_cm=220.0,
        height_cm=220.0,
        payload_limit_kg=5000.0,
        depot=dn_depot,
        door_position="REAR",
        fuel_consumption_liters_per_100_km=12.0,
        load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=100_000,
        available_start_sec=0,
        available_end_sec=600_000,
    )
    v_hn_real = v_dn_cheap.model_copy(
        update={
            "id": "veh-hn::day:0",
            "source_vehicle_id": "veh-hn",
            "crew_branch_id": "hn",
            "plate_number": "29H-REAL",
            "depot": hn_depot,
            "fuel_consumption_liters_per_100_km": 25.5,
            "fixed_operating_cost_vnd": 185_000,
        }
    )
    v_hn_day1 = v_hn_real.model_copy(
        update={
            "id": "veh-hn::day:1",
            "service_day_index": 1,
            "available_start_sec": 86_400,
            "available_end_sec": 600_000,
        }
    )
    drivers = [
        DriverOption(
            id="drv-dn::day:0",
            source_driver_id="drv-dn",
            crew_branch_id="dn",
            service_day_index=0,
            full_name="Driver DN",
            license_class="C",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
        DriverOption(
            id="drv-hn::day:0",
            source_driver_id="drv-hn",
            crew_branch_id="hn",
            service_day_index=0,
            full_name="Driver HN",
            license_class="C",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
        DriverOption(
            id="drv-hn::day:1",
            source_driver_id="drv-hn",
            crew_branch_id="hn",
            service_day_index=1,
            full_name="Driver HN",
            license_class="C",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
    ]
    p_hy = LocationPoint(id="p-hy", name="HY", latitude=20.95, longitude=106.05, province_code="HY")
    d_hp = LocationPoint(id="d-hp", name="HP", latitude=20.84, longitude=106.68, province_code="HP")
    # Two same-corridor HY->HP orders where LIFO overlapping allows co-loading cleanly
    o1 = OrderPair(
        id="ord-1",
        order_number="N1",
        pickup_location=p_hy,
        delivery_location=d_hp,
        pickup_window_start_sec=0,
        pickup_window_end_sec=400_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=400_000,
                items=[
                    CargoItem(
                        id="it-1",
                        order_id="ord-1",
                        length_cm=150.0,
                        width_cm=120.0,
                        height_cm=100.0,
                        weight_kg=500.0,
                        cargo_kind="FRAGILE",
                        no_top_load_requested=True,
                        allow_upper_tier=False,
                    )
                ],
    )
    o2 = OrderPair(
        id="ord-2",
        order_number="N2",
        pickup_location=p_hy,
        delivery_location=d_hp,
        pickup_window_start_sec=0,
        pickup_window_end_sec=400_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=400_000,
        items=[
            CargoItem(
                id="it-2",
                order_id="ord-2",
                length_cm=150.0,
                width_cm=120.0,
                height_cm=100.0,
                weight_kg=500.0,
            )
        ],
    )
    # Nodes: 0:dep-dn, 1:dep-hn(d0), 2:dep-hn(d1), 3:p-hy, 4:d-hp, 5:p-hy(o2), 6:d-hp(o2)
    dist = [
        [0, 760_000, 760_000, 750_000, 810_000, 750_000, 810_000],
        [760_000, 0, 0, 30_000, 105_000, 30_000, 105_000],
        [760_000, 0, 0, 30_000, 105_000, 30_000, 105_000],
        [750_000, 30_000, 30_000, 0, 90_000, 0, 90_000],
        [810_000, 105_000, 105_000, 90_000, 0, 90_000, 0],
        [750_000, 30_000, 30_000, 0, 90_000, 0, 90_000],
        [810_000, 105_000, 105_000, 90_000, 0, 90_000, 0],
    ]
    dur = [[m // 15 for m in row] for row in dist]
    req = FleetOptimizationRequest(
        job_id="savings-region",
        vehicles=[v_dn_cheap, v_hn_real, v_hn_day1],
        drivers=drivers,
        orders=[o1, o2],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_500,
            monthly_working_minutes=12_480,
            unassigned_order_penalty_vnd=5_000_000,
            late_delivery_penalty_mode="NONE",
            late_delivery_penalty_value=0,
            out_of_region_order_penalty_vnd=250_000,
        ),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    eng = PackingAwareHybridALNSOptimizer(
        req, time_budget_seconds=5.0, random_seed=0, should_split_orders=False,
    )
    rts, miss = build_savings_routes(eng, [0, 1, 2], time.perf_counter() + 3.0)
    assert miss == []
    assert not rts[0], "Out-of-region DN truck should not steal intra-North orders"
    assert rts[1], "Local HN truck (25.5L) must not be deferred by cheap-fuel cutoff"
    assert {s.order_id for s in rts[1] if s.order_id} == {"ord-1", "ord-2"}

    # _append_delivery_cycles with cross_day_economy=True must also open local 25.5L truck before DN 12L truck
    appended = [[], [], []]
    miss_app = eng._append_delivery_cycles(
        appended,
        [0, 1, 2],
        time.perf_counter() + 3.0,
        allow_overlap=True,
        orders_override=[o1, o2],
        cross_day_economy=True,
    )
    assert miss_app == []
    assert not appended[0]
    assert appended[1]


def test_construction_only_disables_layout_search_during_savings_and_uses_full_search_budget(monkeypatch):
    import app.hybrid_alns_engine as hybrid_alns_engine

    base = comparison_request()
    engine = PackingAwareHybridALNSOptimizer(
        base,
        time_budget_seconds=10.0,
        random_seed=0,
        should_split_orders=False,
        construction_only=True,
    )
    observed = {}

    def spy_build_savings(self, vehicle_indices, deadline):
        observed["allow_layout_search_inside"] = self._allow_layout_search
        observed["budget_sec"] = deadline - time.perf_counter()
        routes = [[] for _ in self.vehicles]
        return routes

    monkeypatch.setattr(PackingAwareHybridALNSOptimizer, "_build_savings_construction", spy_build_savings)
    # Build >LARGE_SEED_ORDER_COUNT proxy by lowering module threshold only for budget-share check
    monkeypatch.setattr(hybrid_alns_engine, "LARGE_SEED_ORDER_COUNT", 1)

    engine.solve()

    assert observed["allow_layout_search_inside"] is False
    assert engine._allow_layout_search is True
    # Must not apply the 0.65 ALNS-reserve cut when construction_only=True (search_deadline ~= 6.8s on 10s limit)
    assert observed["budget_sec"] >= 6.0


def test_salvage_prefers_local_region_empty_vehicle_over_larger_remote_vehicle():
    from app.models import (
        CargoItem,
        CostPolicy,
        DriverOption,
        FleetOptimizationRequest,
        FleetVehicle,
        LocationPoint,
        OrderPair,
    )

    dn_depot = LocationPoint(id="dep-dn", name="DN", latitude=16.0544, longitude=108.2022, province_code="DN")
    hcm_depot = LocationPoint(id="dep-hcm", name="HCM", latitude=10.7769, longitude=106.7009, province_code="SG")
    v_dn_heavy = FleetVehicle(
        id="veh-dn-heavy",
        source_vehicle_id="phys-dn",
        crew_branch_id="dn",
        service_day_index=0,
        plate_number="43C-HEAVY",
        depot=dn_depot,
        length_cm=600.0,
        width_cm=220.0,
        height_cm=220.0,
        payload_limit_kg=15_000.0,
        fuel_consumption_liters_per_100_km=20.0,
        load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=100_000,
        available_start_sec=0,
        available_end_sec=600_000,
    )
    v_hcm_small = v_dn_heavy.model_copy(
        update={
            "id": "veh-hcm-small",
            "source_vehicle_id": "phys-hcm",
            "crew_branch_id": "hcm",
            "plate_number": "51C-LOCAL",
            "depot": hcm_depot,
            "length_cm": 420.0,
            "width_cm": 180.0,
            "height_cm": 180.0,
            "payload_limit_kg": 5_000.0,
        }
    )
    drivers = [
        DriverOption(
            id="drv-dn",
            source_driver_id="drv-dn",
            crew_branch_id="dn",
            service_day_index=0,
            full_name="Driver DN",
            license_class="C",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
        DriverOption(
            id="drv-hcm",
            source_driver_id="drv-hcm",
            crew_branch_id="hcm",
            service_day_index=0,
            full_name="Driver HCM",
            license_class="C1",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
    ]
    p_hcm = LocationPoint(id="p-bd", name="BD", latitude=10.9804, longitude=106.6519, province_code="BD")
    d_hcm = LocationPoint(id="d-hcm", name="Q7", latitude=10.7340, longitude=106.7218, province_code="SG")
    order_south = OrderPair(
        id="ord-south",
        order_number="S1",
        pickup_location=p_hcm,
        delivery_location=d_hcm,
        pickup_window_start_sec=0,
        pickup_window_end_sec=400_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=400_000,
        items=[
            CargoItem(
                id="it-south",
                order_id="ord-south",
                length_cm=100.0,
                width_cm=100.0,
                height_cm=100.0,
                weight_kg=1_500.0,
            )
        ],
    )
    # Nodes: 0:dep-dn, 1:dep-hcm, 2:p-bd, 3:d-hcm
    dist = [
        [0, 950_000, 940_000, 960_000],
        [950_000, 0, 25_000, 12_000],
        [940_000, 25_000, 0, 32_000],
        [960_000, 12_000, 32_000, 0],
    ]
    dur = [[m // 15 for m in row] for row in dist]
    req = FleetOptimizationRequest(
        job_id="salvage-region-locality",
        vehicles=[v_dn_heavy, v_hcm_small],
        drivers=drivers,
        orders=[order_south],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_500,
            monthly_working_minutes=12_480,
            unassigned_order_penalty_vnd=5_000_000,
            late_delivery_penalty_mode="NONE",
            late_delivery_penalty_value=0,
            out_of_region_order_penalty_vnd=250_000,
        ),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    eng = PackingAwareHybridALNSOptimizer(req, time_budget_seconds=5.0, random_seed=0, should_split_orders=False)
    res = eng._build_final_response(
        [[], []],
        ["ord-south"],
        include_benchmarks=False,
        spatial_time_budget_seconds=5.0,
        allow_route_salvage=True,
    )
    assert not res.unassigned_orders
    assert len(res.routes) == 1
    assert res.routes[0].vehicle_id == "phys-hcm"
    assert res.routes[0].route_id == "veh-hcm-small"


def test_large_batch_savings_construction_skips_bad_sorts_and_truncated_variants(monkeypatch):
    import app.hybrid_alns_engine as eng_mod

    base = comparison_request().model_copy(update={"demo_stacking": None})
    template = base.orders[0]
    orders = [
        template.model_copy(update={
            "id": f"ord-lg-{i}",
            "order_number": f"OLG-{i}",
            "source_order_id": f"ord-lg-{i}",
            "split_group_id": None,
            "pickup_location": template.pickup_location.model_copy(update={"id": f"plg-{i}"}),
            "delivery_location": template.delivery_location.model_copy(update={"id": f"dlg-{i}"}),
            "items": [template.items[0].model_copy(update={"id": f"klg-{i}", "order_id": f"ord-lg-{i}"})],
        })
        for i in range(120)
    ]
    n_nodes = len(base.vehicles) + 2 * len(orders)
    req = base.model_copy(update={
        "orders": orders,
        "distance_matrix_meters": [[0 if i == j else 1000 for j in range(n_nodes)] for i in range(n_nodes)],
        "duration_matrix_seconds": [[0 if i == j else 60 for j in range(n_nodes)] for i in range(n_nodes)],
    })

    seen_sorts: list[int | None] = []
    seen_fleet_parallel_pref: list[bool | None] = []
    call_count = 0
    fake_clock = [100.0]

    def fake_build_savings(engine, vehicle_indices, deadline, **kwargs):
        nonlocal call_count
        call_count += 1
        seen_sorts.append(kwargs.get("order_sort_variant"))
        if getattr(engine, "diversification_mode", None) == "fleet_parallel" and call_count == 1:
            seen_fleet_parallel_pref.append(kwargs.get("prefer_overlap_override"))
        if fake_clock[0] < 101.0:
            # First pass ends leaving only 8.5s (< 10.5s guard for >=120 orders).
            fake_clock[0] = 111.5
        return ([[] for _ in engine.vehicles], [o.id for o in engine.orders])

    monkeypatch.setattr(eng_mod, "build_savings_routes", fake_build_savings)
    monkeypatch.setattr(eng_mod.time, "perf_counter", lambda: fake_clock[0])
    monkeypatch.setattr(PackingAwareHybridALNSOptimizer, "_rank_candidate_for_audit", lambda self, _r, un: (len(un), 0, 0, 0, 0, 0))
    monkeypatch.setattr(PackingAwareHybridALNSOptimizer, "_rebalance_fleet_span", lambda self, rts, _dl, **_kw: (rts, False, []))

    for seed in range(6):
        call_count = 0
        fake_clock[0] = 100.0
        eng = PackingAwareHybridALNSOptimizer(
            req, time_budget_seconds=20.0, random_seed=seed, should_split_orders=False, construction_only=True,
        )
        eng._ils_elite_routes_pool = []
        eng._build_savings_construction([0], deadline=120.0)
        assert call_count == 1

    # Also verify no seed >= 0 invokes sort_mode 1 or 2 even with ample budget,
    # and fleet_parallel keeps overlap-enabled savings on large rolling batches.
    seen_sorts.clear()
    for seed in range(6):
        call_count = 0
        fake_clock[0] = 100.0
        mode = "fleet_parallel" if seed == 1 else "standard"
        eng = PackingAwareHybridALNSOptimizer(
            req, time_budget_seconds=50.0, random_seed=seed, should_split_orders=False, construction_only=True,
            diversification_mode=mode,
        )
        eng._ils_elite_routes_pool = []
        eng._build_savings_construction([0], deadline=150.0)

    assert all(s not in (1, 2) for s in seen_sorts), f"Unexpected slow/corridor sort modes: {seen_sorts}"
    assert seen_fleet_parallel_pref == [True]


