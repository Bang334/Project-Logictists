from dataclasses import replace

import pytest
from app.hybrid_alns.models import (
    CargoItem,
    CostPolicy,
    DriverOption,
    FleetVehicle,
    LocationPoint,
    OrderPair,
    ScheduledStop,
)
from app.hybrid_alns.solver import HybridALNSSolver


def test_rolling_repair_attempts_removed_and_required_orders_without_losing_deferred_orders(monkeypatch):
    import random
    from types import SimpleNamespace

    from app.hybrid_alns import solver as solver_module

    solver = object.__new__(HybridALNSSolver)
    solver.is_rolling = True
    solver.orders = [SimpleNamespace(id=f'order-{i}', source_order_id=None) for i in range(120)]
    solver.order_by_id = {order.id: order for order in solver.orders}
    solver._split_groups = {}
    solver._required_source_ids = {'order-0'}
    solver.rng = random.Random(4)
    backlog = [order.id for order in solver.orders[:40]]
    removed = ['order-100', 'order-101']
    monkeypatch.setattr(solver_module, 'time', SimpleNamespace(perf_counter=lambda: 40.0))

    def repair(routes, pool, operator, deadline):
        assert operator == 'regret2'
        assert deadline == 48.0
        assert {'order-0', *removed} <= set(pool)
        assert len(pool) == 5
        return routes, [pool[-1]]

    monkeypatch.setattr(solver, '_repair', repair)
    _, remaining = solver._repair_alns_move([], backlog, removed, 'regret2', 80.0)

    assert len(remaining) == len(set(remaining)) == 38
    assert set(remaining) <= set(backlog) - {'order-0'}


def test_rolling_repair_limits_move_time_when_only_a_few_orders_are_waiting(monkeypatch):
    from types import SimpleNamespace

    from app.hybrid_alns import solver as solver_module

    solver = object.__new__(HybridALNSSolver)
    solver.is_rolling = True
    solver.orders = [None] * 138
    solver._split_groups = {}
    monkeypatch.setattr(solver_module, 'time', SimpleNamespace(perf_counter=lambda: 40.0))

    def repair(routes, pool, operator, deadline):
        assert pool == ['waiting', 'removed']
        assert deadline == 48.0
        return routes, []

    monkeypatch.setattr(solver, '_repair', repair)
    assert solver._repair_alns_move([], ['waiting'], ['removed'], 'greedy', 80.0) == ([], [])


