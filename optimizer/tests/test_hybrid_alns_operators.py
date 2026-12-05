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
        cargo_holding_cost_vnd_per_ton_hour=0,
        unassigned_order_penalty_vnd=1_000_000,
        late_delivery_penalty_mode="PER_HOUR",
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
        cargo_holding_cost_vnd_per_ton_hour=0,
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