def test_vehicle_reassignment_swaps_to_cheaper_idle_vehicle():
    """Verify _best_vehicle_reassignment moves a route to a cheaper vehicle when idle."""
    v_expensive = FleetVehicle(
        id="v-expensive",
        plate_number="EXP-01",
        length_cm=400.0,
        width_cm=200.0,
        height_cm=200.0,
        payload_limit_kg=2000.0,
        depot=LocationPoint(id="depot", name="Depot", latitude=10.0, longitude=106.0),
        door_position="BACK",
        fuel_consumption_liters_per_100_km=25.0,
        load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=500_000,
    )
    v_cheap = FleetVehicle(
        id="v-cheap",
        plate_number="CHP-01",
        length_cm=300.0,
        width_cm=180.0,
        height_cm=180.0,
        payload_limit_kg=1000.0,
        depot=LocationPoint(id="depot", name="Depot", latitude=10.0, longitude=106.0),
        door_position="BACK",
        fuel_consumption_liters_per_100_km=10.0,
        load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=150_000,
    )
    driver = DriverOption(
        id="d-1",
        full_name="Driver 1",
        license_class="C",
        fixed_salary_monthly_vnd=0,
        trip_base_pay_vnd=50_000,
        per_km_pay_vnd=1_000,
    )
    order = OrderPair(
        id="order-1",
        order_number="ORD-01",
        pickup_location=LocationPoint(id="p-1", name="P1", latitude=10.05, longitude=106.05),
        delivery_location=LocationPoint(id="d-1", name="D1", latitude=10.10, longitude=106.10),
        pickup_window_start_sec=0,
        pickup_window_end_sec=3600,
        delivery_window_start_sec=1800,
        delivery_window_end_sec=7200,
        items=[
            CargoItem(
                id="item-1",
                order_id="order-1",
                length_cm=100.0,
                width_cm=80.0,
                height_cm=80.0,
                weight_kg=100.0,
            )
        ],
    )
    policy = CostPolicy(
        fuel_price_per_liter_vnd=20_000,
        monthly_working_minutes=10_000,
        unassigned_order_penalty_vnd=1_000_000,
        late_delivery_penalty_mode="NONE",
        late_delivery_penalty_value=0,
    )
    node_map = {"depot": 0, "p-1": 1, "d-1": 2}
    dist = [[0, 10000, 15000], [10000, 0, 8000], [15000, 8000, 0]]
    dur = [[0, 600, 900], [600, 0, 500], [900, 500, 0]]

    solver = HybridALNSSolver(
        vehicles=[v_expensive, v_cheap],
        drivers=[driver, driver],
        orders=[order],
        policy=policy,
        distance_matrix=dist,
        duration_matrix=dur,
        node_id_to_index=node_map,
        time_limit_sec=2.0,
    )

    # Place order on expensive vehicle initially
    p, d = solver._make_stops(order)
    initial_routes = [[p, d], []]
    reassigned = solver._best_vehicle_reassignment(initial_routes, [], deadline=999999999.0)
    assert reassigned is not None
    cost, routes, unassigned = reassigned
    assert not unassigned
    assert routes[0] == []  # expensive vehicle is now empty
    assert len(routes[1]) == 2  # cheap vehicle now has the stops
    assert cost < solver._plan_cost(initial_routes, [])


@pytest.mark.parametrize("engine_name", ["evolved", "legacy"])
@pytest.mark.parametrize(
    "routes_by_order, start, requested, expected",
    [
        ([], 0, 4, []),
        ([["A"]], 0, 4, ["A"]),
        ([["A", "B"], ["C"]], 0, 4, ["A", "B"]),
        ([["A", "B", "C"], ["D"]], 2, 2, ["C", "A"]),
    ],
)
def test_string_destroy_removes_complete_unique_orders(engine_name, routes_by_order, start, requested, expected):
    from types import SimpleNamespace

    from app.hybrid_alns.legacy_solver import LegacyHybridALNSSolver

    engine_type = HybridALNSSolver if engine_name == "evolved" else LegacyHybridALNSSolver
    solver = object.__new__(engine_type)
    solver.rng = SimpleNamespace(choice=lambda choices: choices[0], randrange=lambda size: start)
    routes = [
        [SimpleNamespace(order_id=order, stop_type=kind)
         for order in orders for kind in ("PICKUP", "DELIVERY")]
        for orders in routes_by_order
    ]
    retained, removed = solver._destroy_string(routes, requested)

    assert removed == expected
    assert retained == [[stop for stop in route if stop.order_id not in expected] for route in routes]
    assert [len(route) for route in routes] == [2 * len(orders) for orders in routes_by_order]


def test_all_destroy_operators_execute_cleanly_and_prioritize_late_detour():
    """Every registered destroy operator must execute without AttributeError and return valid removed IDs."""
    depot = LocationPoint(id="depot", name="Depot", latitude=10.0, longitude=106.0)
    p1 = LocationPoint(id="p-1", name="P1", latitude=10.05, longitude=106.05)
    d1 = LocationPoint(id="d-1", name="D1", latitude=10.10, longitude=106.10)
    p2 = LocationPoint(id="p-2", name="P2", latitude=10.15, longitude=106.15)
    d2 = LocationPoint(id="d-2", name="D2", latitude=10.20, longitude=106.20)
    vehicle = FleetVehicle(
        id="v-1",
        plate_number="V-01",
        length_cm=400.0,
        width_cm=200.0,
        height_cm=200.0,
        payload_limit_kg=2000.0,
        depot=depot,
        door_position="BACK",
        fuel_consumption_liters_per_100_km=14.0,
        load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=200_000,
    )
    driver = DriverOption(
        id="drv-1",
        full_name="Driver 1",
        license_class="C",
        fixed_salary_monthly_vnd=0,
        trip_base_pay_vnd=50_000,
        per_km_pay_vnd=1_000,
    )
    # order-1 is strictly on-time; order-2 has a very tight deadline so it arrives late
    order_on_time = OrderPair(
        id="order-1",
        order_number="ORD-01",
        pickup_location=p1,
        delivery_location=d1,
        pickup_window_start_sec=0,
        pickup_window_end_sec=86400,
        delivery_window_start_sec=0,
        delivery_window_end_sec=86400,
        items=[CargoItem(id="item-1", order_id="order-1", length_cm=60.0, width_cm=60.0, height_cm=60.0, weight_kg=50.0)],
    )
    order_late = OrderPair(
        id="order-2",
        order_number="ORD-02",
        pickup_location=p2,
        delivery_location=d2,
        pickup_window_start_sec=0,
        pickup_window_end_sec=86400,
        delivery_window_start_sec=0,
        delivery_window_end_sec=86400,
        ordered_at_sec=-86400,
        order_value_vnd=50_000_000,
        items=[CargoItem(id="item-2", order_id="order-2", length_cm=80.0, width_cm=80.0, height_cm=80.0, weight_kg=120.0)],
    )
    policy = CostPolicy(
        fuel_price_per_liter_vnd=20_000,
        monthly_working_minutes=10_000,
        cargo_detour_fixed_vnd_per_km=500,
        cargo_detour_value_rate_per_km=0.00001,
        unassigned_order_penalty_vnd=10_000_000,
        late_delivery_penalty_mode="NONE",
        late_delivery_penalty_value=0,
        delivery_grace_days=1,
    )
    node_map = {"depot": 0, "p-1": 1, "d-1": 2, "p-2": 3, "d-2": 4}
    dist = [
        [0, 10_000, 15_000, 20_000, 25_000],
        [10_000, 0, 8_000, 12_000, 18_000],
        [15_000, 8_000, 0, 10_000, 14_000],
        [20_000, 12_000, 10_000, 0, 9_000],
        [25_000, 18_000, 14_000, 9_000, 0],
    ]
    dur = [[d // 10 for d in row] for row in dist]
    solver = HybridALNSSolver(
        vehicles=[vehicle],
        drivers=[driver],
        orders=[order_on_time, order_late],
        policy=policy,
        distance_matrix=dist,
        duration_matrix=dur,
        node_id_to_index=node_map,
        time_limit_sec=2.0,
        random_seed=42,
    )
    p1_s, d1_s = solver._make_stops(order_on_time)
    p2_s, d2_s = solver._make_stops(order_late)
    routes = [[p1_s, d1_s, p2_s, d2_s]]

    for name, fn in solver.destroy_operators.items():
        retained, removed = fn([list(r) for r in routes], 1)
        assert removed, f"Destroy operator {name} returned empty removed list"
        assert set(removed).issubset({"order-1", "order-2"})
        remaining_ids = {st.order_id for r in retained for st in r if st.order_id}
        assert remaining_ids.isdisjoint(set(removed))

    joint = HybridALNSSolver(
        vehicles=[vehicle], drivers=[driver],
        orders=[replace(order_on_time, split_group_id="source"), replace(order_late, split_group_id="source")],
        policy=policy, distance_matrix=dist, duration_matrix=dur, node_id_to_index=node_map,
        time_limit_sec=2.0, random_seed=42,
    )
    assert joint.destroy_weights["split_group"] > 0
    retained, removed = joint.destroy_operators["split_group"]([[p1_s, d1_s], [p2_s, d2_s]], 1)
    assert retained == [[], []]
    assert set(removed) == {"order-1", "order-2"}

    # Verify every registered repair operator reinserts cleanly
    for rep_name in solver.repair_operators:
        repaired_routes, unassigned = solver._repair(
            [[]], ["order-1", "order-2"], rep_name, deadline=999999999.0
        )
        assert not unassigned, f"Repair operator {rep_name} left unassigned orders: {unassigned}"
        served = {st.order_id for r in repaired_routes for st in r if st.order_id}
        assert served == {"order-1", "order-2"}

    # Verify distinct_vehicles=True returns at most 1 insertion per vehicle (true cross-route Regret-k)
    opts_distinct = solver._insertions_for_order(
        "order-2", [[p1_s, d1_s]], deadline=999999999.0, limit=3, distinct_vehicles=True
    )
    assert len(opts_distinct) == 1
    assert len({opt.vehicle_index for opt in opts_distinct}) == len(opts_distinct)


def test_candidate_positions_keeps_local_overlap_windows_on_long_routes():
    depot = LocationPoint(id="depot", name="Depot", latitude=10.0, longitude=106.0)
    vehicle = FleetVehicle(
        id="v-1", plate_number="V-1", length_cm=400.0, width_cm=200.0, height_cm=200.0,
        payload_limit_kg=2000.0, depot=depot, door_position="BACK",
        fuel_consumption_liters_per_100_km=15.0, load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=100_000,
    )
    driver = DriverOption(
        id="d-1", full_name="Driver 1", license_class="C",
        fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=1_000,
    )
    order = OrderPair(
        id="order-1", order_number="ORD-1",
        pickup_location=LocationPoint(id="p-1", name="P1", latitude=10.05, longitude=106.05),
        delivery_location=LocationPoint(id="d-1", name="D1", latitude=10.10, longitude=106.10),
        pickup_window_start_sec=0, pickup_window_end_sec=3600,
        delivery_window_start_sec=0, delivery_window_end_sec=7200,
        items=[CargoItem(id="item-1", order_id="order-1", length_cm=100.0, width_cm=80.0, height_cm=80.0, weight_kg=100.0)],
    )
    policy = CostPolicy(
        fuel_price_per_liter_vnd=20_000, monthly_working_minutes=10_000,
        unassigned_order_penalty_vnd=1_000_000, late_delivery_penalty_mode="NONE", late_delivery_penalty_value=0,
    )
    solver = HybridALNSSolver(
        vehicles=[vehicle], drivers=[driver], orders=[order], policy=policy,
        distance_matrix=[[0, 10_000, 15_000], [10_000, 0, 8_000], [15_000, 8_000, 0]],
        duration_matrix=[[0, 600, 900], [600, 0, 500], [900, 500, 0]],
        node_id_to_index={"depot": 0, "p-1": 1, "d-1": 2},
        time_limit_sec=2.0,
    )
    pos40 = set(solver._candidate_positions(40))
    for pair in ((18, 20), (18, 21), (22, 24), (26, 29)):
        assert pair in pos40


def test_best_intra_route_relocation_merges_adjacent_cycles_with_lifo():
    depot = LocationPoint(id="depot", name="Depot", latitude=20.9, longitude=106.0)
    vehicle = FleetVehicle(
        id="v-1", plate_number="29H-1", length_cm=450.0, width_cm=200.0, height_cm=200.0,
        payload_limit_kg=5000.0, depot=depot, door_position="REAR",
        fuel_consumption_liters_per_100_km=20.0, load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=150_000, available_start_sec=0, available_end_sec=86400,
    )
    driver = DriverOption(
        id="d-1", full_name="Driver 1", license_class="C",
        fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=1_000,
    )
    p = LocationPoint(id="p-hp", name="HP", latitude=20.84, longitude=106.68)
    d = LocationPoint(id="d-hn", name="HN", latitude=21.02, longitude=105.85)
    o1 = OrderPair(
        id="ord-1", order_number="O1", pickup_location=p, delivery_location=d,
        pickup_window_start_sec=0, pickup_window_end_sec=86400,
        delivery_window_start_sec=0, delivery_window_end_sec=86400,
        items=[CargoItem(id="i-1", order_id="ord-1", length_cm=150.0, width_cm=120.0, height_cm=100.0, weight_kg=500.0, cargo_kind="FRAGILE", no_top_load_requested=True, allow_upper_tier=False)],
    )
    o2 = OrderPair(
        id="ord-2", order_number="O2", pickup_location=p, delivery_location=d,
        pickup_window_start_sec=0, pickup_window_end_sec=86400,
        delivery_window_start_sec=0, delivery_window_end_sec=86400,
        items=[CargoItem(id="i-2", order_id="ord-2", length_cm=150.0, width_cm=120.0, height_cm=100.0, weight_kg=500.0)],
    )
    policy = CostPolicy(
        fuel_price_per_liter_vnd=23_500, monthly_working_minutes=10_000,
        unassigned_order_penalty_vnd=5_000_000, late_delivery_penalty_mode="NONE", late_delivery_penalty_value=0,
    )
    solver = HybridALNSSolver(
        vehicles=[vehicle], drivers=[driver], orders=[o1, o2], policy=policy,
        distance_matrix=[[0, 10_000, 100_000], [10_000, 0, 110_000], [100_000, 110_000, 0]],
        duration_matrix=[[0, 600, 4800], [600, 0, 5400], [4800, 5400, 0]],
        node_id_to_index={"depot": 0, "p-hp": 1, "d-hn": 2},
        time_limit_sec=2.0,
    )
    p1, d1 = solver._make_stops(o1)
    p2, d2 = solver._make_stops(o2)
    # Adjacent 1-order cycles P1->D1->P2->D2 incur an extra 110km empty return
    res = solver._best_intra_route_relocation([[p1, d1, p2, d2]], [], [0], deadline=9e9)
    assert res is not None
    new_cost, new_routes, _ = res
    old_cost = solver._plan_cost([[p1, d1, p2, d2]], [])
    assert new_cost < old_cost
    # Merged route must consolidate both pickups before both deliveries
    types = [s.stop_type for s in new_routes[0]]
    assert types == ["PICKUP", "PICKUP", "DELIVERY", "DELIVERY"]


def test_best_region_cluster_relocation_moves_cluster_onto_local_idle_vehicle():
    dn_depot = LocationPoint(id="dep-dn", name="DN", latitude=16.0544, longitude=108.2022, province_code="DN")
    hn_depot = LocationPoint(id="dep-hn", name="HN", latitude=21.0285, longitude=105.8542, province_code="HN")
    v_dn = FleetVehicle(
        id="v-dn", crew_branch_id="dn", plate_number="43C-312.45", length_cm=700.0, width_cm=220.0, height_cm=220.0,
        payload_limit_kg=5000.0, depot=dn_depot, door_position="REAR",
        fuel_consumption_liters_per_100_km=18.0, load_fuel_surcharge_percent_at_full_payload=0.0,
        fixed_operating_cost_vnd=125_000, available_start_sec=0, available_end_sec=600_000,
    )
    v_hn = replace(
        v_dn,
        id="v-hn",
        crew_branch_id="hn",
        plate_number="29H-998.68",
        depot=hn_depot,
        fuel_consumption_liters_per_100_km=25.5,
        fixed_operating_cost_vnd=185_000,
    )
    d_dn = DriverOption(
        id="d-dn", crew_branch_id="dn", full_name="Thang", license_class="C",
        fixed_salary_monthly_vnd=0, trip_base_pay_vnd=100_000, per_km_pay_vnd=1_350,
    )
    d_hn = DriverOption(
        id="d-hn", crew_branch_id="hn", full_name="Phuoc", license_class="C",
        fixed_salary_monthly_vnd=0, trip_base_pay_vnd=100_000, per_km_pay_vnd=1_600,
    )
    p_dn = LocationPoint(id="p-dn", name="P DN", latitude=16.0, longitude=108.2, province_code="DN")
    d_dn_loc = LocationPoint(id="d-dn", name="D DN", latitude=15.1, longitude=108.8, province_code="QG")
    p_n = LocationPoint(id="p-hy", name="P HY", latitude=20.95, longitude=106.05, province_code="HY")
    d_n = LocationPoint(id="d-hp", name="D HP", latitude=20.84, longitude=106.68, province_code="HP")
    o_c = OrderPair(
        id="ord-c", order_number="OC", pickup_location=p_dn, delivery_location=d_dn_loc,
        pickup_window_start_sec=0, pickup_window_end_sec=600_000,
        delivery_window_start_sec=0, delivery_window_end_sec=600_000,
        items=[CargoItem(id="ic", order_id="ord-c", length_cm=80.0, width_cm=80.0, height_cm=80.0, weight_kg=200.0)],
    )
    o_n1 = OrderPair(
        id="ord-n1", order_number="ON1", pickup_location=p_n, delivery_location=d_n,
        pickup_window_start_sec=0, pickup_window_end_sec=600_000,
        delivery_window_start_sec=0, delivery_window_end_sec=600_000,
        items=[CargoItem(id="in1", order_id="ord-n1", length_cm=80.0, width_cm=80.0, height_cm=80.0, weight_kg=200.0)],
    )
    o_n2 = OrderPair(
        id="ord-n2", order_number="ON2", pickup_location=d_n, delivery_location=p_n,
        pickup_window_start_sec=0, pickup_window_end_sec=600_000,
        delivery_window_start_sec=0, delivery_window_end_sec=600_000,
        items=[CargoItem(id="in2", order_id="ord-n2", length_cm=80.0, width_cm=80.0, height_cm=80.0, weight_kg=200.0)],
    )
    # Matrix indices: 0:dep-dn, 1:dep-hn, 2:p-dn, 3:d-dn, 4:p-hy, 5:d-hp
    dist = [
        [0, 760_000, 15_000, 130_000, 750_000, 810_000],
        [760_000, 0, 765_000, 890_000, 30_000, 105_000],
        [15_000, 765_000, 0, 125_000, 755_000, 815_000],
        [130_000, 890_000, 125_000, 0, 850_000, 910_000],
        [750_000, 30_000, 755_000, 850_000, 0, 90_000],
        [810_000, 105_000, 815_000, 910_000, 90_000, 0],
    ]
    dur = [[m // 15 for m in row] for row in dist]
    policy = CostPolicy(
        fuel_price_per_liter_vnd=23_500, monthly_working_minutes=12_480,
        unassigned_order_penalty_vnd=5_000_000, late_delivery_penalty_mode="NONE", late_delivery_penalty_value=0,
        out_of_region_order_penalty_vnd=250_000,
    )
    solver = HybridALNSSolver(
        vehicles=[v_dn, v_hn], drivers=[d_dn, d_hn], orders=[o_c, o_n1, o_n2], policy=policy,
        distance_matrix=dist, duration_matrix=dur,
        node_id_to_index={"dep-dn": 0, "dep-hn": 1, "p-dn": 2, "d-dn": 3, "p-hy": 4, "d-hp": 5},
        time_limit_sec=2.0,
    )
    pc, dc = solver._make_stops(o_c)
    pn1, dn1 = solver._make_stops(o_n1)
    pn2, dn2 = solver._make_stops(o_n2)
    routes = [[pc, dc, pn1, dn1, pn2, dn2], []]
    reloc = solver._best_region_cluster_relocation(routes, [], deadline=9e9)
    assert reloc is not None
    new_cost, new_routes, _ = reloc
    assert new_cost < solver._plan_cost(routes, [])
    dn_orders = {st.order_id for st in new_routes[0] if st.order_id}
    hn_orders = {st.order_id for st in new_routes[1] if st.order_id}
    assert dn_orders == {"ord-c"}
    assert hn_orders == {"ord-n1", "ord-n2"}


def test_rolling_continuous_window_enables_multi_day_and_tail_peeling():
    """Single day-index fleet with multi-day window & payroll enables multi-day search and tail-peel."""
    v0 = FleetVehicle(
        id="v-0", plate_number="HP-01", length_cm=600.0, width_cm=220.0, height_cm=220.0,
        payload_limit_kg=5000.0, depot=LocationPoint(id="dep", name="Depot", latitude=20.8, longitude=106.7),
        door_position="BACK", fuel_consumption_liters_per_100_km=18.0,
        load_fuel_surcharge_percent_at_full_payload=0.0, fixed_operating_cost_vnd=150_000,
        service_day_index=0, available_start_sec=28_800, available_end_sec=579_600,
    )
    d0 = DriverOption(
        id="d-0", full_name="D0", license_class="C",
        fixed_salary_monthly_vnd=12_000_000, trip_base_pay_vnd=100_000, per_km_pay_vnd=1_000,
    )
    orders = [
        OrderPair(
            id=f"ord-{k}", order_number=f"O{k}",
            pickup_location=LocationPoint(id=f"p-{k}", name=f"P{k}", latitude=20.8 + k * 0.05, longitude=106.7),
            delivery_location=LocationPoint(id=f"d-{k}", name=f"D{k}", latitude=20.82 + k * 0.05, longitude=106.72),
            pickup_window_start_sec=0, pickup_window_end_sec=570_000,
            delivery_window_start_sec=0, delivery_window_end_sec=570_000,
            items=[CargoItem(id=f"item-{k}", order_id=f"ord-{k}", length_cm=80.0, width_cm=80.0, height_cm=80.0, weight_kg=200.0)],
        )
        for k in range(4)
    ]
    n_nodes = 1 + 2 * len(orders)
    dist = [[0 if i == j else 30_000 for j in range(n_nodes)] for i in range(n_nodes)]
    dur = [[0 if i == j else 60_000 for j in range(n_nodes)] for i in range(n_nodes)]
    node_map = {"dep": 0}
    for k in range(len(orders)):
        node_map[f"p-{k}"] = 1 + 2 * k
        node_map[f"d-{k}"] = 2 + 2 * k

    policy_rolling = CostPolicy(
        fuel_price_per_liter_vnd=23_500, monthly_working_minutes=10_560,
        unassigned_order_penalty_vnd=5_000_000, late_delivery_penalty_mode="NONE", late_delivery_penalty_value=0,
        calendar_payroll_by_span={1: 1_000_000, 2: 2_000_000, 3: 3_000_000, 4: 4_000_000},
    )
    solver = HybridALNSSolver(
        vehicles=[v0], drivers=[d0], orders=orders, policy=policy_rolling,
        distance_matrix=dist, duration_matrix=dur, node_id_to_index=node_map,
        is_rolling=True, time_limit_sec=2.0,
    )
    assert solver._has_multi_day is True
    assert solver.destroy_weights["late_day"] == 2.4

    # Single-day shift must still keep _has_multi_day False.
    v_single = replace(v0, available_end_sec=79_200)
    solver_single = HybridALNSSolver(
        vehicles=[v_single], drivers=[d0], orders=orders[:1], policy=policy_rolling,
        distance_matrix=dist[:3], duration_matrix=dur[:3],
        node_id_to_index={"dep": 0, "p-0": 1, "d-0": 2},
        is_rolling=True, time_limit_sec=1.0,
    )
    assert solver_single._has_multi_day is False

    # _destroy_late_days peels only tail orders up to remove_count while preserving the early trunk.
    long_route = [
        stop
        for o in orders
        for stop in solver._make_stops(o)
    ]
    peeled_routes, removed_ids = solver._destroy_late_days([long_route], remove_count=2)
    assert removed_ids == ["ord-3", "ord-2"]
    remaining_ids = {st.order_id for st in peeled_routes[0] if st.order_id}
    assert remaining_ids == {"ord-0", "ord-1"}


